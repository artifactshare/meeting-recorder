//! Writes the transcript of a finished recording.

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::str::FromStr;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};

use crate::folder::{RecordingFolder, Source};
use crate::track::{SAMPLE_RATE, read_wav, write_wav};
use crate::{echo, macos_speech, speech};

pub const FINAL_MODEL: &str = "haas-ja-v1.5-q4_k.gguf";
/// The runtime keeps all audio of a run in memory, and Windows limits the length of a command line.
const UTTERANCES_PER_RUN: usize = 100;

#[derive(Serialize, Deserialize, Debug)]
pub struct Transcript {
    /// What produced the text, as given on the command line.
    pub engine: String,
    /// Both sides in the order they were spoken.
    pub segments: Vec<Segment>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Segment {
    pub source: Source,
    /// Seconds since the start of the recording.
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// `macos`, or the device and folder of a Haas runtime, such as `vulkan=C:\haas`.
#[derive(Clone, Debug, PartialEq)]
pub enum Engine {
    Macos,
    Haas { device: String, runtime: PathBuf },
}

impl FromStr for Engine {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text.split_once('=') {
            None if text == "macos" => Ok(Self::Macos),
            Some((device @ ("cpu" | "vulkan" | "metal"), runtime)) => {
                Ok(Self::Haas { device: device.into(), runtime: runtime.into() })
            }
            _ => Err("expected macos, cpu=DIR, vulkan=DIR or metal=DIR".into()),
        }
    }
}

/// The recognizers answer a noise or a cut-off breath with an empty text or a lone "。".
fn says_something(text: &str) -> bool {
    text.contains(char::is_alphanumeric)
}

impl Engine {
    fn name(&self) -> &str {
        match self {
            Self::Macos => "macos",
            Self::Haas { device, .. } => device,
        }
    }

    fn transcribe(&self, folder: &RecordingFolder, models: &Path) -> Result<Vec<Segment>> {
        // An earlier run may have died here.
        let work = Scratch::new(folder.scratch_path())?;
        folder.save_progress(0.0)?;
        let system = read_wav(&folder.audio(Source::System))?;
        let mut mic = read_wav(&folder.audio(Source::Mic))?;
        let progress = Progress { folder, echo_share: self.echo_share() };
        echo::remove(&mut mic, &system, |share| progress.echo_removed(share))?;
        match self {
            Self::Macos => with_macos(&progress, &work, mic, system),
            Self::Haas { device, runtime } => {
                with_haas(&progress, &work, runtime, device, models, mic, system)
            }
        }
    }

    /// How much of the work it is to remove the echo, measured on an M5 Pro. The CPU does that on
    /// every machine, and the faster the recognizer, the more it counts.
    fn echo_share(&self) -> f64 {
        match self {
            Self::Haas { device, .. } if device == "metal" => 0.5,
            Self::Haas { .. } => 0.05,
            Self::Macos => 0.3,
        }
    }
}

/// Transcribes the recording unless that is already done. Uses the first of `engines` that works.
pub fn transcribe(folder: &RecordingFolder, engines: &[Engine], models: &Path) -> Result<Transcript> {
    let _lock = folder.lock_transcript()?;
    if let Some(transcript) = folder.transcript()? {
        return Ok(transcript);
    }
    let mut failures = Vec::new();
    for engine in engines {
        match engine.transcribe(folder, models) {
            Ok(mut segments) => {
                segments.retain(|segment| says_something(&segment.text));
                segments.sort_by(|a, b| a.start.total_cmp(&b.start));
                let transcript = Transcript { engine: engine.name().into(), segments };
                folder.save_transcript(&transcript)?;
                return Ok(transcript);
            }
            Err(error) => failures.push(format!("{}: {error:#}", engine.name())),
        }
    }
    bail!("no engine could transcribe the recording\n{}", failures.join("\n"))
}

/// Cuts both sides into utterances and lets the runtime read them.
fn with_haas(
    progress: &Progress,
    Scratch(work): &Scratch,
    runtime: &Path,
    device: &str,
    models: &Path,
    mic: Vec<f32>,
    system: Vec<f32>,
) -> Result<Vec<Segment>> {
    let mut utterances: Vec<(Source, Range<usize>)> = Vec::new();
    for (source, samples) in [(Source::Mic, mic), (Source::System, system)] {
        for range in speech::utterances(&samples) {
            let utterance = &samples[range.clone()];
            write_wav(&work.join(piece(utterances.len())), utterance)?;
            let talk = speech::talk(utterance);
            utterances.push((source, range.start + talk.start..range.start + talk.end));
        }
    }
    let total: usize = utterances.iter().map(|(_, range)| range.len()).sum();
    let (mut segments, mut done) = (Vec::new(), 0);
    let mut say = |text: &str| -> Result<()> {
        let (source, range) = utterances.get(segments.len()).context("haas-gguf wrote too much")?;
        segments.push(Segment {
            source: *source,
            start: seconds(range.start),
            end: seconds(range.end),
            text: text.trim().into(),
        });
        done += range.len();
        progress.recognized(done as f64 / total as f64)
    };

    let log = work.join("log.txt");
    let pieces: Vec<String> = (0..utterances.len()).map(piece).collect();
    for pieces in pieces.chunks(UTTERANCES_PER_RUN) {
        let mut runtime = Running(
            Command::new(std::path::absolute(runtime)?.join("haas-gguf"))
                .current_dir(work)
                .arg("--model")
                .arg(std::path::absolute(models)?.join(FINAL_MODEL))
                // `intended` leaves out fillers and restarts.
                .args(["--backend", device, "--threads", "4", "--mode", "intended"])
                .args(pieces)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(File::create(&log)?)
                .spawn()
                .context("cannot start haas-gguf")?,
        );
        let mut read = 0;
        for line in BufReader::new(runtime.0.stdout.take().context("haas-gguf has no output")?).lines() {
            let line = line?;
            // With several files, each text follows the name of its file.
            say(line.split_once('\t').map_or(line.as_str(), |(_, text)| text))?;
            read += 1;
        }
        ensure!(runtime.0.wait()?.success(), "haas-gguf stopped: {}", last_line(&std::fs::read(&log)?));
        ensure!(read == pieces.len(), "haas-gguf read {read} of {} utterances", pieces.len());
    }
    Ok(segments)
}

/// Joins the progress of the two steps. Each hears its own finished share, 0 to 1.
struct Progress<'a> {
    folder: &'a RecordingFolder,
    echo_share: f64,
}

