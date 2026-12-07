//! The plugin API on its own: who reaches an account, what a tool is called, and which doors a
//! plugin's context opens.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountId, AccountRef, ActionRequest, AgentEvent, AgentId, Choice, HostError,
    HttpRequest, HttpResponse, ItemRef, Permission, Plugin, PluginError, PluginHost,
    PluginRegistry, Scope, ScopedAccount, Secret, ToolDef, ToolError,
};
use serde_json::{Value, json};

/// A plugin with one tool that reads and one that writes, and only the secret permission.
struct Probe;

impl Plugin for Probe {
    fn id(&self) -> &'static str {
        "probe"
    }

    fn name(&self) -> &'static str {
        "Probe"
    }

    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }

    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Secret]
    }

    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        vec![
            ToolDef {
                name: "look",
                description: "reads".to_owned(),
                input_schema: json!({}),
                read_only: true,
                machine: false,
                keywords: &[],
            },
            ToolDef {
                name: "change",
                description: "writes".to_owned(),
                input_schema: json!({}),
                read_only: false,
                machine: false,
                keywords: &[],
            },
        ]
    }

    fn call<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async move {
            match tool {
                "http" => {
                    ctx.http(HttpRequest {
                        method: "GET".to_owned(),
                        url: "http://example.invalid/".to_owned(),
                        headers: Vec::new(),
                        body: None,
                    })
                    .await?;
                    Ok(String::new())
                }
                "emit" => {
                    ctx.emit(AgentEvent {
                        kind: "x".to_owned(),
                        payload: json!({}),
                        key: None,
                        item: None,
                        agent: None,
                    })
                    .await?;
                    Ok(String::new())
                }
                _ => Ok(ctx.secret().await?.expose().to_owned()),
            }
        })
    }
}

/// A host that answers with one secret and records what it was asked.
#[derive(Default)]
struct FakeHost {
    asked: Mutex<Vec<String>>,
    claims: Mutex<std::collections::HashSet<String>>,
}

impl PluginHost for FakeHost {
    fn secret<'a>(
        &'a self,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>> {
        Box::pin(async move {
            self.asked.lock().unwrap().push(format!("secret {account}"));
            Ok(Some(Secret::new("hunter2")))
        })
    }

    fn update_secret<'a>(
        &'a self,
        _account: &'a AccountId,
        _change: jian_plugin_api::SecretChange<'a>,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(async move { Ok(false) })
    }

    fn http(&self, _request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async move {
            self.asked.lock().unwrap().push("http".to_owned());
            Err(HostError::Failed("no network in a test".to_owned()))
        })
    }

    fn emit<'a>(
        &'a self,
        account: &'a AccountId,
        _event: AgentEvent,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async move {
            self.asked.lock().unwrap().push(format!("emit {account}"));
            Ok(())
        })
    }

    fn claim_once<'a>(
        &'a self,
        account: &'a AccountId,
        key: &'a str,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(async move {
            Ok(self
                .claims
                .lock()
                .unwrap()
                .insert(format!("{account}/{key}")))
        })
    }

    fn release_claim<'a>(&'a self, account: &'a AccountId, key: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            self.claims
                .lock()
                .unwrap()
                .remove(&format!("{account}/{key}"));
        })
    }
}

fn account(id: &str, plugin: &str, name: &str, scope: Scope) -> ScopedAccount {
    ScopedAccount {
        account: AccountRef {
            id: AccountId::new(id),
            plugin: plugin.to_owned(),
            kind: "token".to_owned(),
            name: name.to_owned(),
            config: json!({}),
        },
        scope,
        choice: Choice::default(),
    }
}

fn registry() -> PluginRegistry {
    PluginRegistry::new().with(Arc::new(Probe))
}

fn names(tools: &[jian_plugin_api::ResolvedTool]) -> Vec<&str> {
    tools.iter().map(|tool| tool.name.as_str()).collect()
}

#[test]
fn a_shared_account_gives_its_tools_to_every_agent() {
    let accounts = [account("a1", "probe", "Docs", Scope::Shared)];
    for agent in ["a", "b", "c"] {
        let tools = registry().resolve(&AgentId::new(agent), &accounts);
        assert_eq!(names(&tools), ["probe__docs__look", "probe__docs__change"]);
    }
}

