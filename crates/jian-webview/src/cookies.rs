//! A person's logins, brought from the browser they use every day. Only they start this, from the
//! browser's own menu: no tool and no route of the gateway reaches it. What is read stays in this
//! process and is never logged.

use std::ffi::c_void;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Deserialize;

/// Seconds from 1601, which Chromium counts from, to the Unix epoch.
const CHROMIUM_EPOCH: i64 = 11_644_473_600;
/// Seconds from the Unix epoch to 2001, which Safari counts from.
const SAFARI_EPOCH: f64 = 978_307_200.0;
/// Those made on Chromium: what they are called, where they keep things, and the keychain's name
/// for the key of their cookies.
const CHROMIUM: [(&str, &str, &str, &str); 7] = [
    ("chrome", "Chrome", "Google/Chrome", "Chrome Safe Storage"),
    (
        "brave",
        "Brave",
        "BraveSoftware/Brave-Browser",
        "Brave Safe Storage",
    ),
    (
        "edge",
        "Edge",
        "Microsoft Edge",
        "Microsoft Edge Safe Storage",
    ),
    ("arc", "Arc", "Arc/User Data", "Arc Safe Storage"),
    ("vivaldi", "Vivaldi", "Vivaldi", "Vivaldi Safe Storage"),
    (
        "opera",
        "Opera",
        "com.operasoftware.Opera",
        "Opera Safe Storage",
    ),
    ("chromium", "Chromium", "Chromium", "Chromium Safe Storage"),
];
const SAFARI: [&str; 2] = [
    "Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies",
    "Library/Cookies/Cookies.binarycookies",
];

/// A browser on this computer that cookies can be brought from.
pub struct Source {
    /// What it is asked for by.
    pub id: &'static str,
    /// What it is called.
    pub name: &'static str,
}

/// One, as the browser had it.
#[derive(Clone, PartialEq)]
#[cfg_attr(test, derive(Debug))]
pub struct Cookie {
    /// With a dot before it when it is of what is under it too.
    pub host: String,
    /// What it is called.
    pub name: String,
    /// What it says, which is never logged.
    pub value: String,
    /// The part of the site it is of.
    pub path: String,
    /// Whether it goes over https alone.
    pub secure: bool,
    /// Whether the page's scripts do not have it.
    pub http_only: bool,
    /// Seconds since the Unix epoch. One that has none ends with the browser's session.
    pub expires: Option<f64>,
    /// `lax`, `strict`, or neither.
    pub same_site: Option<&'static str>,
}

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default()
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64())
}

/// The cookies of the profile last used, which is where the logins are.
fn chromium_file(folder: &str) -> Option<PathBuf> {
    let root = home().join("Library/Application Support").join(folder);
    let last = fs::read(root.join("Local State"))
        .ok()
        .and_then(|state| serde_json::from_slice::<serde_json::Value>(&state).ok())
        .and_then(|state| Some(state["profile"]["last_used"].as_str()?.to_owned()))
        // Of a folder of its own, and of no other place.
        .filter(|profile| !profile.contains(['/', '\\']) && !profile.starts_with('.'));
    let profile = last.unwrap_or_else(|| "Default".to_owned());
    [
        root.join(&profile).join("Network/Cookies"),
        root.join(&profile).join("Cookies"),
        // Opera's are where the others have profiles.
        root.join("Network/Cookies"),
        root.join("Cookies"),
    ]
    .into_iter()
    .find(|file| file.is_file())
}

/// The browsers here that have cookies to bring.
pub fn sources() -> Vec<Source> {
    let mut found: Vec<Source> = CHROMIUM
        .into_iter()
        .filter(|(_, _, folder, _)| chromium_file(folder).is_some())
        .map(|(id, name, ..)| Source { id, name })
        .collect();
    // Whether Safari's can be read is known when they are: macOS hides even that they are there.
    if home().join("Library/Containers/com.apple.Safari").exists() {
        found.push(Source {
            id: "safari",
            name: "Safari",
        });
    }
    found
}

