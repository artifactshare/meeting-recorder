//! The meetings on this PC, one folder each. The files hold all there is to know, so the app shows
//! the right state after a crash or a restart.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::folder::{RecordingFolder, Source, Status, write_whole};
use crate::transcript::Segment;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};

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

/// What the assistant answers. The app draws it, and makes the text for Artifact Share from it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Minutes {
    pub overview: String,
    pub decisions: Vec<Decision>,
    pub todos: Vec<Todo>,
    pub topics: Vec<Topic>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Decision {
    pub text: String,
    /// The time in the recording as the transcript writes it, such as 12:31. An assistant may leave
    /// it out.
    pub at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Todo {
    pub what: String,
    pub who: String,
    pub due: String,
    pub at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Topic {
    pub title: String,
    pub points: Vec<String>,
    pub at: Option<String>,
}

/// A meeting as an AI on this PC reads it.
#[derive(Serialize, Debug)]
pub struct Document {
    pub id: MeetingId,
    /// In the time zone of this PC.
    pub started: String,
    pub seconds: Option<f64>,
    /// Empty until the user gives one.
    pub title: String,
    pub memo: String,
    /// Written by an assistant, if the user asked for it.
    pub minutes: Option<Minutes>,
    pub transcript: Vec<Line>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Line {
    /// The time in the recording, such as 12:31 or 1:02:31.
    pub at: String,
    /// 自分 is the person at this PC. The others were heard from the PC.
    pub who: String,
    pub text: String,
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

    /// The library of the installed app.
    pub fn of_the_app() -> Result<Self> {
        let data = if cfg!(windows) {
            std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
        } else {
            std::env::home_dir().map(|home| home.join("Library/Application Support"))
        };
        let data = data.context("this user has no folder for the data of apps")?;
        Ok(Self::new(data.join("com.artifactshare.meeting-recorder").join("meetings")))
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

    pub fn document(&self, id: MeetingId) -> Result<Document> {
        ensure!(self.path(id).exists(), "there is no meeting {id}");
        let Meeting { title, seconds, .. } = self.meeting(id)?;
        let Notes { memo, speakers, .. } = self.notes(id)?;
        let segments = self.segments(id)?;
        let minutes = self.minutes(id)?;
        Ok(Document {
            id,
            started: started(id)?,
            seconds,
            title,
            memo,
            minutes,
            transcript: lines(&segments, &speakers),
        })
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

/// Such as 2026-12-25T10:00:00+09:00.
pub fn started(id: MeetingId) -> Result<String> {
    let time = jiff::Timestamp::from_millisecond(i64::try_from(id)?)?;
    Ok(time.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%Y-%m-%dT%H:%M:%S%:z").to_string())
}

/// Names the voices as the app does in `format.ts`.
fn lines(segments: &[Segment], names: &[String]) -> Vec<Line> {
    let from_pc = || segments.iter().filter(|segment| segment.source == Source::System);
    let several = from_pc().any(|segment| segment.speaker.is_some_and(|speaker| speaker > 0));
    let who = |segment: &Segment| {
        if segment.source == Source::Mic {
            return "自分".to_owned();
        }
        let Some(speaker) = segment.speaker.or((!several).then_some(0)) else { return "相手".into() };
        match names.get(speaker).map(|name| name.trim()).filter(|name| !name.is_empty()) {
            Some(name) => name.into(),
            None if several => format!("相手 {}", speaker + 1),
            None => "相手".into(),
        }
    };
    let line = |segment: &Segment| Line {
        at: clock(segment.start as u64),
        who: who(segment),
        text: segment.text.clone(),
    };
    segments.iter().map(line).collect()
}

fn clock(seconds: u64) -> String {
    let (hours, minutes, seconds) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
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
    fn lines_carry_the_names_that_the_user_gave() {
        let segment = |source, start, speaker| Segment {
            source,
            start,
            end: start + 1.0,
            speaker,
            text: "はい".into(),
        };
        let who = |segments: &[Segment], names: &[&str]| {
            let names: Vec<String> = names.iter().map(|name| (*name).into()).collect();
            lines(segments, &names).into_iter().map(|line| line.who).collect::<Vec<_>>()
        };
        let several = [
            segment(Source::Mic, 0.0, None),
            segment(Source::System, 1.0, Some(0)),
            segment(Source::System, 2.0, Some(1)),
            segment(Source::System, 3751.9, None),
        ];
        assert_eq!(who(&several, &["", "田中"]), ["自分", "相手 1", "田中", "相手"]);
        assert_eq!(who(&several[3..], &[]), ["相手"]);
        assert_eq!(who(&several[3..], &["佐藤"]), ["佐藤"]);
        assert_eq!(lines(&several, &[])[3].at, "1:02:31");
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