impl Progress<'_> {
    fn echo_removed(&self, share: f64) -> Result<()> {
        self.folder.save_progress(share * self.echo_share)
    }

    fn recognized(&self, share: f64) -> Result<()> {
        self.folder.save_progress(self.echo_share + share * (1.0 - self.echo_share))
    }
}

fn seconds(samples: usize) -> f64 {
    samples as f64 / SAMPLE_RATE as f64
}

fn piece(index: usize) -> String {
    format!("{index:06}.wav")
}

/// The recognizer of macOS finds the utterances by itself, so it gets the whole tracks.
fn with_macos(
    progress: &Progress,
    Scratch(work): &Scratch,
    mic: Vec<f32>,
    system: Vec<f32>,
) -> Result<Vec<Segment>> {
    let clean_mic = work.join("mic.wav");
    write_wav(&clean_mic, &mic)?;
    let mut segments = Vec::new();
    let total = seconds(mic.len() + system.len());
    let mut done = 0.0;
    for (source, audio, samples) in
        [(Source::Mic, clean_mic, mic), (Source::System, progress.folder.audio(Source::System), system)]
    {
        let phrases =
            macos_speech::transcribe(&audio, |position| progress.recognized((done + position) / total))?;
        done += seconds(samples.len());
        progress.recognized(done / total)?;
        for phrase in phrases {
            // It makes up a word now and then for complete silence.
            if speech::is_silent(within(&samples, phrase.start, phrase.end)) {
                continue;
            }
            segments.push(Segment {
                source,
                start: phrase.start,
                end: phrase.end,
                text: phrase.text.trim().into(),
            });
        }
    }
    Ok(segments)
}

/// The samples between two times in seconds, as far as there are any.
fn within(samples: &[f32], start: f64, end: f64) -> &[f32] {
    let at = |seconds: f64| ((seconds * SAMPLE_RATE as f64) as usize).min(samples.len());
    &samples[at(start)..at(end).max(at(start))]
}

/// Stops the program when this one gives up on it.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A folder that starts empty and goes away at the end.
struct Scratch(PathBuf);

impl Scratch {
    fn new(path: PathBuf) -> Result<Self> {
        if path.exists() {
            std::fs::remove_dir_all(&path)?;
        }
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn last_line(log: &[u8]) -> String {
    let log = String::from_utf8_lossy(log);
    log.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("no message").to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_phrase_with_sound_under_it_counts() {
        let second = SAMPLE_RATE as usize;
        let samples = [vec![0.0; second], vec![0.002; second]].concat();
        assert!(speech::is_silent(within(&samples, 0.0, 1.0)));
        assert!(!speech::is_silent(within(&samples, 0.5, 1.5)));
        assert!(speech::is_silent(within(&samples, 2.0, 9.0)));
    }

    #[test]
    fn a_text_of_punctuation_says_nothing() {
        assert!(["", "。", "、。", "…"].iter().all(|text| !says_something(text)));
        assert!(["はい。", "ー1", "OK"].iter().all(|text| says_something(text)));
    }

    #[test]
    fn an_engine_is_macos_or_a_device_with_its_runtime() {
        assert_eq!("macos".parse(), Ok(Engine::Macos));
        let haas = Engine::Haas { device: "vulkan".into(), runtime: r"C:\haas".into() };
        assert_eq!(r"vulkan=C:\haas".parse(), Ok(haas));
        assert!("vulkan".parse::<Engine>().is_err() && "tpu=x".parse::<Engine>().is_err());
    }
}
