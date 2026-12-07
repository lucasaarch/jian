//! Self-update against a fake GitHub on loopback: a binary is replaced only by bytes that match
//! the release's SHA-256, and nothing half-downloaded is ever left in its place.
#![cfg(unix)]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;

use jian_remote::error::UpdateError;
use jian_remote::update::{UpdateConfig, asset_name, auto_update, update};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// Answers GET paths from a table, one request per connection, as plain HTTP/1.1.
async fn serve(routes: HashMap<String, Vec<u8>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let routes = Arc::new(routes);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let routes = routes.clone();
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut buffer = [0u8; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let Ok(read) = stream.read(&mut buffer).await else {
                        return;
                    };
                    if read == 0 {
                        return;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                let line = String::from_utf8_lossy(&request);
                let path = line.split(' ').nth(1).unwrap_or("/").to_owned();
                let (status, body) = match routes.get(&path) {
                    Some(body) => ("200 OK", body.clone()),
                    None => ("404 Not Found", Vec::new()),
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(&body).await;
            });
        }
    });
    base
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    Sha256::digest(bytes)
        .iter()
        .fold(String::new(), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

/// A fake release `v2.0.0` whose checksum file claims `claimed`.
async fn release(new: &[u8], claimed: &str) -> String {
    let name = asset_name();
    let mut routes = HashMap::new();
    routes.insert(format!("/download/{name}"), new.to_vec());
    routes.insert(
        format!("/download/{name}.sha256"),
        format!("{claimed}  {name}\n").into_bytes(),
    );
    // The release names its assets' URLs, known only once their server is bound: two servers.
    let assets = serve(routes).await;
    let body = serde_json::json!({
        "tag_name": "v2.0.0",
        "assets": [
            { "name": name, "browser_download_url": format!("{assets}/download/{name}") },
            { "name": format!("{name}.sha256"), "browser_download_url": format!("{assets}/download/{name}.sha256") },
        ]
    });
    let mut api = HashMap::new();
    api.insert(
        "/repos/example/jian/releases/tags/v2.0.0".to_owned(),
        body.to_string().into_bytes(),
    );
    api.insert(
        "/repos/example/jian/releases/latest".to_owned(),
        body.to_string().into_bytes(),
    );
    serve(api).await
}

fn installed(name: &str) -> (PathBuf, PathBuf) {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("update-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let binary = dir.join("jian-remote");
    std::fs::write(&binary, b"old build").unwrap();
    (dir, binary)
}

fn config(api: String, binary: PathBuf, current: &str) -> UpdateConfig {
    UpdateConfig {
        api_base: api,
        repository: "example/jian".into(),
        binary,
        current: current.into(),
        after_install: None,
    }
}

#[tokio::test]
async fn automatic_updates_install_new_stable_builds_without_downgrading_candidates() {
    let (dir, binary) = installed("automatic");
    let new = b"new stable build";
    let api = release(new, &hex(new)).await;
    let newer_candidate = config(api.clone(), binary.clone(), "2.1.0-rc.1");
    let skipped = auto_update(&newer_candidate).await.unwrap();
    assert_eq!(skipped.from, skipped.to);
    assert_eq!(std::fs::read(&binary).unwrap(), b"old build");

    let older_candidate = config(api, binary.clone(), "2.0.0-rc.1");
    let installed = auto_update(&older_candidate).await.unwrap();
    assert_eq!(installed.to, "2.0.0");
    assert_eq!(std::fs::read(binary).unwrap(), new);
    std::fs::remove_dir_all(dir).unwrap();
}

/// The version the hook last saw, so a test can tell it ran and with what.
static HOOK_SAW: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[allow(clippy::unnecessary_wraps, reason = "the signature the updater calls")]
fn record(version: &str) -> Result<(), UpdateError> {
    *HOOK_SAW.lock().unwrap() = Some(version.to_owned());
    Ok(())
}

fn refuse(_: &str) -> Result<(), UpdateError> {
    Err("codesign failed".into())
}

#[tokio::test]
async fn the_host_finishes_every_install_and_its_failure_is_reported() {
    let (dir, binary) = installed("hook");
    let new = b"#!/bin/sh\necho hooked build\n";
    let api = release(new, &hex(new)).await;
    let mut hooked = config(api.clone(), binary.clone(), "1.0.0");
    hooked.after_install = Some(record);
    update("2.0.0", &hooked).await.unwrap();
    assert_eq!(HOOK_SAW.lock().unwrap().as_deref(), Some("2.0.0"));

    // A host that cannot finish (a Mac whose bundle cannot be signed) fails the update, so the
    // worker does not restart onto a bundle macOS would refuse.
    std::fs::write(&binary, b"old build").unwrap();
    hooked.after_install = Some(refuse);
    let error = update("2.0.0", &hooked).await.unwrap_err();
    assert!(error.0.contains("codesign failed"), "{error}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_binary_that_does_not_match_its_checksum_is_never_installed() {
    let (dir, binary) = installed("bad");
    let api = release(b"tampered build", &hex(b"the real build")).await;
    let error = update("2.0.0", &config(api, binary.clone(), "1.0.0"))
        .await
        .unwrap_err();
    assert!(error.0.contains("does not match its checksum"), "{error}");
    assert_eq!(std::fs::read(&binary).unwrap(), b"old build");
    // The staged download is gone too.
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_matching_release_replaces_the_binary() {
    let (dir, binary) = installed("good");
    let new = b"#!/bin/sh\necho new build\n";
    let api = release(new, &hex(new)).await;
    let outcome = update("latest", &config(api.clone(), binary.clone(), "1.0.0"))
        .await
        .unwrap();
    assert_eq!(
        (outcome.from.as_str(), outcome.to.as_str()),
        ("1.0.0", "2.0.0")
    );
    assert_eq!(std::fs::read(&binary).unwrap(), new);
    assert_eq!(
        std::fs::metadata(&binary).unwrap().permissions().mode() & 0o111,
        0o111
    );

    // Already on that release: nothing is downloaded or touched.
    std::fs::write(&binary, b"current build").unwrap();
    let same = update("2.0.0", &config(api, binary.clone(), "2.0.0"))
        .await
        .unwrap();
    assert_eq!(same.from, same.to);
    assert_eq!(std::fs::read(&binary).unwrap(), b"current build");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A fake repository: `latest` is GitHub's (never a candidate or a draft), and the list holds
/// every release, drafts included. Each release's binary says its own tag.
async fn repository(listed: &[(&str, bool, bool)], latest: &str) -> String {
    let name = asset_name();
    let mut files = HashMap::new();
    for (tag, _, _) in listed {
        let binary = format!("#!/bin/sh\necho {tag}\n").into_bytes();
        files.insert(
            format!("/{tag}/{name}.sha256"),
            format!("{}  {name}\n", hex(&binary)).into_bytes(),
        );
        files.insert(format!("/{tag}/{name}"), binary);
    }
    let assets = serve(files).await;
    let body = |tag: &str, draft: bool, prerelease: bool| {
        serde_json::json!({
            "tag_name": tag, "draft": draft, "prerelease": prerelease,
            "assets": [
                { "name": name, "browser_download_url": format!("{assets}/{tag}/{name}") },
                { "name": format!("{name}.sha256"), "browser_download_url": format!("{assets}/{tag}/{name}.sha256") },
            ]
        })
    };
    let all: Vec<_> = listed
        .iter()
        .map(|&(tag, draft, pre)| body(tag, draft, pre))
        .collect();
    let newest_final = listed.iter().find(|(tag, ..)| *tag == latest).unwrap();
    let mut api = HashMap::new();
    api.insert(
        "/repos/example/jian/releases?per_page=100".to_owned(),
        serde_json::to_vec(&all).unwrap(),
    );
    api.insert(
        "/repos/example/jian/releases/latest".to_owned(),
        body(latest, newest_final.1, newest_final.2)
            .to_string()
            .into_bytes(),
    );
    serve(api).await
}

const RELEASES: [(&str, bool, bool); 4] = [
    ("v2.0.0", false, false),
    ("v2.1.0-rc.1", false, true),
    ("v2.1.0-rc.10", false, true),
    // Never listed to the public, but a token that can see drafts would list it first.
    ("v2.2.0", true, false),
];

#[tokio::test]
async fn the_stable_channel_never_installs_a_candidate() {
    let (dir, binary) = installed("stable");
    let api = repository(&RELEASES, "v2.0.0").await;
    let outcome = update("latest", &config(api, binary.clone(), "1.0.0"))
        .await
        .unwrap();
    assert_eq!(outcome.to, "2.0.0");
    assert_eq!(std::fs::read(&binary).unwrap(), b"#!/bin/sh\necho v2.0.0\n");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_pre_channel_installs_the_newest_candidate_and_never_a_draft() {
    let (dir, binary) = installed("pre");
    let api = repository(&RELEASES, "v2.0.0").await;
    let outcome = update("pre", &config(api, binary.clone(), "1.0.0"))
        .await
        .unwrap();
    assert_eq!(outcome.to, "2.1.0-rc.10");
    assert_eq!(
        std::fs::read(&binary).unwrap(),
        b"#!/bin/sh\necho v2.1.0-rc.10\n"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_pre_channel_moves_on_to_the_final_version_once_it_exists() {
    let (dir, binary) = installed("graduated");
    let listed = [("v2.1.0-rc.1", false, true), ("v2.1.0", false, false)];
    let api = repository(&listed, "v2.1.0").await;
    let outcome = update("pre", &config(api, binary.clone(), "2.1.0-rc.1"))
        .await
        .unwrap();
    assert_eq!(outcome.to, "2.1.0");
    let _ = std::fs::remove_dir_all(&dir);
}
