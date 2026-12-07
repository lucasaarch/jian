//! The crate's one error type.

/// Why a marketplace or a plugin could not be read. The `Display` is what the owner is shown.
#[derive(Debug, thiserror::Error)]
pub enum FormatError {
    /// The repository has neither marketplace file.
    #[error(
        "the repository has no marketplace file (.claude-plugin/marketplace.json or .agents/plugins/marketplace.json)"
    )]
    NoMarketplace,
    /// A file is not JSON, or not the JSON its format asks for.
    #[error("{file} is not valid: {message}")]
    Json {
        /// The file's path in its repository or plugin.
        file: String,
        /// What is wrong with it.
        message: String,
    },
    /// A file, a plugin or a marketplace is over a bound of [`Limits`](crate::Limits).
    #[error("{what} is over the limit of {limit}")]
    TooLarge {
        /// What is too large.
        what: String,
        /// The bound it is over: bytes, files or plugins.
        limit: usize,
    },
    /// A plugin or skill name, or a skill file's path, that Jian does not take.
    #[error("{name} is not a valid name: use lowercase letters, digits and dashes")]
    BadName {
        /// The name or path as given.
        name: String,
    },
    /// A server whose URL is not https.
    #[error("the server {server} is not reached over https")]
    NotHttps {
        /// The server's name.
        server: String,
    },
    /// The bundle's `hash` is not the hash of its content: it changed on the way.
    #[error("the plugin's content does not match its hash")]
    HashMismatch,
    /// A package file has an unsafe path, an unsupported encoding, or conflicts with another file.
    #[error("invalid plugin package file: {path}")]
    PackageFile {
        /// The path that cannot be installed.
        path: String,
    },
    /// What the owner typed is not a GitHub repository Jian can read.
    #[error(
        "{input} is not a GitHub repository: use owner/repo, owner/repo@ref or a github.com URL"
    )]
    BadRepo {
        /// What was typed.
        input: String,
    },
}
