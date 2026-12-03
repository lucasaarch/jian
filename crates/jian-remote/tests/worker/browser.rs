//! The browser the desktop app hands its worker: the gateway's browser tasks run on it, a page
//! lives until `close` or until the connection goes, and a task on it keeps the computer awake.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_browser::act::Input;
use jian_browser::read::Evaluates;
use jian_browser::{Browser, BrowserError, Page, Session, Who};
use jian_protocol::machine::{
    BrowserAnswer, BrowserInput, BrowserKey, BrowserProblem, BrowserTask, CAP_BROWSER,
    GatewayMessage, Task, TaskSpec,
};
use jian_remote::files::FilesConfig;
use jian_remote::worker::Exit;
use serde_json::{Value, json};

use crate::result;
use crate::support::{Gateway, Peer, TOKEN, WAIT, start_worker_with};

/// What the pages of the fake browser went through.
#[derive(Default)]
struct Seen {
    opened: Mutex<Vec<Option<String>>>,
    closed: AtomicUsize,
    dressed: Mutex<Vec<String>>,
    inputs: Mutex<Vec<Input>>,
    /// How long a navigation takes.
    slow: Mutex<Duration>,
}

struct Fake(Arc<Seen>);

impl Browser for Fake {
    fn engine(&self) -> &'static str {
        "fake"
    }

    fn open(&self) -> BoxFuture<'_, Result<Box<dyn Session>, BrowserError>> {
        self.0.opened.lock().unwrap().push(None);
        Box::pin(async { Ok(self.page()) })
    }

    fn open_named<'a>(
        &'a self,
        name: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn Session>, BrowserError>> {
        self.0.opened.lock().unwrap().push(Some(name.into()));
        Box::pin(async { Ok(self.page()) })
    }
}

impl Fake {
    fn page(&self) -> Box<dyn Session> {
        Box::new(FakePage {
            seen: self.0.clone(),
            url: "about:blank".into(),
        })
    }
}

struct FakePage {
    seen: Arc<Seen>,
    url: String,
}

impl FakePage {
    fn now(&self) -> Page {
        Page {
            url: self.url.clone(),
            title: "Fake".into(),
        }
    }
}

impl Evaluates for FakePage {
    fn evaluate<'a>(&'a self, expression: &'a str) -> BoxFuture<'a, Result<Value, BrowserError>> {
        Box::pin(async move { Ok(json!({ "expression": expression, "url": self.url })) })
    }
}

impl Session for FakePage {
    fn navigate<'a>(&'a mut self, url: &'a str) -> BoxFuture<'a, Result<Page, BrowserError>> {
        Box::pin(async move {
            let slow = *self.seen.slow.lock().unwrap();
            tokio::time::sleep(slow).await;
            if url.contains("unreachable") {
                return Err(BrowserError::Network("no answer".into()));
            }
            self.url = url.into();
            Ok(self.now())
        })
    }

    fn page(&mut self) -> BoxFuture<'_, Result<Page, BrowserError>> {
        Box::pin(async { Ok(self.now()) })
    }

    fn evaluates(&self) -> &dyn Evaluates {
        self
    }

    fn input(&mut self, input: Input) -> BoxFuture<'_, Result<bool, BrowserError>> {
        self.seen.inputs.lock().unwrap().push(input);
        Box::pin(async { Ok(true) })
    }

    fn dress(&mut self, who: &Who) {
        self.seen.dressed.lock().unwrap().push(who.name.clone());
    }

    fn rest(&mut self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { Some("It asked for a file.".into()) })
    }

    fn text(&mut self) -> BoxFuture<'_, Result<String, BrowserError>> {
        Box::pin(async { Ok(format!("The text of {}", self.url)) })
    }

    fn screenshot(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(async { Ok(vec![0x89, b'P', b'N', b'G']) })
    }

    fn pdf(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        // Over what one result carries.
        Box::pin(async { Ok(vec![b'%'; 600_000]) })
    }

    fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
        self.seen.closed.fetch_add(1, Ordering::SeqCst);
        Box::pin(async {})
    }
}

