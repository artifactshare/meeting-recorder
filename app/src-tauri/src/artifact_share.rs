//! Keeps transcripts and minutes on Artifact Share, in files that only the user can open.
//!
//! The app signs in as a "publisher". Such a client can only create private files and work on the
//! ones it made, so whoever steals its credential reads nothing but texts that lie
//! unprotected next to it anyway.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use meeting_recorder::folder::write_whole;
use reqwest::StatusCode;
use reqwest::blocking::multipart::{Form, Part};
use reqwest::blocking::{Client, RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::model::hex;

pub const SERVER: &str = "https://artifactshare.com";
const CLIENT_ID: &str = "artifactshare-cli";

pub struct ArtifactShare {
    server: String,
    credential: PathBuf,
    /// Exists while the workspace of the user has pages for meetings.
    pages: PathBuf,
    /// Each use of the credential replaces it, so only one may happen at a time.
    client: Mutex<Client>,
}

/// A sign-in that waits for the user in the browser.
#[derive(Deserialize)]
pub struct SignIn {
    device_code: String,
    /// The browser shows the same code.
    pub user_code: String,
    pub verification_uri_complete: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    refresh_token: String,
    /// Repeating a request with the same id gets the same answer, in case the first one was lost.
    rotation_request_id: String,
}

impl Credential {
    fn new(refresh_token: String) -> Self {
        Self { refresh_token, rotation_request_id: uuid::Uuid::new_v4().to_string() }
    }
}

/// A file on Artifact Share, as the meeting's folder remembers it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Shared {
    id: String,
    version: String,
    pub url: String,
    /// Of the text, which spares sending the same one again.
    sha256: String,
    /// The same for what lies beside the text.
    #[serde(default)]
    meeting_sha256: String,
    /// `Library::stamp` when all of it was sent.
    #[serde(default)]
    pub stamp: String,
    /// The user deleted the file there or gave it away.
    #[serde(default)]
    pub gone: bool,
}

/// A meeting for its page.
pub struct PageContent<'a> {
    pub markdown: &'a str,
    /// What only the user sees beside the text, as `PUT /api/meetings/{id}` takes it.
    pub meeting: &'a Value,
    pub stamp: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Uploaded {
    id: String,
    version_id: String,
    share_url: String,
}

impl ArtifactShare {
    pub fn new(server: &str, credential: PathBuf) -> Self {
        let pages = credential.with_extension("pages");
        Self { server: server.into(), credential, pages, client: Mutex::default() }
    }

    pub fn has_pages(&self) -> bool {
        self.pages.exists()
    }

    /// Asks whether the workspace of the user has pages for meetings.
    pub fn look_for_pages(&self) -> Result<()> {
        #[derive(Deserialize)]
        struct Pages {
            enabled: bool,
        }
        let client = self.client.lock().unwrap();
        let token = self.access_token(&client)?;
        let response = client.get(self.url("/api/meetings")).bearer_auth(token).send()?;
        // A server from before the pages knows no such address.
        let gone = matches!(response.status(), StatusCode::NOT_FOUND | StatusCode::FORBIDDEN);
        if !gone && read_answer::<Pages>(response)?.enabled {
            std::fs::write(&self.pages, "")?;
        } else if self.has_pages() {
            std::fs::remove_file(&self.pages)?;
        }
        Ok(())
    }

    /// Brings the page of a meeting up to date. One that the user deleted stays away, unless the user
    /// asks for it with `again`.
    pub fn save_page(&self, record: &Path, page: &PageContent, again: bool) -> Result<()> {
        let known = read::<Shared>(record)?;
        if let Some(known) = known.filter(|known| known.gone) {
            if !again {
                return Ok(());
            }
            std::fs::remove_file(record).with_context(|| format!("cannot forget {}", known.url))?;
        }
        let client = self.client.lock().unwrap();
        let token = self.access_token(&client)?;
        let mut shared = match self.save_text(&client, &token, record, "minutes.md", page.markdown, again)? {
            Some(shared) => shared,
            None => return forget(record),
        };
        let json = serde_json::to_vec(page.meeting)?;
        let sha256 = hex(&Sha256::digest(&json));
        if shared.meeting_sha256 != sha256 {
            let request = client.put(self.url(&format!("/api/meetings/{}", shared.id)));
            let request = request.bearer_auth(&token).header("Content-Type", "application/json");
            let response = request.body(json).send()?;
            if response.status() == StatusCode::NOT_FOUND {
                return forget(record);
            }
            read_answer::<Value>(response)?;
            shared.meeting_sha256 = sha256;
        }
        shared.stamp = page.stamp.into();
        write_whole(record, &serde_json::to_vec_pretty(&shared)?)
    }

    pub fn is_signed_in(&self) -> bool {
        self.credential.exists()
    }

