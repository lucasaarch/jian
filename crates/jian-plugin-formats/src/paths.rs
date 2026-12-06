//! Paths written in marketplace and plugin files, which are untrusted.

/// `path` resolved lexically against a root: `./` and `.` dropped, `..` taken back. `None` when it
/// is absolute or climbs out of the root, so a file outside the plugin is never named, let alone
/// read. The root itself is `""`.
pub(crate) fn inside(path: &str) -> Option<String> {
    if path.starts_with('/') || path.contains('\\') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}