/// Whether a cookie is of a site, so one site can be brought without every other login.
pub fn belongs(host: &str, site: &str) -> bool {
    let cookie = host.trim_start_matches('.').to_lowercase();
    let site = site.to_lowercase();
    let site = site.strip_prefix("www.").unwrap_or(&site);
    let under = |a: &str, b: &str| a.strip_suffix(b).is_some_and(|rest| rest.ends_with('.'));
    // A cookie of what the site is under is of the site: one of `example.com` goes to `app`.
    cookie == site || under(&cookie, site) || under(site, &cookie)
}

/// The cookies of that browser. It asks the keychain, which asks the person.
///
/// # Errors
/// Why not, for the person.
pub fn read(source: &str) -> Result<Vec<Cookie>, String> {
    if source == "safari" {
        for file in SAFARI {
            match fs::read(home().join(file)) {
                Ok(bytes) => {
                    return safari(&bytes, now())
                        .ok_or_else(|| "Safari's cookies could not be read.".to_owned());
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(_) => return Err(no_access("Safari")),
            }
        }
        return Err("Safari has no cookies to bring.".to_owned());
    }
    let (_, name, folder, service) = CHROMIUM
        .into_iter()
        .find(|(id, ..)| *id == source)
        .ok_or("That browser is not known.")?;
    let file = chromium_file(folder).ok_or_else(|| format!("{name} has no cookies to bring."))?;
    let key = keychain(service).ok_or_else(|| {
        format!("The keychain did not let Jian have the key of {name}'s cookies.")
    })?;
    chromium(&file, &key, name, now())
}

fn no_access(name: &str) -> String {
    format!(
        "macOS did not let Jian read {name}'s cookies. Give Jian Full Disk Access in System \
         Settings › Privacy & Security, then try again."
    )
}

fn keychain(service: &str) -> Option<String> {
    let said = Command::new("/usr/bin/security")
        .args(["find-generic-password", "-w", "-s", service])
        .output()
        .ok()
        .filter(|said| said.status.success())?;
    let key = String::from_utf8(said.stdout).ok()?;
    Some(key.trim_end_matches('\n').to_owned()).filter(|key| !key.is_empty())
}

#[derive(Deserialize)]
struct Row {
    host_key: String,
    name: String,
    value: String,
    sealed: String,
    path: String,
    expires_utc: i64,
    is_secure: i64,
    is_httponly: i64,
    samesite: i64,
}

/// A copy is read and not the file, which the browser may have open and which is never written.
/// Only its bytes are copied: macOS can refuse the rest of a file where reading it is allowed.
fn chromium(file: &Path, key: &str, name: &str, now: f64) -> Result<Vec<Cookie>, String> {
    let copy = |from: &Path, to: &Path| -> Result<(), String> {
        let bytes = fs::read(from).map_err(|error| match error.kind() {
            ErrorKind::PermissionDenied => no_access(name),
            _ => format!("{name}'s cookies could not be read."),
        })?;
        fs::write(to, bytes).map_err(|error| error.to_string())
    };
    // Its folder is the person's alone.
    let folder = tempfile::tempdir().map_err(|error| error.to_string())?;
    let at = folder.path().join("Cookies");
    copy(file, &at)?;
    // What was written last may still be beside it.
    let mut wal = file.as_os_str().to_owned();
    wal.push("-wal");
    if Path::new(&wal).is_file() {
        copy(Path::new(&wal), &folder.path().join("Cookies-wal"))?;
    }
    let broken = || format!("{name}'s cookies could not be read.");
    // The system's own, for which nothing has to be carried.
    let ask = |sql: &str| -> Option<Vec<u8>> {
        let said = Command::new("/usr/bin/sqlite3")
            // With nothing of what the person has it do when they use it themself.
            .env("HOME", folder.path())
            .arg("-json")
            .arg(&at)
            .arg(sql)
            .output();
        said.ok()
            .filter(|said| said.status.success())
            .map(|said| said.stdout)
    };
    let version = ask("SELECT value FROM meta WHERE key = 'version'")
        .and_then(|said| serde_json::from_slice::<serde_json::Value>(&said).ok())
        .and_then(|rows| {
            let value = &rows[0]["value"];
            value.as_i64().or_else(|| value.as_str()?.parse().ok())
        })
        .unwrap_or(0);
    let rows = ask(
        "SELECT host_key, name, value, hex(encrypted_value) AS sealed, path, expires_utc, \
         is_secure, is_httponly, samesite FROM cookies",
    )
    .ok_or_else(broken)?;
    // With no row nothing is said, which is no JSON.
    let rows: Vec<Row> = if rows.is_empty() {
        Vec::new()
    } else {
        serde_json::from_slice(&rows).map_err(|_| broken())?
    };
    let key = derived(key).ok_or_else(broken)?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let expires = (row.expires_utc != 0)
                .then(|| (row.expires_utc / 1_000_000 - CHROMIUM_EPOCH) as f64);
            if expires.is_some_and(|at| at <= now) {
                return None;
            }
            let value = if row.value.is_empty() && !row.sealed.is_empty() {
                opened(&row.sealed, &key, version)?
            } else {
                row.value
            };
            Some(Cookie {
                host: row.host_key,
                name: row.name,
                value,
                path: row.path,
                secure: row.is_secure != 0,
                http_only: row.is_httponly != 0,
                expires,
                same_site: match row.samesite {
                    1 => Some("lax"),
                    2 => Some("strict"),
                    _ => None,
                },
            })
        })
        .collect())
}

