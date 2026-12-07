//! The echo plugin's connect flow, run end to end against an in-memory host.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::HashMap;
use std::sync::Mutex;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountId, AccountRef, ConnectContext, ConnectFinish, ConnectHost, ConnectStart, HostError,
    HttpRequest, HttpResponse, NewAccount, PendingConnect, Plugin,
};
use jian_plugin_echo::Echo;
use serde_json::json;

#[derive(Default)]
struct MemoryHost {
    pending: Mutex<HashMap<String, PendingConnect>>,
}

impl ConnectHost for MemoryHost {
    fn create_account(&self, new: NewAccount) -> BoxFuture<'_, Result<AccountRef, HostError>> {
        Box::pin(async move {
            Ok(AccountRef {
                id: AccountId::new("acc-1"),
                plugin: "echo".to_owned(),
                kind: new.kind,
                name: new.name,
                config: new.config,
            })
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
        Box::pin(async { Err(HostError::Failed("no network in a test".to_owned())) })
    }
}

#[tokio::test]
async fn echo_connects_end_to_end() {
    let host = MemoryHost::default();
    let ctx = ConnectContext::new(&host, Echo.permissions());

    let started = Echo
        .connect_start(
            &ctx,
            ConnectStart {
                account_ref: "ref-1".to_owned(),
                name: "My echo".to_owned(),
                return_to: "https://gw.example/panel".to_owned(),
                callback_url: "https://gw.example/v1/public/plugin-callback/echo/acme/ref-1"
                    .to_owned(),
                settings: json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        started.open_url,
        "https://gw.example/panel?state=ref-1&handle=echo"
    );
    assert!(host.pending.lock().unwrap().contains_key("ref-1"));

    let account = Echo
        .connect_finish(
            &ctx,
            ConnectFinish {
                account_ref: "ref-1".to_owned(),
                handle: Some("echo".to_owned()),
                params: json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(account.name, "My echo");
    assert!(host.pending.lock().unwrap().is_empty());
}