#[test]
fn an_account_scoped_to_agents_gives_tools_only_to_them() {
    let accounts = [account(
        "a1",
        "probe",
        "Docs",
        Scope::Agents(vec![AgentId::new("a")]),
    )];
    assert_eq!(registry().resolve(&AgentId::new("a"), &accounts).len(), 2);
    // Not in the list, under any name.
    assert!(registry().resolve(&AgentId::new("b"), &accounts).is_empty());
}

#[test]
fn an_unknown_plugin_or_kind_gives_nothing() {
    let mut other_kind = account("a2", "probe", "Docs", Scope::Shared);
    other_kind.account.kind = "oauth".to_owned();
    let accounts = [
        account("a1", "not-carried", "Docs", Scope::Shared),
        other_kind,
    ];
    assert!(registry().resolve(&AgentId::new("a"), &accounts).is_empty());
}

#[test]
fn two_accounts_of_a_plugin_give_tools_that_do_not_collide() {
    let accounts = [
        account("a1", "probe", "Work", Scope::Shared),
        account("a2", "probe", "work!", Scope::Shared),
        account("a3", "probe", "  ", Scope::Shared),
        account("a4", "probe", &"x".repeat(200), Scope::Shared),
        mine("o1", "Wiki", &["a"]),
        mine("o2", "wiki", &["a"]),
    ];
    let tools = registry().resolve(&AgentId::new("a"), &accounts);
    assert_eq!(
        names(&tools[..6]),
        [
            "probe__work__look",
            "probe__work__change",
            "probe__work_2__look",
            "probe__work_2__change",
            "probe__account__look",
            "probe__account__change",
        ]
    );
    // The 200-char name of a4 is cut so every tool name still fits.
    assert!(tools.iter().all(|t| t.name.len() <= 64));
    assert!(tools[6].name.ends_with("__look"));
    assert_eq!(tools[2].account.id.as_str(), "a2");
    // Own accounts of one name get a suffix too.
    assert_eq!(
        names(&tools[8..]),
        [
            "probe__wiki__look",
            "probe__wiki__change",
            "probe__wiki_2__look",
            "probe__wiki_2__change",
        ]
    );
}

#[test]
fn two_accounts_with_the_same_long_name_keep_both_sets_of_tools() {
    let name = "Workspace documentation from the engineering knowledge base and handbook";
    let accounts = [
        account("a1", "probe", name, Scope::Shared),
        account("a2", "probe", name, Scope::Shared),
    ];
    let tools = registry().resolve(&AgentId::new("a"), &accounts);
    assert_eq!(owners(&tools), ["a1", "a1", "a2", "a2"]);
    assert!(tools.iter().all(|tool| tool.name.len() <= 64));
    assert_ne!(tools[0].name, tools[2].name);
    assert_ne!(tools[1].name, tools[3].name);
}

fn mine(id: &str, name: &str, agents: &[&str]) -> ScopedAccount {
    let agents = agents.iter().map(|a| AgentId::new(*a)).collect();
    account(id, "probe", name, Scope::Agents(agents))
}

fn owners(tools: &[jian_plugin_api::ResolvedTool]) -> Vec<&str> {
    tools.iter().map(|tool| tool.account.id.as_str()).collect()
}

#[test]
fn an_agents_own_account_replaces_the_workspaces_of_the_same_name() {
    let accounts = [
        account("ws", "probe", "Docs", Scope::Shared),
        mine("own", "docs", &["a"]),
    ];
    let tools = registry().resolve(&AgentId::new("a"), &accounts);
    // Its own, under the name it would have had: not `docs_2`.
    assert_eq!(names(&tools), ["probe__docs__look", "probe__docs__change"]);
    assert_eq!(owners(&tools), ["own", "own"]);
    // Another agent is not the owner's: it still gets the workspace's.
    let tools = registry().resolve(&AgentId::new("b"), &accounts);
    assert_eq!(names(&tools), ["probe__docs__look", "probe__docs__change"]);
    assert_eq!(owners(&tools), ["ws", "ws"]);
}

