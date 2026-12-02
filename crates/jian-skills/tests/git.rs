//! Fetching a `SKILL.md` from repositories served by a local git host: no network.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

#[path = "support/git_host.rs"]
mod git_host;

use git_host::GitHost;
use jian_skills::{GitAccess, GitSource, MAX_FETCH_BYTES, MAX_SKILL_FILE_BYTES, SkillError, fetch};
use jian_store::SkillSource;

const SKILL: &str = "---\nname: brief-writer\ndescription: d\n---\nbody\n";

fn source(url: String, path: &str, reference: Option<&str>) -> GitSource {
    GitSource {
        url,
        path: path.to_owned(),
        reference: reference.map(str::to_owned),
    }
}

#[tokio::test]
async fn a_skill_imports_from_any_git_url() {
    let host = GitHost::start().await;
    host.commit(
        "acme/skills",
        &[
            ("brief-writer/SKILL.md", SKILL),
            ("SKILL.md", "root"),
            ("notes/one.md", "a file"),
        ],
    );
    host.tag("acme/skills", "v1");
    host.commit("acme/skills", &[("brief-writer/SKILL.md", "second")]);
    let access = host.access();
    let url = host.url("acme/skills");

    // A folder, on the default branch, with where it came from.
    let got = fetch(&source(url.clone(), "brief-writer", None), &access)
        .await
        .unwrap();
    assert_eq!(got.markdown, "second");
    assert_eq!(
        got.source,
        SkillSource::Git {
            url: url.clone(),
            path: "brief-writer".to_owned(),
            reference: "HEAD".to_owned(),
        }
    );
    // A tag gives what was there then, and the same path with slashes around it is the same one.
    let old = fetch(&source(url.clone(), "brief-writer/", Some("v1")), &access)
        .await
        .unwrap();
    assert_eq!(old.markdown, SKILL);
    assert!(matches!(old.source, SkillSource::Git { reference, .. } if reference == "v1"));
    // The root, and a file named directly.
    let root = fetch(&source(url.clone(), "", None), &access)
        .await
        .unwrap();
    assert_eq!(root.markdown, "root");
    let file = fetch(&source(url, "notes/one.md", None), &access)
        .await
        .unwrap();
    assert_eq!(file.markdown, "a file");
}

#[tokio::test]
async fn an_unknown_repository_is_not_found() {
    let host = GitHost::start().await;
    host.commit("acme/skills", &[("a/SKILL.md", SKILL)]);
    let access = host.access();
    for (name, path, reference) in [
        ("acme/nothing", "a", None),
        ("acme/skills", "missing", None),
        ("acme/skills", "a", Some("no-such-branch")),
    ] {
        let got = fetch(&source(host.url(name), path, reference), &access).await;
        assert_eq!(got.unwrap_err(), SkillError::NotFound, "{name} {path}");
    }
    // A host nobody listens on is not a repository that is missing.
    let nobody = GitAccess {
        git_config: vec![
            "url.http://127.0.0.1:1/.insteadOf=https://git.example.test/".to_owned(),
            "protocol.http.allow=always".to_owned(),
        ],
        ..access
    };
    let got = fetch(&source(host.url("acme/skills"), "a", None), &nobody).await;
    assert!(matches!(got, Err(SkillError::Unreachable(_))), "{got:?}");
}

#[tokio::test]
async fn what_is_not_a_skill_is_not_taken_for_one() {
    let host = GitHost::start().await;
    let big = "x".repeat(MAX_SKILL_FILE_BYTES + 1);
    host.commit(
        "acme/skills",
        &[("big/SKILL.md", &big), ("dir/SKILL.md/x", "a folder")],
    );
    let access = host.access();
    let url = host.url("acme/skills");
    let got = fetch(&source(url.clone(), "big", None), &access).await;
    assert_eq!(got.unwrap_err(), SkillError::TooLarge(MAX_SKILL_FILE_BYTES));
    let got = fetch(&source(url, "dir", None), &access).await;
    assert_eq!(got.unwrap_err(), SkillError::NotFound);
}

