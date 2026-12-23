//! Downloads the speech model in the background, going on where an earlier try stopped.

use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use meeting_recorder::transcript::FINAL_MODEL;
use reqwest::StatusCode;
use reqwest::header::RANGE;
use serde::Serialize;
use sha2::{Digest, Sha256};

const MODELS: &str = include_str!("../../../models.txt");
const RETRY_AFTER: Duration = Duration::from_secs(15);

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ModelState {
    /// `share` is 0 to 1.
    Downloading {
        share: f64,
    },
    /// The download stopped. The next try comes by itself.
    Waiting {
        share: f64,
    },
    Ready,
}

pub struct Model {
    path: PathBuf,
    state: Mutex<ModelState>,
}

impl Model {
    pub fn new(folder: &Path) -> Self {
        let path = folder.join(FINAL_MODEL);
        // macOS brings its own speech recognition.
        let ready = cfg!(target_os = "macos") || path.exists();
        let state = if ready { ModelState::Ready } else { ModelState::Downloading { share: 0.0 } };
        Self { path, state: Mutex::new(state) }
    }

    pub fn state(&self) -> ModelState {
        *self.state.lock().unwrap()
    }

    /// Returns once the model is ready.
    pub fn download(&self) -> Result<()> {
        let (sha256, url) = MODELS
            .lines()
            .filter_map(|line| line.split_once(' '))
            .find(|(_, url)| url.ends_with(FINAL_MODEL))
            .context("models.txt does not list the model")?;
        let mut share = 0.0;
        while self.state() != ModelState::Ready {
            let progress = |now| {
                share = now;
                *self.state.lock().unwrap() = ModelState::Downloading { share };
            };
            let next = match fetch(url, sha256, &self.path, progress) {
                Ok(()) => ModelState::Ready,
                Err(error) => {
                    eprintln!("cannot download the model: {error:#}");
                    ModelState::Waiting { share }
                }
            };
            *self.state.lock().unwrap() = next;
            if next != ModelState::Ready {
                std::thread::sleep(RETRY_AFTER);
            }
        }
        Ok(())
    }
}

/// Downloads to a file next to `path` and moves it there when it is complete and correct.
fn fetch(url: &str, sha256: &str, path: &Path, mut progress: impl FnMut(f64)) -> Result<()> {
    let partial = path.with_extension("part");
    std::fs::create_dir_all(path.parent().context("the model has no folder")?)?;
    let mut file = File::options().create(true).append(true).open(&partial)?;
    let mut done = file.metadata()?.len();

    // Gives up when nothing arrives for 30 seconds, the default.
    let client = reqwest::blocking::Client::new();
    let mut response = client.get(url).header(RANGE, format!("bytes={done}-")).send()?;
    match response.status() {
        StatusCode::PARTIAL_CONTENT => {}
        StatusCode::OK => {
            file.set_len(0)?;
            done = 0;
        }
        // Everything had arrived, but the last try ended before the check.
        StatusCode::RANGE_NOT_SATISFIABLE => {}
        status => bail!("the server answered {status}"),
    }
    if response.status().is_success() {
        let total = done + response.content_length().context("the server did not give the size")?;
        let mut buffer = vec![0; 1 << 20];
        progress(done as f64 / total as f64);
        while done < total {
            let read = response.read(&mut buffer)?;
            ensure!(read > 0, "the connection ended early");
            file.write_all(&buffer[..read])?;
            done += read as u64;
            progress(done as f64 / total as f64);
        }
    }
    file.sync_all()?;
    drop(file);

    let mut hash = Sha256::new();
    io::copy(&mut File::open(&partial)?, &mut HashWriter(&mut hash))?;
    let actual: String = hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    if actual != sha256 {
        std::fs::remove_file(&partial)?;
        bail!("the downloaded model is damaged");
    }
    Ok(std::fs::rename(&partial, path)?)
}

struct HashWriter<'a>(&'a mut Sha256);

impl Write for HashWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    use super::*;

    /// Serves `content` to one request after another, but hangs up after `limit` bytes of each.
    fn serve(content: &'static [u8], limit: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut start = 0;
                for line in BufReader::new(&stream).lines().map_while(Result::ok) {
                    if let Some(range) = line.to_lowercase().strip_prefix("range: bytes=") {
                        start = range.trim_end_matches('-').parse().unwrap();
                    }
                    if line.is_empty() {
                        break;
                    }
                }
                let rest = &content[start..];
                let head = if rest.is_empty() { "416 Range Not Satisfiable" } else { "206 Partial Content" };
                let head =
                    format!("HTTP/1.1 {head}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", rest.len());
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(&rest[..rest.len().min(limit)]).unwrap();
            }
        });
        url
    }

    fn temp(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("meeting-model-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        folder.join("model.gguf")
    }

    const CONTENT: &[u8] = b"hello world";
    const SHA256: &str = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";

    #[test]
    fn a_broken_download_goes_on_where_it_stopped() {
        let (url, path) = (serve(CONTENT, 5), temp("resume"));
        let mut shares = Vec::new();
        for _ in 0..2 {
            assert!(fetch(&url, SHA256, &path, |share| shares.push(share)).is_err());
            assert!(!path.exists());
        }
        fetch(&url, SHA256, &path, |share| shares.push(share)).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), CONTENT);
        assert!(shares.is_sorted() && shares.last() == Some(&1.0), "{shares:?}");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_complete_download_is_only_checked() {
        let (url, path) = (serve(CONTENT, 100), temp("complete"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path.with_extension("part"), CONTENT).unwrap();
        fetch(&url, SHA256, &path, |_| {}).unwrap();
        assert!(path.exists());
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_damaged_download_starts_over() {
        let (url, path) = (serve(CONTENT, 100), temp("damaged"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path.with_extension("part"), b"HELLO").unwrap();
        assert!(fetch(&url, SHA256, &path, |_| {}).is_err());
        fetch(&url, SHA256, &path, |_| {}).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), CONTENT);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
