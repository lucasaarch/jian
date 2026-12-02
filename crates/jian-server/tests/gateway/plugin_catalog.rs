//! What a plugin declares about itself, through the generic routes: the catalog of plugins, the
//! accounts of one plugin with how each is reached and whether it works, and a change to one that
//! is tried and taken back when it fails. The gateway knows no service: a stub plugin stands in.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountDetails, AccountEdit, AccountRef, ConnectField, HostError, NewAccount,
    Permission, Plugin, PluginError, PluginRegistry, Secret, ToolDef, ToolError,
};
use jian_store::ConnectorAccountId;
use serde_json::{Value, json};

use super::plugin_items::call;
use super::support::{Gateway, start_with_registry};

/// A plugin with a word as its secret: `broken` in the settings is an account that cannot be
/// reached, and `later` one that waits for its person to sign in.
struct Notes;

impl Plugin for Notes {
    fn id(&self) -> &'static str {
        "notes"
    }
    fn name(&self) -> &'static str {
        "Notes"
    }
    fn description(&self) -> &'static str {
        "Keeps notes for every agent."
    }
    fn connect_fields(&self) -> Vec<ConnectField> {
        vec![ConnectField {
            key: "word",
            label: "Word",
            secret: true,
            optional: false,
            help: "Any word.",
            help_url: Some("https://notes.example.test/words"),
        }]
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["word"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Secret]
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        vec![ToolDef {
            name: "read_note",
            description: "Reads a note.".to_owned(),
            input_schema: json!({ "type": "object" }),
            read_only: true,
            machine: false,
            keywords: &[],
        }]
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
    fn prepare<'a>(&'a self, ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            if ctx.account().config["broken"] == json!(true) {
                Err("the notes service did not answer".to_owned())
            } else {
                Ok(())
            }
        })
    }
    fn new_account(&self, name: &str, settings: &Value) -> Result<NewAccount, PluginError> {
        Ok(NewAccount {
            name: name.to_owned(),
            kind: "word".to_owned(),
            config: json!({ "broken": settings["broken"] == json!(true) }),
            secret: Some(Secret::new(settings["word"].as_str().unwrap_or("hello"))),
        })
    }
    fn account_details(&self, account: &AccountRef, secret: Option<&Secret>) -> AccountDetails {
        AccountDetails {
            shown: json!({ "words": secret.map_or(0, |s| s.expose().len()) }),
            needs_sign_in: account.config["later"] == json!(true),
            broken: None,
        }
    }
    fn edit_account(
        &self,
        current: &AccountRef,
        secret: Option<&Secret>,
        _name: &str,
        settings: &Value,
    ) -> Result<AccountEdit, PluginError> {
        // A blank word keeps the one the account has.
        let word = match settings["word"].as_str() {
            Some(word) => word.to_owned(),
            None => secret
                .map(|s| s.expose().to_owned())
                .ok_or_else(|| PluginError::Host(HostError::Refused("no word to keep".into())))?,
        };
        let mut config = current.config.clone();
        config["broken"] = json!(settings["broken"] == json!(true));
        Ok(AccountEdit {
            config,
            secret: Some(Secret::new(word)),
            try_it: true,
        })
    }
}

async fn start() -> (Gateway, jian_testkit::TwoTenants) {
    start_with_registry(
        jian_server::Settings::default(),
        PluginRegistry::new().with(Arc::new(Notes)),
    )
    .await
}

#[tokio::test]
async fn the_catalog_says_what_each_plugin_declares() {
    let (gateway, tenants) = start().await;
    let (status, catalog) =
        call(&gateway, "GET", "/v1/plugins", &tenants.a.owner_token, None).await;
    assert_eq!(status, 200, "{catalog}");
    let notes = &catalog["items"][0];
    assert_eq!(notes["id"], "notes");
    assert_eq!(notes["name"], "Notes");
    assert_eq!(notes["description"], "Keeps notes for every agent.");
    assert_eq!(notes["tools"][0]["name"], "read_note");
    assert_eq!(notes["tools"][0]["readOnly"], true);
    assert_eq!(notes["connectFields"][0]["key"], "word");
    assert_eq!(notes["connectFields"][0]["secret"], true);
    assert_eq!(
        notes["connectFields"][0]["helpUrl"],
        "https://notes.example.test/words"
    );
    gateway.stop().await;
}

