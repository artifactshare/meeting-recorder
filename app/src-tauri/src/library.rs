//! The meetings on this PC, one folder each. The files hold all there is to know, so the app shows
//! the right state after a crash or a restart.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, ensure};
use meeting_recorder::folder::{RecordingFolder, Status, write_whole};
use meeting_recorder::transcript::Segment;
use serde::{Deserialize, Serialize};

use crate::assistant::Minutes;

pub struct Library {
    root: PathBuf,
}

/// The time of the start in milliseconds since 1970, which is also the name of the folder.
pub type MeetingId = u64;

#[derive(Serialize)]
pub struct Meeting {
    pub id: MeetingId,
    /// Empty until the user gives one.
    pub title: String,
    /// Known once the recording is complete.
    pub seconds: Option<f64>,
    pub status: Status,
}

/// What the user wrote.
#[derive(Serialize, Deserialize, Default)]
pub struct Notes {
    pub title: String,
    pub memo: String,
    /// The names of the voices in the system audio, by their number. Empty where there is none.
    #[serde(default)]
    pub speakers: Vec<String>,
}

/// What the app can put on Artifact Share.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum SharedText {
    Transcript,
    Minutes,
}

impl Library {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn path(&self, id: MeetingId) -> PathBuf {
        self.root.join(id.to_string())
    }

    pub fn recording(&self, id: MeetingId) -> RecordingFolder {
        RecordingFolder::new(self.path(id))
    }

    /// Makes the folder of a meeting that starts now.
    pub fn create(&self) -> Result<MeetingId> {
        let id = u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?;
        std::fs::create_dir_all(self.path(id))?;
        Ok(id)
    }

    /// Newest first, without folders that hold no recording yet. A folder that cannot be read does
    /// not hide the others.
    pub fn meetings(&self) -> Result<Vec<Meeting>> {
        let entries = match std::fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut ids: Vec<MeetingId> =
            entries.filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok()).collect();
        ids.sort_unstable_by(|a, b| b.cmp(a));
        let read = |id| self.meeting(id).inspect_err(|error| eprintln!("{error:#}")).ok();
        let started = |meeting: &Meeting| !matches!(meeting.status, Status::Empty);
        Ok(ids.into_iter().filter_map(read).filter(started).collect())
    }

    fn meeting(&self, id: MeetingId) -> Result<Meeting> {
        let folder = self.recording(id);
        let read = || -> Result<Meeting> {
            let status = folder.status()?;
            let recording = folder.recording()?;
            let seconds = recording.map(|r| r.mic.track.seconds.max(r.system.track.seconds));
            Ok(Meeting { id, title: self.notes(id)?.title, seconds, status })
        };
        read().with_context(|| format!("cannot read {}", self.path(id).display()))
    }

    pub fn notes(&self, id: MeetingId) -> Result<Notes> {
        match std::fs::read(self.notes_path(id)) {
            Ok(json) => Ok(serde_json::from_slice(&json)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Notes::default()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn save_notes(&self, id: MeetingId, notes: &Notes) -> Result<()> {
        write_whole(&self.notes_path(id), &serde_json::to_vec_pretty(notes)?)
    }

    pub fn segments(&self, id: MeetingId) -> Result<Vec<Segment>> {
        let transcript = self.recording(id).transcript()?;
        Ok(transcript.context("the meeting has no transcript yet")?.segments)
    }

    /// Deletes the audio, the text and the notes for good.
    pub fn delete(&self, id: MeetingId) -> Result<()> {
        let status = self.recording(id).status()?;
        ensure!(
            !matches!(status, Status::Recording { .. } | Status::Transcribing { .. }),
            "the meeting is still being worked on"
        );
        Ok(std::fs::remove_dir_all(self.path(id))?)
    }

    /// What the assistant wrote, if it did.
    pub fn minutes(&self, id: MeetingId) -> Result<Option<Minutes>> {
        match std::fs::read(self.minutes_path(id)) {
            Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn minutes_path(&self, id: MeetingId) -> PathBuf {
        self.path(id).join("minutes.json")
    }

    /// Remembers the file on Artifact Share that holds this text.
    pub fn shared_path(&self, id: MeetingId, text: SharedText) -> PathBuf {
        self.path(id).join(match text {
            SharedText::Transcript => "shared-transcript.json",
            SharedText::Minutes => "shared-minutes.json",
        })
    }

    fn notes_path(&self, id: MeetingId) -> PathBuf {
        self.path(id).join("notes.json")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(Library);

    impl Temp {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("meeting-library-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            Self(Library::new(root))
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.root);
        }
    }

    #[test]
    fn meetings_are_listed_newest_first_with_their_titles() {
        let Temp(library) = &Temp::new("list");
        assert!(library.meetings().unwrap().is_empty());
        for id in [900, 1000] {
            drop(library.recording(id).start().unwrap());
        }
        library.create().unwrap();
        library
            .save_notes(900, &Notes { title: "定例".into(), memo: "議題".into(), ..Notes::default() })
            .unwrap();
        let meetings = library.meetings().unwrap();
        assert_eq!(meetings.iter().map(|m| m.id).collect::<Vec<_>>(), [1000, 900]);
        assert_eq!(meetings[1].title, "定例");
    }

    #[test]
    fn a_meeting_that_is_being_recorded_is_not_deleted() {
        let Temp(library) = &Temp::new("delete");
        let id = library.create().unwrap();
        let folder = library.recording(id);
        let session = folder.start().unwrap();
        assert!(library.delete(id).is_err());
        drop(session);
        library.delete(id).unwrap();
        assert!(!library.path(id).exists());
    }
}
