//! A scripted model manages the same skill library as the panel.

use std::collections::HashMap;
use std::sync::Arc;

use jian_llm::Part;
use jian_protocol::client::{DeltaPayload, Topic};
use jian_server::{EventBus, JobHandler, MemoryEventBus};
use jian_store::{RunOrigin, RunState, SkillDraft, SkillSource, SkillText};
use jian_testkit::{
    FakeExecutor, FakeMachineScript, FakeProvider, Script, TestDb, TwoTenants, call, say,
};
use serde_json::{Value, json};

use super::{Shared, Source, context, drain, runner, world};

fn skill_call(id: &str, args: Value) -> Vec<Script> {
    call(id, "workspace_skills", args)
}

#[tokio::test]
async fn owner_runs_manage_workspace_skills_and_only_their_own_workspace_hears() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let TwoTenants { a, b } = TwoTenants::seed(&test.db).await;
    let world = world(&test, &a).await;
    let other = test
        .db
        .create_skill(
            &b.ctx,
            &SkillDraft {
                name: "report".to_owned(),
                text: SkillText {
                    description: "Another workspace's report".to_owned(),
                    instructions: "Private instructions".to_owned(),
                    license: None,
                    requires_tools: Vec::new(),
                },
                source: SkillSource::User,
            },
        )
        .await
        .unwrap();
    let original = "---\nname: report\ndescription: Prepare reports.\n---\nFirst version";
    let final_text = "---\nname: report\ndescription: Prepare reports.\n---\nSecond version";
    let model = FakeProvider::new(vec![
        skill_call(
            "c1",
            json!({ "action": "create", "markdown": original, "createdBy": "a forged name" }),
        ),
        skill_call(
            "c2",
            json!({ "action": "edit", "name": "report", "markdown": final_text, "expectedVersion": 1 }),
        ),
        skill_call(
            "c3",
            json!({ "action": "edit", "name": "report", "markdown": original, "expectedVersion": 1 }),
        ),
        skill_call(
            "c4",
            json!({ "action": "set_available", "name": "report", "available": false }),
        ),
        skill_call("c5", json!({ "action": "list" })),
        skill_call("c6", json!({ "action": "read", "name": "report" })),
        skill_call("c7", json!({ "action": "delete", "name": "about-jian" })),
        skill_call("c8", json!({ "action": "delete", "name": "plugin:report" })),
        skill_call("c9", json!({ "action": "delete", "name": "report" })),
        say("done"),
    ]);
    let mut models = Source::default();
    models
        .0
        .insert(a.id.to_string(), Arc::new(Shared(model.clone())));
    let bus = Arc::new(MemoryEventBus::new());
    let mut hears_a = bus.subscribe(&a.id, Topic::Skills, None).await;
    let mut hears_b = bus.subscribe(&b.id, Topic::Skills, None).await;
    let handler = runner(models, FakeExecutor::new(FakeMachineScript::default()), bus);
    handler
        .handle(context(&test, &a, &world.run).await)
        .await
        .unwrap();

    let changes: Vec<_> = drain(&mut hears_a)
        .into_iter()
        .map(|delta| match delta.payload {
            DeltaPayload::SkillUpdated(skill) => {
                assert_eq!(skill.name, "report");
                assert_eq!(skill.created_by.as_deref(), Some("pear"));
                (skill.version, skill.available)
            }
            DeltaPayload::SkillDeleted(gone) => {
                assert_eq!(gone.name, "report");
                (0, false)
            }
            other => panic!("unexpected change {other:?}"),
        })
        .collect();
    assert_eq!(changes, [(1, true), (2, true), (2, false), (0, false)]);
    assert!(drain(&mut hears_b).is_empty());
    assert!(test.db.skill(&a.ctx, "report").await.unwrap().is_none());
    assert_eq!(test.db.skill(&b.ctx, "report").await.unwrap(), Some(other));
    let requests = model.requests();
    assert!(
        requests[0]
            .system
            .iter()
            .any(|block| block.text.contains("skill-creator"))
    );
    let results = requests
        .last()
        .unwrap()
        .messages
        .iter()
        .flat_map(|m| &m.parts);
    let results: HashMap<_, _> = results
        .filter_map(|part| {
            if let Part::ToolResult { id, text, is_error } = part {
                Some((id.as_str(), (text.as_str(), *is_error)))
            } else {
                None
            }
        })
        .collect();
    let (stale, failed) = results["c3"];
    assert!(failed && stale.contains("the stored version is 2"));
    let (listed, failed) = results["c5"];
    assert!(!failed);
    let listed: Value = serde_json::from_str(listed).unwrap();
    assert_eq!(listed[0]["available"], false);
    assert_eq!(listed[0]["createdBy"], "pear");
    let (read, failed) = results["c6"];
    assert!(!failed && read.contains("Second version"));
    assert!(!read.contains("Private instructions"));
    let (builtin, failed) = results["c7"];
    assert!(failed && builtin.contains("a built-in skill ships with Jian"));
    let (plugin, failed) = results["c8"];
    assert!(failed && plugin.contains("the installed plugin manages this skill"));
    test.stop().await;
}

#[tokio::test]
async fn runs_for_external_people_and_unprompted_runs_cannot_manage_workspace_skills() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let mut runs = Vec::new();
    for origin in [
        RunOrigin::Wake,
        RunOrigin::Stranger,
        RunOrigin::Schedule,
        RunOrigin::Subagent,
    ] {
        let world = world(&test, &a).await;
        test.db
            .set_run_state(&a.ctx, &world.run.id, RunState::Stopped, None)
            .await
            .unwrap();
        let (run, _) = test
            .db
            .start_run(&a.ctx, &world.thread, &world.run.agent, 1, origin)
            .await
            .unwrap();
        runs.push(run);
    }
    let agent = world(&test, &a).await.run.agent;
    let account = test
        .db
        .create_channel_account(&a.ctx, &agent, "fakechat", Some("owner"))
        .await
        .unwrap();
    let channel = test
        .db
        .open_channel_thread(
            &a.ctx,
            &account,
            "chat",
            "Outside conversation",
            ("owner", "Owner"),
        )
        .await
        .unwrap();
    let (run, _) = test
        .db
        .start_run(&a.ctx, &channel, &agent, 0, RunOrigin::Message)
        .await
        .unwrap();
    runs.push(run);
    for run in runs {
        let origin = run.origin;
        let model = FakeProvider::new(vec![
            skill_call(
                "c1",
                json!({ "action": "create", "markdown": "---\nname: report\ndescription: Prepare reports.\n---\nInstructions" }),
            ),
            say("done"),
        ]);
        let mut models = Source::default();
        models
            .0
            .insert(a.id.to_string(), Arc::new(Shared(model.clone())));
        let handler = runner(
            models,
            FakeExecutor::new(FakeMachineScript::default()),
            Arc::new(MemoryEventBus::new()),
        );
        handler
            .handle(context(&test, &a, &run).await)
            .await
            .unwrap();
        let requests = model.requests();
        assert!(!requests.is_empty(), "{origin:?}");
        assert!(
            requests.iter().all(|request| request
                .tools
                .iter()
                .all(|tool| tool.name != "workspace_skills")),
            "{origin:?}"
        );
        assert!(
            requests.iter().all(|request| request
                .system
                .iter()
                .all(|block| !block.text.contains("skill-creator"))),
            "{origin:?}"
        );
        assert!(
            test.db.skill(&a.ctx, "report").await.unwrap().is_none(),
            "{origin:?}"
        );
    }
    test.stop().await;
}
