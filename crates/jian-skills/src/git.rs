//! A `SKILL.md` from a git repository, on any host.
//!
//! The fetch is the `git` program over HTTPS (smart HTTP): a shallow, blob-less fetch of one ref
//! into a scratch repository, then the one file is read from the object database. No provider API
//! is called, so it works for any host that serves git. What decides what may be fetched:
//!
//! - only `https://` addresses, with no login in them;
//! - in the Cloud (`allow_internal` false) the host must be a public address. A host written as
//!   an IP is checked before git runs; a name is resolved here, checked, and the addresses are
//!   handed to git (`http.curloptResolve`), so the address checked is the address connected to.
//!   Redirects and proxies are off there for the same reason;
//! - the path stays inside the repository: it is read from the committed tree, so nothing on a
//!   disk is followed, and a symlink is refused instead of read;
//! - the file is capped at [`MAX_SKILL_FILE_BYTES`], what git may write to the scratch folder at
//!   [`MAX_FETCH_BYTES`] and the whole fetch at [`TIMEOUT`]; git runs in its own process group,
//!   and the group is killed when a bound is passed, so no helper outlives it;
//! - the scratch repository is a temporary folder that is removed when the fetch ends.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;
use tokio::time::Instant;

use jian_core::is_internal;
use jian_store::SkillSource;
use tokio::process::Command;
use url::{Host, Url};

use crate::parse::SkillError;

/// The largest `SKILL.md` taken, in bytes. How long a skill is, is for who wrote it: this only keeps
/// a hostile or mistaken file out of memory.
pub const MAX_SKILL_FILE_BYTES: usize = 1024 * 1024;
/// The most git may write to the scratch folder, in bytes: a blob that is bigger is refused while
/// it downloads, not after it has filled the disk.
pub const MAX_FETCH_BYTES: u64 = 16 * 1024 * 1024;
/// How often the scratch folder's size is looked at.
const WATCH_EVERY: Duration = Duration::from_millis(50);
/// The oldest git that has `http.curloptResolve`, which pins the checked addresses.
const MIN_GIT: (u32, u32) = (2, 37);
/// The longest a whole fetch may take.
const TIMEOUT: Duration = Duration::from_secs(60);
/// The longest a name may take to resolve.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(10);
/// The longest repository address taken.
const MAX_URL_BYTES: usize = 2048;

/// Where a skill is: a repository, a place in it, and which ref.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitSource {
    /// The `https://` address of the repository.
    pub url: String,
    /// The folder with the `SKILL.md`, or the file; empty for the repository's root.
    pub path: String,
    /// A branch, tag or commit; `HEAD` (the default branch) when none.
    pub reference: Option<String>,
}

/// How the gateway may fetch: what its build and its host decide, not what a person asked for.
#[derive(Clone, Debug, Default)]
pub struct GitAccess {
    /// Whether the repository may be on a private network: true for a build the operator owns
    /// the network of, false in the Cloud.
    pub allow_internal: bool,
    /// Where the scratch repository is made; the system's temporary folder when none.
    pub work_dir: Option<PathBuf>,
    /// Extra `-c name=value` settings for git: a mirror (`url.<base>.insteadOf`), a CA bundle.
    pub git_config: Vec<String>,
}

/// A `SKILL.md` fetched, with where it came from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FetchedSkill {
    /// The source to store: the checked address, path and ref.
    pub source: SkillSource,
    /// The file's text.
    pub markdown: String,
}

fn word(s: &str, extra: &[char]) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
}

fn bad(why: &'static str) -> SkillError {
    SkillError::BadSource(why)
}

fn unreachable(why: &str) -> SkillError {
    SkillError::Unreachable(why.to_owned())
}

/// The repository address, checked: `https`, a host, no login, nothing but a path.
fn check_url(raw: &str) -> Result<Url, SkillError> {
    const WHY: &str = "the repository is an https:// address without a login";
    let url = Url::parse(raw.trim()).map_err(|_| bad(WHY))?;
    if raw.len() > MAX_URL_BYTES
        || url.scheme() != "https"
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(bad(WHY));
    }
    Ok(url)
}

/// The ref, as a branch, tag or commit name that cannot be taken for an option or climb anywhere.
fn check_reference(reference: Option<&str>) -> Result<String, SkillError> {
    let reference = reference
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .unwrap_or("HEAD");
    let ok = word(reference, &['-', '_', '.', '/'])
        && !reference.contains("..")
        && !reference.starts_with(['-', '/'])
        && !reference.ends_with('/');
    if ok {
        Ok(reference.to_owned())
    } else {
        Err(bad("the ref is not a branch, tag or commit"))
    }
}

