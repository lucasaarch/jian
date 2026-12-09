//! Tools that a run's requests hide until they are looked for: found and called in two steps,
//! kept for the next turn where they were loaded, never run before their schema was read, and
//! given up on when a provider refuses how they are sent.

use jian_llm::{Load, Request, Role, ToolSpec};
use jian_runtime::{Family, Guarded, Tool, ToolEnv};
use serde_json::Value;

use super::*;

const SHIP: &str = "ops__acme__pilot_ship";
const PAINT: &str = "ops__acme__paint_hull";
const ROWS: &str = "ops__acme__run_query";

/// A tool of a connected account, which keeps what it is called with.
struct Connected {
    name: &'static str,
    about: &'static str,
    account: String,
    reads: bool,
    calls: Arc<Mutex<Vec<Value>>>,
}

impl Tool for Connected {
    fn name(&self) -> &'static str {
        self.name
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: self.name.to_owned(),
            description: self.about.to_owned(),
            input_schema: json!({ "type": "object", "properties": {
                // Three such tools are worth looking for instead of sending.
                "note": { "type": "string", "description": "z".repeat(3_000) }
            } }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        self.reads
    }

    fn guarded(&self) -> Guarded {
        Guarded::Service
    }

    fn composable(&self) -> bool {
        true
    }

    fn family(&self) -> Family {
        Family::Account(self.account.clone())
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        _: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push(input.clone());
            Ok("done".to_owned())
        })
    }
}

pub(super) type Calls = Arc<Mutex<Vec<Value>>>;

pub(super) fn connected(calls: &Calls) -> Tools {
    let tool = |name, about, reads| -> Arc<dyn Tool> {
        Arc::new(Connected {
            name,
            about,
            account: "ops acme".to_owned(),
            reads,
            calls: calls.clone(),
        })
    };
    standard_tools()
        .with(tool(SHIP, "Pilots a ship.", false))
        .with(tool(PAINT, "Paints the hull in a color.", true))
        .with(tool(ROWS, "Runs a query on the database.", false))
}

fn parts<'a>(set: &'a Setup, calls: &Calls, turns: Vec<Vec<Script>>) -> Parts<'a> {
    let mut parts = Parts::new(set, turns, FakeMachineScript::default());
    parts.tools = connected(calls);
    parts
}

pub(super) fn find(id: &str, query: &str) -> Vec<Script> {
    call(id, "find_tools", json!({ "queries": [query] }))
}

fn loads(request: &Request) -> Vec<(String, Vec<String>)> {
    let all = request.params.on_demand.loads.iter();
    all.map(|Load { call, tools }| (call.clone(), tools.clone()))
        .collect()
}

fn loaded(call: &str, tools: &[&str]) -> (String, Vec<String>) {
    let tools = tools.iter().map(|name| (*name).to_owned()).collect();
    (call.to_owned(), tools)
}

/// The calls and results of a request, as `call:<id>` and `result:<id>`, and who said each.
fn structured(request: &Request) -> Vec<(Role, String)> {
    let parts = request
        .messages
        .iter()
        .flat_map(|message| message.parts.iter().map(move |part| (message.role, part)));
    parts
        .filter_map(|(role, part)| match part {
            Part::ToolUse { id, .. } => Some((role, format!("call:{id}"))),
            Part::ToolResult { id, .. } => Some((role, format!("result:{id}"))),
            _ => None,
        })
        .collect()
}

/// Whether the messages are ones a provider takes: they alternate, a person's side opens, and
/// every call is answered by the message after it.
fn well_formed(request: &Request) {
    let messages = &request.messages;
    assert_eq!(messages[0].role, Role::User);
    for pair in messages.windows(2) {
        assert_ne!(pair[0].role, pair[1].role);
        for part in &pair[0].parts {
            if let Part::ToolUse { id, .. } = part {
                let answered = |p: &Part| matches!(p, Part::ToolResult { id: of, .. } if of == id);
                assert!(pair[1].parts.iter().any(answered), "{id} has no answer");
            }
        }
    }
    let ids: Vec<String> = structured(request).into_iter().map(|(_, id)| id).collect();
    let mut once = ids.clone();
    once.sort();
    once.dedup();
    assert_eq!(once.len(), ids.len(), "{ids:?}");
}

