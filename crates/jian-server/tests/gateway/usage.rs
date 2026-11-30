//! `GET /v1/usage` and the limits it reports, through the gateway: an admin sees only their own
//! workspace's numbers, a member is refused, and a workspace over its limit is refused with a 429
//! while the other one writes as before.

use jian_core::{ModelPrice, ProviderKind};
use jian_store::{AgentId, Quotas, ThreadId, TokenCounts, UsageOf};
use jian_testkit::Side;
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

fn now_ms() -> i64 {
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

#[tokio::test]
async fn usage_is_each_workspaces_own_and_a_workspace_over_its_limit_is_refused() {
    let (gateway, tenants) = start(open_settings()).await;
    gateway
        .db
        .set_quotas(
            &tenants.a.ctx,
            &Quotas {
                max_concurrent_runs: Some(2),
                monthly_tokens: Some(5_000),
                disk_bytes: None,
                machine_minutes: Some(30),
            },
        )
        .await
        .unwrap();
    // Two of A's runs hold a place.
    for _ in 0..2 {
        gateway
            .db
            .acquire_run_lease(&tenants.a.ctx, 600_000, now_ms())
            .await
            .unwrap();
    }

    let (status, a) = call(&gateway, "GET", "/v1/usage", &tenants.a.admin_session, None).await;
    assert_eq!(status, 200, "{a}");
    assert_eq!(a["maxConcurrentRuns"], 2);
    assert_eq!(a["monthlyTokenLimit"], 5_000);
    assert_eq!(a["diskLimitBytes"], Value::Null);
    assert_eq!(a["machineMinuteLimit"], 30);
    assert_eq!(a["machineMinutes"], 0);
    assert_eq!(a["concurrentRuns"], 2);
    assert!(a["diskBytes"].as_u64().unwrap() > 0);
    // B's numbers are B's: no limits, no runs, whatever A holds.
    let (_, b) = call(&gateway, "GET", "/v1/usage", &tenants.b.admin_session, None).await;
    assert_eq!(b["maxConcurrentRuns"], Value::Null);
    assert_eq!(b["machineMinuteLimit"], Value::Null);
    assert_eq!(b["concurrentRuns"], 0);
    // A member is not an admin.
    let (status, _) = call(
        &gateway,
        "GET",
        "/v1/usage",
        &tenants.a.member_session,
        None,
    )
    .await;
    assert_eq!(status, 403);

    // A is out of disk: its writes are refused with a 429, and B's go through.
    let full = Quotas {
        disk_bytes: Some(1),
        ..Quotas::default()
    };
    gateway.db.set_quotas(&tenants.a.ctx, &full).await.unwrap();
    for (side, expected) in [(&tenants.a, 429), (&tenants.b, 201)] {
        let (status, body) = call(
            &gateway,
            "POST",
            "/v1/projects",
            &side.admin_session,
            Some(json!({ "name": "site" })),
        )
        .await;
        assert_eq!(status, expected, "{body}");
        if expected == 429 {
            assert!(body.to_string().contains("quota_exceeded"), "{body}");
        }
    }
}

fn price() -> ModelPrice {
    ModelPrice::read(|path| match path {
        "input" => Some(4.0),
        "output" => Some(20.0),
        "cache_read" => Some(0.2),
        "cache_write" => Some(5.0),
        _ => None,
    })
    .unwrap()
}

const COUNTS: TokenCounts = TokenCounts {
    input: 1_000,
    output: 2_000,
    cache_read: 100_000,
    cache_write: 50_000,
};

/// An agent and a direct chat of the workspace's admin with it.
async fn chat(gateway: &Gateway, side: &Side) -> (AgentId, ThreadId) {
    let token = side.admin_session.as_str();
    let body = json!({ "name": "pear", "visibility": "workspace" });
    let (_, agent) = call(gateway, "POST", "/v1/agents", token, Some(body)).await;
    let body = json!({ "kind": "dm", "agents": [agent["id"]] });
    let (_, thread) = call(gateway, "POST", "/v1/threads", token, Some(body)).await;
    (
        AgentId::new(agent["id"].as_str().unwrap()),
        ThreadId::new(thread["id"].as_str().unwrap()),
    )
}

async fn spent(gateway: &Gateway, side: &Side, at: &(AgentId, ThreadId), of: UsageOf<'_>) {
    let of = UsageOf {
        thread: Some(&at.1),
        agent: Some(&at.0),
        ..of
    };
    gateway
        .db
        .record_usage_of(
            &side.ctx,
            ProviderKind::Anthropic,
            side.id.as_str(),
            COUNTS,
            &of,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn what_was_spent_by_day_is_an_admins_to_see_and_of_their_own_workspace() {
    let (gateway, tenants) = start(open_settings()).await;
    for (side, hour) in [(&tenants.a, 20_000), (&tenants.b, 0)] {
        let at = chat(&gateway, side).await;
        let price = price();
        // What is written to be kept for an hour costs more than the rest of the same call.
        let priced = UsageOf {
            price: Some(&price),
            cache_write_hour: hour,
            ..UsageOf::default()
        };
        spent(&gateway, side, &at, priced).await;
        spent(&gateway, side, &at, UsageOf::default()).await;
    }
    for (side, cost) in [(&tenants.a, 374_000), (&tenants.b, 314_000)] {
        let path = "/v1/usage/daily?days=7";
        let (status, body) = call(&gateway, "GET", path, &side.admin_session, None).await;
        assert_eq!(status, 200, "{body}");
        // One line, and nothing of the other workspace.
        let items = body["items"].as_array().unwrap();
        assert_eq!(items.len(), 1, "{body}");
        let day = &items[0];
        assert_eq!(day["model"], side.id.as_str());
        assert_eq!(day["provider"], "anthropic");
        assert_eq!(day["calls"], 2);
        assert_eq!(day["cacheRead"], 200_000);
        assert_eq!(day["cacheWrite"], 100_000);
        assert_eq!(day["costMicrousd"], cost);
        assert_eq!(day["unpricedCalls"], 1);
        for path in ["/v1/usage/daily", path] {
            let (status, _) = call(&gateway, "GET", path, &side.member_session, None).await;
            assert_eq!(status, 403);
        }
    }
    let (status, _) = call(&gateway, "GET", "/v1/usage/daily", "no-token", None).await;
    assert_eq!(status, 401);
}

#[tokio::test]
async fn how_full_a_conversation_is_shows_only_to_those_who_see_it() {
    let (gateway, tenants) = start(open_settings()).await;
    let mut made = Vec::new();
    for side in [&tenants.a, &tenants.b] {
        let at = chat(&gateway, side).await;
        let price = price();
        let of = |source, limit| UsageOf {
            source: Some(source),
            context_limit: limit,
            price: Some(&price),
            ..UsageOf::default()
        };
        spent(&gateway, side, &at, of(jian_store::RUN_USAGE, None)).await;
        spent(
            &gateway,
            side,
            &at,
            of(jian_store::RUN_USAGE, Some(120_000)),
        )
        .await;
        // A summary is paid for and is not what the conversation holds.
        spent(&gateway, side, &at, of("thread.compact", Some(1))).await;
        made.push((at, side));
    }
    let path = |(agent, thread): &(AgentId, ThreadId)| {
        format!("/v1/threads/{thread}/context?agent={agent}")
    };
    for (n, (at, side)) in made.iter().enumerate() {
        let (status, body) = call(&gateway, "GET", &path(at), &side.admin_session, None).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["latest"]["used"], 151_000);
        assert_eq!(body["latest"]["cached"], 100_000);
        assert_eq!(body["latest"]["limit"], 120_000);
        assert_eq!(body["latest"]["model"], side.id.as_str());
        assert_eq!(body["totals"]["calls"], 3);
        assert_eq!(body["totals"]["output"], 6_000);
        assert_eq!(body["totals"]["costMicrousd"], 3 * 314_000);

        // A member of the workspace who is not in the chat, and both ways between workspaces, with
        // the thread or the agent of the other.
        let (other, _) = &made[1 - n];
        let mixed = [
            (side.member_session.as_str(), path(at)),
            (side.admin_session.as_str(), path(other)),
            (
                side.admin_session.as_str(),
                path(&(at.0.clone(), other.1.clone())),
            ),
            (
                side.admin_session.as_str(),
                path(&(other.0.clone(), at.1.clone())),
            ),
        ];
        for (token, path) in mixed {
            let (status, body) = call(&gateway, "GET", &path, token, None).await;
            assert_eq!(status, 404, "{path} {body}");
        }
    }
    // Before its first call a conversation holds nothing.
    let at = chat(&gateway, &tenants.a).await;
    let (status, body) = call(&gateway, "GET", &path(&at), &tenants.a.admin_session, None).await;
    assert_eq!((status, &body["latest"]), (200, &Value::Null));
    assert_eq!(body["totals"]["calls"], 0);
}
