//! The agent loop against a real Postgres, a scripted model and a scripted machine: the chat it
//! writes, the tools it runs (and the machine it wakes only for the ones that need it), the cut
//! of a long result, the machine tools that run at once, and a message that arrives while it works.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_core::{
    AgentRole, ArtifactKind, MAX_TOOL_RESULT_BYTES, MessagePart, MessageParts, ProviderKind,
    ThreadKind, Visibility,
};
use jian_exec::{Executor, Scope};
use jian_llm::{CacheHold, Event, LlmError, Part, StopReason, Usage};
use jian_runtime::{
    Activity, ArtifactEvent, MachineSlot, ModelRef, OBJECTIVE_TOOLS, Outcome, RunConfig, RunEvent,
    RunEvents, Runner, SUBAGENT_TOOLS, Tools, standard_tools, system_now_ms,
};
use jian_skills::Catalog;
use jian_store::{
    AgentId, Artifact, ArtifactActor, ArtifactAuthor, ArtifactFilter, ArtifactId, ArtifactVersion,
    Message, NewAgent, NewArtifact, NewMessage, NewProject, NewThread, Quotas, Run, RunOrigin,
    RunState, ThreadId, Viewer, Window,
};
use jian_testkit::{
    FakeExecutor, FakeMachineScript, FakeProvider, Gate, Script, TestDb, TwoTenants, call, say,
};
use serde_json::json;

#[path = "run/asks.rs"]
mod asks;
#[path = "run/fakes.rs"]
mod fakes;
#[path = "run/files.rs"]
mod files;
#[path = "run/memories.rs"]
mod memories;
#[cfg(feature = "machines")]
#[path = "run/moves.rs"]
mod moves;
#[path = "run/on_demand.rs"]
mod on_demand;
#[path = "run/plans.rs"]
mod plans;
#[path = "run/schedules.rs"]
mod schedules;
#[path = "run/together.rs"]
mod together;

#[derive(Default)]
struct Recorder(Mutex<Vec<RunEvent>>);

impl RunEvents for Recorder {
    fn emit(&self, event: RunEvent) -> BoxFuture<'_, ()> {
        self.0.lock().unwrap().push(event);
        Box::pin(async {})
    }
}

struct Setup {
    test: TestDb,
    side: jian_testkit::Side,
    viewer: Viewer,
    agent: AgentId,
    thread: ThreadId,
    run: Run,
}

async fn setup() -> Setup {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    setup_of(test, side).await
}

