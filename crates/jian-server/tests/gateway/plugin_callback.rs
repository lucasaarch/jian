//! The public callback a browser-connected plugin's attempt ends at: the relay sends the browser
//! back to it with `?handle=…`, and the gateway finishes the attempt by itself. The reference in
//! the path is the only bearer, so it works once, in its own tenant, for its own plugin.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, ConnectContext, ConnectFinish, ConnectMode, ConnectStart,
    HostError, NewAccount, PendingConnect, Permission, Plugin, PluginError, PluginRegistry,
    Started, ToolDef, ToolError,
};
use jian_server::{PublicUrl, Settings};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::support::{Gateway, http_bytes, http_get, http_request};

const PUBLIC: &str = "https://jian.example.com";
/// What a plugin refuses with when the handle is this; markup in it must be shown, not run.
const REFUSED: &str = "refuse";

/// A plugin connected in the browser, as the GitHub App is: the account is made from the handle
/// the relay sends back.
struct Browsy(&'static str);

impl Plugin for Browsy {
    fn id(&self) -> &'static str {
        self.0
    }
    fn name(&self) -> &'static str {
        "Browsy"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["installation"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Accounts]
    }
    fn connect_mode(&self) -> ConnectMode {
        ConnectMode::Browser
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
    fn connect_start<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectStart,
    ) -> BoxFuture<'a, Result<Started, PluginError>> {
        Box::pin(async move {
            ctx.remember(PendingConnect {
                account_ref: request.account_ref,
                verifier: None,
                return_to: request.callback_url.clone(),
                data: json!({ "name": request.name }),
            })
            .await?;
            // As if the relay sent the person straight back: the test reads where to.
            Ok(Started {
                open_url: request.callback_url,
            })
        })
    }
    fn connect_finish<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectFinish,
    ) -> BoxFuture<'a, Result<AccountRef, PluginError>> {
        Box::pin(async move {
            let pending = ctx.recall(&request.account_ref).await?.ok_or_else(|| {
                HostError::Refused("no pending connect for this reference".to_owned())
            })?;
            let handle = request.handle.unwrap_or_default();
            if handle == REFUSED {
                return Err(HostError::Refused("<b>no</b> such installation".to_owned()).into());
            }
            ctx.create_account(NewAccount {
                name: pending.data["name"].as_str().unwrap_or("x").to_owned(),
                kind: "installation".to_owned(),
                config: json!({ "externalId": handle }),
                secret: None,
            })
            .await
        })
    }
}

async fn start_gateway() -> (Gateway, jian_testkit::TwoTenants) {
    let settings = Settings {
        public_url: Some(PublicUrl::parse(PUBLIC).unwrap()),
        ..Settings::default()
    };
    let registry = PluginRegistry::new()
        .with(Arc::new(Browsy("browsy")))
        .with(Arc::new(Browsy("other")))
        .with_all(jian_plugin_echo::plugins());
    let gateway = Gateway::start_with_plugins(settings, registry).await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    (gateway, tenants)
}

/// Starts connecting `browsy` as `side` and answers the reference and the callback's path.
async fn begin(gateway: &Gateway, side: &Side) -> (String, String) {
    let body = json!({ "name": "acme", "returnTo": format!("{PUBLIC}/settings/connect") });
    let (status, text) = http_request(
        gateway.addr,
        "POST",
        "/v1/plugins/browsy/connect",
        Some(&side.owner_token),
        Some(&body.to_string()),
    )
    .await;
    assert_eq!(status, 200, "{text}");
    let started: Value = serde_json::from_str(&text).unwrap();
    let account_ref = started["accountRef"].as_str().unwrap().to_owned();
    let path = format!(
        "/v1/public/plugin-callback/browsy/{}/{account_ref}",
        side.id
    );
    assert_eq!(started["openUrl"], format!("{PUBLIC}{path}"));
    (account_ref, path)
}

/// A browser landing on `path`: the status, the head and the page.
async fn land(gateway: &Gateway, path: &str) -> (u16, String, String) {
    let (status, head, body) = http_bytes(gateway.addr, "GET", path, "", None).await;
    (status, head, String::from_utf8(body).unwrap())
}

async fn accounts(gateway: &Gateway, side: &Side) -> Vec<jian_store::ConnectorAccount> {
    gateway
        .db
        .list_connector_accounts(&side.ctx, None, 100)
        .await
        .unwrap()
        .items
}

#[tokio::test]
async fn the_callback_makes_the_account_once_and_a_replay_makes_nothing() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    let (_, path) = begin(&gateway, side).await;

    let (status, head, page) = land(&gateway, &format!("{path}?handle=4242")).await;
    assert_eq!(status, 200, "{page}");
    assert!(page.contains("Browsy is connected. You can close this tab and go back to Jian."));
    let head = head.to_ascii_lowercase();
    assert!(
        head.contains("content-type: text/html; charset=utf-8"),
        "{head}"
    );
    assert!(head.contains("cache-control: no-store"), "{head}");
    assert!(head.contains("referrer-policy: no-referrer"), "{head}");
    let made = accounts(&gateway, side).await;
    assert_eq!(made.len(), 1);
    assert_eq!(made[0].plugin, "browsy");
    assert_eq!(made[0].config["externalId"], "4242");

    let (status, _, page) = land(&gateway, &format!("{path}?handle=4243")).await;
    assert_eq!(status, 404, "{page}");
    assert_eq!(accounts(&gateway, side).await.len(), 1);
    gateway.stop().await;
}

