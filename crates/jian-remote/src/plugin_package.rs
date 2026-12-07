//! Stores inert marketplace packages on the machine, with one directory per content version.

use std::fs::{self, OpenOptions};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use jian_plugin_formats::{FormatError, Limits, PluginPackage};

/// Why a package could not be made ready on the worker.
#[derive(Debug, thiserror::Error)]
pub enum PackageError {
    /// The package is malformed or exceeds the worker's limits.
    #[error(transparent)]
    Format(#[from] FormatError),
    /// The machine could not write the plugin files.
    #[error("could not store plugin files: {0}")]
    Io(#[from] io::Error),
}

/// Store the validated package under a worker-owned directory outside the project. Return its
/// complete directory. Concurrent transfers of the same files share the result.
pub fn materialize(
    root: &Path,
    expected_hash: &str,
    package: &PluginPackage,
) -> Result<PathBuf, PackageError> {
    let hash = package.validate_and_hash(&Limits::DEFAULT)?;
    if hash != expected_hash {
        return Err(FormatError::HashMismatch.into());
    }
    fs::create_dir_all(root)?;
    let destination = root.join(hash);
    if ready_directory(&destination)? {
        return Ok(destination);
    }
    let stage = tempfile::Builder::new()
        .prefix(".plugin-")
        .tempdir_in(root)?;
    for (relative, file) in &package.files {
        let path = stage.path().join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let bytes = STANDARD
            .decode(&file.content)
            .map_err(|_| FormatError::PackageFile {
                path: relative.clone(),
            })?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(if file.executable { 0o700 } else { 0o600 });
        }
        options.open(path)?.write_all(&bytes)?;
    }
    match fs::rename(stage.path(), &destination) {
        Ok(()) => Ok(destination),
        Err(_) if ready_directory(&destination)? => Ok(destination),
        Err(failure) => Err(failure.into()),
    }
}

/// Whether a version is already installed. A hash from a task is never used as a path until
/// validated, even for the read-only cache check.
pub(crate) fn cached(root: &Path, hash: &str) -> io::Result<bool> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid plugin package hash",
        ));
    }
    ready_directory(&root.join(hash))
}

fn ready_directory(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_dir() => Ok(true),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "the plugin path is occupied",
        )),
        Err(failure) if failure.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(failure) => Err(failure),
    }
}