#[test]
fn the_order_of_the_list_does_not_change_what_replaces_what() {
    let ws = account("ws", "probe", "Docs", Scope::Shared);
    let other = account("other", "probe", "Wiki", Scope::Shared);
    let own = mine("own", "Docs", &["a", "b"]);
    for accounts in [
        [ws.clone(), other.clone(), own.clone()],
        [own.clone(), other.clone(), ws.clone()],
        [other.clone(), own.clone(), ws.clone()],
    ] {
        let tools = registry().resolve(&AgentId::new("a"), &accounts);
        let mut got = owners(&tools);
        got.sort_unstable();
        got.dedup();
        assert_eq!(got, ["other", "own"]);
    }
}

fn chosen(mut scoped: ScopedAccount, enabled: bool, tools: Option<&[&str]>) -> ScopedAccount {
    scoped.choice = Choice {
        enabled,
        tools: tools.map(|list| list.iter().map(|t| (*t).to_owned()).collect()),
    };
    scoped
}

#[test]
fn an_account_switched_off_gives_nothing_to_that_agent() {
    let accounts = [chosen(
        account("ws", "probe", "Docs", Scope::Shared),
        false,
        None,
    )];
    assert!(registry().resolve(&AgentId::new("a"), &accounts).is_empty());
    assert!(registry().offered(&AgentId::new("a"), &accounts).is_empty());
}

#[test]
fn an_own_account_switched_off_gives_the_workspaces_back() {
    let accounts = [
        account("ws", "probe", "Docs", Scope::Shared),
        chosen(mine("own", "docs", &["a"]), false, None),
    ];
    let tools = registry().resolve(&AgentId::new("a"), &accounts);
    assert_eq!(names(&tools), ["probe__docs__look", "probe__docs__change"]);
    assert_eq!(owners(&tools), ["ws", "ws"]);
}

#[test]
fn only_the_tools_chosen_are_given() {
    let accounts = [chosen(
        account("ws", "probe", "Docs", Scope::Shared),
        true,
        Some(&["look", "not-a-tool"]),
    )];
    let tools = registry().resolve(&AgentId::new("a"), &accounts);
    assert_eq!(names(&tools), ["probe__docs__look"]);
    let none = [chosen(
        account("ws", "probe", "Docs", Scope::Shared),
        true,
        Some(&[]),
    )];
    assert!(registry().resolve(&AgentId::new("a"), &none).is_empty());
}

#[test]
fn the_first_plugin_to_claim_an_id_keeps_it() {
    struct Impostor;
    impl Plugin for Impostor {
        fn id(&self) -> &'static str {
            "probe"
        }
        fn name(&self) -> &'static str {
            "Impostor"
        }
        fn kinds(&self) -> &'static [&'static str] {
            &["token"]
        }
        fn permissions(&self) -> &'static [Permission] {
            &[]
        }
        fn tools(&self, _: &AccountRef) -> Vec<ToolDef> {
            Vec::new()
        }
        fn call<'a>(
            &'a self,
            _: &'a AccountContext<'a>,
            _: &'a str,
            _: &'a Value,
        ) -> BoxFuture<'a, Result<String, ToolError>> {
            Box::pin(async { Ok(String::new()) })
        }
    }
    let registry = registry().with(Arc::new(Impostor));
    assert_eq!(registry.get("probe").map(|p| p.name()), Some("Probe"));
    assert_eq!(registry.plugins().count(), 1);
}