/// The path of the `SKILL.md` in the repository: the folder's, or the `.md` file itself.
fn check_path(path: &str) -> Result<String, SkillError> {
    let path = path.trim();
    if path.starts_with('/') {
        return Err(bad("the path is inside the repository, not absolute"));
    }
    let path = path.trim_end_matches('/');
    let inside = path.is_empty()
        || path
            .split('/')
            .all(|part| word(part, &['-', '_', '.']) && part != "." && part != "..");
    if !inside {
        return Err(bad("the path is not a folder of the repository"));
    }
    Ok(if path.is_empty() {
        "SKILL.md".to_owned()
    } else if Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    {
        path.to_owned()
    } else {
        format!("{path}/SKILL.md")
    })
}

fn literal(internal: bool) -> Result<Option<String>, SkillError> {
    if internal {
        Err(bad("the repository's host is not a public address"))
    } else {
        Ok(None)
    }
}

/// In the Cloud, the check of where the host is, and for a name the addresses git must use.
async fn public_addresses(url: &Url) -> Result<Option<String>, SkillError> {
    const PRIVATE: &str = "the repository's host is not a public address";
    let port = url.port_or_known_default().unwrap_or(443);
    let host = match url.host() {
        Some(Host::Ipv4(ip)) => return literal(is_internal(ip.into())),
        Some(Host::Ipv6(ip)) => return literal(is_internal(ip.into())),
        Some(Host::Domain(name)) => name,
        None => return Err(bad(PRIVATE)),
    };
    let found = tokio::time::timeout(RESOLVE_TIMEOUT, tokio::net::lookup_host((host, port)))
        .await
        .map_err(|_| unreachable("the host did not resolve in time"))?
        .map_err(|_| unreachable("the host did not resolve"))?;
    let public: Vec<String> = found
        .filter(|addr| !is_internal(addr.ip()))
        .map(|addr| match addr {
            SocketAddr::V4(v4) => v4.ip().to_string(),
            SocketAddr::V6(v6) => format!("[{}]", v6.ip()),
        })
        .collect();
    if public.is_empty() {
        // Said the same whether the name had no address or only private ones.
        return Err(bad(PRIVATE));
    }
    Ok(Some(format!("{host}:{port}:{}", public.join(","))))
}

/// One git command in the scratch repository, with nothing of the gateway's own git setup.
async fn git(
    dir: &Path,
    access: &GitAccess,
    deadline: Instant,
    pin: Option<&str>,
    args: &[&str],
) -> Result<Output, SkillError> {
    let mut command = Command::new("git");
    command
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(["-c", "core.hooksPath=/dev/null", "-c", "credential.helper="])
        .args([
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
        ]);
    if access.allow_internal {
        command.args(["-c", "http.followRedirects=initial"]);
    } else {
        command.args(["-c", "http.followRedirects=false", "-c", "http.proxy="]);
    }
    if let Some(pin) = pin {
        command.arg("-c").arg(format!("http.curloptResolve={pin}"));
    }
    for setting in &access.git_config {
        command.arg("-c").arg(setting);
    }
    command.arg("-C").arg(dir).args(args);
    // What git reads from its environment could undo the settings above, and a login prompt would
    // wait for nobody.
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_CONFIG",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_PARAMETERS",
        "GIT_ASKPASS",
        "GIT_SSH",
        "GIT_SSH_COMMAND",
        "GIT_PROXY_COMMAND",
        "GIT_ALLOW_PROTOCOL",
        "GIT_EXEC_PATH",
        "GIT_SSL_NO_VERIFY",
        "GIT_SSL_CAINFO",
        "GIT_CURL_VERBOSE",
        "GIT_TRACE",
        "GIT_TRACE_PACKET",
        "GIT_TRACE_CURL",
        "GIT_TRACE_PERFORMANCE",
        "GIT_TRACE_SETUP",
        "GIT_TRACE2",
        "GIT_TRACE2_EVENT",
        "GIT_TRACE2_PERF",
    ] {
        command.env_remove(key);
    }
    if !access.allow_internal {
        for key in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
        ] {
            command.env_remove(key);
        }
    }
    command
        .envs([
            ("LC_ALL", "C"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_LITERAL_PATHSPECS", "1"),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let child = command.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            unreachable("git is not installed on this gateway")
        } else {
            unreachable("git could not run")
        }
    })?;
    // Dropping this kills git and its helpers too, whatever way the function is left.
    let group = Group::of(child.id());
    let mut done = std::pin::pin!(child.wait_with_output());
    let mut tick = tokio::time::interval(WATCH_EVERY);
    let limit = usize::try_from(MAX_FETCH_BYTES).unwrap_or(usize::MAX);
    let stopped = loop {
        tokio::select! {
            out = &mut done => {
                // Whatever git wrote in the last tick counts too.
                group.stop().await;
                if folder_bytes(dir).await > MAX_FETCH_BYTES {
                    return Err(SkillError::TooLarge(limit));
                }
                return out.map_err(|_| unreachable("git could not run"));
            }
            _ = tick.tick() => {
                if folder_bytes(dir).await > MAX_FETCH_BYTES {
                    break SkillError::TooLarge(limit);
                }
            }
            () = tokio::time::sleep_until(deadline) => {
                break unreachable("the fetch took too long");
            }
        }
    };
    // Past a bound: signal the group, reap git, and wait until nothing of it can still write.
    group.kill();
    drop(done.await);
    group.stop().await;
    Err(stopped)
}

