//! A plugin's files, in memory.

use std::collections::BTreeMap;

/// A plugin's text files, keyed by their path from the plugin's root, `/`-separated. The caller
/// (the Cloud) puts in every text file under that root; nothing here reads a disk.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileTree(BTreeMap<String, String>);

impl FileTree {
    /// The tree of these `(path, text)` files. A path given twice keeps its last text.
    pub fn new(files: impl IntoIterator<Item = (String, String)>) -> Self {
        Self(files.into_iter().collect())
    }

    /// The text of the file at `path`.
    pub fn get(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }

    /// Every file's path, sorted.
    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    /// The files under the directory `dir` (`""` is the root), with their paths from it.
    pub(crate) fn under<'a>(&'a self, dir: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> {
        self.0.iter().filter_map(move |(path, text)| {
            let rest = if dir.is_empty() {
                Some(path.as_str())
            } else {
                path.strip_prefix(dir)?.strip_prefix('/')
            };
            rest.map(|rest| (rest, text.as_str()))
        })
    }
}
