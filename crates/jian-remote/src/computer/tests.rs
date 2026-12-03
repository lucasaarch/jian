//! The session against a fake helper in `sh`: the screen is 100×50 points, shot at 200×100
//! pixels, so every coordinate maps to half its value.

use std::time::Duration;

use jian_protocol::machine::{
    ComputerAction, ComputerErrorCode, ComputerSeat, ComputerTask, Delivery,
};
use tokio_util::sync::CancellationToken;

use super::*;
use crate::log::Logger;

const SCREEN: &str = r#"while IFS= read -r line; do
  case "$line" in
    *'"cmd":"screenshot"'*) echo '{"ok":true,"originX":0,"originY":0,"pointWidth":100,"pointHeight":50,"base64":"AAAA","widthPx":200,"heightPx":100}' ;;
    *'"cmd":"key"'*) echo '{"ok":false,"error":"Refused chord.","code":"policy_denied","delivery":"not_delivered"}' ;;
    *) echo '{"ok":true}' ;;
  esac
done"#;

/// Starts, and then never answers a screenshot. It becomes the sleeper (`exec`): a child of its own
/// would outlive it. Where it is stuck, it writes its pid to the file that is its `$0`.
const STUCK: &str = r#"while IFS= read -r line; do
  case "$line" in
    *'"cmd":"screenshot"'*) echo $$ > "$0"; exec sleep 30 ;;
    *) echo '{"ok":true}' ;;
  esac
done"#;

/// The screen of `SCREEN` showing `AAAA` and `BBBB` in turn, writing every request it reads to
/// the file that is its `$0`.
const COUNTING: &str = r#"shots=0
while IFS= read -r line; do
  echo "$line" >> "$0"
  case "$line" in
    *'"cmd":"screenshot"'*)
      shots=$((shots + 1))
      picture=AAAA
      [ $((shots % 2)) = 0 ] && picture=BBBB
      echo '{"ok":true,"originX":0,"originY":0,"pointWidth":100,"pointHeight":50,"widthPx":200,"heightPx":100,"base64":"'"$picture"'"}' ;;
    *) echo '{"ok":true}' ;;
  esac
done"#;

/// A screen of 100×50 points whose first screenshot is 200×100 pixels and every later one
/// 400×200.
const GROWING: &str = r#"shots=0
while IFS= read -r line; do
  case "$line" in
    *'"cmd":"screenshot"'*)
      shots=$((shots + 1))
      size='"widthPx":400,"heightPx":200'
      [ "$shots" = 1 ] && size='"widthPx":200,"heightPx":100'
      echo '{"ok":true,"originX":0,"originY":0,"pointWidth":100,"pointHeight":50,"base64":"AAAA",'"$size"'}' ;;
    *) echo '{"ok":true}' ;;
  esac
done"#;

fn session(script: &str) -> ComputerSession {
    ComputerSession::new(Some(HelperCommand {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), script.into()],
        app: "Jian Remote",
    }))
}

fn task(action: ComputerAction, seat: &str, coordinate: Option<[i64; 2]>) -> ComputerTask {
    ComputerTask {
        action,
        coordinate,
        start_coordinate: None,
        text: None,
        key: Some("cmd+q".into()),
        scroll_direction: None,
        scroll_amount: None,
        duration: None,
        session: Some(ComputerSeat {
            id: seat.into(),
            name: seat.into(),
            color: "#336699".into(),
        }),
        after: false,
    }
}

/// The same action, answered with the screenshot that follows it.
fn with_after(task: ComputerTask) -> ComputerTask {
    ComputerTask {
        after: true,
        ..task
    }
}

