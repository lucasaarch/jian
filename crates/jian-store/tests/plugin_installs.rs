//! Plugins from marketplaces against a real Postgres: the marketplaces a home starts with, an
//! install written whole with its secrets, an update that keeps the agents' choices about what
//! stays, an uninstall that leaves no secret behind, and the per-agent switch of plugin skills.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_store::secrets::Secret;
use jian_store::{
    AgentId, Database, NewAgent, PluginServerAccount, PluginSkill, StoreError,
    connector_secret_owner, plugin_fields_owner,
};
use jian_testkit::{Side, TestDb, TwoTenants, sample_plugin};
use serde_json::json;

async fn agent(db: &Database, side: &Side) -> AgentId {
    db.create_agent(
        &side.ctx,
        &NewAgent {
            name: "bot".to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
        },
    )
    .await
    .unwrap()
    .id
}

#[tokio::test]
async fn a_home_starts_with_the_two_default_marketplaces_unread() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let all = test.db.plugin_marketplaces(&tenants.a.ctx).await.unwrap();
    let repos: Vec<&str> = all.iter().map(|m| m.repo.as_str()).collect();
    assert_eq!(
        repos,
        [
            "anthropics/claude-plugins-official",
            "openai/plugins",
            "acme/plugins"
        ]
    );
    assert!(
        all[..2]
            .iter()
            .all(|m| m.snapshot.is_none() && m.last_commit.is_none())
    );
    test.stop().await;
}

#[tokio::test]
async fn a_marketplace_is_added_once_read_and_removed_keeping_its_plugins() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    assert!(matches!(
        db.add_plugin_marketplace(&side.ctx, "ACME/plugins", None)
            .await,
        Err(StoreError::Conflict(_))
    ));
    assert!(matches!(
        db.add_plugin_marketplace(&side.ctx, "not a repo", None)
            .await,
        Err(StoreError::InvalidWorkspace(_))
    ));
    let pinned = db
        .add_plugin_marketplace(&side.ctx, "acme/plugins", Some("v2"))
        .await
        .unwrap();
    assert_eq!(pinned.reference.as_deref(), Some("v2"));

    let read = jian_store::MarketplaceRead::Read {
        name: "acme".into(),
        display_name: Some("Acme".into()),
        commit: "f".repeat(40),
        snapshot: json!({ "entries": [] }),
    };
    let read = db
        .record_marketplace_read(&side.ctx, &pinned.id, &read)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(read.name.as_deref(), Some("acme"));
    let failed = jian_store::MarketplaceRead::Failed("the Cloud did not answer".into());
    let failed = db
        .record_marketplace_read(&side.ctx, &pinned.id, &failed)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        failed.snapshot, read.snapshot,
        "a failed read keeps the last snapshot"
    );
    assert_eq!(
        failed.last_error.as_deref(),
        Some("the Cloud did not answer")
    );

    let (with_server, _) = side.install_server_plugin(db).await;
    assert!(
        db.remove_plugin_marketplace(&side.ctx, &side.marketplace.id)
            .await
            .unwrap()
    );
    let kept = db
        .plugin_install(&side.ctx, &with_server.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.marketplace, None);
    assert_eq!(kept.marketplace_repo, "acme/plugins");
    assert_eq!(
        kept.servers, with_server.servers,
        "its servers keep running"
    );
    test.stop().await;
}

#[tokio::test]
async fn an_install_is_whole_unique_by_name_and_an_uninstall_leaves_no_secret() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let (install, _) = side.install_server_plugin(db).await;
    let install = &install;
    assert_eq!(install.name, "acme-api");
    let skills = db.plugin_skills(&side.ctx, &install.id).await.unwrap();
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0].files["reference.md"], "More.");
    let account = db
        .connector_account(&side.ctx, &install.servers[0].account)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(account.plugin, "mcp");
    assert_eq!(account.scope, jian_store::ConnectorScope::Shared);

    // A second plugin of the same name is refused, and nothing of it is left.
    let again = sample_plugin("acme-api", None, "other");
    assert!(matches!(
        db.install_plugin(&side.ctx, &again).await,
        Err(StoreError::Conflict(_))
    ));
    assert_eq!(db.plugin_installs(&side.ctx).await.unwrap().len(), 2);
    let accounts = db
        .plugin_connector_accounts(&side.ctx, "mcp")
        .await
        .unwrap();
    assert_eq!(accounts.len(), 1);

    assert!(db.uninstall_plugin(&side.ctx, &install.id).await.unwrap());
    assert!(
        db.plugin_install(&side.ctx, &install.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        db.plugin_skills(&side.ctx, &install.id)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        db.connector_account(&side.ctx, &account.id)
            .await
            .unwrap()
            .is_none()
    );
    for owner in [
        connector_secret_owner(&account.id),
        plugin_fields_owner(&account.id),
    ] {
        assert!(db.vault().read(&side.ctx, &owner).await.unwrap().is_none());
    }
    test.stop().await;
}

