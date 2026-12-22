//! Measures the recognizer built into macOS, through the `macos-speech` helper next to this program.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use serde::Deserialize;

use crate::live::StreamReport;
use crate::track::SAMPLE_RATE;

/// The helper reports one lag for each of these.
const STEP: usize = SAMPLE_RATE as usize / 10;
/// Quieter than this (about -40 dBFS on average), a step is a pause between words or sentences.
const MIN_SPEECH_LEVEL: f32 = 0.01;

#[derive(Deserialize)]
struct Stream {
    updates: usize,
    lags: Vec<f64>,
    transcript: String,
}

/// Feeds each file, given with its samples, in a loop at speaking speed for `length`, all at once.
pub fn live(files: &[(&Path, &[f32])], length: Duration) -> Result<Vec<StreamReport>> {
    let paths = files.iter().map(|(path, _)| path);
    let json = helper(|c| c.arg("live").arg(length.as_secs().to_string()).args(paths))?;
    let streams: Vec<Stream> = serde_json::from_slice(&json)?;
    streams
        .into_iter()
        .zip(files)
        .map(|(s, (_, samples))| StreamReport::new(s.updates, spoken_lags(&s.lags, samples), s.transcript))
        .collect()
}

/// Nothing arrives during a pause, so its lag would only measure how long the pause is.
fn spoken_lags(lags: &[f64], samples: &[f32]) -> Vec<f64> {
    let spoken = samples
        .as_chunks::<STEP>()
        .0
        .iter()
        .map(|step| (step.iter().map(|s| s * s).sum::<f32>() / STEP as f32).sqrt() >= MIN_SPEECH_LEVEL);
    lags.iter().zip(spoken.cycle()).filter(|(_, spoken)| *spoken).map(|(lag, _)| *lag).collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_does_not_count_as_a_late_transcript() {
        let sample = [vec![0.1; STEP], vec![0.001; 2 * STEP], vec![0.1; STEP]].concat();
        let two_loops = [0.5, 4.0, 3.9, 0.6, 0.7, 5.0, 4.9, 0.8];
        assert_eq!(spoken_lags(&two_loops, &sample), [0.5, 0.6, 0.7, 0.8]);
    }
}