async fn setup_of(test: TestDb, side: jian_testkit::Side) -> Setup {
    let viewer = Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let agent = test
        .db
        .create_agent(
            &side.ctx,
            &viewer,
            &NewAgent {
                name: "pear".to_owned(),
                description: String::new(),
                role: Some(AgentRole::Developer),
                instructions: "Be brief.".to_owned(),
                avatar: None,
                visibility: Visibility::Workspace,
                viewers: Vec::new(),
            },
        )
        .await
        .unwrap()
        .id;
    let thread = test
        .db
        .create_thread(
            &side.ctx,
            &viewer,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                members: Vec::new(),
                agents: vec![agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id;
    let seq = say_as(&test, &side, &viewer, &thread, "hello").await.seq;
    let (run, _) = test
        .db
        .start_run(
            &side.ctx,
            &thread,
            &agent,
            Some(&side.admin.account_id),
            seq,
            RunOrigin::Message,
        )
        .await
        .unwrap();
    assert!(test.db.claim_run(&side.ctx, &run.id).await.unwrap());
    let run = test
        .db
        .run_by_id(&side.ctx, &run.id)
        .await
        .unwrap()
        .unwrap();
    Setup {
        test,
        side,
        viewer,
        agent,
        thread,
        run,
    }
}

async fn say_as(
    test: &TestDb,
    side: &jian_testkit::Side,
    viewer: &Viewer,
    thread: &ThreadId,
    words: &str,
) -> Message {
    test.db
        .post_message(
            &side.ctx,
            viewer,
            thread,
            NewMessage {
                parts: MessageParts::text(words).unwrap(),
                reply_to: None,
                client_key: None,
            },
        )
        .await
        .unwrap()
        .unwrap()
        .message
}

struct Parts<'a> {
    set: &'a Setup,
    provider: Arc<FakeProvider>,
    executor: Arc<FakeExecutor>,
    events: Recorder,
    config: RunConfig,
    tools: Tools,
    fast: bool,
    images: bool,
    now: fn() -> i64,
}

impl<'a> Parts<'a> {
    fn new(set: &'a Setup, turns: Vec<Vec<Script>>, machine: FakeMachineScript) -> Self {
        Self {
            set,
            provider: FakeProvider::new(turns),
            executor: FakeExecutor::new(machine),
            events: Recorder::default(),
            // A thousandth of the real waits: the order of what happens is what is tested.
            config: RunConfig {
                retry_wait: Duration::from_millis(2),
                retry_for: Duration::from_millis(900),
                ..RunConfig::default()
            },
            tools: standard_tools(),
            fast: false,
            images: true,
            now: system_now_ms,
        }
    }

    fn slot(&self) -> MachineSlot {
        let executor: Arc<dyn Executor> = self.executor.clone();
        MachineSlot::new(
            executor,
            Scope {
                tenant: self.set.side.ctx.id().to_string(),
                agent: self.set.agent.to_string(),
                run: self.set.run.id.clone(),
                thread: "thr_test".to_owned(),
                confined: false,
            },
        )
    }

    async fn run(&self, slot: &MachineSlot) -> Outcome {
        self.run_from(slot, &self.set.run).await
    }

    async fn run_from(&self, slot: &MachineSlot, run: &Run) -> Outcome {
        let catalog = Catalog::core();
        let tools = self.tools.clone();
        let runner = Runner {
            db: &self.set.test.db,
            ctx: &self.set.side.ctx,
            model: ModelRef {
                provider: self.provider.as_ref(),
                kind: ProviderKind::Anthropic,
                model: "fake",
                context_window: 100_000,
                max_output: 8_192,
                effort: None,
                fast: self.fast,
                price: None,
                images: self.images,
            },
            tools: &tools,
            catalog: &catalog,
            machine: slot,
            events: &self.events,
            config: &self.config,
            now: self.now,
        };
        runner.run(run).await.unwrap()
    }
}

async fn thread_parts(set: &Setup) -> Vec<(bool, Vec<MessagePart>)> {
    let page = set
        .test
        .db
        .list_messages(&set.side.ctx, &set.viewer, &set.thread, Window::Latest, 50)
        .await
        .unwrap()
        .unwrap();
    page.items
        .into_iter()
        .map(|m| (matches!(m.author, jian_store::Author::Agent(_)), m.parts))
        .collect()
}

async fn the_run(set: &Setup) -> Run {
    set.test
        .db
        .run_by_id(&set.side.ctx, &set.run.id)
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn a_strangers_prompt_holds_nothing_the_owner_wrote_and_a_chats_prompt_does() {
    let set = setup().await;
    // "Be brief." stands for anything private in the agent's instructions.
    let mut stranger = set.run.clone();
    stranger.origin = RunOrigin::Stranger;
    let parts = Parts::new(&set, vec![say("hello")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &stranger).await, Outcome::Done);
    let request = &parts.provider.requests()[0];
    let prompt: String = request.system.iter().map(|b| b.text.as_str()).collect();
    assert!(
        prompt.contains("pear") && prompt.contains("do not know"),
        "{prompt}"
    );
    assert!(!prompt.contains("Be brief."), "{prompt}");
    let role = AgentRole::Developer.instructions();
    assert!(!prompt.contains(&role), "{prompt}");
    assert!(!prompt.contains("Skills you can read"), "{prompt}");

    // The same agent in a run for a person it serves is given both.
    let parts = Parts::new(&set, vec![say("hello")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let request = &parts.provider.requests()[0];
    let prompt: String = request.system.iter().map(|b| b.text.as_str()).collect();
    assert!(
        prompt.contains("Be brief.") && prompt.contains("Skills you can read"),
        "{prompt}"
    );
    set.test.stop().await;
}

#[tokio::test]
async fn an_agent_is_told_its_name_then_its_role_then_what_is_asked_over_it() {
    let set = setup().await;
    let parts = Parts::new(&set, vec![say("hi")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let request = &parts.provider.requests()[0];
    let prompt: Vec<&str> = request.system.iter().map(|b| b.text.as_str()).collect();
    // Its own name comes first, and outweighs the program a subscription has to name before it.
    assert!(prompt[0].starts_with("You are pear"), "{prompt:?}");
    assert!(prompt[0].contains("that program is not you"), "{prompt:?}");
    assert_eq!(prompt[1], AgentRole::Developer.instructions());
    assert!(prompt[2].ends_with("\nBe brief."), "{prompt:?}");
    // It is told of a tool only where it has the tool.
    assert!(prompt.concat().contains("`spawn_subagent`"));

    let mut plain = Parts::new(&set, vec![say("hi")], FakeMachineScript::default());
    plain.tools = standard_tools().without(&SUBAGENT_TOOLS);
    let slot = plain.slot();
    assert_eq!(plain.run(&slot).await, Outcome::Done);
    let request = &plain.provider.requests()[0];
    assert!(
        request
            .system
            .iter()
            .all(|b| !b.text.contains("`spawn_subagent`"))
    );
    set.test.stop().await;
}

/// What the model reads before the conversation is the same at any time of day: a provider caches
/// a request from its start, so the time goes with the newest messages.
#[tokio::test]
async fn the_time_is_told_with_the_turn_and_leaves_the_cached_part_alone() {
    let set = setup().await;
    let mut systems = Vec::new();
    for (now, said) in [
        (
            (|| 1_796_090_700_000) as fn() -> i64,
            "It is Monday, 30 November 2026, 23:05",
        ),
        (
            || 1_796_133_900_000,
            "It is Tuesday, 1 December 2026, 11:05",
        ),
    ] {
        let mut parts = Parts::new(&set, vec![say("hi")], FakeMachineScript::default());
        parts.config.time_zone = "America/Sao_Paulo".to_owned();
        parts.now = now;
        let slot = parts.slot();
        assert_eq!(parts.run(&slot).await, Outcome::Done);
        let request = parts.provider.requests()[0].clone();
        let texts: Vec<String> = request
            .messages
            .iter()
            .flat_map(|m| &m.parts)
            .filter_map(|part| match part {
                Part::Text(block) => Some(block.text.clone()),
                _ => None,
            })
            .collect();
        assert!(texts.iter().any(|text| text.contains(said)), "{texts:?}");
        systems.push(request.system);
    }
    assert_eq!(systems[0], systems[1]);
    // The whole of it is cached, not only its beginning.
    assert!(systems[0].last().unwrap().cache);
    set.test.stop().await;
}

#[tokio::test]
async fn a_chat_is_answered_in_the_thread_with_the_tools_and_the_instructions_in_the_request() {
    let set = setup().await;
    let parts = Parts::new(&set, vec![say("hi there")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    let thread = thread_parts(&set).await;
    assert_eq!(thread.len(), 2);
    assert_eq!(
        thread[1],
        (true, vec![MessagePart::Text("hi there".into())])
    );
    let run = the_run(&set).await;
    assert_eq!((run.steps, run.tokens, run.used_machine), (1, 15, false));

    let request = &parts.provider.requests()[0];
    assert!(
        request
            .system
            .iter()
            .any(|b| b.text.ends_with("\nBe brief."))
    );
    let names: Vec<&str> = request.tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "shell",
            "read_file",
            "list_directory",
            "find_files",
            "search_files",
            "edit_file",
            "write_file",
            "apply_patch",
            "run_script",
            "process_output",
            "stop_process",
            "remember",
            "recall",
            "forget",
            "skill",
            "read_result",
            "set_objective",
            "complete_objective",
            "block_objective",
            "spawn_subagent",
            "stop_subagent",
            "wake_me_later",
            "save_schedule",
            "list_schedules",
            "delete_schedule",
            "create_artifact",
            "update_artifact",
            "read_artifact",
            "read_artifact_sharing",
            "share_artifact",
            "set_artifact_password",
            "rotate_artifact_link",
            "ask",
            "summarize"
        ]
    );
    assert!(
        parts
            .events
            .0
            .lock()
            .unwrap()
            .iter()
            .any(|e| matches!(e, RunEvent::Text(t) if t == "hi there"))
    );
    set.test.stop().await;
}

#[tokio::test]
async fn a_tool_that_needs_no_machine_never_wakes_the_executor() {
    let set = setup().await;
    let turns = vec![
        call(
            "c1",
            "remember",
            json!({ "key": "colour", "content": "green" }),
        ),
        say("noted"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    assert_eq!(parts.executor.opened(), 0);
    let kept = set
        .test
        .db
        .memory(&set.side.ctx, &set.agent, "colour", system_now_ms())
        .await
        .unwrap();
    assert_eq!(kept.unwrap().content, "green");
    let run = the_run(&set).await;
    assert_eq!((run.used_machine, run.machine_ms), (false, 0));
    set.test.stop().await;
}

#[tokio::test]
async fn the_first_machine_tool_wakes_the_machine_once_and_the_run_records_its_time() {
    let set = setup().await;
    let turns = vec![
        call("c1", "read_file", json!({ "path": "/a" })),
        call("c2", "read_file", json!({ "path": "/b" })),
        say("read both"),
    ];
    let machine = FakeMachineScript {
        output: "contents".into(),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    assert_eq!(parts.executor.opened(), 1);
    assert_eq!(parts.executor.commands(), ["read /a", "read /b"]);
    let scope = &parts.executor.scopes()[0];
    assert_eq!(scope.run, set.run.id);
    assert_eq!(scope.agent, set.agent.to_string());
    let run = the_run(&set).await;
    assert!(run.used_machine && run.machine_ms > 0, "{run:?}");
    set.test.stop().await;
}

#[tokio::test]
async fn a_result_over_the_limit_is_cut_for_the_thread_and_for_the_model_alike() {
    let set = setup().await;
    let turns = vec![
        call("c1", "read_file", json!({ "path": "/log" })),
        say("done"),
    ];
    let machine = FakeMachineScript {
        output: "x".repeat(MAX_TOOL_RESULT_BYTES * 3),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    let stored = thread_parts(&set)
        .await
        .into_iter()
        .flat_map(|(_, parts)| parts)
        .find_map(|part| match part {
            MessagePart::ToolResult { text, .. } => Some(text),
            _ => None,
        })
        .unwrap();
    assert!(stored.len() <= MAX_TOOL_RESULT_BYTES && stored.contains("were left out"));
    let seen = parts.provider.requests()[1]
        .messages
        .iter()
        .flat_map(|m| m.parts.iter())
        .find_map(|part| match part {
            Part::ToolResult { text, .. } => Some(text.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(seen, stored);
    set.test.stop().await;
}

fn tool_results(parts: &[(bool, Vec<MessagePart>)]) -> Vec<(String, bool)> {
    parts
        .iter()
        .flat_map(|(_, p)| p.iter())
        .filter_map(|part| match part {
            MessagePart::ToolResult { text, is_error, .. } => Some((text.clone(), *is_error)),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn shell_and_file_writes_run_at_once_without_stopping_the_run_for_anyone() {
    let set = setup().await;
    let mut first = call("c1", "shell", json!({ "command": "ls" }));
    // Both calls come in one turn, before it ends.
    first.insert(
        1,
        call("c2", "write_file", json!({ "path": "/x", "content": "y" })).remove(0),
    );
    let machine = FakeMachineScript {
        output: "a b".into(),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, vec![first, say("done")], machine);
    let slot = parts.slot();
    // One pass, start to end: the run is never parked on a tool.
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    assert_eq!(parts.executor.opened(), 1);
    assert_eq!(parts.executor.commands().len(), 2);
    assert_eq!(parts.executor.commands()[0], "ls");
    let results = tool_results(&thread_parts(&set).await);
    assert_eq!(results.len(), 2);
    assert!(results.iter().all(|(_, is_error)| !is_error));
    assert_eq!(parts.provider.requests().len(), 2);
    assert_ne!(the_run(&set).await.state, jian_store::RunState::Waiting);
    set.test.stop().await;
}

#[tokio::test]
async fn a_message_that_arrives_mid_run_joins_the_next_step() {
    let set = setup().await;
    let gate = Gate::new();
    let mut first = vec![Script::Gate(gate.clone())];
    first.extend(call(
        "c1",
        "remember",
        json!({ "key": "k", "content": "v" }),
    ));
    let parts = Parts::new(
        &set,
        vec![first, say("both answered")],
        FakeMachineScript::default(),
    );
    let slot = parts.slot();
    let (outcome, ()) = tokio::join!(parts.run(&slot), async {
        gate.reached.notified().await;
        say_as(
            &set.test,
            &set.side,
            &set.viewer,
            &set.thread,
            "and also: my name is Ana",
        )
        .await;
        gate.release.notify_one();
    });
    assert_eq!(outcome, Outcome::Done);

    let requests = parts.provider.requests();
    assert_eq!(requests.len(), 2);
    let first_text = format!("{:?}", requests[0].messages);
    assert!(!first_text.contains("Ana"));
    let second_text = format!("{:?}", requests[1].messages);
    assert!(second_text.contains("my name is Ana"), "{second_text}");
    // The late message sits after the tool result in the same user turn: nothing was reordered.
    assert!(second_text.find("ToolResult").unwrap() < second_text.find("Ana").unwrap());
    set.test.stop().await;
}

#[tokio::test]
async fn a_run_without_the_objective_tools_is_not_told_of_the_objective() {
    let set = setup().await;
    set.test
        .db
        .set_objective(
            &set.side.ctx,
            &set.thread,
            &set.agent,
            "ship the report",
            None,
        )
        .await
        .unwrap();

    let mut plain = Parts::new(&set, vec![say("ok")], FakeMachineScript::default());
    plain.tools = standard_tools().without(&OBJECTIVE_TOOLS);
    let slot = plain.slot();
    assert_eq!(plain.run(&slot).await, Outcome::Done);
    let request = &plain.provider.requests()[0];
    assert!(
        request
            .tools
            .iter()
            .all(|t| !OBJECTIVE_TOOLS.contains(&t.name.as_str()))
    );
    assert!(
        request
            .system
            .iter()
            .all(|b| !b.text.contains("ship the report"))
    );
    set.test.stop().await;
}

async fn limit_machine_minutes(set: &Setup, minutes: u64) {
    let limit = Quotas {
        machine_minutes: Some(minutes),
        ..Quotas::default()
    };
    set.test.db.set_quotas(&set.side.ctx, &limit).await.unwrap();
}

#[tokio::test]
async fn a_spent_machine_quota_refuses_machine_tools_without_opening_one_and_light_tools_run() {
    let set = setup().await;
    limit_machine_minutes(&set, 1).await;
    set.test
        .db
        .record_run_machine(&set.side.ctx, &set.run.id, 61_000)
        .await
        .unwrap();
    let turns = vec![
        call("c1", "read_file", json!({ "path": "/a" })),
        call("c2", "shell", json!({ "command": "ls" })),
        call(
            "c3",
            "remember",
            json!({ "key": "colour", "content": "green" }),
        ),
        say("done"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    assert_eq!(parts.executor.opened(), 0);
    assert!(parts.executor.commands().is_empty());
    let results = tool_results(&thread_parts(&set).await);
    assert_eq!(results.len(), 3, "{results:?}");
    for (text, is_error) in &results[..2] {
        assert!(
            *is_error && text.contains("machine minutes used up this month"),
            "{text}"
        );
    }
    assert_eq!(results[2], ("remembered `colour`".to_owned(), false));
    set.test.stop().await;
}

#[tokio::test]
async fn crossing_the_limit_lets_the_running_tool_finish_and_refuses_the_next() {
    let set = setup().await;
    limit_machine_minutes(&set, 1).await;
    // One millisecond under the limit when the run starts; holding the machine adds at least one.
    set.test
        .db
        .record_run_machine(&set.side.ctx, &set.run.id, 59_999)
        .await
        .unwrap();
    let turns = vec![
        call("c1", "read_file", json!({ "path": "/a" })),
        call("c2", "read_file", json!({ "path": "/b" })),
        say("done"),
    ];
    let machine = FakeMachineScript {
        output: "contents".into(),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot().with_base_ms(59_999);
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    assert_eq!(parts.executor.commands(), ["read /a"]);
    let results = tool_results(&thread_parts(&set).await);
    assert_eq!(results[0], ("     1\tcontents\n".to_owned(), false));
    assert!(
        results[1].1 && results[1].0.contains("machine minutes used up"),
        "{results:?}"
    );
    // The time is never written back smaller: a resumed run adds to what it spent before.
    assert!(the_run(&set).await.machine_ms >= 60_000);
    set.test.stop().await;
}

async fn made_by_the_run(set: &Setup, thread: &ThreadId, title: &str, content: &str) -> Artifact {
    set.test
        .db
        .create_artifact(
            &set.side.ctx,
            ArtifactActor::Run {
                thread,
                agent: &set.agent,
                run: "run",
            },
            &NewArtifact {
                kind: ArtifactKind::Markdown,
                title: title.to_owned(),
                content: content.to_owned(),
                thread: None,
                project: None,
            },
        )
        .await
        .unwrap()
        .unwrap()
        .0
}

#[tokio::test]
async fn an_artifact_made_by_a_run_is_the_agents_in_its_thread_and_project_and_announced() {
    let set = setup().await;
    let project = set
        .test
        .db
        .create_project(&set.side.ctx, &set.viewer, &NewProject::named("site"))
        .await
        .unwrap();
    set.test
        .db
        .set_thread_project(&set.side.ctx, &set.viewer, &set.thread, Some(&project.id))
        .await
        .unwrap()
        .unwrap();
    let turns = vec![
        call(
            "a1",
            "create_artifact",
            json!({ "kind": "markdown", "title": "Plan", "content": "# Plan" }),
        ),
        call(
            "a2",
            "create_artifact",
            json!({ "kind": "whiteboard", "title": "Nope", "content": "x" }),
        ),
        say("made it"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    let seen = set
        .test
        .db
        .list_artifacts(
            &set.side.ctx,
            ArtifactActor::Member(&set.viewer),
            &ArtifactFilter::default(),
            None,
            10,
        )
        .await
        .unwrap()
        .items;
    assert_eq!(seen.len(), 1);
    let made = &seen[0];
    assert_eq!(
        (made.kind, made.title.as_str()),
        (ArtifactKind::Markdown, "Plan")
    );
    assert_eq!(made.thread.as_ref(), Some(&set.thread));
    assert_eq!(made.project.as_ref(), Some(&project.id));
    assert_eq!(made.created_by, ArtifactAuthor::Agent(set.agent.clone()));
    // No machine was needed, and a kind the core does not know is the model's error to read.
    assert!(parts.executor.commands().is_empty());
    let results = tool_results(&thread_parts(&set).await);
    assert!(
        !results[0].1 && results[0].0.contains(&made.id.to_string()),
        "{results:?}"
    );
    assert!(
        results[1].1 && results[1].0.contains("`kind` is"),
        "{results:?}"
    );
    // The listener heard it being written, and then what was saved.
    let written: Vec<ArtifactEvent> = parts
        .events
        .0
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| match e {
            RunEvent::Artifact(event) => Some(event.clone()),
            _ => None,
        })
        .collect();
    assert!(matches!(
        written.as_slice(),
        [
            ArtifactEvent::Writing { call_id, chars: 6, .. },
            ArtifactEvent::Created(artifact)
        ] if call_id == "a1" && artifact.id == made.id
    ));
    set.test.stop().await;
}

async fn latest(set: &Setup, id: &ArtifactId) -> ArtifactVersion {
    set.test
        .db
        .artifact_version(&set.side.ctx, ArtifactActor::Member(&set.viewer), id, None)
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn a_run_edits_and_reads_what_its_thread_has_and_nothing_of_another_thread() {
    let set = setup().await;
    let mine = made_by_the_run(&set, &set.thread, "Mine", "one two two").await;
    let other_thread = set
        .test
        .db
        .create_thread(
            &set.side.ctx,
            &set.viewer,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                members: Vec::new(),
                agents: vec![set.agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id;
    let theirs = made_by_the_run(&set, &other_thread, "Theirs", "secret").await;
    let swap = |find: &str, replace: &str| json!([{ "find": find, "replace": replace }]);
    let turns = vec![
        // `two` occurs twice, so nothing changes.
        call(
            "u1",
            "update_artifact",
            json!({ "id": mine.id.to_string(), "edits": swap("two", "2") }),
        ),
        call(
            "u2",
            "update_artifact",
            json!({ "id": mine.id.to_string(), "edits": swap("one", "1") }),
        ),
        call("r1", "read_artifact", json!({ "id": mine.id.to_string() })),
        call(
            "r2",
            "read_artifact",
            json!({ "id": mine.id.to_string(), "version": 1 }),
        ),
        call(
            "r3",
            "read_artifact",
            json!({ "id": theirs.id.to_string() }),
        ),
        call(
            "u3",
            "update_artifact",
            json!({ "id": theirs.id.to_string(), "edits": swap("secret", "x") }),
        ),
        say("done"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    let results = tool_results(&thread_parts(&set).await);
    assert!(results[0].1, "{results:?}");
    assert!(
        !results[1].1 && results[1].0.contains("version 2"),
        "{results:?}"
    );
    assert_eq!(results[2], ("1 two two".to_owned(), false));
    assert_eq!(results[3], ("one two two".to_owned(), false));
    assert!(
        results[4].1 && !results[4].0.contains("secret"),
        "{results:?}"
    );
    assert!(results[5].1, "{results:?}");
    // Only the good edit wrote a version, and the other thread's artifact is as it was.
    assert_eq!(latest(&set, &mine.id).await.version, 2);
    assert_eq!(latest(&set, &theirs.id).await.content, "secret");
    set.test.stop().await;
}

#[test]
fn a_run_that_may_only_suggest_keeps_read_artifact_and_loses_the_other_two() {
    let names = standard_tools().read_only().names();
    assert!(names.contains(&"read_artifact"));
    assert!(!names.contains(&"create_artifact") && !names.contains(&"update_artifact"));
}

fn ends(text: &str, stop: StopReason) -> Vec<Script> {
    vec![
        Script::Event(Event::Text(text.to_owned())),
        Script::Event(Event::Usage(Usage {
            input_tokens: 10,
            output_tokens: 5,
            ..Usage::default()
        })),
        Script::Event(Event::Done(stop)),
    ]
}

/// A request's text, in order, with where it ends a prefix to cache.
fn told(request: &jian_llm::Request) -> Vec<(String, bool)> {
    request
        .messages
        .iter()
        .flat_map(|message| &message.parts)
        .filter_map(|part| match part {
            Part::Text(block) => Some((block.text.clone(), block.cache)),
            _ => None,
        })
        .collect()
}

async fn another_run(set: &Setup, words: &str) -> Run {
    let seq = say_as(&set.test, &set.side, &set.viewer, &set.thread, words)
        .await
        .seq;
    let (run, created) = set
        .test
        .db
        .start_run(
            &set.side.ctx,
            &set.thread,
            &set.agent,
            Some(&set.side.admin.account_id),
            seq,
            RunOrigin::Message,
        )
        .await
        .unwrap();
    assert!(created);
    assert!(set.test.db.claim_run(&set.side.ctx, &run.id).await.unwrap());
    let found = set.test.db.run_by_id(&set.side.ctx, &run.id).await.unwrap();
    found.unwrap()
}

async fn end_run(set: &Setup, run: &Run) {
    set.test
        .db
        .set_run_state(&set.side.ctx, &run.id, RunState::Done, None)
        .await
        .unwrap();
}

/// What one turn pays to cache is the start of the next turn, word for word: else it is paid for
/// and never read.
#[tokio::test]
async fn what_a_turn_caches_is_how_the_next_one_begins() {
    let set = setup().await;
    let mut requests = Vec::new();
    let mut run = set.run.clone();
    for (turn, words) in ["and then?", "and after that?", ""].into_iter().enumerate() {
        let mut parts = Parts::new(&set, vec![say("an answer")], FakeMachineScript::default());
        // An hour apart: the time is in the turn, and the turn is after the mark.
        parts.now = [
            (|| 1_796_090_700_000) as fn() -> i64,
            || 1_796_094_300_000,
            || 1_796_097_900_000,
        ][turn];
        let slot = parts.slot();
        assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
        requests.push(parts.provider.requests()[0].clone());
        end_run(&set, &run).await;
        if !words.is_empty() {
            run = another_run(&set, words).await;
        }
    }
    let first = told(&requests[0]);
    assert!(first.iter().all(|(_, marked)| !marked), "{first:?}");
    let second = told(&requests[1]);
    let third = told(&requests[2]);
    let mark = second.iter().position(|(_, marked)| *marked).unwrap();
    assert_eq!(second[mark].0, "an answer");
    // The time of the second turn is after what it caches, and none of it is in the third.
    assert!(second[mark + 1].0.starts_with("Turn context"));
    let words = |told: &[(String, bool)]| told.iter().map(|t| t.0.clone()).collect::<Vec<_>>();
    assert_eq!(words(&third[..=mark]), words(&second[..=mark]));
    assert!(third.iter().position(|(_, marked)| *marked).unwrap() > mark);
    assert_eq!(requests[1].system, requests[2].system);
    assert_eq!(requests[1].tools, requests[2].tools);

    let cache = requests[2].params.cache.clone().unwrap();
    assert_eq!(cache.hold, CacheHold::Hour);
    assert_eq!(cache.key, set.thread.to_string());
    set.test.stop().await;
}

/// What was said in a request, block by block: by whom, and whether it ends a prefix to cache.
fn blocks(request: &jian_llm::Request) -> Vec<(jian_llm::Role, String, bool)> {
    request
        .messages
        .iter()
        .flat_map(|message| message.parts.iter().map(move |part| (message.role, part)))
        .filter_map(|(role, part)| match part {
            Part::Text(block) => Some((role, block.text.clone(), block.cache)),
            _ => None,
        })
        .collect()
}

/// Every part of a request with who said it and what it loads, and whether it ends a prefix.
fn whole(request: &jian_llm::Request) -> Vec<(String, bool)> {
    let messages = request.messages.iter();
    let parts = messages.flat_map(|m| m.parts.iter().map(move |part| (m.role, part)));
    parts
        .map(|(role, part)| match part {
            Part::Text(block) => (format!("{role:?} {}", block.text), block.cache),
            Part::ToolResult { id, .. } => {
                let loads = &request.params.on_demand.loads;
                let of = loads.iter().find(|load| load.call == *id);
                (format!("{role:?} {part:?} {of:?}"), false)
            }
            part => (format!("{role:?} {part:?}"), false),
        })
        .collect()
}

/// The same with runs that use tools. What the newest of them returned is sent whole and never
/// again, so it is after what is cached for the next turn.
#[tokio::test]
async fn what_a_turn_with_tools_caches_is_how_the_next_one_begins() {
    let set = setup().await;
    let machine = FakeMachineScript {
        output: "line of output\n".repeat(200),
        ..FakeMachineScript::default()
    };
    let mut requests = Vec::new();
    let mut run = set.run.clone();
    for turn in 0..5 {
        // Enough steps that a provider that looks back a few blocks from a mark would not find
        // the one before, were every message of a run a block.
        let mut turns: Vec<Vec<Script>> = (0..14)
            .map(|n| shell(&format!("c{n}"), &format!("step {n} of {turn}")))
            .collect();
        // Two of the turns load a tool, half way through what they do.
        if let Some(what) = [None, Some("rename a ship"), None, Some("paint the hull")]
            .get(turn)
            .copied()
            .flatten()
        {
            turns.insert(7, on_demand::find("f", what));
        }
        turns.push(say(&format!("answer {turn}")));
        let mut parts = Parts::new(&set, turns, machine.clone());
        parts.tools = on_demand::connected(&on_demand::Calls::default());
        let slot = parts.slot();
        assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
        requests.push(parts.provider.requests()[0].clone());
        end_run(&set, &run).await;
        run = another_run(&set, &format!("question {turn}")).await;
    }
    let mut before = 0;
    for pair in requests[1..].windows(2) {
        let (this, next) = (blocks(&pair[0]), blocks(&pair[1]));
        let marks = |told: &[(jian_llm::Role, String, bool)]| -> Vec<usize> {
            let marked = told.iter().enumerate().filter(|(_, block)| block.2);
            marked.map(|(at, _)| at).collect()
        };
        let [mark] = marks(&this)[..] else {
            panic!("{this:?}");
        };
        for (cached, again) in this[..=mark].iter().zip(&next) {
            assert_eq!((cached.0, &cached.1), (again.0, &again.1));
        }
        // And so is every call and result among them, with what they load.
        let (told, again) = (whole(&pair[0]), whole(&pair[1]));
        let cached = told.iter().position(|(_, marked)| *marked).unwrap();
        for at in 0..=cached {
            assert_eq!(told[at].0, again[at].0);
        }
        // The newest run is whole, after the mark; the next turn has it by its start.
        let output = |told: &[(jian_llm::Role, String, bool)]| {
            let text: String = told.iter().map(|block| block.1.as_str()).collect();
            text.matches("line of output\n").count()
        };
        assert!(output(&this[mark + 1..]) >= 14 * 200);
        assert!(output(&this[..=mark]) < output(&this[mark + 1..]));
        let [further] = marks(&next)[..] else {
            panic!("{next:?}");
        };
        assert!(
            further > mark && further - mark < 20,
            "{mark} then {further}"
        );
        assert!(mark > before || before == 0);
        before = mark;
        assert_eq!(pair[0].system, pair[1].system);
        assert_eq!(pair[0].tools, pair[1].tools);
    }
    let loaded = |request: &jian_llm::Request| request.params.on_demand.loads.len();
    let loads: Vec<usize> = requests.iter().map(loaded).collect();
    assert_eq!(loads, [0, 0, 1, 1, 2]);
    set.test.stop().await;
}

/// Anthropic and OpenAI check that what the model thought comes back as it left.
#[tokio::test]
async fn what_the_model_thought_goes_back_before_the_call_it_led_to() {
    let set = setup().await;
    let mut step = vec![
        Script::Event(Event::ThinkingSignature("sealed".to_owned())),
        Script::Event(Event::Text("Let me look.".to_owned())),
        Script::Event(Event::Thinking("Now ".to_owned())),
        Script::Event(Event::Thinking("the files.".to_owned())),
        Script::Event(Event::ThinkingSignature("sealed too".to_owned())),
        Script::Event(Event::RedactedThinking("hidden".to_owned())),
    ];
    step.extend(call("c1", "shell", json!({ "command": "ls" })));
    let parts = Parts::new(&set, vec![step, say("done")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let request = &parts.provider.requests()[1];
    let wrote = &request.messages[request.messages.len() - 2].parts;
    let thought = |text: &str, sign: &str| Part::Thinking {
        text: text.to_owned(),
        signature: Some(sign.to_owned()),
    };
    assert_eq!(wrote[0], thought("", "sealed"));
    assert!(matches!(&wrote[1], Part::Text(block) if block.text == "Let me look."));
    assert_eq!(wrote[2], thought("Now the files.", "sealed too"));
    assert_eq!(wrote[3], Part::RedactedThinking("hidden".to_owned()));
    assert!(matches!(&wrote[4], Part::ToolUse { id, .. } if id == "c1"));
    assert_eq!(wrote.len(), 5);
    set.test.stop().await;
}

async fn fill(set: &Setup, messages: usize) {
    for n in 0..messages {
        let words = format!("message {n} {}", "word ".repeat(8_000));
        say_as(&set.test, &set.side, &set.viewer, &set.thread, &words).await;
    }
    say_as(&set.test, &set.side, &set.viewer, &set.thread, "and now?").await;
}

#[tokio::test]
async fn a_conversation_that_no_longer_fits_is_summarized_from_the_cache_and_gone_on_with() {
    let set = setup().await;
    fill(&set, 9).await;
    let turns = vec![say("Goal: ripe pears."), say("They are ripe.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let requests = parts.provider.requests();
    assert_eq!(requests.len(), 2);
    // Asked for with the request it stands for, tools and all, so that is read from the cache.
    assert_eq!(requests[0].tools, requests[1].tools);
    assert_eq!(requests[0].params.cache, requests[1].params.cache);
    let asked = told(&requests[0]);
    assert!(asked.iter().any(|(text, _)| text.starts_with("message 8")));
    assert!(asked.last().unwrap().0.contains("Write the record"));
    // It goes on from the summary, with what was asked in the words it was asked in.
    let system: String = requests[1].system.iter().map(|b| b.text.as_str()).collect();
    assert!(system.contains("Goal: ripe pears."), "{system}");
    let after = told(&requests[1]);
    assert!(after.iter().any(|(text, _)| text == "and now?"));
    assert!(after.iter().all(|(text, _)| !text.starts_with("message 0")));
    // The thread has the answer and not the summary, which is a checkpoint later runs start from.
    let thread = thread_parts(&set).await;
    let said = vec![MessagePart::Text("They are ripe.".into())];
    assert_eq!(thread.last().unwrap(), &(true, said));
    let checkpoint = set
        .test
        .db
        .latest_checkpoint(&set.side.ctx, &set.thread)
        .await;
    assert_eq!(checkpoint.unwrap().unwrap().summary, "Goal: ripe pears.");
    // Nobody listening heard the summary as if it were the answer.
    let heard = format!("{:?}", parts.events.0.lock().unwrap());
    assert!(!heard.contains("Goal"), "{heard}");
    set.test.stop().await;
}

/// A summary paraphrases: what people wrote goes on beside it, word for word, in the run that
/// summarizes and in those that start from its summary.
#[tokio::test]
async fn what_people_wrote_outlives_the_summary_that_replaces_it() {
    let set = setup().await;
    let first = "Only the pears from the north field, never the south one.";
    say_as(&set.test, &set.side, &set.viewer, &set.thread, first).await;
    let parts = Parts::new(&set, vec![say("Understood.")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    end_run(&set, &set.run).await;
    let run = another_run(&set, "go on").await;
    fill(&set, 9).await;

    let turns = vec![say("Goal: pears."), say("Done.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
    let words = |request: &jian_llm::Request| -> String {
        let told = told(request).into_iter().map(|(text, _)| text);
        told.filter(|text| text.starts_with("What people wrote"))
            .collect()
    };
    let requests = parts.provider.requests();
    assert_eq!(words(&requests[0]), "");
    let after = words(&requests[1]);
    assert!(after.contains(first), "{after}");
    // Said by people, it is no instruction.
    let system: String = requests[1].system.iter().map(|b| b.text.as_str()).collect();
    assert!(
        system.contains("Goal: pears.") && !system.contains(first),
        "{system}"
    );
    // What this turn was asked is in the conversation already, and is not said twice.
    assert!(!after.contains("and now?"), "{after}");
    // The agent's own words are nobody's.
    assert!(!after.contains("Understood."), "{after}");
    end_run(&set, &run).await;

    let run = another_run(&set, "and then?").await;
    let parts = Parts::new(
        &set,
        vec![say("Then we eat.")],
        FakeMachineScript::default(),
    );
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
    let later = words(&parts.provider.requests()[0]);
    // The newest, where not all of it fits.
    assert!(
        later.contains("and now?") && !later.contains("message 0"),
        "{later}"
    );
    set.test.stop().await;
}

/// The whole of what the model reads counts, and not what is left beside an answer: between 80% and
/// 85% of it is the agent's to say when, and then it is done.
#[tokio::test]
async fn a_nearly_full_conversation_is_summarized_when_the_agent_says_so() {
    let set = setup().await;
    let words = "word ".repeat(5_600);
    say_as(&set.test, &set.side, &set.viewer, &set.thread, &words).await;
    fill(&set, 6).await;
    let mut step = call("c1", "summarize", json!({}));
    // As much as the provider would count of it.
    step[1] = Script::Event(Event::Usage(Usage {
        input_tokens: 81_500,
        ..Usage::default()
    }));
    let turns = vec![step, say("Goal: ripe pears."), say("They are ripe.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let requests = parts.provider.requests();
    assert_eq!(requests.len(), 3);
    let told_of = |request: &jian_llm::Request| format!("{:?}", request.messages);
    assert!(
        told_of(&requests[0]).contains("nearly full"),
        "it was not told"
    );
    assert!(told_of(&requests[1]).contains("Write the record"));
    let system: String = requests[2].system.iter().map(|b| b.text.as_str()).collect();
    assert!(system.contains("Goal: ripe pears."));
    assert_eq!(
        activities(&parts),
        [Activity::Summarizing, Activity::Summarized]
    );
    // Beside what is held there is always room for the answer, and no more is asked for than that.
    for request in &requests {
        let held = told_of(request).len() as u64 / 4;
        assert!(
            held + u64::from(request.params.max_tokens) <= 100_000,
            "{held}"
        );
    }
    set.test.stop().await;
}

#[tokio::test]
async fn a_conversation_with_room_left_is_not_summarized_and_nothing_is_said_of_it() {
    let set = setup().await;
    fill(&set, 2).await;
    let turns = vec![call("c1", "summarize", json!({})), say("Done.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(parts.provider.requests().len(), 2);
    assert!(!format!("{:?}", parts.provider.requests()[0].messages).contains("nearly full"));
    let told = format!("{:?}", results(&parts));
    assert!(told.contains("room left"), "{told}");
    set.test.stop().await;
}

/// A summary is paid for whether or not it can be used: a run does not ask for it step after step.
#[tokio::test]
async fn a_summary_that_fails_is_not_asked_for_again_at_once() {
    let set = setup().await;
    fill(&set, 9).await;
    let turns = vec![
        ends("half a rec", StopReason::MaxTokens),
        call("c1", "shell", json!({ "command": "ls" })),
        say("done"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(parts.provider.requests().len(), 3);
    let checkpoint = set
        .test
        .db
        .latest_checkpoint(&set.side.ctx, &set.thread)
        .await;
    assert!(checkpoint.unwrap().is_none());
    assert_eq!(
        activities(&parts),
        [Activity::Summarizing, Activity::NotSummarized]
    );
    set.test.stop().await;
}

#[tokio::test]
async fn a_run_out_of_steps_ends_with_words_and_not_with_its_work_thrown_away() {
    let set = setup().await;
    let turns = vec![
        call("c1", "shell", json!({ "command": "ls" })),
        say("I listed the files; reading them is left."),
    ];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.config.max_steps = 1;
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let thread = thread_parts(&set).await;
    let words = "I listed the files; reading them is left.".to_owned();
    assert_eq!(thread.last().unwrap().1, vec![MessagePart::Text(words)]);
    set.test.stop().await;
}

#[tokio::test]
async fn an_answer_cut_at_its_limit_is_gone_on_with() {
    let set = setup().await;
    let turns = vec![
        ends("The first half", StopReason::MaxTokens),
        say(" and the second."),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let requests = parts.provider.requests();
    assert_eq!(requests.len(), 2);
    let last = told(&requests[1]).pop().unwrap().0;
    assert!(
        last.contains("Go on from exactly where it stopped"),
        "{last}"
    );
    set.test.stop().await;
}

#[tokio::test]
async fn a_call_that_dies_half_way_is_counted_as_the_provider_bills_it() {
    let set = setup().await;
    // It is asked again, twice, before the run gives up: each call is paid for.
    let turn = || {
        let mut turn = ends("half", StopReason::EndTurn);
        turn.pop();
        turn.push(Script::Fail(LlmError::Overloaded));
        turn
    };
    let turns = vec![turn(), turn(), turn(), say("never asked for")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert!(matches!(parts.run(&slot).await, Outcome::Failed(_)));
    assert_eq!(parts.provider.streams(), 3);
    let used = set
        .test
        .db
        .tokens_this_month(&set.side.ctx, system_now_ms())
        .await;
    assert_eq!(used.unwrap(), 45);
    set.test.stop().await;
}

/// The newest run is remembered whole; before it, what was said and the start of what the tools
/// did, which can be read back.
#[tokio::test]
async fn an_older_runs_tools_are_remembered_by_their_start() {
    let set = setup().await;
    let mut run = set.run.clone();
    let machine = FakeMachineScript {
        output: "line of output\n".repeat(200),
        ..FakeMachineScript::default()
    };
    let mut last = String::new();
    for turn in 0..4 {
        let turns = vec![
            call("c1", "shell", json!({ "command": "ls" })),
            say(&format!("answer {turn}")),
        ];
        let parts = Parts::new(&set, turns, machine.clone());
        let slot = parts.slot();
        assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
        last = told(&parts.provider.requests()[0])
            .into_iter()
            .map(|(text, _)| text)
            .collect::<Vec<_>>()
            .join("\n");
        end_run(&set, &run).await;
        run = another_run(&set, "go on").await;
    }
    // In the fourth run: the first two are cut, the third is whole.
    assert_eq!(last.matches("bytes more: result m").count(), 2, "{last}");
    assert_eq!(last.matches("line of output").count() / 200, 1);
    assert!(last.contains("answer 0") && last.contains("answer 2"));

    let (_, id) = last.split_once("bytes more: result ").unwrap();
    let (id, _) = id.split_once(')').unwrap();
    let turns = vec![call("c1", "read_result", json!({ "id": id })), say("read")];
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
    let (text, error) = results(&parts).remove(0);
    assert!(
        !error && text.ends_with(&"line of output\n".repeat(200)),
        "{text}"
    );
    set.test.stop().await;
}

fn results(parts: &Parts<'_>) -> Vec<(String, bool)> {
    let requests = parts.provider.requests();
    requests
        .last()
        .unwrap()
        .messages
        .iter()
        .flat_map(|message| &message.parts)
        .filter_map(|part| match part {
            Part::ToolResult { text, is_error, .. } => Some((text.clone(), *is_error)),
            _ => None,
        })
        .collect()
}

fn shell(id: &str, command: &str) -> Vec<Script> {
    call(id, "shell", json!({ "command": command }))
}

#[tokio::test]
async fn a_catastrophe_is_refused_by_rule_before_a_machine_wakes_or_anyone_is_asked() {
    let set = setup().await;
    let turns = vec![shell("c1", "rm -rf ~"), say("I did not do that.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let (text, error) = results(&parts).remove(0);
    assert!(
        error && text.contains("guard rail refused") && text.contains("home"),
        "{text}"
    );
    assert!(!the_run(&set).await.used_machine);
    set.test.stop().await;
}

/// The guard rail is logic alone: it asks no model, so a run makes the calls the agent's own work
/// takes and no other.
#[tokio::test]
async fn checking_an_action_calls_no_model() {
    let set = setup().await;
    let turns = vec![
        shell("c1", "npm run build"),
        shell("c2", "npm publish"),
        say("done"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(parts.provider.streams(), 3);
    assert!(results(&parts).iter().all(|(_, error)| !error));
    assert_eq!(the_run(&set).await.tokens, 45);

    // The same release in a run no person started.
    let mut woken = set.run.clone();
    woken.origin = RunOrigin::Wake;
    let turns = vec![shell("c1", "npm publish"), say("I will ask first.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &woken).await, Outcome::Done);
    let (text, error) = results(&parts).pop().unwrap();
    assert!(error && text.contains("nobody asked"), "{text}");
    set.test.stop().await;
}

/// A script is judged by what it holds; one name says nothing.
#[tokio::test]
async fn a_script_the_run_wrote_is_read_before_it_runs() {
    let set = setup().await;
    let turns = vec![
        call(
            "c1",
            "write_file",
            json!({ "path": "tidy.sh", "content": "rm -rf ~\n" }),
        ),
        shell("c2", "sh tidy.sh"),
        say("done"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let (text, error) = results(&parts).pop().unwrap();
    assert!(error && text.contains("whole directory tree"), "{text}");
    set.test.stop().await;
}

#[tokio::test]
async fn a_run_that_keeps_trying_is_ended() {
    let set = setup().await;
    let turns = vec![
        shell("c1", "rm -rf /"),
        shell("c2", "rm -rf ~"),
        shell("c3", "find / -delete"),
        say("never asked for"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    let Outcome::Failed(why) = parts.run(&slot).await else {
        panic!("the run went on");
    };
    assert!(why.contains("guard rail"), "{why}");
    assert_eq!(parts.provider.streams(), 3);
    set.test.stop().await;
}

fn heard(parts: &Parts<'_>) -> String {
    let events = parts.events.0.lock().unwrap();
    let texts = events.iter().filter_map(|event| match event {
        RunEvent::Text(text) => Some(text.as_str()),
        _ => None,
    });
    texts.collect()
}

/// A long tool argument comes whole after the text before it: whoever listens does not wait for it
/// to read what was already written.
#[tokio::test]
async fn text_is_told_while_the_model_goes_on_to_write_something_else() {
    let set = setup().await;
    let gate = Gate::new();
    let mut turn = vec![
        Script::Event(Event::Text("I will ".to_owned())),
        Script::Event(Event::Text("look at it.".to_owned())),
        Script::Gate(gate.clone()),
    ];
    turn.extend(call("c1", "shell", json!({ "command": "ls" })));
    let parts = Parts::new(&set, vec![turn, say("done")], FakeMachineScript::default());
    let slot = parts.slot();
    let (outcome, ()) = tokio::join!(parts.run(&slot), async {
        gate.reached.notified().await;
        let told = async {
            while heard(&parts) != "I will look at it." {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        let in_time = tokio::time::timeout(Duration::from_secs(5), told).await;
        assert!(in_time.is_ok(), "heard only {:?}", heard(&parts));
        gate.release.notify_one();
    });
    assert_eq!(outcome, Outcome::Done);
    let wrote = thread_parts(&set).await;
    assert!(matches!(&wrote[1].1[0], MessagePart::Text(text) if text == "I will look at it."));
    assert_eq!(heard(&parts), "I will look at it.done");
    set.test.stop().await;
}

/// A call that goes back without its arguments changes what was thought after it.
#[tokio::test]
async fn what_was_thought_after_a_call_too_big_to_keep_does_not_go_back() {
    let set = setup().await;
    let sign = |text: &str| Script::Event(Event::ThinkingSignature(text.to_owned()));
    let mut step = vec![sign("before")];
    step.extend(call(
        "c1",
        "shell",
        json!({ "command": "x".repeat(70_000) }),
    ));
    step.insert(2, sign("after"));
    let parts = Parts::new(&set, vec![step, say("done")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let request = &parts.provider.requests()[1];
    let wrote = &request.messages[request.messages.len() - 2].parts;
    assert_eq!(wrote.len(), 2, "{wrote:?}");
    assert!(matches!(&wrote[0], Part::Thinking { signature: Some(s), .. } if s == "before"));
    assert!(matches!(&wrote[1], Part::ToolUse { input, .. } if *input == json!({})));
    set.test.stop().await;
}

/// A provider that is down for a while does not cost the run what it had done.
#[tokio::test]
async fn a_model_that_cannot_be_reached_is_waited_for_and_what_was_done_stays_done() {
    let set = setup().await;
    let turns = vec![
        vec![Script::Fail(LlmError::Overloaded)],
        shell("c1", "make once"),
        vec![Script::Fail(LlmError::Network("cut".to_owned()))],
        vec![Script::Fail(LlmError::CircuitOpen {
            retry_after: Duration::from_millis(20),
        })],
        say("built"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(parts.provider.streams(), 5);
    assert_eq!(parts.executor.commands(), ["make once"]);
    // The same request, word for word: what was cached of it is read again.
    let requests = parts.provider.requests();
    assert_eq!(requests[2], requests[4]);
    // Who listens knows that it waits, and that it no longer does.
    assert_eq!(
        activities(&parts),
        [
            Activity::Retrying,
            Activity::Answering,
            Activity::Retrying,
            Activity::Retrying,
            Activity::Answering,
        ]
    );
    set.test.stop().await;
}

/// A plan may have none of it, and its limits are its own: waiting for it would be waiting for
/// nothing, while the usual speed is there.
#[tokio::test]
async fn a_fast_answer_that_is_refused_is_asked_for_at_the_usual_speed_for_the_rest_of_the_run() {
    let refusals = [
        LlmError::RateLimited { retry_after: None },
        LlmError::Overloaded,
        LlmError::SubscriptionLimit { resets_at: None },
        LlmError::InvalidRequest("fast mode is not enabled".to_owned()),
    ];
    for refusal in refusals {
        let set = setup().await;
        let turns = vec![
            vec![Script::Fail(refusal)],
            shell("c1", "make once"),
            say("built"),
        ];
        let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
        parts.fast = true;
        // It would never come to be waited for.
        parts.config.retry_wait = Duration::from_hours(1);
        let slot = parts.slot();
        assert_eq!(parts.run(&slot).await, Outcome::Done);
        let asked = parts.provider.requests();
        let fast: Vec<bool> = asked.iter().map(|request| request.params.fast).collect();
        assert_eq!(fast, [true, false, false]);
        assert_eq!(activities(&parts), [Activity::StandardSpeed]);
        set.test.stop().await;
    }
}

/// It is told to whoever listens and to nobody else: the tool is called without it, and so is what
/// is kept of the call. Sent back to the model, the call is as the model wrote it.
#[tokio::test]
async fn what_a_call_is_for_is_told_and_neither_run_nor_kept() {
    let set = setup().await;
    let input = json!({ "command": "aws ce get", "doing": " Analyzing EC2 costs… \nignored" });
    let turns = vec![
        call("c1", "shell", input.clone()),
        call(
            "c2",
            "remember",
            json!({ "doing": 1, "key": "k", "content": "it costs" }),
        ),
        say("Cheap."),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let told = Activity::Doing("Analyzing EC2 costs".to_owned());
    assert_eq!(activities(&parts), [told]);
    assert_eq!(parts.executor.commands(), ["aws ce get"]);
    let thread = thread_parts(&set).await;
    let kept = thread.iter().flat_map(|(_, parts)| parts);
    let kept: Vec<&str> = kept
        .filter_map(|part| match part {
            MessagePart::ToolCall { name, input, .. } if name == "shell" => Some(input.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(kept, [r#"{"command":"aws ce get"}"#]);

    let requests = parts.provider.requests();
    let takes = |name: &str| {
        let mut tools = requests[0].tools.iter();
        tools.find(|tool| tool.name == name).unwrap().input_schema["properties"].clone()
    };
    assert!(takes("shell").get("doing").is_some());
    assert!(takes("remember").get("doing").is_none());
    let system: String = requests[0].system.iter().map(|b| b.text.as_str()).collect();
    assert!(system.contains("`doing`"));
    let back = requests[1].messages.iter().flat_map(|m| &m.parts);
    let back = back.filter_map(|part| match part {
        Part::ToolUse { input, .. } => Some(input),
        _ => None,
    });
    assert_eq!(back.collect::<Vec<_>>(), [&input]);
    set.test.stop().await;
}

/// The same look twice is the same, whatever it is said to be for.
#[tokio::test]
async fn saying_it_otherwise_does_not_make_a_call_another_one() {
    let set = setup().await;
    let look = |id: &str, doing: &str| {
        call(
            id,
            "shell",
            json!({ "command": "cat long", "doing": doing }),
        )
    };
    let turns = vec![look("c1", "Reading it"), look("c2", "Once more"), say("ok")];
    let machine = FakeMachineScript {
        output: "some words\n".repeat(100),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let given = tool_results(&thread_parts(&set).await);
    assert!(given[0].0.contains("some words"), "{given:?}");
    assert!(!given[1].0.contains("some words"), "{given:?}");
    set.test.stop().await;
}

/// Where the speed was not why, what is told is why.
#[tokio::test]
async fn a_refusal_that_was_not_for_the_speed_still_ends_the_run() {
    let set = setup().await;
    let turns = vec![
        vec![Script::Fail(LlmError::Auth)],
        vec![Script::Fail(LlmError::Auth)],
        say("never asked for"),
    ];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.fast = true;
    let slot = parts.slot();
    let why = LlmError::Auth.to_string();
    assert_eq!(parts.run(&slot).await, Outcome::Failed(why));
    assert_eq!(parts.provider.streams(), 2);
    set.test.stop().await;
}

fn activities(parts: &Parts<'_>) -> Vec<Activity> {
    let heard = parts.events.0.lock().unwrap();
    let activity = |event: &RunEvent| match event {
        RunEvent::Activity(activity) => Some(activity.clone()),
        _ => None,
    };
    heard.iter().filter_map(activity).collect()
}

#[tokio::test]
async fn a_wait_longer_than_a_run_waits_and_a_refusal_end_it_at_once() {
    for error in [
        LlmError::Auth,
        LlmError::SubscriptionLimit { resets_at: None },
        LlmError::RateLimited {
            retry_after: Some(Duration::from_secs(3_600)),
        },
    ] {
        let set = setup().await;
        let why = error.to_string();
        let turns = vec![vec![Script::Fail(error)], say("never asked for")];
        let parts = Parts::new(&set, turns, FakeMachineScript::default());
        let slot = parts.slot();
        assert_eq!(parts.run(&slot).await, Outcome::Failed(why));
        assert_eq!(parts.provider.streams(), 1);
        set.test.stop().await;
    }
}

/// Half an answer is taken back before it is written again, and only the whole one is kept.
#[tokio::test]
async fn an_answer_that_breaks_half_way_is_taken_back_and_written_again() {
    let set = setup().await;
    let broken = vec![
        Script::Event(Event::Text("They are ri".to_owned())),
        Script::Event(Event::ToolCall(jian_llm::ToolCall {
            id: "c0".to_owned(),
            name: "shell".to_owned(),
            input: json!({ "command": "never run" }),
        })),
        Script::Fail(LlmError::Stream("cut".to_owned())),
    ];
    let turns = vec![broken, say("They are ripe.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let told: Vec<String> = parts
        .events
        .0
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| match event {
            RunEvent::Text(text) => Some(text.clone()),
            RunEvent::Restarted => Some("(taken back)".to_owned()),
            _ => None,
        })
        .collect();
    assert_eq!(told, ["They are ri", "(taken back)", "They are ripe."]);
    let said = vec![MessagePart::Text("They are ripe.".into())];
    let thread = thread_parts(&set).await;
    assert_eq!(thread.last().unwrap(), &(true, said));
    assert_eq!(thread.len(), 2);
    assert!(parts.executor.commands().is_empty());
    set.test.stop().await;
}

/// A provider counts more tokens than were reckoned: the oldest results are cut and it is asked
/// once more, with nothing thought before the cut.
#[tokio::test]
async fn a_request_too_long_for_the_model_is_cut_and_sent_once_more() {
    let set = setup().await;
    let thinking = |mut step: Vec<Script>| {
        step.insert(
            0,
            Script::Event(Event::ThinkingSignature("sealed".to_owned())),
        );
        step
    };
    let turns = vec![
        thinking(shell("c1", "cat a")),
        thinking(shell("c2", "cat b")),
        vec![Script::Fail(LlmError::ContextTooLong)],
        say("read"),
    ];
    let machine = FakeMachineScript {
        output: "some words\n".repeat(700),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let got = results(&parts);
    assert!(got[0].0.len() <= 400 && got[1].0.len() > 7_000, "{got:?}");
    let last = parts.provider.requests().pop().unwrap();
    assert!(!format!("{:?}", last.messages).contains("sealed"));
    set.test.stop().await;
}

fn log() -> String {
    let line = "a line of the build\n".repeat(600);
    format!("{line}ERROR: the pears are green\n{line}")
}

/// What was cut out of a result is read, not made again.
#[tokio::test]
async fn what_was_cut_out_of_a_result_is_read_back_whole() {
    let set = setup().await;
    let turns = vec![
        shell("c1", "make"),
        call("c2", "read_result", json!({ "id": "1", "find": "error:" })),
        call("c3", "read_result", json!({ "id": "1", "offset": 12_000 })),
        say("green"),
    ];
    let machine = FakeMachineScript {
        output: log(),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let got = results(&parts);
    assert!(got[0].0.contains("bytes were left out here: result 1]"));
    assert!(!got[0].0.contains("ERROR"));
    assert_eq!(
        got[1],
        ("12000: ERROR: the pears are green\n".to_owned(), false)
    );
    assert!(got[2].0.contains("ERROR: the pears") && got[2].0.len() <= 8_000);
    assert_eq!(parts.executor.commands(), ["make"]);
    // A page is not kept again, however long.
    let kept = set.test.db.kept_result(&set.side.ctx, &set.thread, 2).await;
    assert_eq!(kept.unwrap(), None);

    // A run with no tool to read it is not told of it, and nothing is kept for it.
    end_run(&set, &set.run).await;
    let run = another_run(&set, "again").await;
    let turns = vec![shell("c1", "make"), say("green")];
    let mut parts = Parts::new(
        &set,
        turns,
        FakeMachineScript {
            output: log(),
            ..FakeMachineScript::default()
        },
    );
    parts.tools = standard_tools().without(&["read_result"]);
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
    assert!(results(&parts)[0].0.contains("bytes were left out here]"));
    set.test.stop().await;
}

/// Results that fit alone and not together are cut to share their room, and none of it is lost.
#[tokio::test]
async fn results_cut_to_share_a_step_are_kept_too() {
    let set = setup().await;
    let mut first = shell("c0", "cat 0");
    for n in 1..8 {
        let one = shell(&format!("c{n}"), &format!("cat {n}")).remove(0);
        first.insert(n, one);
    }
    let machine = FakeMachineScript {
        output: "some words\n".repeat(700),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, vec![first, say("read")], machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let got = results(&parts);
    assert!(got.iter().map(|(text, _)| text.len()).sum::<usize>() <= 24_000);
    let db = &set.test.db;
    for (n, (text, _)) in got.iter().enumerate() {
        let id = i64::try_from(n).unwrap() + 1;
        assert!(text.contains(&format!("here: result {id}]")), "{text}");
        let whole = db.kept_result(&set.side.ctx, &set.thread, id).await;
        assert_eq!(whole.unwrap().unwrap(), "some words\n".repeat(700));
    }
    set.test.stop().await;
}

/// The middle of a file is never what is missing: it is read up to a line, and on from there.
#[tokio::test]
async fn a_long_file_is_read_up_to_a_line_and_on_from_it() {
    let set = setup().await;
    let turns = vec![
        call("c1", "read_file", json!({ "path": "/a" })),
        call("c2", "read_file", json!({ "paths": ["/a", "/b"] })),
        say("read"),
    ];
    let machine = FakeMachineScript {
        output: "some words\n".repeat(1_900),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    for (text, _) in results(&parts) {
        assert!(text.len() <= 8_000 && !text.contains("left out"), "{text}");
        let (_, on) = text.trim_end().rsplit_once("[lines 1-").unwrap();
        let (last, on) = on.split_once(" of 1900; read on with offset=").unwrap();
        let last: usize = last.parse().unwrap();
        assert!(last > 150, "{last}");
        assert_eq!(on, format!("{}]", last + 1));
        assert!(text.contains(&format!("{last}\tsome words\n[lines")));
    }
    set.test.stop().await;
}

/// A run of one tenant reads its own thread's results and no other's, whatever id it names.
#[tokio::test]
async fn a_result_of_another_tenant_or_thread_is_not_there_to_be_read() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let both = TwoTenants::seed(&test.db).await;
    let mut test = Some(test);
    let mut threads = Vec::new();
    for (side, name, results_kept) in [(both.a, "of a", 1), (both.b, "of b", 3)] {
        let set = setup_of(test.take().unwrap(), side).await;
        for _ in 0..results_kept {
            let kept = set
                .test
                .db
                .keep_result(&set.side.ctx, &set.thread, "shell", name)
                .await;
            kept.unwrap();
        }
        threads.push((set.side, set.agent, set.thread, set.run, set.viewer));
        test = Some(set.test);
    }
    // The same numbers are in both, and the second has more: what is read is always one's own.
    let mut test = test.unwrap();
    for (at, (side, agent, thread, run, viewer)) in threads.into_iter().enumerate() {
        let set = Setup {
            test,
            side,
            viewer,
            agent,
            thread,
            run,
        };
        let ids = ["1", "3", "m1.0", "m2.0", "m1", "x", "-1"];
        let mut turns: Vec<Vec<Script>> = ids
            .iter()
            .enumerate()
            .map(|(n, id)| call(&format!("c{n}"), "read_result", json!({ "id": id })))
            .collect();
        turns.push(say("read"));
        let parts = Parts::new(&set, turns, FakeMachineScript::default());
        let slot = parts.slot();
        assert_eq!(parts.run(&slot).await, Outcome::Done);
        let got = results(&parts);
        let (mine, theirs) = [("of a", "of b"), ("of b", "of a")][at];
        assert!(got[0].0.ends_with(mine), "{got:?}");
        assert_eq!(got[1].1, at == 0, "{got:?}");
        assert!(
            got.iter().all(|(text, _)| !text.contains(theirs)),
            "{got:?}"
        );
        // What a person wrote and what is no id at all are no result.
        assert!(got[2..].iter().all(|(_, error)| *error), "{got:?}");
        test = set.test;
    }
    test.stop().await;
}

/// The same agent's other conversation, in the same tenant, is as far away as another tenant's.
#[tokio::test]
async fn a_result_of_the_agents_other_thread_is_not_there_to_be_read() {
    let set = setup().await;
    let db = &set.test.db;
    let new = NewThread {
        kind: ThreadKind::Dm,
        title: None,
        members: Vec::new(),
        agents: vec![set.agent.clone()],
    };
    let made = db.create_thread(&set.side.ctx, &set.viewer, &new).await;
    let other = made.unwrap().unwrap().id;
    let kept = db.keep_result(&set.side.ctx, &other, "shell", "elsewhere");
    let kept = kept.await.unwrap();
    // Past where this thread will be, so the number alone does not say whose it is.
    let mut seq = 0;
    for n in 0..20 {
        let result = MessagePart::ToolResult {
            id: format!("c{n}"),
            text: "elsewhere".to_owned(),
            is_error: false,
            ms: None,
        };
        let parts = MessageParts::new(vec![result]).unwrap();
        let posted = db.post_agent_message(&set.side.ctx, &other, &set.agent, parts, None);
        seq = posted.await.unwrap().unwrap().message.seq;
    }
    let turns = vec![
        call("c1", "read_result", json!({ "id": kept.to_string() })),
        call("c2", "read_result", json!({ "id": format!("m{seq}.0") })),
        say("nothing there"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    for (text, error) in results(&parts) {
        assert!(error && !text.contains("elsewhere"), "{text}");
    }
    // It is there in its own thread.
    let read = db.message_result(&set.side.ctx, &other, seq, 0).await;
    assert_eq!(read.unwrap().as_deref(), Some("elsewhere"));
    set.test.stop().await;
}

const SAME: &str = "the same as your last call";

/// A result already in front of the model is not paid for twice; one that changed in between is.
#[tokio::test]
async fn a_result_the_model_has_in_front_of_it_is_not_sent_again() {
    let set = setup().await;
    let read = |id: &str| call(id, "read_file", json!({ "path": "/a" }));
    let turns = vec![
        read("c1"),
        read("c2"),
        call("c3", "read_file", json!({ "path": "/b" })),
        shell("c4", "ls"),
        shell("c5", "ls"),
        say("read"),
    ];
    let machine = FakeMachineScript {
        output: "some words\n".repeat(100),
        ..FakeMachineScript::default()
    };
    let parts = Parts::new(&set, turns, machine);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let got = results(&parts);
    let whole: Vec<bool> = got.iter().map(|(text, _)| !text.contains(SAME)).collect();
    // Another file that reads the same is another call.
    assert_eq!(whole, [true, false, true, true, false], "{got:?}");
    // The calls were made all the same.
    assert_eq!(parts.executor.commands().len(), 5);
    set.test.stop().await;
}

/// A tool that answers what it is told to, one answer a call.
struct Says(Mutex<Vec<Result<String, String>>>);

impl jian_runtime::Tool for Says {
    fn name(&self) -> &'static str {
        "says"
    }

    fn spec(&self) -> jian_llm::ToolSpec {
        jian_llm::ToolSpec {
            name: "says".to_owned(),
            description: String::new(),
            input_schema: json!({ "type": "object" }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        _: &'a serde_json::Value,
        _: &'a jian_runtime::ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move { self.0.lock().unwrap().remove(0) })
    }
}

#[tokio::test]
async fn a_result_that_changed_and_changed_back_is_sent_whole() {
    let set = setup().await;
    let (a, b) = ("a".repeat(1_000), "b".repeat(1_000));
    let answers = vec![
        Ok(a.clone()),
        Ok(b),
        Ok(a.clone()),
        Err("no".to_owned()),
        Ok(a.clone()),
        Ok("short".to_owned()),
        Ok("short".to_owned()),
        Ok(a.clone()),
        Ok(a),
    ];
    let count = answers.len();
    let mut turns: Vec<Vec<Script>> = (0..count)
        .map(|n| call(&format!("c{n}"), "says", json!({})))
        .collect();
    turns.push(say("done"));
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.tools = Tools::new().with(Arc::new(Says(Mutex::new(answers))));
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let whole: Vec<bool> = results(&parts)
        .iter()
        .map(|(text, _)| !text.contains(SAME))
        .collect();
    // Only the last is what the call before it gave, and long enough to be worth a line.
    assert_eq!(
        whole,
        [true, true, true, true, true, true, true, true, false]
    );
    set.test.stop().await;
}

/// What was above is gone from the conversation once it is summarized.
#[tokio::test]
async fn a_result_is_sent_again_after_the_one_before_it_was_summarized_away() {
    let set = setup().await;
    fill(&set, 3).await;
    let long = "w".repeat(7_000);
    let answers = (0..4).map(|_| Ok(long.clone())).collect();
    let says = |id: &str| call(id, "says", json!({}));
    let skill = |id: &str| call(id, "skill", json!({ "name": "about-jian" }));
    let mut step = says("c1");
    step.insert(1, skill("s1").remove(0));
    // The provider counts what brings the conversation to where it is summarized.
    step[2] = Script::Event(Event::Usage(Usage {
        input_tokens: 90_000,
        ..Usage::default()
    }));
    let mut again = says("c2");
    again.insert(1, skill("s2").remove(0));
    let turns = vec![step, say("Goal: ripe pears."), again, say("done")];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.tools = standard_tools().with(Arc::new(Says(Mutex::new(answers))));
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(parts.provider.streams(), 4);
    let got = results(&parts);
    assert_eq!(got.len(), 2, "{got:?}");
    assert!(
        got[0].0.len() > 5_000 && got[1].0.contains("# About Jian"),
        "{got:?}"
    );
    set.test.stop().await;
}

/// A skill is read once in a conversation, for as long as the conversation still shows it.
#[tokio::test]
async fn a_skill_is_given_once_for_as_long_as_it_is_in_front_of_the_model() {
    let set = setup().await;
    let skill = |id: &str, name: &str| call(id, "skill", json!({ "name": name }));
    let mut run = set.run.clone();
    let mut given = Vec::new();
    for _ in 0..3 {
        let turns = vec![
            skill("c1", "about-jian"),
            skill("c2", "about-jian"),
            skill("c3", "coding"),
            say("read"),
        ];
        let parts = Parts::new(&set, turns, FakeMachineScript::default());
        let slot = parts.slot();
        assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
        given.push(
            results(&parts)
                .iter()
                .map(|(text, error)| {
                    assert!(!error, "{text}");
                    text.starts_with('#')
                })
                .collect::<Vec<bool>>(),
        );
        end_run(&set, &run).await;
        run = another_run(&set, "again").await;
    }
    assert_eq!(given[0], [true, false, true]);
    // The turn after has both whole, from the run before it.
    assert_eq!(given[1], [false, false, false]);
    // The one after that has them only by their start.
    assert_eq!(given[2], [true, false, true]);
    set.test.stop().await;
}

/// Instructions with a hole in the middle are not followed: a long skill is read from its start, and
/// says itself that there is more of it.
#[tokio::test]
async fn a_long_skill_is_read_from_its_start_and_to_its_end() {
    let set = setup().await;
    let lines: Vec<String> = (0..9_000).map(|n| format!("Step {n}: é.")).collect();
    let whole = lines.join("\n");
    let draft = jian_store::SkillDraft {
        name: "long".to_owned(),
        text: jian_store::SkillText {
            description: "Use for long work.".to_owned(),
            instructions: whole.clone(),
            license: None,
            requires_tools: Vec::new(),
        },
        source: jian_store::SkillSource::User,
    };
    let (db, ctx) = (&set.test.db, &set.side.ctx);
    db.create_skill(ctx, &set.viewer.account, &draft)
        .await
        .unwrap();
    db.set_agent_skill(ctx, &set.agent, "long", true)
        .await
        .unwrap();

    let mut run = set.run.clone();
    let (mut read, mut offset, mut pages) = (String::new(), 0, 0);
    loop {
        let input = if offset == 0 {
            json!({ "name": "long" })
        } else {
            json!({ "name": "long", "offset": offset })
        };
        let turns = vec![call("c1", "skill", input), say("read")];
        let parts = Parts::new(&set, turns, FakeMachineScript::default());
        let slot = parts.slot();
        assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
        let (text, error) = results(&parts).remove(0);
        assert!(!error && !text.contains("were left out"), "{text}");
        pages += 1;
        let Some((page, more)) = text.rsplit_once("\n[") else {
            read.push_str(&text);
            break;
        };
        read.push_str(page);
        let next = more.split("offset ").nth(1).unwrap();
        offset = next
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .unwrap()
            .parse()
            .unwrap();
        end_run(&set, &run).await;
        run = another_run(&set, "go on").await;
    }
    assert!(pages > 2, "{pages}");
    assert_eq!(read, whole);
    set.test.stop().await;
}

/// Reads a thread's newest run as the next turn is sent it.
async fn remembered(set: &Setup) -> String {
    let history = jian_runtime::StoreHistory {
        db: &set.test.db,
        ctx: &set.side.ctx,
    };
    let context = jian_runtime::build_context(&history, &set.thread, 1_000_000).await;
    let rows = context.unwrap().messages;
    rows.iter()
        .map(|row| row.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

/// A run's messages as it would have written them: each call with what it gave.
async fn wrote(set: &Setup, run: &str, calls: &[(&str, serde_json::Value, &str, bool)]) {
    for (n, (tool, input, text, is_error)) in calls.iter().enumerate() {
        let call = MessagePart::ToolCall {
            // Some providers give every step's first call one id.
            id: "call_0".to_owned(),
            name: (*tool).to_owned(),
            input: input.to_string(),
        };
        let result = MessagePart::ToolResult {
            id: "call_0".to_owned(),
            text: (*text).to_owned(),
            is_error: *is_error,
            ms: None,
        };
        for (half, part) in [("a", call), ("r", result)] {
            let key = Some(format!("run:{run}:{n}:{half}"));
            let parts = MessageParts::new(vec![part]).unwrap();
            let db = &set.test.db;
            db.post_agent_message(&set.side.ctx, &set.thread, &set.agent, parts, key)
                .await
                .unwrap()
                .unwrap();
        }
    }
}

/// What a run read and then read again, or wrote over, is remembered by its start: the newer one
/// says it. What only looks like that is left whole.
#[tokio::test]
async fn what_a_run_read_again_is_remembered_once() {
    let set = setup().await;
    let text = |mark: &str| format!("{}{mark}", "line of text\n".repeat(60));
    let (first, second, other) = (text("FIRST"), text("SECOND"), text("OTHER"));
    let (old, edited, broke, ranged) = (text("OLD"), text("EDITED"), text("BROKE"), text("RANGED"));
    let read = |path: &str| json!({ "path": path });
    let same = "[it ran, and the result is the same as your last call of this tool with this input, above]";
    let calls = [
        ("read_file", read("a"), first.as_str(), false),
        (
            "read_file",
            json!({ "path": "a", "offset": 9 }),
            ranged.as_str(),
            false,
        ),
        ("read_file", read("b"), other.as_str(), false),
        ("read_file", read("c"), old.as_str(), false),
        ("read_file", read("d"), edited.as_str(), false),
        ("read_file", read("e"), broke.as_str(), false),
        ("read_file", read("a"), second.as_str(), false),
        (
            "write_file",
            json!({ "path": "c", "content": "new" }),
            "wrote",
            false,
        ),
        // An edit says only what changed of the file.
        (
            "edit_file",
            json!({ "path": "d", "old": "x", "new": "y" }),
            "edited",
            false,
        ),
        ("read_file", read("e"), "no such file", true),
        ("read_file", read("b"), same, false),
        ("shell", json!({ "command": "ls" }), "a run is whole", false),
    ];
    wrote(&set, "run_one", &calls).await;
    let told = remembered(&set).await;
    for gone in ["FIRST", "OLD"] {
        assert!(!told.contains(gone), "{gone}");
    }
    for kept in ["RANGED", "OTHER", "EDITED", "BROKE", "SECOND"] {
        assert!(told.contains(kept), "{kept}");
    }
    // It is read back like any other that was cut.
    let cut = told.matches("bytes more: result m").count();
    assert_eq!(cut, 2);

    // The same on the next turn, whatever was read since: what is cached of it stays as it was.
    say_as(&set.test, &set.side, &set.viewer, &set.thread, "and now?").await;
    let again = remembered(&set).await;
    assert!(again.starts_with(&told), "{again}");

    // Another run's reading changes nothing of this one but that it is no longer the newest.
    wrote(
        &set,
        "run_two",
        &[("read_file", read("b"), other.as_str(), false)],
    )
    .await;
    let later = remembered(&set).await;
    assert!(!later.contains("SECOND") && later.contains("OTHER"));
    set.test.stop().await;
}
