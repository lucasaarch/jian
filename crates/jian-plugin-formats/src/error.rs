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
}
