//! Measures the recognizer built into macOS, through the `macos-speech` helper next to this program.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use serde::Deserialize;

use crate::live::StreamReport;

#[derive(Deserialize)]
struct Stream {
    updates: usize,
    lags: Vec<f64>,
    transcript: String,
}

/// Feeds each file in a loop at speaking speed for `length`, all streams at once.
pub fn live(files: &[&Path], length: Duration) -> Result<Vec<StreamReport>> {
    let json = helper(|c| c.arg("live").arg(length.as_secs().to_string()).args(files))?;
    let streams: Vec<Stream> = serde_json::from_slice(&json)?;
    streams.into_iter().map(|s| StreamReport::new(s.updates, s.lags, s.transcript)).collect()
}

/// Writes the text of `audio` to `text` and returns the seconds it took.
pub fn transcribe(audio: &Path, text: &Path) -> Result<f64> {
    let started = Instant::now();
    helper(|c| c.arg("file").arg(audio).arg(text))?;
    Ok(started.elapsed().as_secs_f64())
}

fn helper(arguments: impl FnOnce(&mut Command) -> &mut Command) -> Result<Vec<u8>> {
    let path = std::env::current_exe()?.with_file_name("macos-speech");
    let output = arguments(&mut Command::new(path)).output().context("cannot start macos-speech")?;
    ensure!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr).trim());
    Ok(output.stdout)
}
