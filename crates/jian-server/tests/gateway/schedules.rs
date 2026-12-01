//! Schedules through the gateway: that tenant B reaches none of tenant A's schedules or inbox,
//! that a due schedule is queued once and fires into its own agent's inbox once, that a one-shot is
//! done after it, and that a member who does not manage the agent has their own schedules alone.

use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::support::{Gateway, http_request};

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

fn id(value: &Value) -> String {
    value["id"].as_str().unwrap().to_owned()
}

fn now_ms() -> i64 {
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

/// `ms` as a UTC ISO 8601 time, by the days-to-civil rule, so the test needs no date crate.
fn iso(ms: i64) -> String {
    let (days, secs) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000) / 1000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        secs / 3600,
        secs % 3600 / 60,
        secs % 60
    )
}

#[tokio::test]
async fn a_schedule_fires_into_its_agents_inbox_once_and_never_into_another_tenants() {
    let (gateway, tenants) = start(open_settings()).await;
    let mut made = Vec::new();
    for side in [&tenants.a, &tenants.b] {
        let (status, agent) = call(
            &gateway,
            "POST",
            "/v1/agents",
            &side.admin_session,
            Some(json!({ "name": "clock", "visibility": "workspace" })),
        )
        .await;
        assert!(matches!(status, 200 | 201), "{agent}");
        let agent = id(&agent);
        let base = format!("/v1/agents/{agent}");
        let (status, schedule) = call(
            &gateway,
            "POST",
            &format!("{base}/schedules"),
            &side.admin_session,
            Some(json!({
                "name": "wake up",
                "instruction": "say good morning",
                "at": iso(now_ms() + 10 * 60 * 1000),
            })),
        )
        .await;
        assert_eq!(status, 201, "{schedule}");
        made.push((agent, base, id(&schedule)));
    }

    // Tenant B reaches nothing of A's, and the answer is the one for an id that is not there.
    let (agent, base, schedule) = &made[0];
    let admin = tenants.b.admin_session.as_str();
    let cron = json!({ "name": "x", "instruction": "y", "cron": "0 9 * * *" });
    for (method, path, body) in [
        ("GET", format!("{base}/schedules"), None),
        ("POST", format!("{base}/schedules"), Some(cron)),
        ("GET", format!("{base}/schedules/{schedule}"), None),
        (
            "PATCH",
            format!("{base}/schedules/{schedule}"),
            Some(json!({ "enabled": false })),
        ),
        ("DELETE", format!("{base}/schedules/{schedule}"), None),
        ("GET", format!("{base}/inbox"), None),
    ] {
        let got = call(&gateway, method, &path, admin, body.clone()).await;
        assert_eq!(got.0, 404, "{method} {path}: {}", got.1);
        let other = path.replace(agent.as_str(), "agt_never");
        assert_eq!(got, call(&gateway, method, &other, admin, body).await);
    }

    // Due in twenty minutes: both tenants' schedules are queued, once each however often it ticks.
    let later = now_ms() + 20 * 60 * 1000;
    assert_eq!(jian_server::tick(&gateway.db, later).await.unwrap(), 2);
    assert_eq!(jian_server::tick(&gateway.db, later).await.unwrap(), 0);

    // Firing writes one inbox row for the schedule's own agent and nothing for the other.
    let side = &tenants.a;
    let due = gateway
        .db
        .due_schedules(&side.ctx, later, 10)
        .await
        .unwrap();
    assert_eq!(due.len(), 1);
    for _ in 0..2 {
        gateway
            .db
            .fire_schedule(&side.ctx, &due[0].id, due[0].due_ms, later)
            .await
            .unwrap();
    }
    let inbox_path = format!("{base}/inbox");
    let (_, inbox) = call(&gateway, "GET", &inbox_path, &side.admin_session, None).await;
    let items = inbox["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{inbox}");
    assert_eq!(items[0]["payload"]["instruction"], "say good morning");
    let (_, theirs) = call(
        &gateway,
        "GET",
        &format!("{}/inbox", made[1].1),
        admin,
        None,
    )
    .await;
    assert!(theirs["items"].as_array().unwrap().is_empty());

    // The one-shot is done: off, with nothing to run next.
    let (_, after) = call(
        &gateway,
        "GET",
        &format!("{base}/schedules/{schedule}"),
        &side.admin_session,
        None,
    )
    .await;
    assert_eq!(after["enabled"], false, "{after}");
    assert_eq!(after["nextRunAt"], Value::Null);
    // Only tenant B's schedule is left to queue.
    assert_eq!(
        jian_server::tick(&gateway.db, later + 3_600_000)
            .await
            .unwrap(),
        0,
        "B's job was queued already"
    );
}