#[tokio::test]
async fn an_update_keeps_choices_about_what_stays_and_drops_what_is_gone() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let bot = agent(db, side).await;
    let (install, _) = side.install_server_plugin(db).await;
    let install = &install;
    let api = install.servers[0].account.clone();

    // A second server and skill to remove later, and choices about everything.
    let mut two = sample_plugin("acme-api", Some(&side.marketplace), "s1");
    two.servers.push(PluginServerAccount {
        server: "old".into(),
        account_name: "acme-api:old".into(),
        config: json!({ "transport": "http", "url": "https://old.acme.test/mcp" }),
        secret: Some(Secret::new("old-secret".to_owned())),
        fields: Some(Secret::new(r#"{"OLD":"x"}"#.to_owned())),
    });
    two.skills.push(PluginSkill {
        name: "old-skill".into(),
        description: "Old".into(),
        instructions: "Old.".into(),
        files: std::collections::BTreeMap::default(),
    });
    let two = db
        .update_plugin(&side.ctx, &install.id, &two)
        .await
        .unwrap()
        .unwrap();
    let old = two
        .servers
        .iter()
        .find(|s| s.server == "old")
        .unwrap()
        .account
        .clone();
    assert!(
        db.set_agent_connector_enabled(&side.ctx, &bot, &api, false)
            .await
            .unwrap()
    );
    assert!(
        db.set_agent_plugin_skill(&side.ctx, &bot, &install.id, "check", false)
            .await
            .unwrap()
    );
    assert!(
        db.set_agent_plugin_skill(&side.ctx, &bot, &install.id, "old-skill", false)
            .await
            .unwrap()
    );

    // The update: `api` stays with a new address and secret, `old` goes, `new` comes.
    let mut three = sample_plugin("acme-api", Some(&side.marketplace), "s2");
    three.bundle_hash = "9".repeat(64);
    three.servers[0].config = json!({ "transport": "http", "url": "https://v2.acme.test/mcp" });
    three.servers.push(PluginServerAccount {
        server: "new".into(),
        account_name: "acme-api:new".into(),
        config: json!({ "transport": "http", "url": "https://new.acme.test/mcp" }),
        secret: None,
        fields: None,
    });
    let three = db
        .update_plugin(&side.ctx, &install.id, &three)
        .await
        .unwrap()
        .unwrap();
    let names: Vec<&str> = three.servers.iter().map(|s| s.server.as_str()).collect();
    assert_eq!(names, ["api", "new"]);
    assert_eq!(three.servers[0].account, api, "updated in place");
    assert_eq!(three.bundle_hash, "9".repeat(64));

    let choices = db.agent_connector_choices(&side.ctx, &bot).await.unwrap();
    assert_eq!(choices.len(), 1);
    assert!(choices[0].account == api && !choices[0].enabled, "kept");
    let secret = db.connector_account_secret(&side.ctx, &api).await.unwrap();
    assert_eq!(secret.unwrap().expose(), "s2");
    assert!(
        db.connector_account(&side.ctx, &old)
            .await
            .unwrap()
            .is_none()
    );
    for owner in [connector_secret_owner(&old), plugin_fields_owner(&old)] {
        assert!(db.vault().read(&side.ctx, &owner).await.unwrap().is_none());
    }

    let skills: Vec<_> = db
        .agent_plugin_skills(&side.ctx, &bot)
        .await
        .unwrap()
        .into_iter()
        .filter(|s| s.install == install.id)
        .collect();
    assert_eq!(skills.len(), 1);
    assert!(
        skills[0].skill.name == "check" && !skills[0].enabled,
        "kept"
    );
    test.stop().await;
}

#[tokio::test]
async fn a_plugin_skill_is_on_for_every_agent_until_switched_off_for_one() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let (one, two) = (agent(db, side).await, agent(db, side).await);
    let install = &side.install.id;
    let on = |skills: Vec<jian_store::AgentPluginSkill>| skills.iter().all(|s| s.enabled);
    assert!(on(db.agent_plugin_skills(&side.ctx, &one).await.unwrap()));

    assert!(
        db.set_agent_plugin_skill(&side.ctx, &one, install, "check", false)
            .await
            .unwrap()
    );
    assert!(!on(db.agent_plugin_skills(&side.ctx, &one).await.unwrap()));
    assert!(on(db.agent_plugin_skills(&side.ctx, &two).await.unwrap()));
    assert!(
        db.set_agent_plugin_skill(&side.ctx, &one, install, "check", true)
            .await
            .unwrap()
    );
    assert!(on(db.agent_plugin_skills(&side.ctx, &one).await.unwrap()));
    assert!(
        !db.set_agent_plugin_skill(&side.ctx, &one, install, "nothing", false)
            .await
            .unwrap()
    );

    // Neither tenant switches the other's skills, nor sees them.
    let other = &tenants.b;
    let theirs = agent(db, other).await;
    for (actor, victim, bot) in [(side, other, &theirs), (other, side, &one)] {
        let victim_install = &victim.install.id;
        assert!(
            !db.set_agent_plugin_skill(&actor.ctx, bot, victim_install, "check", false)
                .await
                .unwrap()
        );
        let seen = db.agent_plugin_skills(&actor.ctx, bot).await.unwrap();
        assert!(seen.iter().all(|s| s.install == actor.install.id));
    }
    assert!(on(db
        .agent_plugin_skills(&other.ctx, &theirs)
        .await
        .unwrap()));
    test.stop().await;
}