#[tokio::test]
async fn an_account_is_listed_with_how_it_is_reached_and_a_change_that_fails_is_taken_back() {
    let (gateway, tenants) = start().await;
    let token = tenants.a.owner_token.as_str();
    let made = call(
        &gateway,
        "POST",
        "/v1/plugins/notes/accounts",
        token,
        Some(json!({ "name": "desk", "settings": { "word": "swordfish" } })),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    let id = made.1["id"].as_str().unwrap().to_owned();
    let path = format!("/v1/plugins/notes/accounts/{id}");

    // Tried when it was added, so it is known to work; its secret is nowhere in the list.
    let listed = call(&gateway, "GET", "/v1/plugins/notes/accounts", token, None).await;
    let item = &listed.1["items"][0];
    assert_eq!(item["name"], "desk", "{}", listed.1);
    assert_eq!(item["details"], json!({ "words": 9 }));
    assert!(!listed.1.to_string().contains("swordfish"));

    // A blank word keeps the saved one; a rename goes with it.
    let kept = call(
        &gateway,
        "PUT",
        &path,
        token,
        Some(json!({ "name": "den", "settings": {} })),
    )
    .await;
    assert_eq!(kept.0, 200, "{}", kept.1);
    assert_eq!(kept.1["name"], "den");
    assert_eq!(kept.1["details"], json!({ "words": 9 }));

    // A change the account does not work with is refused with the reason, and nothing of it is
    // kept: not the name, not the settings, not the secret.
    let refused = call(
        &gateway,
        "PUT",
        &path,
        token,
        Some(json!({ "name": "other", "settings": { "word": "x", "broken": true } })),
    )
    .await;
    assert_eq!(refused.0, 400, "{}", refused.1);
    assert_eq!(refused.1["error"], "account_unreachable");
    let stored = gateway
        .db
        .connector_account(&tenants.a.ctx, &ConnectorAccountId::new(&id))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.name, "den");
    assert_eq!(stored.config["broken"], false);
    let secret = gateway
        .db
        .connector_account_secret(&tenants.a.ctx, &stored.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(secret.expose(), "swordfish");

    // An account of another plugin, or one that is not there, is not this plugin's to change.
    let none = call(
        &gateway,
        "PUT",
        "/v1/plugins/notes/accounts/cna_never",
        token,
        Some(json!({ "name": "x", "settings": {} })),
    )
    .await;
    assert_eq!(none.0, 404);
    gateway.stop().await;
}

#[tokio::test]
async fn the_accounts_of_the_other_tenant_are_not_listed_or_changed() {
    let (gateway, tenants) = start().await;
    for (actor, victim) in tenants.crossings() {
        let theirs = jian_server::testing::seed_scoped_account(
            &gateway,
            victim,
            ("notes", "word", "theirs"),
            jian_store::ConnectorScope::Shared,
            json!({}),
            Some("hidden"),
        )
        .await;
        let token = actor.owner_token.as_str();
        let listed = call(&gateway, "GET", "/v1/plugins/notes/accounts", token, None).await;
        assert!(
            !listed.1.to_string().contains(theirs.id.as_str()),
            "{}",
            listed.1
        );
        let body = json!({ "name": "mine", "settings": { "word": "mine" } });
        let path = format!("/v1/plugins/notes/accounts/{}", theirs.id);
        let got = call(&gateway, "PUT", &path, token, Some(body.clone())).await;
        assert_eq!(got.0, 404, "{}", got.1);
        let never = call(
            &gateway,
            "PUT",
            "/v1/plugins/notes/accounts/cna_never",
            token,
            Some(body),
        )
        .await;
        assert_eq!(got, never);
        let kept = call(
            &gateway,
            "GET",
            "/v1/plugins/notes/accounts",
            &victim.owner_token,
            None,
        )
        .await;
        assert_eq!(kept.1["items"][0]["name"], "theirs", "{}", kept.1);
        // The catalog is the gateway's own, the same for both.
        let catalog = call(&gateway, "GET", "/v1/plugins", token, None).await;
        assert_eq!(catalog.1["items"][0]["id"], "notes");
    }
    gateway.stop().await;
}
