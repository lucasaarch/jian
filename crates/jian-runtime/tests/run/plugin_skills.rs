//! Skills of installed plugins in a run: offered as `<plugin>:<skill>` unless switched off for the
//! agent, their files read through the `skill` tool, the glossary of the run's own tools for the
//! names they use, and nothing of another tenant's plugins.

use super::*;

fn prompt(parts: &Parts<'_>) -> String {
    let request = &parts.provider.requests()[0];
    request.system.iter().map(|b| b.text.as_str()).collect()
}

/// The glossary block, when the prompt has one.
fn glossary(prompt: &str) -> Option<&str> {
    prompt
        .split_once("Skills named `<plugin>:<skill>`")
        .map(|(_, rest)| rest)
}

#[tokio::test]
async fn a_plugin_skill_is_offered_by_its_plugins_name_and_its_file_is_read() {
    let set = setup().await;
    let read = call(
        "c1",
        "skill",
        json!({ "name": "acme-tools:check", "file": "reference.md" }),
    );
    let parts = Parts::new(&set, vec![read, say("read")], FakeMachineScript::default());
    let slot = parts
        .slot()
        .with_ready_plugins(vec![set.side.install.id.clone()]);
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let prompt = prompt(&parts);
    assert!(
        prompt.contains("- acme-tools:check: Checks things"),
        "{prompt}"
    );
    assert_eq!(results(&parts), [("More.".to_owned(), false)]);
    set.test.stop().await;
}

#[tokio::test]
async fn the_glossary_names_only_tools_the_run_has() {
    let set = setup().await;
    let mut parts = Parts::new(&set, vec![say("hi")], FakeMachineScript::default());
    // A run with `shell` and none of the file tools.
    parts.tools = standard_tools().without(&[
        "read_file",
        "write_file",
        "edit_file",
        "apply_patch",
        "find_files",
        "search_files",
        "list_directory",
    ]);
    let slot = parts
        .slot()
        .with_ready_plugins(vec![set.side.install.id.clone()]);
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let prompt = prompt(&parts);
    let told = glossary(&prompt).unwrap();
    assert!(told.contains("`Bash`, `shell` → `shell`"), "{told}");
    let names = parts.tools.names();
    for line in told.lines().filter(|line| line.starts_with("- ")) {
        let (_, ours) = line.split_once('→').unwrap();
        for tool in ours.split('`').skip(1).step_by(2) {
            assert!(
                names.contains(&tool),
                "{tool} is not a tool of this run: {told}"
            );
        }
    }
    for foreign in ["`Read`", "`Edit`", "`Grep`", "`Glob`"] {
        assert!(!told.contains(foreign), "{foreign}: {told}");
    }
    set.test.stop().await;
}

#[tokio::test]
async fn a_plugin_skill_switched_off_for_the_agent_is_not_offered_nor_read() {
    let set = setup().await;
    let (db, ctx) = (&set.test.db, &set.side.ctx);
    let install = &set.side.install.id;
    assert!(
        db.set_agent_plugin_skill(ctx, &set.agent, install, "check", false)
            .await
            .unwrap()
    );
    let read = call("c1", "skill", json!({ "name": "acme-tools:check" }));
    let parts = Parts::new(&set, vec![read, say("no")], FakeMachineScript::default());
    let slot = parts
        .slot()
        .with_ready_plugins(vec![set.side.install.id.clone()]);
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let prompt = prompt(&parts);
    assert!(!prompt.contains("acme-tools:check"), "{prompt}");
    assert!(glossary(&prompt).is_none(), "no plugin skill, no glossary");
    let (text, error) = results(&parts).remove(0);
    assert!(error && text.contains("no skill is offered"), "{text}");
    set.test.stop().await;
}

#[tokio::test]
async fn another_tenants_plugin_skills_never_reach_a_run() {
    let home = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&home.db).await;
    let theirs = jian_testkit::sample_plugin("northwind-docs", None, "their-secret");
    home.db
        .install_plugin(&tenants.b.ctx, &theirs)
        .await
        .unwrap();
    let set = setup_of(home, tenants.a).await;
    let read = call("c1", "skill", json!({ "name": "northwind-docs:check" }));
    let parts = Parts::new(&set, vec![read, say("no")], FakeMachineScript::default());
    let slot = parts
        .slot()
        .with_ready_plugins(vec![set.side.install.id.clone()]);
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let prompt = prompt(&parts);
    assert!(!prompt.contains("northwind-docs"), "{prompt}");
    assert!(
        prompt.contains("acme-tools:check"),
        "its own is there: {prompt}"
    );
    let (text, error) = results(&parts).remove(0);
    assert!(error && text.contains("no skill is offered"), "{text}");
    set.test.stop().await;
}

#[tokio::test]
async fn an_installed_plugin_is_hidden_when_the_runs_machine_did_not_prepare_it() {
    let set = setup().await;
    let read = call("c1", "skill", json!({ "name": "acme-tools:check" }));
    let parts = Parts::new(
        &set,
        vec![read, say("unavailable")],
        FakeMachineScript::default(),
    );
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert!(!prompt(&parts).contains("acme-tools:check"));
    let (text, error) = results(&parts).remove(0);
    assert!(error && text.contains("no skill is offered"), "{text}");
    set.test.stop().await;
}