/// The process group of a git command, whose id is the leader's pid.
#[cfg(unix)]
struct Group(Option<rustix::process::Pid>);

#[cfg(unix)]
impl Group {
    fn of(pid: Option<u32>) -> Self {
        Self(
            pid.and_then(|p| i32::try_from(p).ok())
                .and_then(rustix::process::Pid::from_raw),
        )
    }

    fn kill(&self) {
        if let Some(pid) = self.0 {
            // A group that is gone already answers ESRCH, which is what is wanted.
            rustix::process::kill_process_group(pid, rustix::process::Signal::KILL).ok();
        }
    }

    /// Kills what is left, then waits (a second at most) until the group has no process, so
    /// nothing of it writes into the scratch folder once the folder is removed.
    async fn stop(&self) {
        self.kill();
        let Some(pid) = self.0 else { return };
        for _ in 0..100 {
            if rustix::process::test_kill_process_group(pid) == Err(rustix::io::Errno::SRCH) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tracing::warn!(
            pid = pid.as_raw_nonzero().get(),
            "a git command's process group was still there a second after it was killed"
        );
    }
}

#[cfg(unix)]
impl Drop for Group {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(not(unix))]
struct Group;

// Without process groups there is nothing to signal; the same methods keep the caller free of cfg.
#[cfg(not(unix))]
#[allow(
    clippy::unused_self,
    clippy::unused_async,
    reason = "mirrors the unix Group, whose methods use self and await"
)]
impl Group {
    fn of(_: Option<u32>) -> Self {
        Self
    }

    fn kill(&self) {}

    async fn stop(&self) {}
}

/// The bytes under `dir`.
async fn folder_bytes(dir: &Path) -> u64 {
    let dir = dir.to_path_buf();
    tokio::task::spawn_blocking(move || walk(&dir))
        .await
        .unwrap_or(0)
}

fn walk(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.metadata() {
            Ok(meta) if meta.is_dir() => walk(&entry.path()),
            Ok(meta) => meta.len(),
            Err(_) => 0,
        })
        .sum()
}

/// Refuses a git that has no `http.curloptResolve`, which the Cloud's address pinning needs.
async fn check_git_version(
    dir: &Path,
    access: &GitAccess,
    deadline: Instant,
) -> Result<(), SkillError> {
    let out = git(dir, access, deadline, None, &["--version"]).await?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut numbers = text
        .split_whitespace()
        .nth(2)
        .unwrap_or_default()
        .split('.')
        .map(|n| n.parse::<u32>().unwrap_or(0));
    let found = (numbers.next().unwrap_or(0), numbers.next().unwrap_or(0));
    if found < MIN_GIT {
        return Err(unreachable("git 2.37 or newer is needed on this gateway"));
    }
    Ok(())
}

/// Why a fetch that git refused failed, without repeating what the host said.
fn fetch_failure(stderr: &[u8]) -> SkillError {
    let said = String::from_utf8_lossy(stderr).to_lowercase();
    // A repository that needs a login looks like one that is not there: nothing says it exists.
    let missing = [
        "not found",
        "couldn't find remote ref",
        "could not read username",
        "authentication failed",
        "returned error: 40",
        "does not appear to be a git repository",
    ];
    if missing.iter().any(|m| said.contains(m)) {
        SkillError::NotFound
    } else {
        unreachable("the host did not answer as a git repository")
    }
}

