//! A git host on a local port: repositories served over HTTP by `git http-backend`, reached under
//! an `https://` name that git rewrites to the port, so no network is used and the code under test
//! sees the address a person would type. Needs `git` (with `http-backend`) on the PATH.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use jian_skills::GitAccess;
use tempfile::TempDir;

/// The name every repository is reached under.
pub const HOST: &str = "https://git.example.test";

pub struct GitHost {
    root: TempDir,
    port: u16,
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.test")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.test")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

async fn backend(State(root): State<Arc<PathBuf>>, request: Request<Body>) -> Response {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path().to_owned();
    let bytes = axum::body::to_bytes(body, 64 << 20).await.unwrap();
    let header = |name: &str| {
        parts
            .headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    };
    let mut child = tokio::process::Command::new("git")
        .arg("http-backend")
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("GIT_PROJECT_ROOT", root.as_path())
        .env("GIT_HTTP_EXPORT_ALL", "1")
        .env("REQUEST_METHOD", parts.method.as_str())
        .env("PATH_INFO", &path)
        .env("QUERY_STRING", parts.uri.query().unwrap_or_default())
        .env("CONTENT_TYPE", header("content-type"))
        .env("CONTENT_LENGTH", bytes.len().to_string())
        .env("HTTP_CONTENT_ENCODING", header("content-encoding"))
        .env("HTTP_GIT_PROTOCOL", header("git-protocol"))
        .env("REMOTE_USER", "anonymous")
        .env("REMOTE_ADDR", "127.0.0.1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    {
        use tokio::io::AsyncWriteExt;
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(&bytes).await.unwrap();
    }
    let out = child.wait_with_output().await.unwrap().stdout;
    let Some(split) = out.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::empty())
            .unwrap();
    };
    let head = String::from_utf8_lossy(&out[..split]).into_owned();
    let mut response = Response::builder();
    let mut status = StatusCode::OK;
    for line in head.lines() {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("status") {
            status = StatusCode::from_u16(value.trim()[..3].parse().unwrap()).unwrap();
        } else {
            response = response.header(name.trim(), value.trim());
        }
    }
    response
        .status(status)
        .body(Body::from(out[split + 4..].to_vec()))
        .unwrap()
}

impl GitHost {
    pub async fn start() -> Self {
        let root = tempfile::tempdir().unwrap();
        let served = Arc::new(root.path().to_path_buf());
        let app = Router::new().fallback(backend).with_state(served);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { root, port }
    }

    /// What lets git reach this host by the `https://` name, and nothing else of the network.
    pub fn access(&self) -> GitAccess {
        GitAccess {
            allow_internal: true,
            work_dir: None,
            git_config: vec![
                format!("url.http://127.0.0.1:{}/.insteadOf={HOST}/", self.port),
                "protocol.http.allow=always".to_owned(),
            ],
        }
    }

    /// The address a person types for a repository.
    #[allow(clippy::unused_self)]
    pub fn url(&self, name: &str) -> String {
        format!("{HOST}/{name}")
    }

    fn repo(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }

    /// A commit on `main` of the repository `name` (made when new) that writes `files`.
    pub fn commit(&self, name: &str, files: &[(&str, &str)]) {
        let dir = self.repo(name);
        if !dir.exists() {
            std::fs::create_dir_all(&dir).unwrap();
            git(&dir, &["init", "--quiet", "--initial-branch=main"]);
            git(&dir, &["config", "uploadpack.allowFilter", "true"]);
            git(&dir, &["config", "uploadpack.allowAnySHA1InWant", "true"]);
        }
        for (path, text) in files {
            let file = dir.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        git(&dir, &["add", "--all"]);
        git(&dir, &["commit", "--quiet", "--message", "change"]);
    }

    /// A commit that writes `bytes` at `path` of the repository `name`.
    pub fn commit_bytes(&self, name: &str, path: &str, bytes: &[u8]) {
        self.commit(name, &[("README", "x")]);
        let file = self.repo(name).join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, bytes).unwrap();
        let dir = self.repo(name);
        git(&dir, &["add", "--all"]);
        git(&dir, &["commit", "--quiet", "--message", "bytes"]);
    }

    /// A commit that adds a symbolic link at `path` pointing at `target`.
    #[cfg(unix)]
    pub fn commit_symlink(&self, name: &str, path: &str, target: &str) {
        let dir = self.repo(name);
        let link = dir.join(path);
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(target, link).unwrap();
        git(&dir, &["add", "--all"]);
        git(&dir, &["commit", "--quiet", "--message", "link"]);
    }

    /// A tag on the repository's current commit.
    pub fn tag(&self, name: &str, tag: &str) {
        git(&self.repo(name), &["tag", tag]);
    }
}
