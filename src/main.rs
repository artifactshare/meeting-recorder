use std::path::PathBuf;
use std::time::Duration;

use clap::{Parser, Subcommand};

use meeting_recorder::folder::RecordingFolder;
use meeting_recorder::transcript::{self, Diarizer, Engine};
use meeting_recorder::{capture, check, job};

#[derive(Parser)]
#[command(version, about = "Records a meeting and checks whether this PC can transcribe it locally.")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Record the microphone and the system audio into two WAV files.
    Record {
        /// A new folder for this recording.
        #[arg(long)]
        out: PathBuf,
        /// Stop after this long. Without it, record until `stop`.
        #[arg(long)]
        seconds: Option<u64>,
    },
    /// Ask the recorder of this folder to stop.
    Stop { folder: PathBuf },
    /// Print the state of the recording in this folder.
    Status { folder: PathBuf },
    /// Complete a recording whose recorder died.
    Recover { folder: PathBuf },
    /// Write the transcript of a complete recording into its folder.
    Transcribe {
        folder: PathBuf,
        /// `macos`, or a device and the folder of its `haas-gguf`: `cpu=DIR`, `vulkan=DIR` or `metal=DIR`.
        /// Give several, and the first that works is used.
        #[arg(long = "engine", required = true)]
        engines: Vec<Engine>,
        #[arg(long)]
        models: PathBuf,
        /// Tell the voices of the system audio apart with this device and NeMo-Speech.cpp release, such
        /// as `cpu=DIR`. Give several, and the first that works is used.
        #[arg(long)]
        speakers: Vec<Diarizer>,
    },
    /// Record while transcribing the sample audio, then write a report.
    Check(check::Options),
}

fn main() -> anyhow::Result<()> {
    // By default, the threads of the speech runtime keep a processor busy while they wait for each
    // other. In real time that took a third of the CPU time, away from the meeting application.
    #[cfg(windows)]
    if std::env::var_os("OMP_WAIT_POLICY").is_none() {
        // No other thread runs yet. The runtime and the programs started later read this.
        unsafe { std::env::set_var("OMP_WAIT_POLICY", "PASSIVE") };
    }
    match Cli::parse().command {
        Command::Record { out, seconds } => {
            print(&capture::record(&RecordingFolder::new(out), seconds.map(Duration::from_secs))?)
        }
        Command::Stop { folder } => RecordingFolder::new(folder).request_stop(),
        Command::Status { folder } => print(&RecordingFolder::new(folder).status()?),
        Command::Recover { folder } => print(&RecordingFolder::new(folder).recover()?),
        Command::Transcribe { folder, engines, models, speakers } => {
            job::stop_children_with_this_process()?;
            job::fail_without_a_dialog();
            print(&transcript::transcribe(&RecordingFolder::new(folder), &engines, &models, &speakers)?)
        }
        Command::Check(options) => check::run(&options),
    }
}

fn print(value: &impl serde::Serialize) -> anyhow::Result<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}
