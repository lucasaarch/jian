//! `use_machine` in a run: it goes on elsewhere, or asks the person where.

use std::sync::atomic::{AtomicBool, Ordering};

use futures_util::future::BoxFuture;
use jian_exec::{ExecError, Executor, Machine, Place, PlaceKind, Scope};
use jian_runtime::machine_tool;

use super::*;

/// Two machines, and which of them the conversation works on.
struct Two {
    inner: Arc<FakeExecutor>,
    laptop: Arc<FakeExecutor>,
    at: Mutex<String>,
    opened: Mutex<Vec<String>>,
    /// The person moved the conversation back to the gateway after the places were read: the
    /// places still say the laptop, and the gateway is what opens.
    switched: AtomicBool,
}

impl Two {
    fn new() -> Arc<Self> {
        let laptop = FakeMachineScript {
            connected: true,
            ..FakeMachineScript::default()
        };
        Arc::new(Self {
            inner: FakeExecutor::new(FakeMachineScript::default()),
            laptop: FakeExecutor::new(laptop),
            at: Mutex::new("gateway".to_owned()),
            opened: Mutex::default(),
            switched: AtomicBool::new(false),
        })
    }
}

impl Executor for Two {
    fn places<'a>(&'a self, _: &'a Scope) -> BoxFuture<'a, Vec<Place>> {
        let at = self.at.lock().unwrap().clone();
        let place = |id: &str, name: &str, kind| Place {
            id: id.to_owned(),
            name: name.to_owned(),
            kind,
            os: None,
            current: at == id,
        };
        Box::pin(std::future::ready(vec![
            place("gateway", "The gateway", PlaceKind::Cloud),
            place("mch_1", "Ana's laptop", PlaceKind::Connected),
        ]))
    }

    fn use_place<'a>(&'a self, _: &'a Scope, id: &'a str) -> BoxFuture<'a, Result<(), ExecError>> {
        id.clone_into(&mut self.at.lock().unwrap());
        Box::pin(std::future::ready(Ok(())))
    }

    fn open<'a>(&'a self, scope: &'a Scope) -> BoxFuture<'a, Result<Box<dyn Machine>, ExecError>> {
        let mut at = self.at.lock().unwrap().clone();
        if self.switched.load(Ordering::SeqCst) {
            "gateway".clone_into(&mut at);
        }
        let executor = if at == "gateway" {
            &self.inner
        } else {
            &self.laptop
        };
        self.opened.lock().unwrap().push(at);
        executor.open(scope)
    }
}

fn slot_on(set: &Setup, two: &Arc<Two>) -> MachineSlot {
    let scope = Scope {
        tenant: set.side.ctx.id().to_string(),
        agent: set.agent.to_string(),
        run: set.run.id.clone(),
        thread: set.thread.to_string(),
    };
    MachineSlot::new(two.clone(), scope)
}

#[tokio::test]
async fn a_run_moves_to_another_machine_and_goes_on_there() {
    let set = setup().await;
    let two = Two::new();
    let turns = vec![
        call("c1", "shell", json!({ "command": "ls" })),
        call("c2", "use_machine", json!({ "machine": "mch_1" })),
        call("c3", "shell", json!({ "command": "ls" })),
        call("c4", "use_machine", json!({ "machine": "mch_gone" })),
        say("Done."),
    ];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.tools = standard_tools().with(machine_tool(true));
    let slot = slot_on(&set, &two);
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    assert_eq!(*two.opened.lock().unwrap(), ["gateway", "mch_1"]);
    let requests = parts.provider.requests();
    // Where it can work is told with the turn, and not where the cache would be lost with it.
    let told = format!("{:?}", requests[0].messages);
    assert!(
        told.contains("`mch_1` (Ana's laptop)") && told.contains("where you work now"),
        "{told}"
    );
    let system: String = requests[0].system.iter().map(|b| b.text.as_str()).collect();
    assert!(!system.contains("mch_1"));
    let last = format!("{:?}", super::results(&parts));
    assert!(last.contains("no machine `mch_gone`"), "{last}");
    set.test.stop().await;
}

#[tokio::test]
async fn asking_where_to_work_ends_the_run_and_says_what_there_is() {
    let set = setup().await;
    let two = Two::new();
    let turns = vec![call("c1", "use_machine", json!({}))];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.tools = standard_tools().with(machine_tool(true));
    assert_eq!(parts.run(&slot_on(&set, &two)).await, Outcome::Asked);
    let thread = format!("{:?}", thread_parts(&set).await);
    assert!(
        thread.contains("Ana's laptop") && thread.contains("connected"),
        "{thread}"
    );
    set.test.stop().await;
}

