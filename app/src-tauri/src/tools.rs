//! Starts the recorder, which runs as a program of its own: if the app crashes, the recording goes on.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use meeting_recorder::folder::Status;

use crate::library::{Library, MeetingId};

/// Where the speech runtime and its models are.
pub struct Speech {
    pub runtimes: PathBuf,
    pub models: PathBuf,
}

/// Starts a recording and returns once audio reaches the disk.
pub fn record(library: &Library) -> Result<MeetingId> {
    let id = library.create()?;
    // Not a pipe: the recorder may outlive the app, and writing to a closed pipe would end it.
    let log = library.path(id).join("recorder.log");
    let mut recorder = tool()?
        .arg("record")
        .arg("--out")
        .arg(library.path(id))
        .stderr(File::create(&log)?)
        .spawn()
        .context("cannot start the recorder")?;
    loop {
        if matches!(library.recording(id).status()?, Status::Recording { .. }) {
            return Ok(id);
        }
        if recorder.try_wait()?.is_some() {
            let error = std::fs::read(&log)?;
            library.delete(id)?;
            bail!("the recorder stopped: {}", String::from_utf8_lossy(&error).trim());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub fn transcribe(folder: &Path, speech: &Speech) -> Result<Child> {
    let mut command = tool()?;
    command.arg("transcribe").arg(folder).arg("--models").arg(&speech.models);
    if cfg!(target_os = "macos") {
        command.arg("--engine").arg("macos");
    } else {
        for device in if cfg!(windows) { &["vulkan", "cpu"][..] } else { &["cpu"] } {
            command.arg("--engine").arg(format!("{device}={}", speech.runtimes.join(device).display()));
        }
    }
    command.stderr(Stdio::piped()).spawn().context("cannot start the transcriber")
}

fn tool() -> Result<Command> {
    let name = if cfg!(windows) { "meeting-recorder.exe" } else { "meeting-recorder" };
    let mut command = Command::new(std::env::current_exe()?.with_file_name(name));
    command.stdin(Stdio::null()).stdout(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        /// Without it, a black console window opens.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}
