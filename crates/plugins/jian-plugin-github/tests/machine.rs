//! The git command the plugin hands the gateway to run on an agent's machine: built for the
//! installation that owns the repository and no other, the checkout looked at before any token is
//! made, and the token only in the command's environment.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_plugin_api::{MACHINE_CHECK_KEY, MachineCommand, Plugin};
use jian_plugin_github::GithubPlugin;
use serde_json::{Value, json};
use support::{KEY_PKCS1, TestHost, account, context, serve};

async fn command(
    host: &TestHost,
    login: &str,
    base: &str,
    input: Value,
) -> Result<MachineCommand, String> {
    let account = account("Acme", login, base);
    let ctx = context(host, &account);
    GithubPlugin
        .machine_command(&ctx, "git", &input)
        .await
        .map_err(|e| e.0)
}

fn checked(input: &Value, output: &str) -> Value {
    let mut asked = input.clone();
    asked[MACHINE_CHECK_KEY] = json!({ "exit": 0, "output": output });
    asked
}

#[tokio::test]
async fn git_is_a_machine_tool_of_an_installation() {
    let (_, base) = serve().await;
    let account = account("Acme", "acme", &base);
    let tools = GithubPlugin.tools(&account);
    let git = tools.iter().find(|t| t.name == "git").unwrap();
    assert!(git.machine && !git.read_only);
    assert_eq!(tools.iter().filter(|t| t.machine).count(), 1);
}

#[tokio::test]
async fn a_clone_gets_the_token_in_its_environment_and_not_in_its_text() {
    let (fake, base) = serve().await;
    let host = TestHost::with_key(KEY_PKCS1);
    let input = json!({ "action": "clone", "repository": "acme/web", "path": "fresh" });
    let made = command(&host, "acme", &base, input).await.unwrap();

    assert!(made.cwd_check.is_none());
    assert_eq!(made.argv[0], "git");
    assert!(made.argv.iter().any(|a| a == "clone"));
    // What is no secret is on the command line; the token is not.
    assert!(made.argv.iter().any(|a| a == "credential.helper="));
    assert!(made.argv.contains(&format!("{base}/acme/web.git")));
    assert_eq!(fake.mints.load(std::sync::atomic::Ordering::SeqCst), 1);
    let token = "ghs_synthetic1";
    assert!(!made.argv.iter().any(|a| a.contains(token)));
    assert!(
        made.env
            .iter()
            .any(|(_, v)| v.expose().starts_with("AUTHORIZATION: basic "))
    );
    // The token, and the encodings it travels in, are to be masked.
    let masked: Vec<&str> = made
        .mask
        .iter()
        .map(jian_plugin_api::Secret::expose)
        .collect();
    assert!(masked.contains(&token));
    assert!(!format!("{made:?}").contains(token));
}

#[tokio::test]
async fn a_checkout_is_looked_at_before_a_token_exists() {
    let (fake, base) = serve().await;
    let host = TestHost::with_key(KEY_PKCS1);
    let input =
        json!({ "action": "push", "repository": "acme/web", "path": "mine", "branch": "work" });
    let first = command(&host, "acme", &base, input.clone()).await.unwrap();
    let look = first.cwd_check.as_deref().unwrap();
    assert!(look.contains("config --get-regexp"), "{look}");
    assert!(first.env.is_empty() && first.mask.is_empty());
    assert_eq!(fake.mints.load(std::sync::atomic::Ordering::SeqCst), 0);

    // Its origin is the repository: the command is made, with a token.
    let origin = format!("remote.origin.url {base}/acme/web.git\n");
    let then = command(&host, "acme", &base, checked(&input, &origin))
        .await
        .unwrap();
    assert!(then.cwd_check.is_none());
    assert!(
        then.argv
            .iter()
            .any(|a| a == "refs/heads/work:refs/heads/work")
    );
    assert!(!then.env.is_empty());
    assert_eq!(fake.mints.load(std::sync::atomic::Ordering::SeqCst), 1);

    // Another repository's origin, or none: refused, and no token was made for it.
    let foreign = "remote.origin.url https://github.com/other/web.git\n";
    let refused = command(&host, "acme", &base, checked(&input, foreign)).await;
    assert!(refused.unwrap_err().contains("other/web"));
    let none = command(&host, "acme", &base, checked(&input, "")).await;
    assert!(none.unwrap_err().contains("no origin"));
    assert_eq!(fake.mints.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test]
async fn an_installation_on_another_owner_builds_nothing_and_asks_for_no_token() {
    let (fake, base) = serve().await;
    let host = TestHost::with_key(KEY_PKCS1);
    let input = json!({ "action": "clone", "repository": "zeta/web" });
    let refused = command(&host, "acme", &base, input).await.unwrap_err();
    assert!(refused.contains("zeta/web"), "{refused}");
    assert_eq!(fake.mints.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_checkout_that_could_not_be_read_says_what_to_do() {
    let (_, base) = serve().await;
    let host = TestHost::with_key(KEY_PKCS1);
    let input = json!({ "action": "fetch", "repository": "acme/web", "path": "gone" });
    let mut asked = input.clone();
    asked[MACHINE_CHECK_KEY] = json!({ "exit": 128, "output": "fatal: not a git repository" });
    let said = command(&host, "acme", &base, asked).await.unwrap_err();
    assert!(said.contains("Clone it first"), "{said}");
}

#[tokio::test]
async fn the_other_github_tools_do_not_run_on_a_machine() {
    let (_, base) = serve().await;
    let host = TestHost::with_key(KEY_PKCS1);
    let account = account("Acme", "acme", &base);
    let ctx = context(&host, &account);
    let wrong = GithubPlugin
        .machine_command(&ctx, "get_pull", &json!({}))
        .await;
    wrong.unwrap_err();
    let ran = GithubPlugin
        .call(
            &ctx,
            "git",
            &json!({ "action": "clone", "repository": "acme/web" }),
        )
        .await;
    assert!(ran.unwrap_err().0.contains("machine"));
}