#[tokio::test]
async fn a_tool_is_found_loaded_and_called_in_two_steps_and_the_list_does_not_change() {
    let set = setup().await;
    let calls = Calls::default();
    let turns = vec![
        find("c1", "pilot a ship"),
        call("c2", SHIP, json!({ "note": "Pear" })),
        say("renamed"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(*calls.lock().unwrap(), [json!({ "note": "Pear" })]);

    let requests = parts.provider.requests();
    assert_eq!(requests.len(), 3);
    let hidden = &requests[0].params.on_demand.deferred;
    for name in [SHIP, PAINT, ROWS, "create_artifact", "wake_me_later"] {
        assert!(hidden.contains(&name.to_owned()), "{name}");
    }
    assert!(!hidden.contains(&"shell".to_owned()));
    assert!(
        requests[0]
            .tools
            .iter()
            .any(|tool| tool.name == "find_tools")
    );
    assert!(loads(&requests[0]).is_empty());
    for later in &requests[1..] {
        assert_eq!(loads(later), [loaded("c1", &[SHIP])]);
        assert_eq!(later.tools, requests[0].tools);
        assert_eq!(later.params.on_demand.deferred, *hidden);
        well_formed(later);
    }
    // What else there is is said with the turn, and not in what is cached.
    let turn: String = told(&requests[0])
        .into_iter()
        .map(|(text, _)| text)
        .collect();
    assert!(turn.contains("ops acme (3)"), "{turn}");
    assert!(
        requests[0]
            .system
            .iter()
            .all(|b| !b.text.contains("ops acme"))
    );
    set.test.stop().await;
}

/// The model had not read its schema: what it wrote was a guess.
#[tokio::test]
async fn a_tool_that_is_not_loaded_is_loaded_and_not_run_however_it_is_called() {
    let set = setup().await;
    let calls = Calls::default();
    let mut twice = call("c1", SHIP, json!({ "note": "a guess" }));
    twice.insert(1, call("c2", SHIP, json!({ "note": "another" })).remove(0));
    let mut with_it = find("c3", "paint the hull");
    with_it.insert(1, call("c4", PAINT, json!({})).remove(0));
    let turns = vec![
        twice,
        with_it,
        call("c5", SHIP, json!({ "note": "read" })),
        say("done"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(*calls.lock().unwrap(), [json!({ "note": "read" })]);
    let got = results(&parts);
    let texts: Vec<&str> = got.iter().map(|(text, _)| text.as_str()).collect();
    assert!(
        texts[0].contains("Loaded: ") && texts[0].contains("not run"),
        "{texts:?}"
    );
    assert!(texts[1].contains("Already loaded") && texts[1].contains("not run"));
    assert!(texts[3].contains("not run"), "{texts:?}");
    assert_eq!(texts[4], "done");
    let requests = parts.provider.requests();
    assert_eq!(
        loads(requests.last().unwrap()),
        [loaded("c1", &[SHIP]), loaded("c3", &[PAINT])]
    );
    set.test.stop().await;
}

#[tokio::test]
async fn the_guard_rail_refuses_a_loaded_tool_as_any_other() {
    let set = setup().await;
    let calls = Calls::default();
    let turns = vec![
        find("c1", ROWS),
        call("c2", ROWS, json!({ "note": "DROP TABLE people" })),
        call("c3", ROWS, json!({ "note": "SELECT 1" })),
        say("done"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(*calls.lock().unwrap(), [json!({ "note": "SELECT 1" })]);
    let got = results(&parts);
    assert!(got[1].1 && got[1].0.contains("refused"), "{got:?}");
    set.test.stop().await;
}

#[tokio::test]
async fn looking_again_is_told_what_is_loaded_and_never_that_nothing_changed() {
    let set = setup().await;
    let calls = Calls::default();
    let turns = vec![
        find("c1", "paint the hull"),
        find("c2", "paint the hull"),
        find("c3", "paint the hull"),
        find("c4", "xylophone"),
        call("c5", "find_tools", json!({})),
        say("done"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let got = results(&parts);
    let already = format!("Already loaded: {PAINT}.");
    assert_eq!(got[0], (format!("Loaded: {PAINT}."), false));
    assert_eq!(got[1], (already.clone(), false));
    assert_eq!(got[2], (already, false));
    assert!(got[3].0.contains("Nothing fits") && !got[3].1);
    assert!(got[4].1, "{got:?}");
    set.test.stop().await;
}

/// A long answer of it is not told as one the model has above: what follows from it may differ.
#[tokio::test]
async fn an_answer_that_names_many_accounts_is_whole_every_time() {
    let set = setup().await;
    let calls = Calls::default();
    let names: Vec<&'static str> = (0..18)
        .map(|n| &*Box::leak(format!("mcp__a_service_with_a_long_name_{n}__do").into_boxed_str()))
        .collect();
    let turns = vec![find("c1", "xylophone"), find("c2", "xylophone"), say("no")];
    let mut parts = parts(&set, &calls, turns);
    let all = names.into_iter().map(|name| -> Arc<dyn Tool> {
        Arc::new(Connected {
            name,
            about: "",
            account: name.trim_end_matches("__do").replacen("__", " ", 1),
            reads: true,
            calls: calls.clone(),
        })
    });
    parts.tools = standard_tools().with_all(all);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let got = results(&parts);
    assert!(got[0].0.len() > 600, "{got:?}");
    assert_eq!(got[0], got[1]);
    set.test.stop().await;
}

async fn turn(set: &Setup, calls: &Calls, run: &Run, turns: Vec<Vec<Script>>) -> Vec<Request> {
    let parts = parts(set, calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, run).await, Outcome::Done);
    end_run(set, run).await;
    parts.provider.requests()
}

#[tokio::test]
async fn what_a_turn_loaded_the_next_has_where_it_was_loaded_and_calls_at_once() {
    let set = setup().await;
    let calls = Calls::default();
    let one = vec![find("c1", SHIP), find("c2", PAINT), say("ready")];
    let first = turn(&set, &calls, &set.run, one).await;
    let run = another_run(&set, "now rename it").await;
    let two = vec![call("c1", SHIP, json!({ "note": "Pear" })), say("renamed")];
    let second = turn(&set, &calls, &run, two).await;
    assert_eq!(calls.lock().unwrap().len(), 1);
    assert_eq!(second[0].tools, first[0].tools);
    well_formed(&second[0]);

    let again = loads(&second[0]);
    let [(id, names)] = &again[..] else {
        panic!("{again:?}");
    };
    assert_eq!(*names, [SHIP, PAINT]);
    assert_eq!(
        structured(&second[0]),
        [
            (Role::Assistant, format!("call:{id}")),
            (Role::User, format!("result:{id}")),
        ]
    );
    // After all the run wrote, which stays one block, and before the turn that answers.
    let texts: Vec<String> = told(&second[0]).into_iter().map(|(text, _)| text).collect();
    let wrote = texts
        .iter()
        .position(|text| text.contains("ready"))
        .unwrap();
    assert!(texts[wrote].contains("[tool call find_tools"), "{texts:?}");
    assert_eq!(texts[wrote + 1], "Loaded.");
    assert!(texts[wrote + 2].starts_with("Turn context"), "{texts:?}");

    // A third turn finds it in the same place, before what the second did.
    let run = another_run(&set, "and once more").await;
    let third = turn(&set, &calls, &run, vec![say("hi")]).await;
    assert_eq!(loads(&third[0]), again);
    let place = |request: &Request| {
        let parts = request.messages.iter().flat_map(|message| &message.parts);
        parts
            .take_while(|part| !matches!(part, Part::ToolResult { .. }))
            .count()
    };
    assert_eq!(place(&third[0]), place(&second[0]));
    well_formed(&third[0]);
    set.test.stop().await;
}

/// An account that is gone, and a run that may only read: what it loaded before is not shown, not
/// named and not run.
#[tokio::test]
async fn a_tool_the_run_does_not_have_now_is_not_there_however_it_was_loaded() {
    let set = setup().await;
    let calls = Calls::default();
    let one = vec![find("c1", SHIP), find("c2", PAINT), say("ready")];
    turn(&set, &calls, &set.run, one).await;
    let attempts = || {
        vec![
            call("c1", SHIP, json!({})),
            find("c2", SHIP),
            // The standard catalog now has artifact management tools too, so this test asks
            // for the unavailable connected tool by its exact name.
            find("c3", SHIP),
            say("no"),
        ]
    };
    for (tools, has_paint) in [
        (standard_tools(), false),
        (connected(&calls).read_only(), true),
    ] {
        let run = another_run(&set, "rename it").await;
        let mut parts = parts(&set, &calls, attempts());
        parts.tools = tools;
        let slot = parts.slot();
        assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
        end_run(&set, &run).await;
        for request in parts.provider.requests() {
            let named = loads(&request).into_iter().flat_map(|(_, names)| names);
            assert!(!named.collect::<Vec<_>>().contains(&SHIP.to_owned()));
            assert!(request.tools.iter().all(|tool| tool.name != SHIP));
            well_formed(&request);
        }
        let got = results(&parts);
        // After what was loaded before, where the run still has it.
        let tried = &got[usize::from(has_paint)];
        assert!(tried.1 && tried.0.contains("no tool called"), "{got:?}");
        let first = &parts.provider.requests()[0];
        let names: Vec<String> = loads(first)
            .into_iter()
            .flat_map(|(_, names)| names)
            .collect();
        assert_eq!(names.contains(&PAINT.to_owned()), has_paint, "{names:?}");
    }
    // Nor is a stranger's run told of any of it.
    let mut stranger = another_run(&set, "who are you?").await;
    stranger.origin = RunOrigin::Stranger;
    let parts = parts(&set, &calls, vec![say("nobody")]);
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &stranger).await, Outcome::Done);
    assert!(loads(&parts.provider.requests()[0]).is_empty());
    assert!(calls.lock().unwrap().is_empty());
    set.test.stop().await;
}

#[tokio::test]
async fn a_run_with_little_to_load_is_sent_all_of_it_and_nothing_to_look_with() {
    let set = setup().await;
    let turns = vec![
        call("c1", "find_tools", json!({ "queries": ["x"] })),
        say("hi"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let request = &parts.provider.requests()[0];
    assert!(request.params.on_demand.deferred.is_empty());
    assert!(request.tools.iter().all(|tool| tool.name != "find_tools"));
    assert!(results(&parts)[0].0.contains("no tool called"));
    set.test.stop().await;
}

#[tokio::test]
async fn a_conversation_gone_on_with_from_a_summary_keeps_its_tools() {
    let set = setup().await;
    fill(&set, 3).await;
    let calls = Calls::default();
    let mut looked = find("c1", SHIP);
    // The provider counts what brings the conversation to where it is summarized.
    looked[1] = Script::Event(Event::Usage(Usage {
        input_tokens: 90_000,
        ..Usage::default()
    }));
    let turns = vec![
        looked,
        say("Goal: a new name."),
        call("c2", SHIP, json!({ "note": "Pear" })),
        say("renamed"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(calls.lock().unwrap().len(), 1);
    let requests = parts.provider.requests();
    let after = &requests[2];
    well_formed(after);
    assert_eq!(after.tools, requests[0].tools);
    let again = loads(after);
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].1, [SHIP]);
    assert_ne!(again[0].0, "c1");
    set.test.stop().await;
}

fn refused(why: &str) -> Vec<Script> {
    vec![Script::Fail(LlmError::InvalidRequest(why.to_owned()))]
}

#[tokio::test]
async fn a_refusal_of_the_newest_forms_is_asked_again_without_them_and_the_run_goes_on_so() {
    let set = setup().await;
    let calls = Calls::default();
    let turns = vec![
        refused("tool_reference is not supported"),
        find("c1", SHIP),
        vec![Script::Fail(LlmError::Overloaded)],
        call("c2", SHIP, json!({})),
        say("renamed"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(calls.lock().unwrap().len(), 1);
    let requests = parts.provider.requests();
    let plain: Vec<bool> = requests.iter().map(|r| r.params.plain).collect();
    // Waiting for a provider that is busy goes on in the form it was left in.
    assert_eq!(plain, [false, true, true, true, true]);
    let mut same = requests[0].clone();
    same.params.plain = true;
    assert_eq!(same, requests[1]);
    set.test.stop().await;
}

#[tokio::test]
async fn a_request_refused_in_both_forms_ends_the_run_with_the_first_refusal() {
    let set = setup().await;
    let calls = Calls::default();
    let turns = vec![
        refused("the model is gone"),
        refused("something else"),
        say("no"),
    ];
    let parts = parts(&set, &calls, turns);
    let slot = parts.slot();
    let why = LlmError::InvalidRequest("the model is gone".to_owned()).to_string();
    assert_eq!(parts.run(&slot).await, Outcome::Failed(why));
    assert_eq!(parts.provider.streams(), 2);
    set.test.stop().await;
}

#[tokio::test]
async fn what_is_no_refusal_of_a_form_is_not_asked_again_in_another() {
    let broken = || {
        vec![
            Script::Event(Event::Text("half".to_owned())),
            Script::Fail(LlmError::InvalidRequest("half way".to_owned())),
        ]
    };
    for turn in [
        vec![Script::Fail(LlmError::Auth)],
        // Something was answered: it was not the request that was refused.
        broken(),
    ] {
        let set = setup().await;
        let calls = Calls::default();
        let parts = parts(&set, &calls, vec![turn, say("no")]);
        let slot = parts.slot();
        assert!(matches!(parts.run(&slot).await, Outcome::Failed(_)));
        assert!(parts.provider.requests().iter().all(|r| !r.params.plain));
        set.test.stop().await;
    }
    // Nothing in it is of the newest forms.
    let set = setup().await;
    let mut bare = Parts::new(
        &set,
        vec![refused("no"), say("no")],
        FakeMachineScript::default(),
    );
    bare.tools = Tools::new();
    let slot = bare.slot();
    assert!(matches!(bare.run(&slot).await, Outcome::Failed(_)));
    assert_eq!(bare.provider.streams(), 1);
    set.test.stop().await;
}

/// Two agents of a thread do not share what they loaded.
#[tokio::test]
async fn another_agents_loads_are_not_this_ones() {
    let set = setup().await;
    let calls = Calls::default();
    let other = AgentId::new("agt_of_another");
    set.test
        .db
        .add_tool_loads(&set.side.ctx, &set.thread, &other, 1, &[SHIP])
        .await
        .unwrap();
    let requests = turn(&set, &calls, &set.run, vec![say("hi")]).await;
    assert!(loads(&requests[0]).is_empty());
    set.test.stop().await;
}