#[tokio::test]
async fn a_url_that_is_not_https_is_refused() {
    let host = GitHost::start().await;
    host.commit("acme/skills", &[("a/SKILL.md", SKILL)]);
    let access = host.access();
    for url in [
        "http://git.example.test/acme/skills",
        "file:///etc",
        "ssh://git@git.example.test/acme/skills",
        "git://git.example.test/acme/skills",
        "git@git.example.test:acme/skills.git",
        "/srv/git/skills",
        "acme/skills",
        "https://user:pass@git.example.test/acme/skills",
        "https://user@git.example.test/acme/skills",
        "https://git.example.test/acme/skills?x=1",
        "",
    ] {
        let got = fetch(&source(url.to_owned(), "a", None), &access).await;
        assert!(
            matches!(got, Err(SkillError::BadSource(_))),
            "{url}: {got:?}"
        );
    }
    // In the Cloud, a host that is a private address is refused before git runs.
    let cloud = GitAccess::default();
    for url in [
        "https://127.0.0.1/acme/skills",
        "https://10.0.0.5/acme/skills",
        "https://169.254.169.254/latest",
        "https://[::1]/acme/skills",
        "https://localhost/acme/skills",
    ] {
        let got = fetch(&source(url.to_owned(), "a", None), &cloud).await;
        assert!(
            matches!(got, Err(SkillError::BadSource(_))),
            "{url}: {got:?}"
        );
    }
}

#[tokio::test]
async fn a_path_outside_the_repository_is_refused() {
    let host = GitHost::start().await;
    host.commit("acme/skills", &[("a/SKILL.md", SKILL)]);
    #[cfg(unix)]
    {
        host.commit_symlink("acme/skills", "escape/SKILL.md", "/etc/passwd");
        host.commit_symlink("acme/skills", "up", "../..");
    }
    let access = host.access();
    let url = host.url("acme/skills");
    for path in [
        "../other",
        "a/../../b",
        "/etc/passwd",
        "a//b",
        "./a",
        "a/./b",
    ] {
        let got = fetch(&source(url.clone(), path, None), &access).await;
        assert!(
            matches!(got, Err(SkillError::BadSource(_))),
            "{path}: {got:?}"
        );
    }
    #[cfg(unix)]
    {
        // A link is never followed: the file that is one is refused, and a folder that is one has
        // nothing inside it.
        let got = fetch(&source(url.clone(), "escape", None), &access).await;
        assert!(matches!(got, Err(SkillError::BadSource(_))), "{got:?}");
        let got = fetch(&source(url, "up/a", None), &access).await;
        assert_eq!(got.unwrap_err(), SkillError::NotFound);
    }
    // A ref cannot be an option or climb.
    for reference in ["--upload-pack=x", "a/../b", "a b", "-x"] {
        let got = fetch(
            &source(host.url("acme/skills"), "a", Some(reference)),
            &access,
        )
        .await;
        assert!(
            matches!(got, Err(SkillError::BadSource(_))),
            "{reference}: {got:?}"
        );
    }
}

#[tokio::test]
async fn a_huge_file_is_refused_before_it_fills_the_disk() {
    let host = GitHost::start().await;
    // Bytes git cannot compress, so the blob is as big on the wire as it is in the repository.
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let huge: Vec<u8> = (0..4 * MAX_FETCH_BYTES)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state.to_le_bytes()[3]
        })
        .collect();
    host.commit_bytes("acme/skills", "huge/SKILL.md", &huge);
    let scratch = tempfile::tempdir().unwrap();
    let access = GitAccess {
        work_dir: Some(scratch.path().to_path_buf()),
        ..host.access()
    };
    let started = std::time::Instant::now();
    let got = fetch(&source(host.url("acme/skills"), "huge", None), &access).await;
    // The cap on what git writes, not the 1 MiB one on the file (which is what answers after the
    // whole blob has been downloaded).
    let cap = usize::try_from(MAX_FETCH_BYTES).unwrap();
    assert_eq!(got.unwrap_err(), SkillError::TooLarge(cap));
    assert!(started.elapsed() < std::time::Duration::from_secs(30));
    // The scratch folder is gone, and git is not left writing into it.
    assert_eq!(std::fs::read_dir(scratch.path()).unwrap().count(), 0);
}