fn fake() -> (Arc<Seen>, Arc<dyn Browser>) {
    let seen = Arc::new(Seen::default());
    (seen.clone(), Arc::new(Fake(seen)))
}

/// Sends one operation and waits for what it came to.
async fn ask(peer: &mut Peer, id: &str, operation: BrowserTask) -> BrowserAnswer {
    peer.send(&GatewayMessage::Task(Task {
        id: id.into(),
        timeout_ms: 5_000,
        spec: TaskSpec::Browser(operation),
    }))
    .await;
    let done = result(peer, id).await;
    assert_eq!(done.exit_code, Some(0), "{id}: {done:?}");
    done.browser.expect("a browser answer")
}

async fn open(peer: &mut Peer, id: &str, name: &str) -> String {
    let answer = ask(
        peer,
        id,
        BrowserTask::Open {
            name: Some(name.into()),
        },
    )
    .await;
    let BrowserAnswer::Opened { page } = answer else {
        panic!("not opened: {answer:?}");
    };
    page
}

fn closed(answer: &BrowserAnswer) -> bool {
    matches!(
        answer,
        BrowserAnswer::Failed {
            problem: BrowserProblem::Closed,
            ..
        }
    )
}

#[tokio::test]
async fn a_browser_task_runs_on_the_workers_browser_and_answers() {
    let (seen, browser) = fake();
    let mut gateway = Gateway::start().await;
    let worker = start_worker_with(&gateway.url, TOKEN, FilesConfig::default(), Some(browser));
    let mut peer = gateway.next().await;
    let hello = peer.welcome().await;
    assert!(hello.capabilities.iter().any(|cap| cap == CAP_BROWSER));

    let page = open(&mut peer, "o", "agent/thread").await;
    assert_eq!(
        *seen.opened.lock().unwrap(),
        vec![Some("agent/thread".to_string())]
    );
    let on = |operation: fn(String) -> BrowserTask| operation(page.clone());

    let navigated = BrowserTask::Navigate {
        page: page.clone(),
        url: "https://example.test/".into(),
    };
    let BrowserAnswer::Page { url, title } = ask(&mut peer, "n", navigated).await else {
        panic!("not a page");
    };
    assert_eq!(
        (url.as_str(), title.as_str()),
        ("https://example.test/", "Fake")
    );

    let evaluated = BrowserTask::Evaluate {
        page: page.clone(),
        expression: "document.title".into(),
    };
    assert_eq!(
        ask(&mut peer, "e", evaluated).await,
        BrowserAnswer::Value {
            value: json!({ "expression": "document.title", "url": "https://example.test/" })
        }
    );
    for (id, input) in [
        ("i1", BrowserInput::Click { x: 3.0, y: 4.0 }),
        (
            "i2",
            BrowserInput::Key {
                key: BrowserKey::Enter,
            },
        ),
    ] {
        let answer = ask(
            &mut peer,
            id,
            BrowserTask::Input {
                page: page.clone(),
                input,
            },
        )
        .await;
        assert_eq!(answer, BrowserAnswer::Input { done: true });
    }
    assert_eq!(
        *seen.inputs.lock().unwrap(),
        vec![
            Input::Click { x: 3.0, y: 4.0 },
            Input::Key(jian_browser::act::Key::Enter)
        ]
    );
    assert_eq!(
        ask(&mut peer, "t", on(|page| BrowserTask::Text { page })).await,
        BrowserAnswer::Text {
            text: "The text of https://example.test/".into()
        }
    );
    assert_eq!(
        ask(&mut peer, "s", on(|page| BrowserTask::Screenshot { page })).await,
        BrowserAnswer::Bytes {
            base64: "iVBORw==".into()
        }
    );
    let pdf = ask(&mut peer, "p", on(|page| BrowserTask::Pdf { page })).await;
    assert!(
        matches!(
            pdf,
            BrowserAnswer::Failed {
                problem: BrowserProblem::Refused,
                ..
            }
        ),
        "too large for one result: {pdf:?}"
    );
    let dressed = BrowserTask::Dress {
        page: page.clone(),
        name: "Mia".into(),
        color: "#336699".into(),
    };
    assert_eq!(ask(&mut peer, "d", dressed).await, BrowserAnswer::Done);
    assert_eq!(*seen.dressed.lock().unwrap(), vec!["Mia".to_string()]);
    assert_eq!(
        ask(&mut peer, "r", on(|page| BrowserTask::Rest { page })).await,
        BrowserAnswer::Rest {
            told: Some("It asked for a file.".into())
        }
    );
    let unreachable = BrowserTask::Navigate {
        page: page.clone(),
        url: "https://unreachable.test/".into(),
    };
    assert_eq!(
        ask(&mut peer, "u", unreachable).await,
        BrowserAnswer::Failed {
            problem: BrowserProblem::Network,
            message: "no answer".into()
        }
    );
    let elsewhere = BrowserTask::Text {
        page: "not-a-page".into(),
    };
    assert!(closed(&ask(&mut peer, "x", elsewhere).await));
    assert_eq!(worker.stop().await, Exit::Stopped);
    assert_eq!(seen.closed.load(Ordering::SeqCst), 1, "closed as it stops");
}