#[tokio::test]
async fn coordinates_are_pixels_of_the_last_screenshot() {
    let session = session(SCREEN);
    let early = session
        .act(&task(ComputerAction::LeftClick, "a", Some([1, 1])))
        .await
        .unwrap_err();
    assert_eq!(early.code, ComputerErrorCode::InvalidArgs);

    let shot = session
        .act(&task(ComputerAction::Screenshot, "a", None))
        .await
        .unwrap();
    assert_eq!((shot.width_px, shot.height_px), (Some(200), Some(100)));
    assert!((shot.scale.unwrap().image_to_point_x - 0.5).abs() < f64::EPSILON);
    assert_eq!(shot.stdout, "AAAA");

    session
        .act(&task(ComputerAction::LeftClick, "a", Some([199, 99])))
        .await
        .unwrap();
    let outside = session
        .act(&task(ComputerAction::LeftClick, "a", Some([200, 10])))
        .await
        .unwrap_err();
    assert_eq!(
        (outside.code, outside.delivery),
        (ComputerErrorCode::InvalidArgs, Delivery::NotDelivered)
    );

    let refused = session
        .act(&task(ComputerAction::Key, "a", None))
        .await
        .unwrap_err();
    assert_eq!(
        (refused.code, refused.message.as_str()),
        (ComputerErrorCode::PolicyDenied, "Refused chord.")
    );
    session.end().await;
    assert!(!session.helper_running().await);
}

#[tokio::test]
async fn a_seat_is_refused_a_screen_another_one_changed() {
    let session = session(SCREEN);
    session
        .act(&task(ComputerAction::Screenshot, "a", None))
        .await
        .unwrap();
    session
        .act(&task(ComputerAction::Screenshot, "b", None))
        .await
        .unwrap();
    session
        .act(&task(ComputerAction::LeftClick, "a", Some([5, 5])))
        .await
        .unwrap();

    let refused = session
        .act(&task(ComputerAction::LeftClick, "b", Some([5, 5])))
        .await
        .unwrap_err();
    assert_eq!(
        (refused.code, refused.delivery),
        (ComputerErrorCode::ScreenChanged, Delivery::NotDelivered)
    );

    session
        .act(&task(ComputerAction::Screenshot, "b", None))
        .await
        .unwrap();
    session
        .act(&task(ComputerAction::LeftClick, "b", Some([5, 5])))
        .await
        .unwrap();
    session.end().await;
}

