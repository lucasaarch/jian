//! The formats of Claude Code's and Codex's plugin marketplaces, read into Jian's terms.
//!
//! Marketplace files become a [`Marketplace`] of entries, each with where its plugin's files are.
//! A plugin's files ([`FileTree`]) become a [`Bundle`] ([`read_plugin`]): its skills, its remote
//! MCP servers with the [`Field`]s they ask the owner for, and the parts Jian does not support,
//! each with the reason. Nothing of a plugin is run or expanded: `${…}` placeholders are kept as
//! written. A skill also lists the tools of those apps it names ([`mentions`]) and which of them
//! Jian has nothing for ([`COUNTERPARTS`]). [`validate`] bounds a bundle ([`Limits`]) and checks
//! its hash; the Cloud runs it before serving one and the gateway again on receipt. The JSON
//! bodies between them are [`MarketplaceSnapshot`], [`PluginSnapshot`] and [`CloudError`], and
//! [`parse_repo`] reads the repository an owner types to add a marketplace.
//!
//! This crate does no IO: no network, files, clock or environment. It takes file contents and
//! returns typed values. The Cloud fetches the files from GitHub and calls it; the gateway uses its
//! types for what the Cloud sends.

mod bundle;
mod counterparts;
mod error;
mod fields;
mod github;
mod limits;
mod manifest;
mod marketplace;
mod package;
mod paths;
mod servers;
mod skills;
mod tree;
mod wire;

pub use bundle::{Bundle, Display, Skill, Unsupported, UnsupportedKind, read_plugin};
pub use counterparts::{COUNTERPARTS, Counterpart, FOREIGN_TOOLS, mentions};
pub use error::FormatError;
pub use fields::Field;
pub use limits::{Limits, check_marketplace, validate};
pub use marketplace::{Entry, EntrySource, MARKETPLACE_FILES, Marketplace, parse_marketplace};
pub use package::{PackageFile, PluginPackage, portable_package_path};
pub use servers::{API_KEY_FIELD, Header, KeyScheme, OAuthClient, Server, ServerAuth};
pub use tree::FileTree;
pub use wire::{CloudError, CloudErrorCode, MarketplaceSnapshot, PluginSnapshot, parse_repo};
