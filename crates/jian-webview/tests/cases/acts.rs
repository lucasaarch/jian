//! What an agent does in a page besides reading it.

use jian_browser::act::{self, Act, Key};
use jian_browser::{BrowserError, Session};
use serde_json::{Value, json};

use crate::site::Site;

fn what(value: Value) -> Act {
    serde_json::from_value(value).unwrap()
}

/// The number of what the list calls that.
async fn on(page: &mut dyn Session, name: &str) -> u32 {
    let list = act::look(page.evaluates(), name).await.unwrap().list;
    let line = list
        .lines()
        .find(|line| line.contains(&format!("{name:?}")));
    let line = line.unwrap_or_else(|| panic!("there is no {name:?}: {list}"));
    line[1..line.find(']').unwrap()].parse().unwrap()
}

async fn does(page: &mut dyn Session, value: Value) -> Result<String, BrowserError> {
    let done = act::act(page, &what(value)).await?;
    Ok(done.list)
}

async fn click(page: &mut dyn Session, name: &str) -> Result<String, BrowserError> {
    let on = on(page, name).await;
    does(page, json!({ "action": "click", "on": on })).await
}

async fn write(
    page: &mut dyn Session,
    name: &str,
    text: &str,
    submit: bool,
) -> Result<String, BrowserError> {
    let on = on(page, name).await;
    does(
        page,
        json!({ "action": "type", "on": on, "text": text, "submit": submit }),
    )
    .await
}

/// What the page says was done to it.
async fn log(page: &mut dyn Session) -> String {
    let said = page
        .evaluates()
        .evaluate("document.getElementById('log').textContent")
        .await;
    said.unwrap().as_str().unwrap().to_owned()
}

async fn value(page: &mut dyn Session, of: &str) -> String {
    let said = page
        .evaluates()
        .evaluate(&format!("document.querySelector({of:?}).value"))
        .await;
    said.unwrap().as_str().unwrap().to_owned()
}

/// Whether the engine makes what a page takes for a hand's.
const REAL: bool = cfg!(any(target_os = "macos", windows));

pub async fn does_what_it_is_told() {
    let site = Site::start().await;
    let browser = super::browser();
    let mut page = browser.open().await.unwrap();
    let page = &mut *page;
    page.navigate(&site.url("/acts")).await.unwrap();

    let seen = act::look(page.evaluates(), "").await.unwrap();
    assert_eq!(seen.page.title, "Acts");
    for line in [
        "button \"Press me\"",
        "link \"Home\"",
        "textbox \"Email\" = \"old\"",
        "textbox \"Search\"",
        "checkbox \"Remember me\"",
        "select \"Size\" = \"S\" of S | Medium | L",
        "textbox \"Draft\" = \"was here\"",
        "password \"Secret\" = \"(hidden)\"",
        "textbox \"Card number\" = \"(hidden)\"",
        "button \"Cannot\" (disabled)",
        "button \"Made of nothing\"",
        "button \"In the shadow\"",
        "button \"In a frame\"",
        "The page goes on below.",
    ] {
        assert!(seen.list.contains(line), "{line}: {}", seen.list);
    }
    for hidden in ["Hidden", "hunter2", "4111"] {
        assert!(
            !seen.list.contains(&format!("{hidden:?}")),
            "{hidden}: {}",
            seen.list
        );
    }
    // Of what is looked for there is that and no more, and a number goes on being of the same.
    let found = act::look(page.evaluates(), "press").await.unwrap().list;
    assert_eq!(
        found.lines().filter(|line| line.starts_with('[')).count(),
        1,
        "{found}"
    );
    assert_eq!(on(page, "Press me").await, on(page, "Press me").await);

    click(page, "Press me").await.unwrap();
    assert_eq!(log(page).await, format!("pressed {REAL}"));
    click(page, "Remember me").await.unwrap();
    assert_eq!(log(page).await, "checked true");
    assert!(
        act::look(page.evaluates(), "remember")
            .await
            .unwrap()
            .list
            .contains("(checked)")
    );
    click(page, "Made of nothing").await.unwrap();
    assert_eq!(log(page).await, "made of nothing");
    // What a hand could not press, and what is not in the page itself.
    click(page, "Covered").await.unwrap();
    assert_eq!(log(page).await, "covered");
    click(page, "In the shadow").await.unwrap();
    assert_eq!(log(page).await, "in the shadow");
    click(page, "In a frame").await.unwrap();
    assert_eq!(log(page).await, format!("in a frame {REAL}"));
    // Out of sight, it is brought there.
    click(page, "Far away").await.unwrap();
    assert_eq!(log(page).await, format!("far {REAL}"));

    // What is written takes the place of what was there.
    let list = write(page, "Email", "ada@atlas.example", false)
        .await
        .unwrap();
    assert!(list.contains("= \"ada@atlas.example\""), "{list}");
    write(page, "Search", "Olá, 日本 — \"quotes\" </script>", false)
        .await
        .unwrap();
    assert_eq!(log(page).await, "wrote Olá, 日本 — \"quotes\" </script>");
    write(page, "Search", "", false).await.unwrap();
    assert_eq!(log(page).await, "wrote ");
    write(page, "Draft", "all new", false).await.unwrap();
    assert_eq!(log(page).await, "draft all new");
    write(page, "Notes", "one\ntwo", false).await.unwrap();
    assert_eq!(value(page, "textarea").await, "one\ntwo");
    write(page, "When", "2026-12-24", false).await.unwrap();
    assert_eq!(log(page).await, "when 2026-12-24");
    write(page, "Query", "words", true).await.unwrap();
    assert_eq!(log(page).await, "sent words");
    let choice = on(page, "Size").await;
    does(
        page,
        json!({ "action": "select", "on": choice, "text": "medium" }),
    )
    .await
    .unwrap();
    assert_eq!(log(page).await, "size m");

    // Down, and back up.
    let at = async |page: &mut dyn Session| {
        let y = page.evaluates().evaluate("scrollY").await.unwrap();
        y.as_f64().unwrap()
    };
    does(page, json!({ "action": "scroll", "screens": -99 }))
        .await
        .unwrap();
    assert!(at(page).await < 1.0);
    let list = does(page, json!({ "action": "scroll", "screens": 1.5 }))
        .await
        .unwrap();
    assert!(
        at(page).await > 400.0 && list.contains("goes on above and below"),
        "{list}"
    );

    // Where it leads, and back.
    let home = on(page, "Home").await;
    let home = act::act(page, &Act::Click { on: home }).await.unwrap();
    assert_eq!(home.page.title, "Home");
    let back = act::act(page, &Act::Back).await.unwrap();
    assert_eq!(back.page.title, "Acts");
    let on_again = act::act(page, &Act::Forward).await.unwrap();
    assert_eq!(on_again.page.title, "Home");
}

