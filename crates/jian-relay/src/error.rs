use jian_protocol::relay::ProviderId;

/// What can go wrong in the relay.
///
/// No variant carries a key, a token or a connection URL, so a message is safe to log.
#[derive(Debug, thiserror::Error)]
pub enum RelayError {
    /// The relay's database could not be reached.
    #[error("cannot connect to the relay database: {0}")]
    Connect(#[source] sqlx::Error),
    /// A relay migration failed, was edited after it was applied, or is missing.
    #[error("the relay migrations failed: {0}")]
    Migration(#[source] sqlx::migrate::MigrateError),
    /// A query failed.
    #[error("cannot {action}: {source}")]
    Query {
        /// What was being done, such as `issue a key`.
        action: &'static str,
        /// The database's reason.
        source: sqlx::Error,
    },
    /// A stored row does not hold what the schema promises, such as an id of another shape.
    #[error("row {id} has an invalid {what}")]
    Corrupt {
        /// The column that is wrong.
        what: &'static str,
        /// The row's id.
        id: String,
    },
    /// The system's random source failed.
    #[error("the system random source failed")]
    Random,
    /// The relay has no app configured for this provider.
    #[error("no app is configured for provider {0}")]
    UnknownProvider(ProviderId),
    /// The provider does not do what was asked, such as minting an access token.
    #[error("the provider does not support {operation}")]
    Unsupported {
        /// What was asked.
        operation: &'static str,
    },
    /// The person did not prove access to the external id during the sign-in.
    #[error("access to the external id was not proven")]
    AccessNotProven,
    /// The provider says the refresh token is no longer valid.
    #[error("the refresh token is no longer valid")]
    RefreshInvalid,
    /// A webhook did not verify: a bad signature, a stale timestamp or a malformed body.
    #[error("the webhook was refused: {0}")]
    WebhookRefused(String),
    /// The provider's service failed or answered something unusable.
    #[error("provider {provider} failed: {reason}")]
    Provider {
        /// The provider.
        provider: ProviderId,
        /// What went wrong, without any secret.
        reason: String,
    },
}

impl RelayError {
    pub(crate) fn query(action: &'static str) -> impl FnOnce(sqlx::Error) -> Self {
        move |source| Self::Query { action, source }
    }
}
