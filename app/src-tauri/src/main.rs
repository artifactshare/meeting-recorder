#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod finisher;
mod library;
mod tools;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use meeting_recorder::folder::{Source, Status};
use meeting_recorder::transcript::Segment;
use serde::Serialize;
use tauri::{Manager, RunEvent, State, WindowEvent};

use crate::finisher::Finisher;
use crate::library::{Library, Meeting, MeetingId, Notes};
use crate::tools::Speech;

struct App {
    library: Library,
    finisher: Finisher,
    speech: Speech,
    /// Held while a recording starts, so that a double click starts one.
    starting: Mutex<()>,
}

impl App {
    fn active_recording(&self) -> anyhow::Result<Option<MeetingId>> {
        let meetings = self.library.meetings()?;
        Ok(meetings.into_iter().find(|m| matches!(m.status, Status::Recording { .. })).map(|m| m.id))
    }
}

#[derive(Serialize)]
struct MeetingView {
    #[serde(flatten)]
    meeting: Meeting,
    remaining_seconds: Option<f64>,
    /// Why there is no transcript.
    failure: Option<String>,
}

#[derive(Serialize)]
struct Detail {
    notes: Notes,
    segments: Vec<Segment>,
    /// The files to play, in the order microphone, system audio.
    audio: [PathBuf; 2],
}

type Answer<T> = Result<T, String>;

fn text(error: anyhow::Error) -> String {
    format!("{error:#}")
}

#[tauri::command(async)]
fn meetings(app: State<Arc<App>>) -> Answer<Vec<MeetingView>> {
    let meetings = app.library.meetings().map_err(text)?;
    let view = |meeting: Meeting| MeetingView {
        remaining_seconds: match meeting.status {
            Status::Transcribing { progress } => app.finisher.remaining(meeting.id, progress),
            _ => None,
        },
        failure: app.finisher.failure(meeting.id),
        meeting,
    };
    Ok(meetings.into_iter().map(view).collect())
}

#[tauri::command(async)]
fn start(app: State<Arc<App>>) -> Answer<MeetingId> {
    let _starting = app.starting.lock().unwrap();
    match app.active_recording().map_err(text)? {
        Some(id) => Ok(id),
        None => tools::record(&app.library).map_err(text),
    }
}

#[tauri::command(async)]
fn stop(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    app.library.recording(id).request_stop().map_err(text)
}

#[tauri::command(async)]
fn notes(app: State<Arc<App>>, id: MeetingId) -> Answer<Notes> {
    app.library.notes(id).map_err(text)
}

#[tauri::command(async)]
fn save_notes(app: State<Arc<App>>, id: MeetingId, notes: Notes) -> Answer<()> {
    app.library.save_notes(id, &notes).map_err(text)
}

#[tauri::command(async)]
fn detail(app: State<Arc<App>>, id: MeetingId) -> Answer<Detail> {
    let folder = app.library.recording(id);
    Ok(Detail {
        notes: app.library.notes(id).map_err(text)?,
        segments: app.library.segments(id).map_err(text)?,
        audio: [Source::Mic, Source::System].map(|source| folder.audio(source)),
    })
}

#[tauri::command(async)]
fn retry(app: State<Arc<App>>, id: MeetingId) {
    app.finisher.retry(id);
}

#[tauri::command(async)]
fn delete(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    app.library.delete(id).map_err(text)
}

fn main() {
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            meetings, start, stop, notes, save_notes, detail, retry, delete
        ])
        .setup(|tauri| {
            let data = tauri.path().app_local_data_dir()?;
            let app = Arc::new(App {
                library: Library::new(data.join("meetings")),
                finisher: Finisher::default(),
                speech: Speech { runtimes: data.join("runtimes"), models: data.join("models") },
                starting: Mutex::new(()),
            });
            tauri.manage(app.clone());
            std::thread::spawn(move || app.finisher.run(&app.library, &app.speech));
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window must not end a meeting's recording by accident.
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.state::<Arc<App>>().active_recording().is_ok_and(|id| id.is_some())
            {
                api.prevent_close();
                let _ = window.minimize();
            }
        })
        .build(tauri::generate_context!())
        .expect("cannot start the app");
    app.run(|tauri, event| {
        if let RunEvent::Exit = event {
            let app = tauri.state::<Arc<App>>();
            // Nothing would show a recording that goes on without the app.
            if let Ok(Some(id)) = app.active_recording() {
                let _ = app.library.recording(id).request_stop();
            }
            app.finisher.stop();
        }
    });
}
