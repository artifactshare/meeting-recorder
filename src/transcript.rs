//! Writes the transcript of a finished recording.

use std::fs::File;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::str::FromStr;
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};

use crate::folder::{RecordingFolder, Source};
use crate::track::{SAMPLE_RATE, read_wav, write_wav};
use crate::{echo, macos_speech, speech};

pub const FINAL_MODEL: &str = "parakeet-tdt_ctc-0.6b-ja-dialogue-q8_0.gguf";
/// How often the progress is written.
const PROGRESS: Duration = Duration::from_millis(500);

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

/// `macos`, or the device and folder of a NeMo-Speech.cpp runtime, such as `vulkan=C:\nemo`.
#[derive(Clone, Debug, PartialEq)]
pub enum Engine {
    Macos,
    Nemo { device: String, runtime: PathBuf },
}

impl FromStr for Engine {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text.split_once('=') {
            None if text == "macos" => Ok(Self::Macos),
            Some((device @ ("cpu" | "vulkan" | "metal"), runtime)) => {
                Ok(Self::Nemo { device: device.into(), runtime: runtime.into() })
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
            Self::Nemo { device, .. } => device,
        }
    }

    fn transcribe(&self, folder: &RecordingFolder, models: &Path) -> Result<Vec<Segment>> {
        // An earlier run may have died here.
        let work = Scratch::new(folder.scratch_path())?;
        std::fs::write(folder.progress_path(), "0")?;
        let system = read_wav(&folder.audio(Source::System))?;
        let mut mic = read_wav(&folder.audio(Source::Mic))?;
        echo::remove(&mut mic, &system);
        match self {
            Self::Macos => with_macos(folder, &work, mic, system),
            Self::Nemo { device, runtime } => with_nemo(folder, &work, runtime, device, models, mic, system),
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

/// Sends every utterance of both sides through one run of the runtime, which loads the model once.
fn with_nemo(
    folder: &RecordingFolder,
    Scratch(work): &Scratch,
    runtime: &Path,
    device: &str,
    models: &Path,
    mic: Vec<f32>,
    system: Vec<f32>,
) -> Result<Vec<Segment>> {
    let (pieces, texts, log) = (work.join("pieces"), work.join("texts"), work.join("log.txt"));
    std::fs::create_dir(&pieces)?;
    let mut utterances: Vec<(Source, Range<usize>)> = Vec::new();
    for (source, samples) in [(Source::Mic, mic), (Source::System, system)] {
        for range in speech::utterances(&samples) {
            let utterance = &samples[range.clone()];
            write_wav(&pieces.join(format!("{:06}.wav", utterances.len())), utterance)?;
            let talk = speech::talk(utterance);
            utterances.push((source, range.start + talk.start..range.start + talk.end));
        }
    }
    if utterances.is_empty() {
        return Ok(Vec::new());
    }
    let mut runtime = Running(
        Command::new(runtime.join("bin").join("nemo-speech"))
            .arg("transcribe")
            .arg(&pieces)
            .arg("--output-dir")
            .arg(&texts)
            .arg("--model")
            .arg(models.join(FINAL_MODEL))
            .args(["--device", device, "--concurrency", "1", "--no-batching"])
            // The runtime of a killed transcriber may still be writing here.
            .arg("--force")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(File::create(&log)?)
            .spawn()
            .context("cannot start nemo-speech")?,
    );
    let length = |utterances: &[(Source, Range<usize>)]| -> usize {
        utterances.iter().map(|(_, range)| range.len()).sum()
    };
    let status = loop {
        if let Some(status) = runtime.0.try_wait()? {
            break status;
        }
        // The runtime takes the files in order and writes each text when it is done.
        let done = std::fs::read_dir(&texts).map_or(0, Iterator::count).min(utterances.len());
        let share = length(&utterances[..done]) as f64 / length(&utterances) as f64;
        std::fs::write(folder.progress_path(), format!("{share:.3}"))?;
        std::thread::sleep(PROGRESS);
    };
    ensure!(status.success(), "nemo-speech stopped: {}", last_line(&std::fs::read(&log)?));
    let seconds = |sample: usize| sample as f64 / SAMPLE_RATE as f64;
    utterances
        .into_iter()
        .enumerate()
        .map(|(i, (source, range))| {
            let text = std::fs::read_to_string(texts.join(format!("{i:06}.txt")))
                .context("nemo-speech left out an utterance")?;
            Ok(Segment {
                source,
                start: seconds(range.start),
                end: seconds(range.end),
                text: text.trim().into(),
            })
        })
        .collect()
}

/// The recognizer of macOS finds the utterances by itself, so it gets the whole tracks.
fn with_macos(
    folder: &RecordingFolder,
    Scratch(work): &Scratch,
    mic: Vec<f32>,
    system: Vec<f32>,
) -> Result<Vec<Segment>> {
    let clean_mic = work.join("mic.wav");
    write_wav(&clean_mic, &mic)?;
    let mut segments = Vec::new();
    for (source, audio, samples, progress) in
        [(Source::Mic, clean_mic, mic, "0"), (Source::System, folder.audio(Source::System), system, "0.5")]
    {
        std::fs::write(folder.progress_path(), progress)?;
        for phrase in macos_speech::transcribe(&audio)? {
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
        let nemo = Engine::Nemo { device: "vulkan".into(), runtime: r"C:\nemo".into() };
        assert_eq!(r"vulkan=C:\nemo".parse(), Ok(nemo));
        assert!("vulkan".parse::<Engine>().is_err() && "tpu=x".parse::<Engine>().is_err());
    }
}
