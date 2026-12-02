//! The migration that makes a skill's source generic: a skill imported from the old GitHub-only
//! source is a git one with its address built from the repository, and the old columns are gone.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_store::{Migrations, SkillSource};
use support::{Server, exec, id, migrator, platform_migrator, tenant, texts};

const TENANT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant");

#[tokio::test]
async fn the_migration_turns_github_skills_into_git_sources() {
    let server = Server::start().await;
    let mut before = Vec::new();
    for entry in std::fs::read_dir(TENANT).unwrap() {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if name.as_str() < "0054" {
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
    exec(
        &old,
        &alpha,
        "INSERT INTO skills (id, name, description, instructions, origin, source_repo, \
            source_path, source_ref) VALUES \
         ('skl_1', 'brief', 'd', 'x', 'github', 'acme/skills', 'brief', 'v2'), \
         ('skl_2', 'root', 'd', 'x', 'github', 'acme/root', '', 'HEAD'), \
         ('skl_3', 'mine', 'd', 'x', 'user', NULL, NULL, NULL)",
    )
    .await;
    old.close().await.unwrap();

    let new = server.connect().await;
    new.migrate().await.unwrap();
    let alpha = new.tenant(id("alpha")).await.unwrap();
    let skills = new.list_skills(&alpha).await.unwrap();
    let by = |name: &str| {
        skills
            .iter()
            .find(|s| s.name == name)
            .unwrap()
            .source
            .clone()
    };
    assert_eq!(
        by("brief"),
        SkillSource::Git {
            url: "https://github.com/acme/skills".to_owned(),
            path: "brief".to_owned(),
            reference: "v2".to_owned(),
        }
    );
    assert_eq!(
        by("root"),
        SkillSource::Git {
            url: "https://github.com/acme/root".to_owned(),
            path: String::new(),
            reference: "HEAD".to_owned(),
        }
    );
    assert_eq!(by("mine"), SkillSource::User);
    // The old columns are gone.
    let columns = "SELECT column_name::text FROM information_schema.columns \
                   WHERE table_name = 'skills' AND column_name IN \
                   ('origin', 'source_repo', 'source_path')";
    assert_eq!(texts(&new, &alpha, columns).await, Vec::<String>::new());
    new.close().await.unwrap();
    server.stop().await;
}
