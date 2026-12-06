//! GitHub repository names and URLs: the only place plugins are fetched from.

/// Whether `repo` is `owner/repo` as GitHub allows them: an owner of letters, digits and `-`
/// (at most 39), a name of letters, digits, `.`, `_` and `-` (at most 100) that is not `.` or `..`.
/// The Cloud puts these in API paths, so nothing else may pass.
pub(crate) fn is_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else {
        return false;
    };
    let owner_ok = (1..=39).contains(&owner.len())
        && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let name_ok = (1..=100).contains(&name.len())
        && name != "."
        && name != ".."
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    owner_ok && name_ok
}

/// Whether `reference` can be a git ref: what `git check-ref-format` refuses (spaces, `~^:?*[\`,
/// `..`, `@{`, a leading `-` or `/`) is refused, so it is safe in a URL path.
pub(crate) fn is_reference(reference: &str) -> bool {
    !reference.is_empty()
        && reference.len() <= 255
        && !reference.starts_with(['-', '/'])
        && !reference.ends_with(['/', '.'])
        && !reference.contains("..")
        && !reference.contains("//")
        && !reference.contains("@{")
        && !reference
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\#%".contains(c))
}

/// `https://github.com/<owner>/<repo>(.git)?(/tree/<ref>)?`, with an optional trailing `/`, as
/// the repository and the ref the URL names. Any other host, scheme or shape is `None`.
pub(crate) fn url_repo(url: &str) -> Option<(String, Option<String>)> {
    let rest = url.strip_prefix("https://github.com/")?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let mut parts = rest.splitn(3, '/');
    let owner = parts.next()?;
    let name = parts.next()?;
    let name = name.strip_suffix(".git").unwrap_or(name);
    let repo = format!("{owner}/{name}");
    if !is_repo(&repo) {
        return None;
    }
    match parts.next() {
        None => Some((repo, None)),
        Some(tail) => {
            let reference = tail.strip_prefix("tree/")?;
            is_reference(reference).then(|| (repo, Some(reference.to_owned())))
        }
    }
}
