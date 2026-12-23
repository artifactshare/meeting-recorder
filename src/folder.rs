//! The folder of one recording. Its files alone say how far the recording got, so that the app can
//! close, crash or start again without asking the recorder.
//!
//! | file | meaning |
//! | --- | --- |
//! | `recording.lock` | locked by the recorder for as long as it runs |
//! | `mic.wav`, `system.wav` | the audio, readable while it grows |
//! | `stop` | someone asked the recorder to stop |
//! | `record.json` | the recording is complete, and what happened during it |

use std::fs::{File, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};

use crate::track::{self, Track, TrackStats};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Source {
    Mic,
    System,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Recording {
    /// The recorder died. The audio up to that moment was kept.
    #[serde(default)]
    pub interrupted: bool,
    pub mic: SourceReport,
    pub system: SourceReport,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SourceReport {
    /// Every device used, in order. More than one means the default device changed.
    pub devices: Vec<String>,
    pub errors: Vec<String>,
    #[serde(flatten)]
    pub track: TrackStats,
}

#[derive(Serialize, Debug)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Status {
    /// Nothing has been recorded here.
    Empty,
    /// Levels are root mean square, 0 to 1.
    Recording {
        seconds: f64,
        mic_level: f32,
        system_level: f32,
    },
    /// The recorder died. [`RecordingFolder::recover`] completes the recording.
    Interrupted,
    Finished {
        recording: Recording,
    },
}

pub struct RecordingFolder {
    path: PathBuf,
}

/// Held by the one process that may write into the folder.
#[must_use]
pub struct Session<'a> {
    folder: &'a RecordingFolder,
    _lock: File,
}

impl RecordingFolder {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn audio(&self, source: Source) -> PathBuf {
        self.path.join(match source {
            Source::Mic => "mic.wav",
            Source::System => "system.wav",
        })
    }

    pub fn status(&self) -> Result<Status> {
        if let Some(recording) = self.recording()? {
            return Ok(Status::Finished { recording });
        }
        let recording = match File::open(self.lock_path()) {
            Ok(lock) => matches!(lock.try_lock_shared(), Err(TryLockError::WouldBlock)),
            Err(_) => return Ok(Status::Empty),
        };
        if !recording {
            // The recorder may have finished since the first look.
            return Ok(match self.recording()? {
                Some(recording) => Status::Finished { recording },
                None => Status::Interrupted,
            });
        }
        // The files appear just after the lock.
        let read = |source| track::length_and_level(&self.audio(source)).unwrap_or_default();
        let ((mic_seconds, mic_level), (system_seconds, system_level)) =
            (read(Source::Mic), read(Source::System));
        Ok(Status::Recording { seconds: mic_seconds.max(system_seconds), mic_level, system_level })
    }

    /// Asks the recorder to stop. It notices within a fraction of a second.
    pub fn request_stop(&self) -> Result<()> {
        ensure!(self.path.is_dir(), "{} does not exist", self.path.display());
        File::create(self.stop_path())?;
        Ok(())
    }

    pub fn stop_requested(&self) -> bool {
        self.stop_path().exists()
    }

