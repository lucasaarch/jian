//! The formats of Claude Code's and Codex's plugin marketplaces, read into Jian's terms.
//!
//! Marketplace files become a [`Marketplace`] of entries, each with where its plugin's files are.
//!
//! This crate does no IO: no network, files, clock or environment. It takes file contents and
//! returns typed values. The Cloud fetches the files from GitHub and calls it; the gateway uses its
//! types for what the Cloud sends.

mod error;
mod github;
mod marketplace;
mod paths;

pub use error::FormatError;
pub use marketplace::{Entry, EntrySource, MARKETPLACE_FILES, Marketplace, parse_marketplace};