#[tokio::test]
async fn a_page_opened_by_a_task_is_closed_by_close_and_by_the_machine_going_away() {
    let (seen, browser) = fake();
    let mut gateway = Gateway::start().await;
    let worker = start_worker_with(&gateway.url, TOKEN, FilesConfig::default(), Some(browser));
    let mut peer = gateway.next().await;
    peer.welcome().await;

    let page = open(&mut peer, "o1", "a/t1").await;
    let close = || BrowserTask::Close { page: page.clone() };
    assert_eq!(ask(&mut peer, "c1", close()).await, BrowserAnswer::Done);
    assert_eq!(seen.closed.load(Ordering::SeqCst), 1);
    // Closing twice is no failure, and the page is gone for good.
    assert_eq!(ask(&mut peer, "c2", close()).await, BrowserAnswer::Done);
    assert_eq!(seen.closed.load(Ordering::SeqCst), 1);
    let gone = ask(&mut peer, "g", BrowserTask::Page { page: page.clone() }).await;
    assert!(closed(&gone), "{gone:?}");

    let kept = open(&mut peer, "o2", "a/t2").await;
    peer.drop_now();
    let mut again = gateway.next().await;
    again.welcome().await;
    tokio::time::timeout(WAIT, async {
        while seen.closed.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the page closes with the connection");
    let gone = ask(&mut again, "g2", BrowserTask::Page { page: kept }).await;
    assert!(closed(&gone), "{gone:?}");
    assert_eq!(worker.stop().await, Exit::Stopped);
}

#[tokio::test]
async fn a_browser_task_counts_for_the_wake_lock() {
    let (seen, browser) = fake();
    *seen.slow.lock().unwrap() = Duration::from_millis(300);
    let mut gateway = Gateway::start().await;
    let worker = start_worker_with(&gateway.url, TOKEN, FilesConfig::default(), Some(browser));
    let mut busy = worker.busy.clone();
    let mut peer = gateway.next().await;
    peer.welcome().await;
    let page = open(&mut peer, "o", "a/t").await;
    assert_eq!(*busy.borrow_and_update(), 0, "an open page is no task");

    peer.send(&GatewayMessage::Task(Task {
        id: "n".into(),
        timeout_ms: 5_000,
        spec: TaskSpec::Browser(BrowserTask::Navigate {
            page,
            url: "https://example.test/".into(),
        }),
    }))
    .await;
    let running = tokio::time::timeout(WAIT, busy.wait_for(|count| *count == 1));
    running.await.unwrap().unwrap();
    let done = result(&mut peer, "n").await;
    assert!(matches!(done.browser, Some(BrowserAnswer::Page { .. })));
    assert_eq!(*busy.borrow_and_update(), 0);
    assert_eq!(worker.stop().await, Exit::Stopped);
}
