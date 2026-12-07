//! A connect's host with a scripted relay that runs the App's install.

use std::collections::HashMap;
use std::sync::Mutex;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountId, AccountRef, ConnectContext, ConnectHost, HostError, HttpRequest, HttpResponse,
    NewAccount, PendingConnect, RelayCall,
};
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};

use super::{EXCHANGE_PATH, INSTALLATION, START_PATH, refusal};

/// A connect's host: the pending connects, the accounts it made and a scripted relay that runs
/// the App's install. The relay checks the PKCE verifier against the challenge the start sent,
/// and a handle works once, as the real one does.
pub struct ConnectFake {
    pub pending: Mutex<HashMap<String, PendingConnect>>,
    /// The accounts made, with their vault secret.
    pub accounts: Mutex<Vec<(AccountRef, Option<String>)>>,
    pub relay_calls: Mutex<Vec<(String, Value)>>,
    /// The challenge of the last start, by account ref.
    pub challenges: Mutex<HashMap<String, String>>,
    /// The handles the relay would accept, each once, and the installation each proves.
    pub handles: Mutex<HashMap<String, Value>>,
    pub no_relay: Mutex<bool>,
}

pub const AUTHORIZE_URL: &str = "https://github.com/apps/jian/installations/new?state=signed";

impl ConnectFake {
    pub fn new() -> Self {
        let installed = json!({
            "external": {
                "id": INSTALLATION.to_string(),
                "label": "acme",
                "data": { "accountLogin": "acme", "accountType": "Organization" },
            }
        });
        Self {
            pending: Mutex::default(),
            accounts: Mutex::default(),
            relay_calls: Mutex::default(),
            challenges: Mutex::default(),
            handles: Mutex::new(HashMap::from([("hnd_acme".to_owned(), installed)])),
            no_relay: Mutex::new(false),
        }
    }

    pub fn ctx(&self) -> ConnectContext<'_> {
        ConnectContext::new(self, jian_plugin_github::permissions())
    }

    fn exchange(&self, body: &Value) -> Result<Value, HostError> {
        let verifier = body["codeVerifier"].as_str().unwrap_or_default();
        let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, verifier.as_bytes()));
        let started = self
            .challenges
            .lock()
            .unwrap()
            .values()
            .any(|c| *c == challenge);
        let handle = body["handle"].as_str().unwrap_or_default();
        let found = self.handles.lock().unwrap().remove(handle);
        match found {
            Some(exchanged) if started => Ok(exchanged),
            Some(_) => Err(refusal("access_not_proven", "the verifier does not match")),
            None => Err(refusal("handle_expired", "the handle is unknown or used")),
        }
    }
}

impl ConnectHost for ConnectFake {
    fn create_account(&self, new: NewAccount) -> BoxFuture<'_, Result<AccountRef, HostError>> {
        Box::pin(async move {
            let mut accounts = self.accounts.lock().unwrap();
            // As the store does for a plugin with unique account names.
            if accounts.iter().any(|(a, _)| a.name == new.name) {
                return Err(HostError::NameTaken);
            }
            let account = AccountRef {
                id: AccountId::new(format!("cna_{}", accounts.len() + 1)),
                plugin: "github".to_owned(),
                kind: new.kind,
                name: new.name,
                config: new.config,
            };
            let secret = new.secret.map(|s| s.expose().to_owned());
            accounts.push((account.clone(), secret));
            Ok(account)
        })
    }

    fn remember(&self, pending: PendingConnect) -> BoxFuture<'_, Result<(), HostError>> {
        Box::pin(async move {
            self.pending
                .lock()
                .unwrap()
                .insert(pending.account_ref.clone(), pending);
            Ok(())
        })
    }

    fn recall<'a>(
        &'a self,
        account_ref: &'a str,
    ) -> BoxFuture<'a, Result<Option<PendingConnect>, HostError>> {
        Box::pin(async move { Ok(self.pending.lock().unwrap().remove(account_ref)) })
    }

    fn http(&self, _request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async {
            Err(HostError::Refused(
                "a connect sends nothing to GitHub".to_owned(),
            ))
        })
    }

    fn relay(&self, call: RelayCall) -> BoxFuture<'_, Result<Value, HostError>> {
        Box::pin(async move {
            let mut body = call.body;
            if call.path == START_PATH {
                body["tenant"] = json!("tenant-a");
            }
            self.relay_calls
                .lock()
                .unwrap()
                .push((call.path.clone(), body.clone()));
            if *self.no_relay.lock().unwrap() {
                return Err(HostError::RelayNotConfigured);
            }
            match call.path.as_str() {
                START_PATH => {
                    self.challenges.lock().unwrap().insert(
                        body["accountRef"].as_str().unwrap().to_owned(),
                        body["codeChallenge"].as_str().unwrap().to_owned(),
                    );
                    Ok(json!({ "authorizeUrl": AUTHORIZE_URL }))
                }
                EXCHANGE_PATH => self.exchange(&body),
                _ => Err(HostError::Refused("not a relay call of github".to_owned())),
            }
        })
    }
}
