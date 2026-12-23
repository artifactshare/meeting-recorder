#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod finisher;
mod library;
mod model;
mod tools;
mod updates;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use meeting_recorder::folder::{Source, Status};
use meeting_recorder::transcript::Segment;
use serde::Serialize;
use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};

use crate::finisher::Finisher;
use crate::library::{Library, Meeting, MeetingId, Notes};
use crate::model::{Model, ModelState};
use crate::tools::Speech;
use crate::updates::Updates;

struct App {
    library: Library,
    trials: Library,
    finisher: Finisher,
    speech: Speech,
    model: Model,
    updates: Updates,
    /// Exists once the microphone was heard.
    mic_heard: PathBuf,
    /// Held while a recording starts, so that a double click starts one, and while the app is replaced.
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

/// What is left to do before the first transcript.
#[derive(Serialize)]
struct Setup {
    model: ModelState,
    mic_heard: bool,
    /// A newer version waits for the user, and nothing would be interrupted by it.
    update_ready: bool,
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
fn setup(app: State<Arc<App>>) -> Setup {
    Setup {
        model: app.model.state(),
        mic_heard: app.mic_heard.exists(),
        update_ready: app.updates.is_ready() && app.finisher.is_idle(),
    }
}

/// Does not return when it worked, because the new version starts.
#[tauri::command(async)]
fn update(app: State<Arc<App>>, tauri: AppHandle) -> Answer<()> {
    let _starting = app.starting.lock().unwrap();
    if app.active_recording().map_err(text)?.is_some() || !app.finisher.pause() {
        return Err("a meeting is being worked on".into());
    }
    let installed = app.updates.install();
    if let Err(error) = installed {
        app.finisher.resume();
        return Err(text(error));
    }
    tauri.restart()
}

/// Answers whether the microphone delivers sound.
#[tauri::command(async)]
fn try_recording(app: State<Arc<App>>) -> Answer<bool> {
    let _starting = app.starting.lock().unwrap();
    let try_it = || -> anyhow::Result<bool> {
        let heard = tools::try_recording(&app.trials)?;
        if heard {
            std::fs::write(&app.mic_heard, "")?;
        }
        Ok(heard)
    };
    try_it().map_err(text)
}

#[tauri::command(async)]
fn start(app: State<Arc<App>>) -> Answer<MeetingId> {
    let _starting = app.starting.lock().unwrap();
    match app.active_recording().map_err(text)? {
        Some(id) => Ok(id),
        None => tools::record(&app.library, None).map_err(text),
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            meetings,
            setup,
            update,
            try_recording,
            start,
            stop,
            notes,
            save_notes,
            detail,
            retry,
            delete
        ])
        .setup(|tauri| {
            let data = tauri.path().app_local_data_dir()?;
            let models = data.join("models");
            let app = Arc::new(App {
                library: Library::new(data.join("meetings")),
                trials: Library::new(data.join("trials")),
                finisher: Finisher::default(),
                model: Model::new(&models),
                updates: Updates::default(),
                speech: Speech { runtimes: tauri.path().resource_dir()?.join("runtimes"), models },
                // macOS ties the permission to record to the exact program while the app has no Apple
                // signature, so there every version has to try again.
                mic_heard: data.join(if cfg!(target_os = "macos") {
                    format!("mic-heard-{}", tauri.package_info().version)
                } else {
                    "mic-heard".into()
                }),
                starting: Mutex::new(()),
            });
            tauri.manage(app.clone());
            let downloader = app.clone();
            std::thread::spawn(move || downloader.model.download());
            if !cfg!(debug_assertions) {
                let (updater, tauri) = (app.clone(), tauri.handle().clone());
                std::thread::spawn(move || updater.updates.run(&tauri));
            }
            std::thread::spawn(move || app.finisher.run(&app.library, &app.speech, &app.model));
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
