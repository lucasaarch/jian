use std::fs::OpenOptions;
use std::io::{ErrorKind, Write as _};
use std::path::Path;

fn normalize_platform(os: &str) -> &'static str {
    match os {
        "macos" => "macos",
        "windows" => "windows",
        "linux" => "linux",
        _ => "unknown",
    }
}

/// The kinds of file the panel makes. Nothing a system would run when it is opened.
const FILES: [&str; 11] = [
    "html", "tsx", "md", "mmd", "json", "csv", "pdf", "png", "docx", "pptx", "xlsx",
];
const MAX_NAME_CHARS: usize = 100;

/// `name` as a file of the downloads folder and of no other: letters, numbers and a few signs, and
/// an ending that is one of [`FILES`].
fn file_name(name: &str) -> Option<(String, &'static str)> {
    let (stem, ending) = name.rsplit_once('.')?;
    let ending = FILES.into_iter().find(|known| *known == ending)?;
    let kept: String = stem
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || " -_()".contains(c) {
                c
            } else {
                '-'
            }
        })
        .take(MAX_NAME_CHARS)
        .collect();
    let kept = kept.trim_matches([' ', '-', '.']);
    Some((
        if kept.is_empty() { "artifact" } else { kept }.to_owned(),
        ending,
    ))
}

/// Writes a new file into `folder`, and never over one that is there. Its name.
fn write_new(folder: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let (stem, ending) = file_name(name).ok_or("that is no file the panel makes")?;
    for number in 1..1000 {
        let name = if number == 1 {
            format!("{stem}.{ending}")
        } else {
            format!("{stem} ({number}).{ending}")
        };
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(folder.join(&name))
        {
            Ok(mut file) => {
                return file
                    .write_all(bytes)
                    .map(|()| name)
                    .map_err(|e| e.to_string());
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("there are too many files of that name".to_owned())
}

/// The text a header can carry, as `encodeURIComponent` wrote it.
fn decoded(text: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let Some((&first, after)) = rest.split_first() {
        if first == b'%' {
            let digits = after
                .get(..2)
                .and_then(|two| std::str::from_utf8(two).ok())?;
            bytes.push(u8::from_str_radix(digits, 16).ok()?);
            rest = &after[2..];
        } else {
            bytes.push(first);
            rest = after;
        }
    }
    String::from_utf8(bytes).ok()
}

pub mod commands {
    use tauri::ipc::{InvokeBody, Request};
    use tauri::{AppHandle, Manager};

    #[tauri::command]
    pub fn get_platform() -> &'static str {
        super::normalize_platform(std::env::consts::OS)
    }

    /// Keeps a file the panel made in the person's downloads. The name it got.
    #[tauri::command]
    pub async fn save_download(app: AppHandle, request: Request<'_>) -> Result<String, String> {
        let InvokeBody::Raw(bytes) = request.body() else {
            return Err("a file is bytes".to_owned());
        };
        let name = request
            .headers()
            .get("name")
            .and_then(|name| name.to_str().ok())
            .and_then(super::decoded)
            .ok_or("a file has a name")?;
        let folder = app.path().download_dir().map_err(|e| e.to_string())?;
        super::write_new(&folder, &name, bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::{decoded, file_name, normalize_platform, write_new};

    #[test]
    fn maps_supported_operating_systems() {
        assert_eq!(normalize_platform("macos"), "macos");
        assert_eq!(normalize_platform("windows"), "windows");
        assert_eq!(normalize_platform("linux"), "linux");
        assert_eq!(normalize_platform("freebsd"), "unknown");
    }

    #[test]
    fn a_file_is_one_of_the_panels_and_stays_in_its_folder() {
        let named = |name: &str| file_name(name).map(|(stem, ending)| format!("{stem}.{ending}"));
        assert_eq!(named("Plano São Paulo.pdf").unwrap(), "Plano São Paulo.pdf");
        for (given, kept) in [
            ("../../.zshrc.md", "zshrc.md"),
            ("/etc/passwd.csv", "etc-passwd.csv"),
            ("a\\b:c.png", "a-b-c.png"),
            ("...html", "artifact.html"),
            (".html", "artifact.html"),
        ] {
            assert_eq!(named(given).as_deref(), Some(kept), "{given}");
        }
        for none in [
            "run.sh",
            "app.command",
            "a.pdf.exe",
            "pdf",
            "",
            "a.",
            "a.PDF ",
        ] {
            assert!(named(none).is_none(), "{none}");
        }
        assert!(named(&format!("{}.png", "x".repeat(900))).unwrap().len() < 110);
    }

    #[test]
    fn a_file_is_never_written_over_another() {
        let folder = std::env::temp_dir().join(format!("jian-save-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(write_new(&folder, "a.md", b"one").unwrap(), "a.md");
        assert_eq!(write_new(&folder, "a.md", b"two").unwrap(), "a (2).md");
        assert_eq!(std::fs::read(folder.join("a.md")).unwrap(), b"one");
        assert!(write_new(&folder, "a.sh", b"").is_err());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_name_comes_whole_through_a_header() {
        assert_eq!(decoded("S%C3%A3o%20a.pdf").as_deref(), Some("São a.pdf"));
        for broken in ["%", "%4", "%zz", "%ff"] {
            assert!(decoded(broken).is_none(), "{broken}");
        }
    }
}
