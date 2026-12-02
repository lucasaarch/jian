//! What an agent is set up with: the JSON bodies of `/v1/agents/{id}/model` and
//! `/v1/agents/{id}/machine`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The provider account and model an agent answers with, and how. Account and model absent: the
/// workspace default.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentModelView {
    /// The provider account, by id.
    pub account_id: Option<String>,
    /// The provider's id of the model.
    pub model: Option<String>,
    /// How hard it thinks: one of the model's `reasoningEfforts`. `null` leaves it to the gateway.
    pub effort: Option<String>,
    /// Faster answers at the vendor's higher price, for a model that is `fast`.
    pub fast: bool,
}

/// `PUT /v1/agents/{id}/model`. Account and model, or both `null` to go back to the default.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetAgentModelRequest {
    /// The provider account, by id.
    pub account_id: Option<String>,
    /// The provider's id of the model.
    pub model: Option<String>,
    /// How hard it thinks: one of the model's `reasoningEfforts`. `null` leaves it to the gateway.
    #[serde(default)]
    pub effort: Option<String>,
    /// Faster answers at the vendor's higher price. Ignored by a model that is not `fast`.
    #[serde(default)]
    pub fast: bool,
}
