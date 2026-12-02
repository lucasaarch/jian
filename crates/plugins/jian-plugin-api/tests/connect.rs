//! The connect flow on its own: the doors a plugin's connect context opens, the one-time pending
//! connect, and the default of a plugin that has no connect flow.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::HashMap;
use std::sync::Mutex;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountId, AccountRef, ConnectContext, ConnectFinish, ConnectHost,
    ConnectStart, HostError, HttpRequest, HttpResponse, NewAccount, PendingConnect, Permission,
    Plugin, PluginError, Secret, ToolDef, ToolError,
};
use serde_json::{Value, json};

/// A connect host that keeps everything in memory.
#[derive(Default)]
struct MemoryHost {
    pending: Mutex<HashMap<String, PendingConnect>>,
    created: Mutex<Vec<String>>,
}

impl ConnectHost for MemoryHost {
    fn create_account(&self, new: NewAccount) -> BoxFuture<'_, Result<AccountRef, HostError>> {
        Box::pin(async move {
            self.created.lock().unwrap().push(new.name.clone());
            Ok(AccountRef {
                id: AccountId::new("acc-1"),
                plugin: "probe".to_owned(),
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
        Box::pin(async move { Err(HostError::Failed("no network in a test".to_owned())) })
    }
}

/// A plugin that implements connect but declares no permissions.
struct Bare;

impl Plugin for Bare {
    fn id(&self) -> &'static str {
        "bare"
    }
    fn name(&self) -> &'static str {
        "Bare"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[]
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        Vec::new()
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
    fn connect_finish<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectFinish,
    ) -> BoxFuture<'a, Result<AccountRef, PluginError>> {
        Box::pin(async move {
            ctx.create_account(NewAccount {
                name: request.account_ref,
                kind: "token".to_owned(),
                config: json!({}),
                secret: Some(Secret::new("s")),
            })
            .await
        })
    }
}

fn start() -> ConnectStart {
    ConnectStart {
        account_ref: "ref-1".to_owned(),
        name: "Mine".to_owned(),
        return_to: "https://gw.example/panel".to_owned(),
        settings: json!({}),
    }
}

fn finish() -> ConnectFinish {
    ConnectFinish {
        account_ref: "ref-1".to_owned(),
        handle: None,
        params: json!({}),
    }
}

#[tokio::test]
async fn connect_start_without_the_permission_is_refused() {
    let host = MemoryHost::default();
    let ctx = ConnectContext::new(&host, Bare.permissions());
    let result = Bare.connect_finish(&ctx, finish()).await;
    assert!(matches!(
        result,
        Err(PluginError::NotPermitted(Permission::Accounts))
    ));
    assert!(host.created.lock().unwrap().is_empty());
}

#[tokio::test]
async fn recall_is_one_time() {
    let host = MemoryHost::default();
    let ctx = ConnectContext::new(&host, &[]);
    ctx.remember(PendingConnect {
        account_ref: "ref-1".to_owned(),
        verifier: Some(Secret::new("v")),
        return_to: "https://gw.example/panel".to_owned(),
        data: json!({}),
    })
    .await
    .unwrap();
    let first = ctx.recall("ref-1").await.unwrap();
    assert_eq!(first.unwrap().return_to, "https://gw.example/panel");
    assert!(ctx.recall("ref-1").await.unwrap().is_none());
}

#[tokio::test]
async fn a_plugin_without_connect_answers_unsupported() {
    let host = MemoryHost::default();
    let ctx = ConnectContext::new(&host, &[]);
    assert!(matches!(
        Bare.connect_start(&ctx, start()).await,
        Err(PluginError::Unsupported)
    ));
}