    /// Claims an empty folder for a new recording.
    pub fn start(&self) -> Result<Session<'_>> {
        std::fs::create_dir_all(&self.path)?;
        let session = self.lock()?;
        for file in [self.record_path(), self.audio(Source::Mic), self.audio(Source::System)] {
            ensure!(!file.exists(), "{} already holds a recording", self.path.display());
        }
        Ok(session)
    }

    /// Completes a recording whose recorder died. Does nothing to a complete one.
    pub fn recover(&self) -> Result<Recording> {
        let session = self.lock()?;
        if let Some(recording) = self.recording()? {
            return Ok(recording);
        }
        let report = |source| -> Result<SourceReport> {
            let path = self.audio(source);
            if !path.exists() {
                Track::create(&path)?;
            }
            let track = track::repair(&path).with_context(|| format!("cannot repair {}", path.display()))?;
            Ok(SourceReport { devices: Vec::new(), errors: Vec::new(), track })
        };
        let recording =
            Recording { interrupted: true, mic: report(Source::Mic)?, system: report(Source::System)? };
        session.finish(&recording)?;
        Ok(recording)
    }

    fn lock(&self) -> Result<Session<'_>> {
        // Windows does not lock a file that is open only for appending.
        let lock = File::options().create(true).write(true).truncate(false).open(self.lock_path())?;
        // `status` holds the lock for an instant. A recorder holds it for good.
        for _ in 0..10 {
            match lock.try_lock() {
                Ok(()) => return Ok(Session { folder: self, _lock: lock }),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(20)),
                Err(TryLockError::Error(error)) => return Err(error.into()),
            }
        }
        bail!("{} is being recorded", self.path.display())
    }

    fn recording(&self) -> Result<Option<Recording>> {
        match std::fs::read(self.record_path()) {
            Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn lock_path(&self) -> PathBuf {
        self.path.join("recording.lock")
    }

    fn stop_path(&self) -> PathBuf {
        self.path.join("stop")
    }

    fn record_path(&self) -> PathBuf {
        self.path.join("record.json")
    }
}

impl Session<'_> {
    /// Marks the recording as complete.
    pub fn finish(self, recording: &Recording) -> Result<()> {
        write_whole(&self.folder.record_path(), &serde_json::to_vec_pretty(recording)?)?;
        let _ = std::fs::remove_file(self.folder.stop_path());
        Ok(())
    }
}

/// Writes a file so that it is either absent or complete, even if the PC loses power.
fn write_whole(path: &Path, bytes: &[u8]) -> Result<()> {
    let partial = path.with_extension("partial");
    let mut file = File::create(&partial)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&partial, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::track::read_wav;

    struct Temp(RecordingFolder);

    impl Temp {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("meeting-folder-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            Self(RecordingFolder::new(path))
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.path);
        }
    }

    /// Writes a second of audio and leaves the header as it was at the start.
    fn record_without_finishing(folder: &RecordingFolder) {
        for source in [Source::Mic, Source::System] {
            let mut track = Track::create(&folder.audio(source)).unwrap();
            track.put(0, &[0.5; 16_000]).unwrap();
            track.flush().unwrap();
        }
    }

    #[test]
    fn a_recording_in_progress_shows_its_length_and_levels() {
        let Temp(folder) = &Temp::new("progress");
        assert!(matches!(folder.status().unwrap(), Status::Empty));
        let _session = folder.start().unwrap();
        record_without_finishing(folder);
        let Status::Recording { seconds, mic_level, system_level } = folder.status().unwrap() else {
            panic!("not recording")
        };
        assert_eq!(seconds, 1.0);
        assert!((mic_level - 0.5).abs() < 0.01 && (system_level - 0.5).abs() < 0.01);
    }

    #[test]
    fn a_recording_whose_recorder_died_keeps_its_audio() {
        let Temp(folder) = &Temp::new("died");
        drop(folder.start().unwrap());
        record_without_finishing(folder);
        assert!(matches!(folder.status().unwrap(), Status::Interrupted));
        for _ in 0..2 {
            let recording = folder.recover().unwrap();
            assert!(recording.interrupted);
            assert_eq!(recording.mic.track.seconds, 1.0);
        }
        assert!(matches!(folder.status().unwrap(), Status::Finished { .. }));
        assert_eq!(read_wav(&folder.audio(Source::Mic)).unwrap().len(), 16_000);
    }

    #[test]
    fn a_recorder_that_died_before_any_audio_leaves_an_empty_recording() {
        let Temp(folder) = &Temp::new("early");
        drop(folder.start().unwrap());
        assert_eq!(folder.recover().unwrap().system.track.seconds, 0.0);
    }

    #[test]
    fn one_folder_holds_one_recording() {
        let Temp(folder) = &Temp::new("one");
        let session = folder.start().unwrap();
        assert!(folder.start().is_err() && folder.recover().is_err());
        drop(session);
        record_without_finishing(folder);
        assert!(folder.start().is_err());
    }
}
