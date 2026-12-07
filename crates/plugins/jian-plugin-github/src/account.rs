//! Choosing the account that owns a repository, and what a person may change on one.

use jian_plugin_api::{AccountRef, AccountSettings, AgentId, HostError, PluginError};
use serde_json::Value;

use crate::{GITHUB_ID, KIND_INSTALLATION};

/// The account that owns `repo` (`owner/name`). Several installations are several accounts, each
/// on a user or organization, so the owner says which one to call: the installation on exactly
/// that login. `None` when there is none, and the caller says so rather than trying another's
/// token.
pub fn owner_of<'a>(accounts: &'a [AccountRef], repo: &str) -> Option<&'a AccountRef> {
    let owner = repo.split_once('/')?.0;
    accounts.iter().find(|account| {
        account.plugin == GITHUB_ID
            && account.kind == KIND_INSTALLATION
            && account.config["login"]
                .as_str()
                .is_some_and(|login| login.eq_ignore_ascii_case(owner))
    })
}

/// What a person may change on an installation account: `reviewAgent`, the agent that reviews
/// what the service says was opened or pushed to (`null` or an empty id stops reviews on their
/// own), and nothing else. The rest of `current` is kept.
pub fn changed_settings(current: &Value, patch: &Value) -> Result<AccountSettings, PluginError> {
    let only_review_agent = patch
        .as_object()
        .is_some_and(|map| map.len() == 1 && map.contains_key("reviewAgent"));
    if !only_review_agent {
        return Err(PluginError::Host(HostError::Refused(
            "the only setting that can be changed is reviewAgent".to_owned(),
        )));
    }
    let agent = patch["reviewAgent"].as_str().filter(|id| !id.is_empty());
    let mut config = current.clone();
    if let Some(map) = config.as_object_mut() {
        match agent {
            Some(agent) => {
                map.insert("reviewAgent".to_owned(), agent.into());
            }
            None => {
                map.remove("reviewAgent");
            }
        }
    }
    Ok(AccountSettings {
        config,
        agents: agent.map(AgentId::new).into_iter().collect(),
    })
}
