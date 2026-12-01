//! `use_machine` in a run: it goes on elsewhere, or asks the person where.

use futures_util::future::BoxFuture;
use jian_exec::{ExecError, Executor, Machine, Place, PlaceKind, Scope};
use jian_runtime::machine_tool;

use super::*;

/// Two machines, and which of them the conversation works on.
struct Two {
    inner: Arc<FakeExecutor>,
    at: Mutex<String>,
    opened: Mutex<Vec<String>>,
}

impl Two {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: FakeExecutor::new(FakeMachineScript::default()),
            at: Mutex::new("gateway".to_owned()),
            opened: Mutex::default(),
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
        let at = self.at.lock().unwrap().clone();
        self.opened.lock().unwrap().push(at);
        self.inner.open(scope)
    }
}

fn slot_on(set: &Setup, two: &Arc<Two>) -> MachineSlot {
    let scope = Scope {
        tenant: set.side.ctx.id().to_string(),
        agent: set.agent.to_string(),
        run: set.run.id.clone(),
        thread: set.thread.to_string(),
        confined: false,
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