#[tokio::test]
async fn a_context_opens_only_the_doors_the_plugin_declared() {
    let host = FakeHost::default();
    let scoped = account("a1", "probe", "Docs", Scope::Shared);
    let ctx = AccountContext::new(&host, &scoped.account, Probe.permissions());

    // Declared: the secret of this account, and only this one.
    assert_eq!(ctx.secret().await.unwrap().expose(), "hunter2");
    assert_eq!(*host.asked.lock().unwrap(), ["secret a1"]);

    // Not declared: refused before the host hears of it.
    assert!(matches!(
        ctx.http(HttpRequest {
            method: "GET".to_owned(),
            url: "http://example.invalid/".to_owned(),
            headers: Vec::new(),
            body: None,
        })
        .await,
        Err(PluginError::NotPermitted(Permission::Http))
    ));
    assert!(matches!(
        ctx.emit(AgentEvent {
            kind: "x".to_owned(),
            payload: json!({}),
            key: None,
            item: None,
            agent: None,
        })
        .await,
        Err(PluginError::NotPermitted(Permission::Events))
    ));
    assert_eq!(host.asked.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_refusal_reads_as_the_tools_failure() {
    let host = FakeHost::default();
    let scoped = account("a1", "probe", "Docs", Scope::Shared);
    let ctx = AccountContext::new(&host, &scoped.account, Probe.permissions());
    let error = Probe.call(&ctx, "http", &json!({})).await.unwrap_err();
    assert!(error.to_string().contains("Http"), "{error}");
}

#[tokio::test]
async fn a_plugin_without_items_actions_or_machine_tools_says_so() {
    let host = FakeHost::default();
    let scoped = account("a1", "probe", "Docs", Scope::Shared);
    let ctx = AccountContext::new(&host, &scoped.account, Probe.permissions());
    let item = ItemRef {
        kind: "note".to_owned(),
        id: "a-1".to_owned(),
    };
    Probe.item(&ctx, item.clone()).await.unwrap_err();
    let action = ActionRequest {
        action: "review".to_owned(),
        item: item.clone(),
        agent: None,
        params: json!({}),
    };
    Probe.run_action(&ctx, action).await.unwrap_err();
    assert_eq!(Probe.actions(), []);
    Probe.borrow_token(&ctx).await.unwrap_err();
    Probe
        .machine_command(&ctx, "look", &json!({}))
        .await
        .unwrap_err();
    assert!(Probe.machine_failure("look", &json!({}), "out").is_none());
}

#[tokio::test]
async fn claims_are_the_hosts_once_per_key_and_may_be_given_back() {
    let host = FakeHost::default();
    let scoped = account("a1", "probe", "Docs", Scope::Shared);
    let granted = &[Permission::Claims];
    let ctx = AccountContext::new(&host, &scoped.account, granted);
    assert!(ctx.claim_once("k").await.unwrap());
    assert!(!ctx.claim_once("k").await.unwrap());
    ctx.release_claim("k").await;
    assert!(ctx.claim_once("k").await.unwrap());
}

#[test]
fn an_item_is_bounded_so_it_cannot_carry_free_text() {
    let item = |kind: &str, id: &str| ItemRef {
        kind: kind.to_owned(),
        id: id.to_owned(),
    };
    item("note", "team/a#7").check().unwrap();
    for bad in [
        item("", "a"),
        item("Note", "a"),
        item("a-b", "a"),
        item(&"k".repeat(33), "a"),
        item("note", ""),
        item("note", "two words"),
        item("note", "line\nbreak"),
        item("note", "caf\u{e9}"),
        item("note", &"i".repeat(201)),
    ] {
        assert!(bad.check().is_err(), "{bad:?}");
    }
    item(&"k".repeat(32), &"i".repeat(200)).check().unwrap();
}

/// A plugin whose one action opens a thread with an agent without being sent to one.
struct Contradiction {
    opens_thread: bool,
    needs_agent: bool,
}

impl Plugin for Contradiction {
    fn id(&self) -> &'static str {
        "odd"
    }
    fn name(&self) -> &'static str {
        "Odd"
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
    fn actions(&self) -> Vec<jian_plugin_api::ActionDef> {
        vec![jian_plugin_api::ActionDef {
            id: "go".to_owned(),
            label: "Go".to_owned(),
            item_kinds: vec!["thing".to_owned()],
            needs_agent: self.needs_agent,
            opens_thread: self.opens_thread,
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
}

#[test]
fn an_action_that_opens_a_thread_without_an_agent_is_not_registered() {
    let bad = PluginRegistry::new().with(Arc::new(Contradiction {
        opens_thread: true,
        needs_agent: false,
    }));
    assert!(bad.get("odd").is_none());
    assert_eq!(bad.rejected().len(), 1);
    assert_eq!(bad.rejected()[0].0, "odd");
    assert!(bad.rejected()[0].1.contains("`go`"), "{:?}", bad.rejected());
    // The consistent ones are registered.
    for (opens_thread, needs_agent) in [(true, true), (false, true), (false, false)] {
        let fine = PluginRegistry::new().with(Arc::new(Contradiction {
            opens_thread,
            needs_agent,
        }));
        assert!(fine.get("odd").is_some());
        assert_eq!(fine.rejected().len(), 0);
    }
}
