use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::FilesOpName;

/// Why a file operation was refused, in words the agent can act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "kebab-case")]
pub enum FilesProblem {
    /// The path does not exist.
    Missing,
    /// The path is not a regular file.
    NotFile,
    /// The path is not a directory.
    NotDirectory,
    /// The file is not text.
    Binary,
    /// The file is over the size the operation allows.
    TooLarge,
    /// The file changed since the writer read it.
    Changed,
    /// The file exists and the write required it not to.
    Exists,
    /// The path is one the worker keeps to itself (its credentials), or leaves a repository.
    Refused,
    /// The path is not inside a git repository.
    NotRepository,
    /// Anything else; `message` says what.
    Failed,
}

/// The answer to a [`super::FilesOp`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FilesAnswer {
    /// The operation succeeded.
    Done(FilesDone),
    /// The operation was refused or failed.
    Failed(FilesFailure),
}

/// A refused or failed operation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct FilesFailure {
    /// The request's, so the gateway can match the two.
    pub op: FilesOpName,
    /// The class of problem.
    pub problem: FilesProblem,
    /// What happened, in words an agent can act on.
    pub message: String,
}

/// What a directory entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    /// A regular file.
    File,
    /// A directory.
    Directory,
    /// A symbolic link, not followed.
    Symlink,
    /// A device, socket or anything else.
    Other,
}

/// One entry of a directory listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
pub struct ListEntry {
    /// The entry's file name.
    pub name: String,
    /// What it is.
    pub kind: EntryKind,
}

fn first_line() -> usize {
    1
}

/// One file an edit changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct EditedFile {
    /// The path, as the request gave it.
    pub path: String,
    /// The new modification time, in milliseconds since the epoch.
    pub mtime_ms: f64,
    /// The occurrences replaced; 0 for a file created.
    pub replaced: usize,
    /// The file did not exist before.
    pub created: bool,
}

/// A successful answer; `op` repeats the request's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum FilesDone {
    /// The file's text.
    Read {
        /// The content.
        text: String,
        /// The modification time, in milliseconds since the epoch.
        mtime_ms: f64,
        /// The file's size, in bytes.
        #[ts(type = "number")]
        bytes: u64,
        /// The line the text starts at (1-based).
        #[serde(default = "first_line")]
        first_line: usize,
        /// The lines the whole file has.
        #[serde(default)]
        total_lines: usize,
    },
    /// The files were changed.
    Edit {
        /// One per file, in the request's order.
        files: Vec<EditedFile>,
    },
    /// The file was written.
    Write {
        /// The new modification time, in milliseconds since the epoch.
        mtime_ms: f64,
        /// The bytes written.
        #[ts(type = "number")]
        bytes: u64,
        /// The file did not exist before.
        created: bool,
    },
    /// The directory's entries.
    List {
        /// The entries, up to the request's limit.
        entries: Vec<ListEntry>,
        /// There were more than the limit or the size budget allowed.
        truncated: bool,
    },
    /// The paths that matched.
    Find {
        /// The paths found.
        files: Vec<String>,
        /// There were more than the limit or the size budget allowed.
        truncated: bool,
    },
    /// Lines as `rg --no-heading` prints them.
    Search {
        /// The lines found.
        matches: Vec<String>,
        /// There were more than the limit or the size budget allowed.
        truncated: bool,
    },
    /// The file's bytes.
    ReadBytes {
        /// The content, base64 encoded.
        base64: String,
        /// The file's size, in bytes.
        #[ts(type = "number")]
        bytes: u64,
    },
    /// The file was written from base64.
    WriteBytes {
        /// The bytes written.
        #[ts(type = "number")]
        bytes: u64,
    },
    /// Raw `git status --porcelain=v1 -z` and `git diff --name-status -z`, for the gateway's
    /// parsers.
    GitStatus {
        /// The repository's top-level directory.
        top: String,
        /// The pathspecs the status was limited to, relative to `top`.
        filters: Vec<String>,
        /// The raw status output.
        status: String,
        /// The raw diff output, when the request named a commit.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diff: Option<String>,
    },
    /// The two sides of one file.
    GitFile {
        /// The file at the commit; null when it did not exist there.
        before: Option<String>,
        /// The file on disk; null when it does not exist.
        after: Option<String>,
        /// The file is not text, so both sides are null.
        #[serde(default)]
        binary: bool,
    },
    /// The common ancestor.
    MergeBase {
        /// Its full commit id.
        sha: String,
    },
}