pub async fn leaves_to_the_person_what_is_theirs() {
    let site = Site::start().await;
    let browser = super::browser();
    let mut page = browser.open().await.unwrap();
    let page = &mut *page;
    page.navigate(&site.url("/acts")).await.unwrap();
    let mut refused = Vec::new();
    for name in [
        "Place your order",
        "Delete account",
        "Buy now",
        "Pay now",
        "Upload",
    ] {
        refused.push((name, click(page, name).await));
    }
    for name in ["Secret", "Card number"] {
        refused.push((name, write(page, name, "1234", false).await));
    }
    // On Enter a form presses its button, however it is come to.
    refused.push(("Name on it", write(page, "Name on it", "Ada", true).await));
    write(page, "Name on it", "Ada", false).await.unwrap();
    refused.push((
        "Enter",
        act::act(page, &Act::Press { key: Key::Enter })
            .await
            .map(|seen| seen.list),
    ));
    for (name, done) in refused {
        let error = done.unwrap_err();
        assert!(matches!(error, BrowserError::Refused(_)), "{name}: {error}");
        assert!(error.to_string().contains("the person"), "{name}: {error}");
    }
    assert_eq!(log(page).await, "nothing yet");
    assert_eq!(value(page, "[type=password]").await, "hunter2");
    assert!(!site.hits().iter().any(|path| path == "/bought"));

    // What is not there, or is not what it is taken for.
    for wrong in [
        json!({ "action": "click", "on": 9999 }),
        json!({ "action": "click", "on": 0 }),
        json!({ "action": "type", "on": on(page, "Press me").await, "text": "x" }),
        json!({ "action": "click", "on": on(page, "Size").await }),
        json!({ "action": "select", "on": on(page, "Size").await, "text": "XL" }),
        json!({ "action": "select", "on": on(page, "Size").await, "text": "L" }),
        json!({ "action": "select", "on": on(page, "Press me").await, "text": "x" }),
        json!({ "action": "type", "on": on(page, "Notes").await, "text": "x".repeat(20_001) }),
    ] {
        let error = does(page, wrong.clone()).await.unwrap_err();
        assert!(
            matches!(error, BrowserError::Refused(_)),
            "{wrong}: {error}"
        );
    }
    // One that went is gone, and is not what came to be in its place.
    let gone = on(page, "Goes away").await;
    does(page, json!({ "action": "click", "on": gone }))
        .await
        .unwrap();
    let error = does(page, json!({ "action": "click", "on": gone }))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("look at it again"), "{error}");
    // As are all of them once the page is another.
    let press = on(page, "Press me").await;
    page.navigate(&site.url("/")).await.unwrap();
    assert!(
        does(page, json!({ "action": "click", "on": press }))
            .await
            .is_err()
    );

    // What a page asks meanwhile holds nothing up, and is answered no.
    page.navigate(&site.url("/acts")).await.unwrap();
    let list = click(page, "Ask me").await.unwrap();
    assert_eq!(log(page).await, "confirmed false");
    if cfg!(target_os = "macos") {
        assert!(
            list.contains("The page asked \"Are you sure?\", and was answered no."),
            "{list}"
        );
    }
}