    pub fn start_sign_in(&self, computer: &str) -> Result<SignIn> {
        let request = self.client.lock().unwrap().post(self.url("/api/auth/device/code"));
        let name = client_name(computer);
        answer(request.json(&json!({ "client_id": CLIENT_ID, "preset": "publisher", "device_name": name })))
    }

    /// Returns once the user has agreed in the browser. `cancelled` is asked again and again.
    pub fn finish_sign_in(
        &self,
        sign_in: &SignIn,
        computer: &str,
        cancelled: impl Fn() -> bool,
    ) -> Result<()> {
        #[derive(Deserialize)]
        struct Token {
            access_token: String,
        }
        #[derive(Deserialize)]
        struct Refresh {
            refresh_token: String,
        }
        let until = Instant::now() + Duration::from_secs(sign_in.expires_in);
        let mut interval = Duration::from_secs(sign_in.interval.max(1));
        let token: Token = loop {
            let next = Instant::now() + interval;
            while Instant::now() < next {
                if cancelled() {
                    bail!("the sign-in was cancelled");
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            if Instant::now() > until {
                bail!("the sign-in took too long");
            }
            let request = self.client.lock().unwrap().post(self.url("/api/auth/device/token"));
            let request = request.json(&json!({
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                "device_code": sign_in.device_code,
                "client_id": CLIENT_ID,
            }));
            // The network may be away for a moment.
            let Ok(response) = request.send() else { continue };
            let status = response.status();
            if status.is_success() {
                break response.json()?;
            }
            let body: Value = response.json().unwrap_or_default();
            match body["error"].as_str() {
                Some("authorization_pending") => {}
                Some("slow_down") => interval += Duration::from_secs(5),
                Some("access_denied") => bail!("the sign-in was refused"),
                _ if status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() => {}
                error => bail!("the server answered {status} {}", error.unwrap_or_default()),
            }
        };
        let request = self.client.lock().unwrap().post(self.url("/api/cli/auth/refresh-credentials"));
        let request = request.bearer_auth(token.access_token);
        let refresh: Refresh = answer(request.json(&json!({ "device_name": client_name(computer) })))?;
        self.save(&Credential::new(refresh.refresh_token))
    }

    /// Puts `markdown` into the file that `record` remembers, or into a new one.
    pub fn save_file(&self, record: &Path, name: &str, markdown: &str) -> Result<Shared> {
        if let Some(known) = read::<Shared>(record)?
            && known.sha256 == hex(&Sha256::digest(markdown))
        {
            return Ok(known);
        }
        let client = self.client.lock().unwrap();
        let token = self.access_token(&client)?;
        let shared = self.save_text(&client, &token, record, name, markdown, true)?;
        shared.context("the file is gone")
    }

    /// Answers `None` when the file is gone and `again` does not ask for a new one.
    fn save_text(
        &self,
        client: &Client,
        token: &str,
        record: &Path,
        name: &str,
        markdown: &str,
        again: bool,
    ) -> Result<Option<Shared>> {
        let sha256 = hex(&Sha256::digest(markdown));
        let known = read::<Shared>(record)?;
        if let Some(known) = &known
            && known.sha256 == sha256
        {
            return Ok(Some(known.clone()));
        }
        let updated = match &known {
            Some(known) => self.update(client, token, known, name, markdown)?,
            None => None,
        };
        let is_update = updated.is_some();
        let uploaded = match updated {
            Some(uploaded) => uploaded,
            None if known.is_some() && !again => return Ok(None),
            None => {
                let form = file(name, markdown)?.text("visibility", "private");
                let request = client.post(self.url("/api/shareables/uploads"));
                answer(request.bearer_auth(token).multipart(form))?
            }
        };
        let beside = known.filter(|_| is_update).map(|known| known.meeting_sha256);
        let shared = Shared {
            id: uploaded.id,
            version: uploaded.version_id,
            url: uploaded.share_url,
            sha256,
            meeting_sha256: beside.unwrap_or_default(),
            stamp: String::new(),
            gone: false,
        };
        write_whole(record, &serde_json::to_vec_pretty(&shared)?)?;
        Ok(Some(shared))
    }

    /// Answers `None` when the file is gone.
    fn update(
        &self,
        client: &Client,
        token: &str,
        known: &Shared,
        name: &str,
        markdown: &str,
    ) -> Result<Option<Uploaded>> {
        let mut version = known.version.clone();
        loop {
            let request = client
                .post(self.url(&format!("/api/shareables/{}/versions", known.id)))
                .query(&[("expected_version", &version)])
                .bearer_auth(token);
            let response = request.multipart(file(name, markdown)?).send()?;
            match response.status() {
                StatusCode::NOT_FOUND => return Ok(None),
                StatusCode::CONFLICT => {
                    // Someone wrote to the file. What they wrote stays in its history.
                    let body: Value = response.json()?;
                    let current = body.pointer("/error/details/current_version_id").and_then(Value::as_str);
                    let current = current.with_context(|| format!("the file cannot be updated: {body}"))?;
                    if current == version {
                        bail!("the file cannot be updated: {body}");
                    }
                    version = current.into();
                }
                _ => return read_answer(response).map(Some),
            }
        }
    }

    fn access_token(&self, client: &Client) -> Result<String> {
        #[derive(Deserialize)]
        struct Refreshed {
            access_token: String,
            refresh_token: String,
        }
        let credential = read::<Credential>(&self.credential)?.context("not signed in")?;
        let response = client.post(self.url("/api/cli/auth/refresh")).json(&credential).send()?;
        if response.status() == StatusCode::UNAUTHORIZED {
            // It expired, or the user revoked it.
            std::fs::remove_file(&self.credential)?;
        }
        let refreshed: Refreshed = read_answer(response)?;
        self.save(&Credential::new(refreshed.refresh_token))?;
        Ok(refreshed.access_token)
    }

    fn save(&self, credential: &Credential) -> Result<()> {
        write_whole(&self.credential, &serde_json::to_vec(credential)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.credential, std::fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.server)
    }
}

/// How the browser and the settings of Artifact Share name this app. Only some characters are allowed.
fn client_name(computer: &str) -> String {
    let computer: String =
        computer.chars().filter(|c| c.is_alphanumeric() || " ._-".contains(*c)).take(80).collect();
    format!("議事録アプリ {}", computer.trim()).trim_end().into()
}

fn file(name: &str, markdown: &str) -> Result<Form> {
    let part = Part::text(markdown.to_owned()).file_name(name.to_owned()).mime_str("text/markdown")?;
    Ok(Form::new().part("file", part))
}

fn answer<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    read_answer(request.send()?)
}

fn read_answer<T: DeserializeOwned>(response: Response) -> Result<T> {
    let status = response.status();
    if !status.is_success() {
        bail!("the server answered {status}: {}", response.text().unwrap_or_default());
    }
    Ok(response.json()?)
}

fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match std::fs::read(path) {
        Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// The file that `record` remembers, if there is one.
pub fn shared(record: &Path) -> Result<Option<Shared>> {
    read(record)
}

fn forget(record: &Path) -> Result<()> {
    let Some(shared) = read::<Shared>(record)? else { return Ok(()) };
    write_whole(record, &serde_json::to_vec_pretty(&Shared { gone: true, ..shared })?)
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;

    use super::*;

    /// Gives `answers` to one request after another, and notes the requests.
    fn serve(answers: Vec<(&'static str, Value)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut head, mut length) = (String::new(), 0);
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                    head += &line;
                }
                let mut content = vec![0; length];
                reader.read_exact(&mut content).unwrap();
                let first = head.lines().next().unwrap();
                seen.lock().unwrap().push(format!("{first}\n{}", String::from_utf8_lossy(&content)));
                let body = body.to_string();
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        (url, requests)
    }

    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str) -> Self {
            let folder = std::env::temp_dir().join(format!("meeting-share-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&folder);
            std::fs::create_dir_all(&folder).unwrap();
            Self(folder)
        }

        fn record(&self) -> PathBuf {
            self.0.join("shared.json")
        }

        fn signed_in(&self, server: &str) -> ArtifactShare {
            let share = ArtifactShare::new(server, self.0.join("credential.json"));
            share.save(&Credential::new("first".into())).unwrap();
            share
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn refreshed(next: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "access_token": "access", "refresh_token": next }))
    }

    fn uploaded(id: &str, version: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "id": id, "versionId": version, "shareUrl": format!("https://as.test/a/{id}") }))
    }

    #[test]
    fn a_transcript_gets_one_file_and_then_new_versions_of_it() {
        let temp = Temp::new("versions");
        let (server, requests) =
            serve(vec![refreshed("second"), uploaded("a1", "v1"), refreshed("third"), uploaded("a1", "v2")]);
        let share = temp.signed_in(&server);
        for text in ["# 定例", "# 定例", "# 定例 2"] {
            let shared = share.save_file(&temp.record(), "transcript.md", text).unwrap();
            assert_eq!(shared.url, "https://as.test/a/a1");
        }
        let requests = requests.lock().unwrap();
        assert!(requests[0].contains("\"first\"") && requests[2].contains("\"second\""), "{requests:?}");
        assert!(requests[1].starts_with("POST /api/shareables/uploads "));
        assert!(requests[1].contains("# 定例") && requests[1].contains("private"));
        assert!(requests[3].starts_with("POST /api/shareables/a1/versions?expected_version=v1 "));
        assert_eq!(requests.len(), 4);
    }

    #[test]
    fn a_file_that_was_changed_gets_a_version_and_a_deleted_one_is_replaced() {
        let temp = Temp::new("changed");
        let conflict = json!({ "error": { "details": { "current_version_id": "v7" } } });
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            refreshed("c"),
            ("409 Conflict", conflict),
            uploaded("a1", "v8"),
            refreshed("d"),
            ("404 Not Found", json!({})),
            uploaded("a2", "v1"),
        ]);
        let share = temp.signed_in(&server);
        let save = |text| share.save_file(&temp.record(), "transcript.md", text).unwrap();
        save("1");
        assert_eq!(save("2").version, "v8");
        assert_eq!(save("3").id, "a2");
        assert!(requests.lock().unwrap()[4].contains("expected_version=v7"));
    }

    #[test]
    fn a_page_gets_the_meeting_beside_the_minutes_and_sends_only_what_changed() {
        let temp = Temp::new("page");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({ "id": "a1" })),
            refreshed("c"),
            uploaded("a1", "v2"),
            refreshed("d"),
            ("200 OK", json!({ "id": "a1" })),
        ]);
        let share = temp.signed_in(&server);
        let save = |markdown, notes: &str, stamp| {
            let meeting = json!({ "notes": notes });
            share
                .save_page(&temp.record(), &PageContent { markdown, meeting: &meeting, stamp }, false)
                .unwrap();
            let shared = shared(&temp.record()).unwrap().unwrap();
            assert_eq!((shared.stamp.as_str(), shared.gone), (stamp, false));
        };
        save("# 1", "a", "s1");
        save("# 2", "a", "s2");
        save("# 2", "b", "s3");
        let requests = requests.lock().unwrap();
        assert!(requests[2].starts_with("PUT /api/meetings/a1 ") && requests[2].contains(r#"{"notes":"a"}"#));
        assert!(requests[4].starts_with("POST /api/shareables/a1/versions"));
        assert!(requests[6].contains(r#"{"notes":"b"}"#));
        assert_eq!(requests.len(), 7);
    }

    #[test]
    fn a_page_that_the_user_deleted_stays_away_until_asked_for() {
        let temp = Temp::new("page-gone");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("c"),
            ("404 Not Found", json!({})),
            refreshed("d"),
            uploaded("a2", "v1"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        let meeting = json!({});
        let save = |markdown, again| {
            share
                .save_page(&temp.record(), &PageContent { markdown, meeting: &meeting, stamp: "s" }, again)
                .unwrap();
            shared(&temp.record()).unwrap().unwrap()
        };
        save("1", false);
        assert!(save("2", false).gone);
        assert!(save("3", false).gone);
        assert_eq!(requests.lock().unwrap().len(), 5);
        let back = save("3", true);
        assert_eq!((back.id.as_str(), back.gone), ("a2", false));
    }

    #[test]
    fn the_app_remembers_whether_there_are_pages() {
        let temp = Temp::new("pages");
        let (server, _) = serve(vec![
            refreshed("b"),
            ("200 OK", json!({ "enabled": true })),
            refreshed("c"),
            ("500 Internal Server Error", json!({})),
            refreshed("d"),
            ("403 Forbidden", json!({})),
        ]);
        let share = temp.signed_in(&server);
        assert!(!share.has_pages());
        share.look_for_pages().unwrap();
        assert!(share.has_pages());
        assert!(share.look_for_pages().is_err());
        assert!(share.has_pages());
        share.look_for_pages().unwrap();
        assert!(!share.has_pages());
    }

    #[test]
    fn a_revoked_sign_in_is_forgotten() {
        let temp = Temp::new("revoked");
        let (server, _) = serve(vec![("401 Unauthorized", json!({}))]);
        let share = temp.signed_in(&server);
        assert!(share.is_signed_in());
        assert!(share.save_file(&temp.record(), "transcript.md", "1").is_err());
        assert!(!share.is_signed_in());
    }

    #[test]
    fn a_sign_in_waits_for_the_browser() {
        let temp = Temp::new("sign-in");
        let code = json!({
            "device_code": "d", "user_code": "ABCD", "verification_uri_complete": "https://as.test/device",
            "expires_in": 60, "interval": 1,
        });
        let (server, requests) = serve(vec![
            ("200 OK", code),
            ("400 Bad Request", json!({ "error": "authorization_pending" })),
            ("200 OK", json!({ "access_token": "access" })),
            ("200 OK", json!({ "refresh_token": "first" })),
        ]);
        let share = ArtifactShare::new(&server, temp.0.join("credential.json"));
        let sign_in = share.start_sign_in("Dana’s PC/1").unwrap();
        assert!(share.finish_sign_in(&sign_in, "PC", || true).is_err());
        assert!(!share.is_signed_in());
        share.finish_sign_in(&sign_in, "PC", || false).unwrap();
        assert!(share.is_signed_in());
        assert!(requests.lock().unwrap()[0].contains("議事録アプリ Danas PC1"));
    }
}
