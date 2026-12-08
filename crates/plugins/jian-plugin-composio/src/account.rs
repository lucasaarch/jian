//! The owner's project key goes to the vault and the opaque user ID stays in account settings.

use std::time::Duration;

use jian_plugin_api::{
    AccountDetails, AccountEdit, AccountRef, ConnectContext, ConnectField, ConnectFinish,
    ConnectStart, HostError, NewAccount, PendingConnect, PluginError, Secret, Started,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::api::Host;
use crate::state;

use crate::error::Error;

const KEY_FIELD: &str = "apiKey";
const MAX_KEY_BYTES: usize = 1024;
const VALIDATION_TIMEOUT: Duration = Duration::from_secs(15);
pub(crate) const KIND: &str = "token";

#[derive(Deserialize, Serialize)]
pub(crate) struct Config {
    pub(crate) user_id: String,
    // A failed edit is rolled back by the host. Every key change gets its own generation so
    // a previous attempt's catalog and diagnostics cannot be reused for a corrected edit.
    pub(crate) generation: String,
}

impl Config {
    pub(crate) fn read(value: &Value) -> Result<Self, Error> {
        let config: Self = serde_json::from_value(value.clone()).map_err(|_| Error::Config)?;
        if !config.user_id.starts_with("jian_")
            || !id_suffix(&config.user_id[5..])
            || !id_suffix(&config.generation)
        {
            return Err(Error::Config);
        }
        Ok(config)
    }

    fn into_value(self) -> Result<Value, Error> {
        serde_json::to_value(self).map_err(|_| Error::Config)
    }
}

fn id_suffix(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn random_id() -> Result<String, Error> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| Error::Random)?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

pub(crate) fn field() -> ConnectField {
    ConnectField {
        key: KEY_FIELD,
        label: "Project API key",
        secret: true,
        optional: false,
        help: "Use a Composio project API key with Session management and Session tool execution access.",
        help_url: Some("https://docs.composio.dev/reference/authenticating-to-composio"),
    }
}

pub(crate) fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY_BYTES && key.bytes().all(|byte| byte.is_ascii_graphic())
}

fn typed_key(settings: &Value) -> Result<Option<&str>, Error> {
    match settings.get(KEY_FIELD) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(key)) => {
            let key = key.trim();
            if key.is_empty() {
                Ok(None)
            } else if valid_key(key) {
                Ok(Some(key))
            } else {
                Err(Error::Key)
            }
        }
        _ => Err(Error::Key),
    }
}

pub(crate) fn new(name: &str, settings: &Value) -> Result<NewAccount, Error> {
    let key = typed_key(settings)?.ok_or(Error::Key)?;
    let config = Config {
        user_id: format!("jian_{}", random_id()?),
        generation: random_id()?,
    };
    Ok(NewAccount {
        name: name.to_owned(),
        kind: KIND.to_owned(),
        config: config.into_value()?,
        secret: Some(Secret::new(key)),
    })
}

pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let made = new(&request.name, &request.settings)?;
    let key = made.secret.ok_or(Error::Key)?;
    let config = Config::read(&made.config)?;
    // The field dialog calls finish directly. Validate the project and its catalog before the
    // host can make an account, and keep the key in the pending vault entry between requests.
    drop(
        tokio::time::timeout(
            VALIDATION_TIMEOUT,
            state::discover(Host::Connect(ctx), &config, &key),
        )
        .await
        .map_err(|_| Error::Timeout)??,
    );
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(key),
        return_to: request.return_to.clone(),
        data: json!({ "name": made.name, "config": made.config }),
    })
    .await
    .map_err(|_| Error::Save)?;
    Ok(Started {
        open_url: request.return_to,
    })
}

pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await
        .map_err(|_| Error::Save)?
        .ok_or(Error::Pending)?;
    let name = pending
        .data
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .ok_or(Error::Pending)?;
    let config = Config::read(pending.data.get("config").ok_or(Error::Pending)?)?;
    let secret = pending.verifier.filter(|key| valid_key(key.expose()));
    if secret.is_none() {
        return Err(Error::Pending.into());
    }
    ctx.create_account(NewAccount {
        name: name.to_owned(),
        kind: KIND.to_owned(),
        config: config.into_value()?,
        secret,
    })
    .await
    .map_err(|error| match error {
        PluginError::Host(HostError::NameTaken) => error,
        _ => Error::Save.into(),
    })
}

pub(crate) fn edit(
    current: &AccountRef,
    secret: Option<&Secret>,
    settings: &Value,
) -> Result<AccountEdit, Error> {
    let mut config = Config::read(&current.config)?;
    let previous = secret.map(Secret::expose);
    let key = typed_key(settings)?.or(previous).ok_or(Error::Key)?;
    if !valid_key(key) {
        return Err(Error::Key);
    }
    let changed = previous != Some(key);
    if changed {
        config.generation = random_id()?;
    }
    Ok(AccountEdit {
        config: config.into_value()?,
        secret: Some(Secret::new(key)),
        try_it: changed,
    })
}

pub(crate) fn details(account: &AccountRef, secret: Option<&Secret>) -> AccountDetails {
    let broken = Config::read(&account.config)
        .err()
        .or_else(|| (!secret.is_some_and(|key| valid_key(key.expose()))).then_some(Error::Vault));
    AccountDetails {
        broken: broken.map(|error| error.to_string()),
        ..AccountDetails::default()
    }
}