/// What a cookie says, or nothing when it is sealed in a way this does not know or with another key.
fn opened(sealed: &str, key: &[u8; 16], version: i64) -> Option<String> {
    let bytes: Vec<u8> = (0..sealed.len() / 2)
        .map(|at| u8::from_str_radix(sealed.get(at * 2..at * 2 + 2)?, 16).ok())
        .collect::<Option<_>>()?;
    let plain = decrypt(key, bytes.strip_prefix(b"v10")?)?;
    // From schema 24 on, the hash of the domain it was written for comes first.
    let plain = if version >= 24 {
        plain.get(32..)?
    } else {
        &plain
    };
    String::from_utf8(plain.to_vec()).ok()
}

// The system's own cryptography, of the library every program of macOS is linked to.
unsafe extern "C" {
    fn CCKeyDerivationPBKDF(
        algorithm: u32,
        password: *const c_void,
        password_len: usize,
        salt: *const u8,
        salt_len: usize,
        prf: u32,
        rounds: u32,
        derived: *mut u8,
        derived_len: usize,
    ) -> i32;
    fn CCCrypt(
        operation: u32,
        algorithm: u32,
        options: u32,
        key: *const c_void,
        key_len: usize,
        iv: *const c_void,
        data: *const c_void,
        data_len: usize,
        out: *mut c_void,
        out_len: usize,
        moved: *mut usize,
    ) -> i32;
}

const PBKDF2: u32 = 2;
const HMAC_SHA1: u32 = 1;
const ROUNDS: u32 = 1003;
const SALT: &[u8] = b"saltysalt";
const DECRYPT: u32 = 1;
const AES: u32 = 0;
/// CBC, which is the mode there is when none is asked for.
const PADDED: u32 = 1;
const SPACES: [u8; 16] = [b' '; 16];

fn derived(password: &str) -> Option<[u8; 16]> {
    let mut key = [0; 16];
    // SAFETY: each pointer is of as many bytes as is said beside it, and nothing is kept.
    let status = unsafe {
        CCKeyDerivationPBKDF(
            PBKDF2,
            password.as_ptr().cast(),
            password.len(),
            SALT.as_ptr(),
            SALT.len(),
            HMAC_SHA1,
            ROUNDS,
            key.as_mut_ptr(),
            key.len(),
        )
    };
    (status == 0).then_some(key)
}

fn crypt(operation: u32, key: &[u8; 16], data: &[u8]) -> Option<Vec<u8>> {
    let mut out = vec![0; data.len() + 16];
    let mut moved = 0;
    // SAFETY: each pointer is of as many bytes as is said beside it, the IV is a block, and
    // nothing is kept.
    let status = unsafe {
        CCCrypt(
            operation,
            AES,
            PADDED,
            key.as_ptr().cast(),
            key.len(),
            SPACES.as_ptr().cast(),
            data.as_ptr().cast(),
            data.len(),
            out.as_mut_ptr().cast(),
            out.len(),
            &raw mut moved,
        )
    };
    out.truncate(moved);
    (status == 0).then_some(out)
}