/// A schedule is an instruction the agent carries out with every tool it has, in the conversation of
/// whoever made it: to read it is to read theirs, and to rewrite it is to speak for them.
#[tokio::test]
async fn who_does_not_manage_an_agent_has_the_schedules_they_made_and_reads_those_of_their_threads()
{
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let (admin, x, y) = (
        &side.admin_session,
        &side.member_session,
        &side.peer_session,
    );
    let post = async |path: &str, token: &str, body: Value| {
        let (status, made) = call(&gateway, "POST", path, token, Some(body)).await;
        assert!(matches!(status, 200 | 201), "{path}: {status} {made}");
        id(&made)
    };
    let agent = json!({ "name": "clock", "visibility": "workspace" });
    let agent = post("/v1/agents", admin, agent).await;
    let base = format!("/v1/agents/{agent}");
    let schedules = format!("{base}/schedules");
    let group = json!({
        "kind": "group", "title": "Both", "agents": [agent],
        "members": [side.member.account_id.to_string()],
    });
    let group = post("/v1/threads", admin, group).await;
    let new = |name: &str, thread: Option<&str>| json!({ "name": name, "instruction": format!("do {name}"), "cron": "0 9 * * *", "thread": thread });
    let private = post(&schedules, admin, new("private", None)).await;
    let shared = post(&schedules, admin, new("shared", Some(&group))).await;
    let own = post(&schedules, x, new("own", None)).await;
    let theirs = post(&schedules, y, new("theirs", None)).await;
    let names = async |token: &str| -> Vec<String> {
        let (status, page) = call(&gateway, "GET", &schedules, token, None).await;
        assert_eq!(status, 200, "{page}");
        let items = page["items"].as_array().unwrap();
        items
            .iter()
            .map(|s| s["name"].as_str().unwrap().to_owned())
            .collect()
    };

    // Who manages it has all of them.
    assert_eq!(names(admin).await, ["private", "shared", "own", "theirs"]);
    assert_eq!(names(x).await, ["shared", "own"]);
    assert_eq!(names(y).await, ["theirs"]);

    let at = |schedule: &str| format!("{schedules}/{schedule}");
    let patch = Some(json!({ "instruction": "mine now" }));
    // What is none of theirs is as if it were not there.
    for method in ["GET", "PATCH", "DELETE"] {
        let body = patch.clone().filter(|_| method == "PATCH");
        let never = call(&gateway, method, &at("sch_never"), x, body.clone()).await;
        assert_eq!(never.0, 404);
        for other in [&private, &theirs] {
            let got = call(&gateway, method, &at(other), x, body.clone()).await;
            assert_eq!(got, never, "{method} {other}");
        }
    }
    // One of a thread of theirs they read, and leave as it is.
    let read = call(&gateway, "GET", &at(&shared), x, None).await;
    assert_eq!((read.0, &read.1["instruction"]), (200, &json!("do shared")));
    for (method, body) in [("PATCH", patch.clone()), ("DELETE", None)] {
        let got = call(&gateway, method, &at(&shared), x, body).await;
        assert_eq!(got.0, 403, "{method}: {}", got.1);
    }
    // Nor do they get one by making it, in a thread they do not see.
    let dm = json!({ "kind": "dm", "agents": [agent] });
    let dm = post("/v1/threads", admin, dm).await;
    let made = call(&gateway, "POST", &schedules, x, Some(new("x", Some(&dm)))).await;
    assert_eq!(made.0, 404, "{}", made.1);
    // Their own is theirs to change, and the manager's too.
    for token in [x, admin] {
        let got = call(&gateway, "PATCH", &at(&own), token, patch.clone()).await;
        assert_eq!((got.0, &got.1["instruction"]), (200, &json!("mine now")));
    }
    assert_eq!(call(&gateway, "DELETE", &at(&own), x, None).await.0, 204);

    // The inbox holds what others told the agent: it is for who manages it.
    let inbox = format!("{base}/inbox");
    assert_eq!(call(&gateway, "GET", &inbox, x, None).await.0, 403);
    assert_eq!(call(&gateway, "GET", &inbox, admin, None).await.0, 200);

    // Nothing of the others' was touched.
    for (schedule, name) in [
        (&private, "private"),
        (&shared, "shared"),
        (&theirs, "theirs"),
    ] {
        let (_, kept) = call(&gateway, "GET", &at(schedule), admin, None).await;
        assert_eq!(kept["instruction"], format!("do {name}"));
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_schedule_is_given_another_time_through_the_gateway() {
    let (gateway, tenants) = start(open_settings()).await;
    let admin = &tenants.a.admin_session;
    let agent = call(
        &gateway,
        "POST",
        "/v1/agents",
        admin,
        Some(json!({ "name": "clock" })),
    )
    .await;
    let base = format!("/v1/agents/{}/schedules", id(&agent.1));
    let new = json!({ "name": "x", "instruction": "y", "cron": "0 9 * * *" });
    let made = call(&gateway, "POST", &base, admin, Some(new)).await.1;
    let path = format!("{base}/{}", id(&made));
    let change = async |body: Value| call(&gateway, "PATCH", &path, admin, Some(body)).await;
    let weekly = json!({ "cron": "30 8 * * 1", "timeZone": "America/Sao_Paulo" });
    let (status, now) = change(weekly).await;
    assert_eq!(status, 200, "{now}");
    assert_eq!(
        (&now["cron"], &now["timeZone"]),
        (&json!("30 8 * * 1"), &json!("America/Sao_Paulo"))
    );
    let at = iso(now_ms() + 60 * 60 * 1000);
    let (status, now) = change(json!({ "at": at })).await;
    assert_eq!((status, &now["cron"]), (200, &Value::Null), "{now}");
    assert_eq!(now["at"], now["nextRunAt"]);
    for bad in [
        json!({ "at": at, "cron": "0 9 * * *" }),
        json!({ "at": "tomorrow" }),
        json!({ "at": "2020-01-01T09:00:00Z" }),
        json!({ "timeZone": "Nowhere/Here" }),
    ] {
        assert_eq!(change(bad.clone()).await.0, 400, "{bad}");
    }
    assert_eq!(change(json!({ "name": "z" })).await.1["at"], now["at"]);
    gateway.stop().await;
}