#[tokio::test]
async fn a_stuck_action_is_given_up_and_its_helper_killed() {
    let pid_file = std::env::temp_dir().join(format!("jian-stuck-{}", std::process::id()));
    let mut session = session(STUCK);
    if let Some(command) = &mut session.command {
        command.args.push(pid_file.to_string_lossy().into_owned());
    }
    let cancel = CancellationToken::new();
    let screenshot = task(ComputerAction::Screenshot, "a", None);
    let result = run_computer_task(
        "t1",
        &screenshot,
        Duration::from_secs(2),
        &cancel,
        &session,
        &Logger::silent(),
    )
    .await;
    let pid = std::fs::read_to_string(&pid_file).expect("the helper got as far as being stuck");
    let _ = std::fs::remove_file(&pid_file);
    let pid = rustix::process::Pid::from_raw(pid.trim().parse().unwrap()).unwrap();
    assert!(result.timed_out);
    assert_eq!(result.exit_code, None);
    let outcome = result.computer.unwrap();
    assert_eq!(
        (outcome.code, outcome.delivery),
        (Some(ComputerErrorCode::Timeout), Some(Delivery::Uncertain))
    );
    assert!(!session.helper_running().await);
    // Forgotten is not enough: alive, it could still press something.
    let mut tries = 0;
    while rustix::process::test_kill_process(pid).is_ok() {
        tries += 1;
        assert!(tries < 100, "the helper is still alive");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    cancel.cancel();
    let result = run_computer_task(
        "t2",
        &screenshot,
        Duration::from_secs(30),
        &cancel,
        &session,
        &Logger::silent(),
    )
    .await;
    assert!(result.cancelled && !result.timed_out);
}

#[tokio::test]
async fn taking_the_computer_back_cancels_the_next_action_of_each_seat_on_it() {
    let session = session(SCREEN);
    let mut uses = session.uses();
    let (cancel, wait) = (CancellationToken::new(), Duration::from_secs(10));
    let look = |seat| task(ComputerAction::Screenshot, seat, None);
    let first =
        run_computer_task("t1", &look("a"), wait, &cancel, &session, &Logger::silent()).await;
    assert_eq!(first.exit_code, Some(0));
    assert!(*uses.borrow_and_update());

    session.take_back();
    let taken =
        run_computer_task("t2", &look("a"), wait, &cancel, &session, &Logger::silent()).await;
    assert!(taken.cancelled && !taken.timed_out);
    let newcomer =
        run_computer_task("t3", &look("b"), wait, &cancel, &session, &Logger::silent()).await;
    assert_eq!(newcomer.exit_code, Some(0));

    for seat in ["a", "b"] {
        let gone = task(ComputerAction::EndSession, seat, None);
        run_computer_task("end", &gone, wait, &cancel, &session, &Logger::silent()).await;
    }
    assert!(!*uses.borrow_and_update());
}

#[tokio::test]
async fn taking_the_computer_back_ends_the_action_under_way() {
    let pid_file = std::env::temp_dir().join(format!("jian-taken-{}", std::process::id()));
    let mut session = session(STUCK);
    if let Some(command) = &mut session.command {
        command.args.push(pid_file.to_string_lossy().into_owned());
    }
    let session = std::sync::Arc::new(session);
    let screenshot = task(ComputerAction::Screenshot, "a", None);
    let acting = tokio::spawn({
        let session = session.clone();
        async move {
            let cancel = CancellationToken::new();
            run_computer_task(
                "t1",
                &screenshot,
                Duration::from_secs(30),
                &cancel,
                &session,
                &Logger::silent(),
            )
            .await
        }
    });
    let mut tries = 0;
    while !pid_file.exists() {
        tries += 1;
        assert!(tries < 100, "the helper never got stuck");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let _ = std::fs::remove_file(&pid_file);
    session.take_back();
    let result = acting.await.unwrap();
    assert!(result.cancelled && !result.timed_out);
    assert!(!session.helper_running().await);
}

#[tokio::test]
async fn a_screenshot_is_one_helper_request() {
    let log = std::env::temp_dir().join(format!("jian-requests-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let mut session = session(COUNTING);
    if let Some(command) = &mut session.command {
        command.args.push(log.to_string_lossy().into_owned());
    }
    let shot = session
        .act(&task(ComputerAction::Screenshot, "a", None))
        .await
        .unwrap();
    assert_eq!((shot.width_px, shot.height_px), (Some(200), Some(100)));
    assert!((shot.scale.unwrap().image_to_point_x - 0.5).abs() < f64::EPSILON);
    session.end().await;
    let requests = std::fs::read_to_string(&log).unwrap();
    let _ = std::fs::remove_file(&log);
    let asked = |cmd: &str| {
        let cmd = format!(r#""cmd":"{cmd}""#);
        requests.lines().filter(|line| line.contains(&cmd)).count()
    };
    assert_eq!(
        (asked("screenshot"), asked("geometry")),
        (1, 0),
        "{requests}"
    );
    assert!(requests.contains(r#""settleMs":600"#), "{requests}");
}

/// A `--session-status` helper that answers the state written in `<dir>/state` and counts its
/// starts, one line each, in `<dir>/starts`.
fn status_helper(dir: &std::path::Path) -> HelperCommand {
    let script =
        r#"echo . >> "$1/starts"; printf '{"ok":true,"state":"%s"}\n' "$(cat "$1/state")""#;
    HelperCommand {
        program: "/bin/sh".into(),
        args: vec![
            "-c".into(),
            script.into(),
            "helper".into(),
            dir.to_string_lossy().into_owned(),
        ],
        app: "Jian Remote",
    }
}

#[test]
fn prepare_probes_the_session_only_when_the_cached_state_is_not_unlocked() {
    use jian_protocol::machine::UiState;

    let dir = std::env::temp_dir().join(format!("jian-probe-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let screen = |state: &str| std::fs::write(dir.join("state"), state).unwrap();
    let starts =
        || std::fs::read_to_string(dir.join("starts")).map_or(0, |text| text.lines().count());
    let helper = status_helper(&dir);
    let window = Duration::from_millis(300);
    let probe = macos::Probe::new(window);
    let mut wakes = 0;
    let mut prepare = || probe.before_action(|| macos::read_ui_state(&helper), || wakes += 1);

    screen("unlocked");
    for _ in 0..10 {
        assert_eq!(prepare(), UiState::Unlocked);
    }
    assert_eq!(
        starts(),
        1,
        "ten actions in one window start the helper once"
    );
    std::thread::sleep(window);
    assert_eq!(prepare(), UiState::Unlocked);
    assert_eq!(starts(), 2, "the next window reads it again");

    // The screen locks: once the window is over it is read, read again, woken and read once more.
    screen("locked");
    std::thread::sleep(window);
    assert_eq!(prepare(), UiState::Locked);
    assert_eq!(starts(), 5);
    // A locked answer is never trusted from the cache: the next action reads it again.
    assert_eq!(prepare(), UiState::Locked);
    assert_eq!(starts(), 7);
    screen("unlocked");
    assert_eq!(prepare(), UiState::Unlocked);
    assert_eq!(starts(), 8);
    assert_eq!(prepare(), UiState::Unlocked);
    assert_eq!(starts(), 8, "unlocked again, it is trusted again");
    drop(prepare);
    assert_eq!(
        wakes, 2,
        "only a screen still locked after a fresh read is woken"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_action_with_after_returns_the_settled_picture_in_the_same_task() {
    let log = std::env::temp_dir().join(format!("jian-after-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let mut session = session(COUNTING);
    if let Some(command) = &mut session.command {
        command.args.push(log.to_string_lossy().into_owned());
    }
    let (cancel, wait) = (CancellationToken::new(), Duration::from_secs(10));
    let look = task(ComputerAction::Screenshot, "a", None);
    run_computer_task("t1", &look, wait, &cancel, &session, &Logger::silent()).await;

    let click = with_after(task(ComputerAction::LeftClick, "a", Some([10, 10])));
    let clicked = run_computer_task("t2", &click, wait, &cancel, &session, &Logger::silent()).await;
    assert_eq!(clicked.exit_code, Some(0));
    assert_eq!(clicked.stdout, "BBBB");
    let outcome = clicked.computer.unwrap();
    assert!(outcome.ok);
    assert_eq!(
        (outcome.width_px, outcome.height_px),
        (Some(200), Some(100))
    );

    // Without `after`, the action answers no picture, as before.
    let click = task(ComputerAction::LeftClick, "a", Some([10, 10]));
    let plain = run_computer_task("t3", &click, wait, &cancel, &session, &Logger::silent()).await;
    assert_eq!((plain.exit_code, plain.stdout.as_str()), (Some(0), ""));
    session.end().await;
    let requests = std::fs::read_to_string(&log).unwrap();
    let _ = std::fs::remove_file(&log);
    let asked: Vec<&str> = requests
        .lines()
        .filter_map(|line| {
            ["screenshot", "clickAt"]
                .into_iter()
                .find(|cmd| line.contains(&format!(r#""cmd":"{cmd}""#)))
        })
        .collect();
    assert_eq!(asked, ["screenshot", "clickAt", "screenshot", "clickAt"]);
}

#[tokio::test]
async fn an_action_after_picture_clears_the_look_again_mark() {
    let session = session(GROWING);
    session
        .act(&task(ComputerAction::Screenshot, "a", None))
        .await
        .unwrap();
    let click = with_after(task(ComputerAction::LeftClick, "a", Some([10, 10])));
    let after = session.act(&click).await.unwrap();
    assert_eq!((after.width_px, after.height_px), (Some(400), Some(200)));
    // The picture is the seat's last look: the next action is in its pixels, outside the first
    // screenshot's, and is neither refused nor sent to look again.
    session
        .act(&task(ComputerAction::LeftClick, "a", Some([399, 199])))
        .await
        .unwrap();

    // Another seat's mark stays: the action changed the screen under it.
    session
        .act(&task(ComputerAction::Screenshot, "b", None))
        .await
        .unwrap();
    session.act(&click).await.unwrap();
    let refused = session
        .act(&task(ComputerAction::LeftClick, "b", Some([5, 5])))
        .await
        .unwrap_err();
    assert_eq!(refused.code, ComputerErrorCode::ScreenChanged);
    session.end().await;
}

#[tokio::test]
async fn an_identical_picture_after_an_action_is_answered_unchanged_with_no_bytes() {
    let session = session(SCREEN);
    let (cancel, wait) = (CancellationToken::new(), Duration::from_secs(10));
    let look = task(ComputerAction::Screenshot, "a", None);
    let first = run_computer_task("t1", &look, wait, &cancel, &session, &Logger::silent()).await;
    assert_eq!(first.stdout, "AAAA");
    assert!(!first.computer.unwrap().unchanged);

    let click = with_after(task(ComputerAction::LeftClick, "a", Some([10, 10])));
    let clicked = run_computer_task("t2", &click, wait, &cancel, &session, &Logger::silent()).await;
    assert_eq!((clicked.exit_code, clicked.stdout.as_str()), (Some(0), ""));
    let outcome = clicked.computer.unwrap();
    assert!(outcome.ok && outcome.unchanged, "{outcome:?}");
    // The picture still maps: its coordinates are those of the one the agent has.
    assert_eq!(
        (outcome.width_px, outcome.height_px),
        (Some(200), Some(100))
    );
    session.end().await;
}

#[tokio::test]
async fn an_explicit_screenshot_always_sends_its_picture() {
    // An agent asks again when it lost the last picture, as a summarised context does: an
    // `unchanged` answer would leave it blind for good.
    let session = session(SCREEN);
    let look = task(ComputerAction::Screenshot, "a", None);
    for _ in 0..2 {
        let shot = session.act(&look).await.unwrap();
        assert_eq!((shot.stdout.as_str(), shot.unchanged), ("AAAA", false));
    }
    session.end().await;
}

#[tokio::test]
async fn a_changed_screen_sends_its_picture() {
    let log = std::env::temp_dir().join(format!("jian-blinking-{}", std::process::id()));
    let mut blinking = session(COUNTING);
    if let Some(command) = &mut blinking.command {
        command.args.push(log.to_string_lossy().into_owned());
    }
    let look = |seat| task(ComputerAction::Screenshot, seat, None);
    for picture in ["AAAA", "BBBB", "AAAA"] {
        let shot = blinking.act(&look("a")).await.unwrap();
        assert_eq!((shot.stdout.as_str(), shot.unchanged), (picture, false));
    }
    // A seat is sent the picture it has not had, whatever another seat was sent.
    let other = blinking.act(&look("b")).await.unwrap();
    assert_eq!((other.stdout.as_str(), other.unchanged), ("BBBB", false));
    blinking.end().await;
    let _ = std::fs::remove_file(&log);

    // After an action given up on, nobody knows what the agent was shown: it is sent again.
    let steady = session(SCREEN);
    steady.act(&look("a")).await.unwrap();
    steady.abort().await;
    let shot = steady.act(&look("a")).await.unwrap();
    assert_eq!((shot.stdout.as_str(), shot.unchanged), ("AAAA", false));
    steady.end().await;
}
