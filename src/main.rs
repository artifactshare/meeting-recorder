mod capture;
mod check;
mod live;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod macos_speech;
mod power;
mod speech;
mod track;

use std::path::PathBuf;

use clap::{Parser, Subcommand};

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
        /// Directory for mic.wav, system.wav and record.json.
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value_t = 60)]
        seconds: u64,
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
        Command::Record { out, seconds } => capture::record(&out, seconds),
        Command::Check(options) => check::run(&options),
    }
}