fn decrypt(key: &[u8; 16], data: &[u8]) -> Option<Vec<u8>> {
    crypt(DECRYPT, key, data)
}

/// Safari's own file: pages counted from the big end, of cookies counted from the little one, whose
/// texts end with a zero. Nothing when it is not one.
fn safari(file: &[u8], now: f64) -> Option<Vec<Cookie>> {
    let big = |at: usize| Some(u32::from_be_bytes(file.get(at..at + 4)?.try_into().ok()?) as usize);
    if file.get(..4)? != b"cook" {
        return None;
    }
    let pages = big(4)?;
    let mut start = 8 + pages.checked_mul(4)?;
    let mut cookies = Vec::new();
    for page in 0..pages {
        let end = start.checked_add(big(8 + page * 4)?)?;
        let data = file.get(start..end)?;
        start = end;
        let little =
            |at: usize| Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?) as usize);
        for index in 0..little(4)? {
            let at = little(8 + index.checked_mul(4)?)?;
            let text = |field: usize| {
                let from = at.checked_add(little(at + field)?)?;
                let bytes = data.get(from..)?;
                let end = bytes.iter().position(|byte| *byte == 0)?;
                Some(String::from_utf8_lossy(&bytes[..end]).into_owned())
            };
            let flags = little(at + 8)?;
            let expires: [u8; 8] = data.get(at + 40..at + 48)?.try_into().ok()?;
            let expires = f64::from_le_bytes(expires) + SAFARI_EPOCH;
            if expires <= now {
                continue;
            }
            cookies.push(Cookie {
                host: text(16)?,
                name: text(20)?,
                path: text(24)?,
                value: text(28)?,
                secure: flags & 1 != 0,
                http_only: flags & 4 != 0,
                expires: Some(expires),
                same_site: None,
            });
        }
    }
    Some(cookies)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PASSWORD: &str = "synthetic-keychain-secret";
    const NOW: f64 = 1_800_000_000.0;

    fn sealed(value: &str, version: i64) -> String {
        let mut plain = if version >= 24 {
            vec![7; 32]
        } else {
            Vec::new()
        };
        plain.extend(value.bytes());
        let mut out = b"v10".to_vec();
        out.extend(crypt(0, &derived(PASSWORD).unwrap(), &plain).unwrap());
        out.iter().fold(String::new(), |mut hex, byte| {
            use std::fmt::Write as _;
            write!(hex, "{byte:02X}").unwrap();
            hex
        })
    }

    fn store(folder: &Path, version: i64) -> PathBuf {
        let file = folder.join("Cookies");
        let later = (NOW as i64 + 3600 + CHROMIUM_EPOCH) * 1_000_000;
        let gone = (NOW as i64 - 1 + CHROMIUM_EPOCH) * 1_000_000;
        let session = sealed("nova", version);
        let sql = format!(
            "CREATE TABLE meta (key text, value text); INSERT INTO meta VALUES ('version', '{version}'); \
             CREATE TABLE cookies (host_key text, name text, value text, encrypted_value blob, path text, \
             expires_utc integer, is_secure integer, is_httponly integer, samesite integer); \
             INSERT INTO cookies VALUES ('.atlas.test','session','',x'{session}','/',{later},1,1,1), \
             ('atlas.test','plain','visible',x'','/app',{later},0,0,-1), \
             ('atlas.test','lasting','tab',x'','/',0,0,0,2), \
             ('atlas.test','old','x',x'','/',{gone},0,0,0), \
             ('atlas.test','bound','',x'763230ff','/',{later},0,0,0);"
        );
        let made = Command::new("/usr/bin/sqlite3")
            .arg(&file)
            .arg(sql)
            .status()
            .unwrap();
        assert!(made.success());
        file
    }

    #[test]
    fn a_chromium_store_is_opened_with_its_key_and_never_written() {
        for version in [23, 24] {
            let folder = tempfile::tempdir().unwrap();
            let file = store(folder.path(), version);
            let before = fs::read(&file).unwrap();
            let cookies = chromium(&file, PASSWORD, "Chrome", NOW).unwrap();
            // Those that are over or are sealed in another way are left out.
            let names: Vec<&str> = cookies.iter().map(|cookie| &*cookie.name).collect();
            assert_eq!(names, ["session", "plain", "lasting"]);
            assert_eq!(
                cookies[0],
                Cookie {
                    host: ".atlas.test".into(),
                    name: "session".into(),
                    value: "nova".into(),
                    path: "/".into(),
                    secure: true,
                    http_only: true,
                    expires: Some(NOW + 3600.0),
                    same_site: Some("lax"),
                }
            );
            assert_eq!(
                (cookies[1].value.as_str(), cookies[1].same_site),
                ("visible", None)
            );
            assert_eq!(
                (cookies[2].expires, cookies[2].same_site),
                (None, Some("strict"))
            );
            assert_eq!(fs::read(&file).unwrap(), before);
        }
    }

    #[test]
    fn with_another_key_nothing_that_is_sealed_comes() {
        let folder = tempfile::tempdir().unwrap();
        let file = store(folder.path(), 24);
        let cookies = chromium(&file, "not-the-password", "Chrome", NOW).unwrap();
        assert!(cookies.iter().all(|cookie| cookie.name != "session"));
    }

    #[test]
    fn what_macos_keeps_from_the_app_is_said_with_what_to_do() {
        use std::os::unix::fs::PermissionsExt as _;
        let folder = tempfile::tempdir().unwrap();
        let file = store(folder.path(), 24);
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
        let error = chromium(&file, PASSWORD, "Chrome", NOW).unwrap_err();
        assert!(
            error.contains("read Chrome's cookies. Give Jian Full Disk Access"),
            "{error}"
        );
    }

    #[test]
    fn safaris_file_is_read_and_a_broken_one_is_not_a_crash() {
        let texts = [".atlas.test\0", "session\0", "/\0", "nova\0"];
        let mut cookie = vec![0u8; 56];
        cookie[8..12].copy_from_slice(&5u32.to_le_bytes());
        let mut at = 56u32;
        for (field, text) in [16, 20, 24, 28].into_iter().zip(texts) {
            cookie[field..field + 4].copy_from_slice(&at.to_le_bytes());
            at += text.len() as u32;
        }
        cookie[40..48].copy_from_slice(&(NOW + 60.0 - SAFARI_EPOCH).to_le_bytes());
        cookie.extend(texts.concat().bytes());
        let mut page = vec![0, 0, 1, 0];
        page.extend(1u32.to_le_bytes());
        page.extend(16u32.to_le_bytes());
        page.extend([0; 4]);
        page.extend(cookie);
        let mut file = b"cook".to_vec();
        file.extend(1u32.to_be_bytes());
        file.extend((page.len() as u32).to_be_bytes());
        file.extend(page);
        let cookies = safari(&file, NOW).unwrap();
        assert_eq!(cookies.len(), 1);
        let cookie = &cookies[0];
        assert_eq!((&*cookie.host, &*cookie.value), (".atlas.test", "nova"));
        assert!(cookie.secure && cookie.http_only);
        assert_eq!(safari(&file, NOW + 120.0).unwrap(), []);
        for end in 0..file.len() {
            assert_eq!(safari(&file[..end], NOW), None);
        }
        assert_eq!(safari(b"cook\xff\xff\xff\xff", NOW), None);
    }

    #[test]
    fn one_site_is_brought_without_another() {
        for (host, site, its) in [
            (".example.com", "example.com", true),
            ("example.com", "www.example.com", true),
            (".example.com", "app.example.com", true),
            ("app.example.com", "example.com", true),
            ("notexample.com", "example.com", false),
            ("example.com", "notexample.com", false),
            ("other.test", "example.com", false),
        ] {
            assert_eq!(belongs(host, site), its, "{host} {site}");
        }
    }
}