/// The blob that `file` names in the tree of what was fetched.
async fn blob_of(
    dir: &Path,
    access: &GitAccess,
    deadline: Instant,
    pin: Option<&str>,
    file: &str,
) -> Result<String, SkillError> {
    let listed = git(
        dir,
        access,
        deadline,
        pin,
        &["ls-tree", "-z", "FETCH_HEAD", "--", file],
    )
    .await?;
    let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
    // `<mode> <type> <oid>\t<name>`, one entry for the one path.
    let Some((meta, _)) = listed.split_once('\t') else {
        return Err(SkillError::NotFound);
    };
    let mut parts = meta.split(' ');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("120000"), ..) => Err(bad(
            "the SKILL.md is a symbolic link, which is not followed",
        )),
        (Some(_), Some("blob"), Some(oid)) => Ok(oid.to_owned()),
        _ => Err(SkillError::NotFound),
    }
}

async fn fetch_into(
    dir: &Path,
    access: &GitAccess,
    deadline: Instant,
    pin: Option<&str>,
    url: &Url,
    reference: &str,
    file: &str,
) -> Result<String, SkillError> {
    if pin.is_some() {
        check_git_version(dir, access, deadline).await?;
    }
    let started = git(dir, access, deadline, None, &["init", "--quiet"]).await?;
    if !started.status.success() {
        return Err(unreachable("git could not make a scratch repository"));
    }
    // A named remote, so the one blob wanted after a blob-less fetch comes from the same place.
    git(
        dir,
        access,
        deadline,
        None,
        &["remote", "add", "origin", url.as_str()],
    )
    .await?;
    let fetched = git(
        dir,
        access,
        deadline,
        pin,
        &[
            "fetch",
            "--quiet",
            "--depth=1",
            "--no-tags",
            "--no-recurse-submodules",
            "--filter=blob:none",
            "origin",
            reference,
        ],
    )
    .await?;
    if !fetched.status.success() {
        return Err(fetch_failure(&fetched.stderr));
    }
    let oid = blob_of(dir, access, deadline, pin, file).await?;
    let size = git(dir, access, deadline, pin, &["cat-file", "-s", &oid]).await?;
    let size: usize = String::from_utf8_lossy(&size.stdout)
        .trim()
        .parse()
        .map_err(|_| unreachable("the file could not be read"))?;
    if size > MAX_SKILL_FILE_BYTES {
        return Err(SkillError::TooLarge(MAX_SKILL_FILE_BYTES));
    }
    let blob = git(dir, access, deadline, pin, &["cat-file", "blob", &oid]).await?;
    if !blob.status.success() {
        return Err(unreachable("the file could not be read"));
    }
    String::from_utf8(blob.stdout).map_err(|_| SkillError::NotText)
}

/// The `SKILL.md` at `source`, with where it came from.
///
/// # Errors
///
/// [`SkillError::BadSource`] for an address, ref or path this gateway does not fetch from,
/// [`SkillError::NotFound`] when the repository, ref or file is not there,
/// [`SkillError::TooLarge`] and [`SkillError::NotText`] for a file that is not a skill, and
/// [`SkillError::Unreachable`] when the host does not answer or git cannot run.
pub async fn fetch(source: &GitSource, access: &GitAccess) -> Result<FetchedSkill, SkillError> {
    let url = check_url(&source.url)?;
    let reference = check_reference(source.reference.as_deref())?;
    let file = check_path(&source.path)?;
    let pin = if access.allow_internal {
        None
    } else {
        public_addresses(&url).await?
    };
    let scratch = match &access.work_dir {
        Some(dir) => tempfile::Builder::new()
            .prefix("jian-skill-")
            .tempdir_in(dir),
        None => tempfile::Builder::new().prefix("jian-skill-").tempdir(),
    }
    .map_err(|_| unreachable("a scratch folder could not be made"))?;
    let markdown = fetch_into(
        scratch.path(),
        access,
        Instant::now() + TIMEOUT,
        pin.as_deref(),
        &url,
        &reference,
        &file,
    )
    .await?;
    Ok(FetchedSkill {
        source: SkillSource::Git {
            url: url.to_string(),
            path: source.path.trim().trim_matches('/').to_owned(),
            reference,
        },
        markdown,
    })
}