/// A run works in the page it opened, or in what the person had in front of them when it first asked.
#[cfg(target_os = "macos")]
pub async fn works_in_one_page() {
    use jian_browser::{Sessions, Who};
    use jian_webview::panel;

    const NAME: &str = "agent/works";
    let who = Who {
        name: "Mira".to_owned(),
        color: "#4fd6a6".to_owned(),
    };
    let on_main =
        |work: &mut (dyn FnMut() + Send)| dispatch2::DispatchQueue::main().exec_sync(work);
    let site = Site::start().await;
    let sessions = Sessions::new(super::browser(), std::time::Duration::from_secs(60));
    let look = async |run: &str| sessions.look(NAME, NAME, run, "").await.unwrap();
    // The person's tab in front is at `url`, and loaded: a runner that is slow takes its time.
    let shown = async |url: &str| {
        for _ in 0..200 {
            let mut now = None;
            on_main(&mut || now = Some(panel::state(NAME)));
            let now = now.unwrap();
            let front = now.tabs.iter().find(|tab| Some(tab.id) == now.active);
            if front.is_some_and(|tab| tab.url == url && !tab.loading) {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("{url} was not loaded in front");
    };
    assert_eq!(look("run-1").await, None);
    assert_eq!(
        sessions
            .act(NAME, NAME, "run-1", &Act::Back, &who)
            .await
            .unwrap(),
        None
    );

    // The person has a page, and the run that opened none works in it, though they go to another.
    let acts = site.url("/acts");
    on_main(&mut || assert!(panel::go(NAME, &acts)));
    shown(&acts).await;
    assert_eq!(look("run-2").await.unwrap().page.title, "Acts");
    let mut tab = 0;
    on_main(&mut || {
        tab = panel::new_tab(NAME);
        assert!(panel::go(NAME, &site.url("/")));
    });
    shown(&site.url("/")).await;
    assert_eq!(look("run-2").await.unwrap().page.title, "Acts");
    assert_eq!(look("run-3").await.unwrap().page.title, "Home");

    // One that opens a page works in that, and the person's stays in front of them.
    sessions.read(NAME, NAME, "run-4", &acts).await.unwrap();
    let list = look("run-4").await.unwrap().list;
    let line = list
        .lines()
        .find(|line| line.contains("\"Another\""))
        .unwrap();
    let another = line[1..line.find(']').unwrap()].parse().unwrap();
    let done = sessions
        .act(NAME, NAME, "run-4", &Act::Click { on: another }, &who)
        .await
        .unwrap()
        .unwrap();
    // WebKit can finish the click before it finishes the new tab's first navigation, especially
    // on hosted macOS runners.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        let current = sessions.current(NAME, NAME, "run-4").await.unwrap();
        if current
            .as_ref()
            .is_some_and(|read| read.page.title == "Home")
        {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the agent did not finish following the new tab: {current:?}; after the click: {done:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    // What it opens is where it goes on, and takes nothing away from the person.
    let mut state = None;
    on_main(&mut || state = Some(panel::state(NAME)));
    let state = state.unwrap();
    assert_eq!(state.active, Some(tab));
    assert_eq!(state.tabs.len(), 4);
    let agents: Vec<bool> = state.tabs.iter().map(|tab| tab.agent).collect();
    assert_eq!(agents, [false, false, false, true]);
    assert!(sessions.close(NAME).await);
    assert_eq!(
        sessions
            .current(NAME, NAME, "run-4")
            .await
            .unwrap()
            .map(|read| read.page.title),
        None
    );
}

/// A page that an agent presses in may bring the person a file, and the agent is told its name.
#[cfg(target_os = "macos")]
pub async fn brings_a_file() {
    use jian_webview::panel::{self, Fetched};

    const NAME: &str = "agent/files";
    let to = std::path::PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("pressed-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&to));
    let on_main =
        |work: &mut (dyn FnMut() + Send)| dispatch2::DispatchQueue::main().exec_sync(work);
    on_main(&mut || panel::start(&to.with_extension("json"), &to));
    let site = Site::start().await;
    let browser = super::browser();
    let mut page = browser.open_named(NAME).await.unwrap();
    page.navigate(&site.url("/files")).await.unwrap();
    let told = click(&mut *page, "The report").await.unwrap();
    assert!(told.contains("bringing \"report.html\""), "{told}");
    // It is where it was.
    assert!(told.contains("The long one"), "{told}");
    let told = click(&mut *page, "Hello").await.unwrap();
    assert!(told.contains("bringing \"hello.txt\""), "{told}");
    for _ in 0..100 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let mut all = Vec::new();
        on_main(&mut || all = panel::fetched(NAME));
        if all.iter().all(|one| one.state == Fetched::Done) {
            break;
        }
    }
    let read = |name: &str| std::fs::read_to_string(to.join(name)).unwrap();
    assert_eq!(read("report.html"), "<p>a report</p>");
    assert_eq!(read("hello.txt"), "hello");
    page.close().await;
    drop(std::fs::remove_dir_all(&to));
    drop(std::fs::remove_file(to.with_extension("json")));
}
