//! The migration that gives an agent its role: where the panel had copied a role's text into the
//! instructions, the agent has that role and nothing over it; what a person wrote stays.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_core::AgentRole;
use jian_store::Migrations;
use support::{Server, exec, id, migrator, platform_migrator, tenant, texts};

const TENANT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant");

#[tokio::test]
async fn instructions_that_were_a_roles_become_the_role_and_the_rest_stay() {
    let server = Server::start().await;
    let mut before = Vec::new();
    for entry in std::fs::read_dir(TENANT).unwrap() {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if name.as_str() < "0033" {
            let text = std::fs::read_to_string(format!("{TENANT}/{name}")).unwrap();
            before.push((name, text));
        }
    }
    before.sort();
    let files: Vec<(&str, &str)> = before
        .iter()
        .map(|(name, text)| (name.as_str(), text.as_str()))
        .collect();
    let old = server.connect().await.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), "tenant-before", &files).await,
    ));
    old.migrate().await.unwrap();
    let alpha = tenant(&old, "alpha").await;
    let insert = |name: &str, instructions: &str| -> &'static str {
        String::leak(format!(
            "INSERT INTO agents (id, name, instructions, visibility, created_by) \
             VALUES ('{name}', '{name}', '{}', 'private', 'acc')",
            instructions.replace('\'', "''")
        ))
    };
    for role in AgentRole::ALL {
        exec(&old, &alpha, insert(role.as_str(), &role.instructions())).await;
    }
    let edited = format!("{}\nAnd be brief.", AgentRole::Developer.instructions());
    exec(&old, &alpha, insert("edited", &edited)).await;
    exec(&old, &alpha, insert("own", "Be brief.")).await;
    old.close().await.unwrap();

    let new = server.connect().await;
    new.migrate().await.unwrap();
    let alpha = new.tenant(id("alpha")).await.unwrap();
    let roles = "SELECT id FROM agents WHERE role = id AND instructions = '' ORDER BY seq";
    assert_eq!(
        texts(&new, &alpha, roles).await,
        AgentRole::ALL.map(AgentRole::as_str)
    );
    // Nothing a person wrote is lost, and no role is guessed from it.
    let kept = "SELECT id || ' ' || length(instructions) FROM agents \
                WHERE role IS NULL ORDER BY seq";
    assert_eq!(
        texts(&new, &alpha, kept).await,
        [
            format!("edited {}", edited.chars().count()),
            "own 9".to_owned()
        ]
    );
    new.close().await.unwrap();
    server.stop().await;
}