/// A subagent, for one: there is nobody to show a choice to.
#[tokio::test]
async fn where_nobody_can_be_asked_the_run_goes_on() {
    let set = setup().await;
    let two = Two::new();
    let turns = vec![call("c1", "use_machine", json!({})), say("Here, then.")];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.tools = standard_tools().with(machine_tool(false));
    assert_eq!(parts.run(&slot_on(&set, &two)).await, Outcome::Done);
    set.test.stop().await;
}

#[tokio::test]
async fn a_connected_machine_runs_code_tools_with_no_machine_minutes() {
    let set = setup().await;
    limit_machine_minutes(&set, 0).await;
    let two = Two::new();
    "mch_1".clone_into(&mut two.at.lock().unwrap());
    let turns = vec![call("c1", "shell", json!({ "command": "ls" })), say("done")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    assert_eq!(parts.run(&slot_on(&set, &two)).await, Outcome::Done);

    assert_eq!(*two.opened.lock().unwrap(), ["mch_1"]);
    assert_eq!(two.laptop.commands(), ["ls"]);
    let results = tool_results(&thread_parts(&set).await);
    assert!(!results[0].1, "{results:?}");
    assert_eq!(the_run(&set).await.machine_ms, 0);
    set.test.stop().await;
}

#[tokio::test]
async fn a_cloud_machine_is_refused_with_no_machine_minutes() {
    let set = setup().await;
    limit_machine_minutes(&set, 0).await;
    let two = Two::new();
    let turns = vec![call("c1", "shell", json!({ "command": "ls" })), say("done")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    assert_eq!(parts.run(&slot_on(&set, &two)).await, Outcome::Done);

    assert!(two.opened.lock().unwrap().is_empty());
    let results = tool_results(&thread_parts(&set).await);
    assert!(
        results[0].1 && results[0].0.contains("machine minutes used up this month"),
        "{results:?}"
    );
    set.test.stop().await;
}

/// The gateway's machine counts until the run leaves it; the connected one never does.
#[tokio::test]
async fn a_run_that_moves_to_a_connected_machine_stops_counting_machine_time() {
    let set = setup().await;
    let two = Two::new();
    let gate = Gate::new();
    let mut last = vec![Script::Gate(gate.clone())];
    last.extend(say("done"));
    let turns = vec![
        call("c1", "shell", json!({ "command": "ls" })),
        call("c2", "use_machine", json!({ "machine": "mch_1" })),
        call("c3", "shell", json!({ "command": "ls" })),
        last,
    ];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.tools = standard_tools().with(machine_tool(true));
    let slot = slot_on(&set, &two);
    let (outcome, ()) = tokio::join!(parts.run(&slot), async {
        gate.reached.notified().await;
        tokio::time::sleep(Duration::from_millis(1_000)).await;
        gate.release.notify_one();
    });
    assert_eq!(outcome, Outcome::Done);

    assert_eq!(*two.opened.lock().unwrap(), ["gateway", "mch_1"]);
    // What the run's job records when the loop is over, as the gateway's own time.
    let ms = slot.machine_ms().unwrap();
    assert!((1..1_000).contains(&ms), "{ms}");
    set.test.stop().await;
}

/// What the places said is not what opened: the machine that opened decides, and when it is the
/// gateway's, the spent month refuses the call and the time it was awake counts.
#[tokio::test]
async fn a_gateway_machine_that_opens_where_a_connected_one_was_said_still_counts() {
    let set = setup().await;
    limit_machine_minutes(&set, 0).await;
    let two = Two::new();
    "mch_1".clone_into(&mut two.at.lock().unwrap());
    two.switched.store(true, Ordering::SeqCst);
    let turns = vec![
        call("c1", "shell", json!({ "command": "ls" })),
        call("c2", "shell", json!({ "command": "pwd" })),
        say("done"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = slot_on(&set, &two);
    assert_eq!(parts.run(&slot).await, Outcome::Done);

    assert_eq!(*two.opened.lock().unwrap(), ["gateway"]);
    assert!(two.inner.commands().is_empty());
    let results = tool_results(&thread_parts(&set).await);
    assert_eq!(results.len(), 2, "{results:?}");
    for (text, is_error) in &results {
        assert!(
            *is_error && text.contains("machine minutes used up this month"),
            "{text}"
        );
    }
    assert!(slot.machine_ms().is_some_and(|ms| ms >= 1));
    set.test.stop().await;
}