#[tokio::test]
async fn a_callback_reference_works_only_in_its_own_tenant_and_for_its_own_plugin() {
    let (gateway, tenants) = start_gateway().await;
    for (actor, victim) in tenants.crossings() {
        let (account_ref, own_path) = begin(&gateway, victim).await;
        let (_, _, unknown) = land(
            &gateway,
            &format!(
                "/v1/public/plugin-callback/browsy/{}/never-minted?handle=1",
                actor.id
            ),
        )
        .await;
        for path in [
            format!(
                "/v1/public/plugin-callback/browsy/{}/{account_ref}",
                actor.id
            ),
            format!(
                "/v1/public/plugin-callback/other/{}/{account_ref}",
                victim.id
            ),
            format!("/v1/public/plugin-callback/browsy/nosuchtenant/{account_ref}"),
        ] {
            let (status, _, page) = land(&gateway, &format!("{path}?handle=1")).await;
            assert_eq!(status, 404, "{path}: {page}");
            // One answer for every reason, so none is told apart from a reference never minted.
            assert_eq!(page, unknown, "{path}");
        }
        assert!(accounts(&gateway, actor).await.is_empty());
        assert!(accounts(&gateway, victim).await.is_empty());

        // No branch tells a tenant that exists from one that does not: a made-up reference under
        // a real tenant answers as one under no tenant, with a handle, without one or declined.
        for query in ["?handle=1", "", "?error=access_denied"] {
            let real = land(
                &gateway,
                &format!(
                    "/v1/public/plugin-callback/browsy/{}/never-minted{query}",
                    actor.id
                ),
            )
            .await;
            let none = land(
                &gateway,
                &format!("/v1/public/plugin-callback/browsy/nosuchtenant/never-minted{query}"),
            )
            .await;
            assert_eq!((real.0, &real.2), (none.0, &none.2), "{query:?}");
        }

        // None of that spent it: its own tenant and plugin finish it.
        let (status, _, page) = land(&gateway, &format!("{own_path}?handle=7")).await;
        assert_eq!(status, 200, "{page}");
        assert!(accounts(&gateway, actor).await.is_empty());
        assert_eq!(accounts(&gateway, victim).await.len(), 1);
        for account in accounts(&gateway, victim).await {
            assert!(
                gateway
                    .db
                    .delete_connector_account(&victim.ctx, &account.id)
                    .await
                    .unwrap()
            );
        }
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_callback_without_a_handle_is_not_found_and_spends_nothing_and_an_error_spends_it() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    let (_, path) = begin(&gateway, side).await;

    // A bare visit is the not-found page of a reference never minted, and spends nothing.
    let (status, _, page) = land(&gateway, &path).await;
    let unknown = land(
        &gateway,
        &format!(
            "/v1/public/plugin-callback/browsy/{}/never-minted?handle=1",
            side.id
        ),
    )
    .await;
    assert_eq!((status, &page), (unknown.0, &unknown.2));
    assert_eq!(status, 404, "{page}");
    assert!(accounts(&gateway, side).await.is_empty());
    let (status, _, page) = land(&gateway, &format!("{path}?handle=1")).await;
    assert_eq!(status, 200, "the bare visit spent the reference: {page}");
    assert_eq!(accounts(&gateway, side).await.len(), 1);

    let (_, path) = begin(&gateway, side).await;
    let (status, _, page) = land(&gateway, &format!("{path}?error=access_denied")).await;
    assert_eq!(status, 400, "{page}");
    assert!(page.contains("declined"));
    let (status, _, _) = land(&gateway, &format!("{path}?handle=1")).await;
    assert_eq!(status, 404);
    assert_eq!(accounts(&gateway, side).await.len(), 1);
    gateway.stop().await;
}

#[tokio::test]
async fn a_plugins_refusal_is_shown_escaped_and_spends_the_reference() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    let (_, path) = begin(&gateway, side).await;

    let (status, _, page) = land(&gateway, &format!("{path}?handle={REFUSED}")).await;
    assert_eq!(status, 400, "{page}");
    assert!(
        page.contains("&lt;b&gt;no&lt;/b&gt; such installation"),
        "{page}"
    );
    assert!(!page.contains("<b>"));
    let (status, _, _) = land(&gateway, &format!("{path}?handle=1")).await;
    assert_eq!(status, 404);
    assert!(accounts(&gateway, side).await.is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn a_plugin_that_is_not_connected_in_the_browser_has_no_callback() {
    let (gateway, tenants) = start_gateway().await;
    for plugin in ["echo", "nosuchplugin"] {
        let path = format!(
            "/v1/public/plugin-callback/{plugin}/{}/anything?handle=1",
            tenants.a.id
        );
        let (status, body) = http_get(gateway.addr, &path, None).await;
        assert_eq!(status, 404, "{plugin}: {body}");
    }
    gateway.stop().await;
}

#[tokio::test]
async fn the_catalog_says_how_each_plugin_connects() {
    let (gateway, tenants) = start_gateway().await;
    let (status, text) = http_get(gateway.addr, "/v1/plugins", Some(&tenants.a.owner_token)).await;
    assert_eq!(status, 200, "{text}");
    let list: Value = serde_json::from_str(&text).unwrap();
    let mode = |id: &str| {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id)
            .map(|p| p["connectMode"].clone())
            .unwrap()
    };
    assert_eq!(mode("browsy"), "browser");
    assert_eq!(mode("echo"), "fields");
    gateway.stop().await;
}
