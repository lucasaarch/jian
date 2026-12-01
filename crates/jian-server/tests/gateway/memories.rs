//! Memories and projects through the gateway: that tenant B reaches none of tenant A's, that a
//! member who does not see an agent gets a 404 for its memories, that one who sees it and does not
//! manage it reads only what may come into a thread of theirs and changes nothing, that a write
//! over a stale version is a 409, and that a thread's recall leaves out what a direct chat was told.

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

async fn made(gateway: &Gateway, token: &str, path: &str, body: Value) -> Value {
    let (status, answer) = call(gateway, "POST", path, token, Some(body)).await;
    assert!(matches!(status, 200 | 201), "{path}: {status} {answer}");
    answer
}

fn id(value: &Value) -> String {
    value["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn memories_and_projects_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants) = start(open_settings()).await;
    for (actor, victim) in tenants.crossings() {
        let agent = made(
            &gateway,
            &victim.admin_session,
            "/v1/agents",
            json!({ "name": "theirs", "visibility": "workspace" }),
        )
        .await;
        let base = format!("/v1/agents/{}/memories", id(&agent));
        let theirs = call(
            &gateway,
            "PUT",
            &format!("{base}/secret"),
            &victim.admin_session,
            Some(json!({ "content": "theirs" })),
        )
        .await;
        assert_eq!(theirs.0, 200, "{}", theirs.1);
        let project = made(
            &gateway,
            &victim.admin_session,
            "/v1/projects",
            json!({ "name": "theirs" }),
        )
        .await;
        let thread = made(
            &gateway,
            &victim.admin_session,
            "/v1/threads",
            json!({ "kind": "dm", "agents": [id(&agent)] }),
        )
        .await;

        let admin = actor.admin_session.as_str();
        let project_path = format!("/v1/projects/{}", id(&project));
        let thread_project = format!("/v1/threads/{}/project", id(&thread));
        let aimed = [
            ("GET", base.clone(), None),
            ("GET", format!("{base}/secret"), None),
            (
                "PUT",
                format!("{base}/secret"),
                Some(json!({ "content": "mine" })),
            ),
            ("DELETE", format!("{base}/secret"), None),
            ("PUT", format!("{base}/secret/links/other"), None),
            ("DELETE", format!("{base}/secret/links/other"), None),
            ("GET", project_path.clone(), None),
            ("PATCH", project_path.clone(), Some(json!({ "name": "x" }))),
            ("DELETE", project_path, None),
            ("GET", thread_project.clone(), None),
            (
                "PUT",
                thread_project,
                Some(json!({ "projectId": id(&project) })),
            ),
        ];
        for (method, path, body) in aimed {
            let never = path
                .replace(&id(&agent), "agt_never")
                .replace(&id(&project), "prj_never")
                .replace(&id(&thread), "thr_never");
            let got = call(&gateway, method, &path, admin, body.clone()).await;
            assert_eq!(got.0, 404, "{method} {path}: {}", got.1);
            assert_eq!(got, call(&gateway, method, &never, admin, body).await);
        }
        // Their thread cannot be named as the origin of a write on one's own agent, either.
        let ours = made(
            &gateway,
            admin,
            "/v1/agents",
            json!({ "name": "ours", "visibility": "workspace" }),
        )
        .await;
        let (status, _) = call(
            &gateway,
            "PUT",
            &format!("/v1/agents/{}/memories/note", id(&ours)),
            admin,
            Some(json!({ "content": "x", "thread": id(&thread) })),
        )
        .await;
        assert_eq!(status, 404);
        let (_, list) = call(&gateway, "GET", "/v1/projects", admin, None).await;
        assert!(!list.to_string().contains(&id(&project)));
        // And theirs is as it was.
        let (_, kept) = call(
            &gateway,
            "GET",
            &format!("{base}/secret"),
            &victim.admin_session,
            None,
        )
        .await;
        assert_eq!(
            (kept["content"].as_str(), kept["version"].as_i64()),
            (Some("theirs"), Some(1))
        );
    }
    gateway.stop().await;
}

#[tokio::test]
async fn an_agent_a_member_does_not_see_has_no_memories_for_them_and_stale_writes_are_409() {
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let (admin, x) = (&side.admin_session, &side.member_session);
    // Private to the admin: the member gets the same 404 as for an agent that never existed.
    let agent = made(&gateway, admin, "/v1/agents", json!({ "name": "mine" })).await;
    let path = format!("/v1/agents/{}/memories/likes", id(&agent));
    let (_, never) = call(
        &gateway,
        "GET",
        "/v1/agents/agt_never/memories/likes",
        x,
        None,
    )
    .await;
    let hidden = call(&gateway, "GET", &path, x, None).await;
    assert_eq!((hidden.0, hidden.1.clone()), (404, never));
    assert_eq!(
        call(&gateway, "PUT", &path, x, Some(json!({ "content": "x" })))
            .await
            .0,
        404
    );

    // Create-only, then a stale version, then the right one.
    let create = json!({ "content": "tea", "expectedVersion": 0 });
    let first = call(&gateway, "PUT", &path, admin, Some(create.clone())).await;
    assert_eq!((first.0, first.1["version"].as_i64()), (200, Some(1)));
    assert_eq!(first.1["origin"]["kind"], "manual");
    let clash = call(&gateway, "PUT", &path, admin, Some(create)).await;
    assert_eq!(clash.0, 409, "{}", clash.1);
    assert_eq!(clash.1["error"], "version_conflict");
    let second = call(
        &gateway,
        "PUT",
        &path,
        admin,
        Some(json!({ "content": "coffee", "expectedVersion": 1, "flashHours": 3 })),
    )
    .await;
    // A permanent memory stays permanent even when a write asks for flash.
    assert_eq!((second.0, second.1["version"].as_i64()), (200, Some(2)));
    assert!(second.1["expiresAt"].is_null());
    assert_eq!(
        call(
            &gateway,
            "DELETE",
            &format!("{path}?expectedVersion=1"),
            admin,
            None
        )
        .await
        .0,
        409
    );
    // Hours out of range are a 400.
    assert_eq!(
        call(
            &gateway,
            "PUT",
            &format!("/v1/agents/{}/memories/brief", id(&agent)),
            admin,
            Some(json!({ "content": "x", "flashHours": 99 }))
        )
        .await
        .0,
        400
    );
    // Search and a link.
    call(
        &gateway,
        "PUT",
        &format!("/v1/agents/{}/memories/other", id(&agent)),
        admin,
        Some(json!({ "content": "a different note" })),
    )
    .await;
    let linked = call(&gateway, "PUT", &format!("{path}/links/other"), admin, None).await;
    assert_eq!(linked.1["links"], json!(["other"]));
    let (_, found) = call(
        &gateway,
        "GET",
        &format!("/v1/agents/{}/memories?q=coffee", id(&agent)),
        admin,
        None,
    )
    .await;
    assert_eq!(found["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        call(
            &gateway,
            "DELETE",
            &format!("{path}?expectedVersion=2"),
            admin,
            None
        )
        .await
        .0,
        204
    );
    gateway.stop().await;
}

#[tokio::test]
async fn recall_for_a_thread_leaves_out_what_a_direct_chat_was_told() {
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let (admin, x) = (&side.admin_session, &side.member_session);
    let agent = made(
        &gateway,
        admin,
        "/v1/agents",
        json!({ "name": "shared", "visibility": "workspace" }),
    )
    .await;
    let dm_admin = made(
        &gateway,
        admin,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [id(&agent)] }),
    )
    .await;
    let dm_member = made(
        &gateway,
        x,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [id(&agent)] }),
    )
    .await;
    let base = format!("/v1/agents/{}/memories", id(&agent));
    let told = call(
        &gateway,
        "PUT",
        &format!("{base}/private"),
        admin,
        Some(json!({ "content": "moving house", "thread": id(&dm_admin) })),
    )
    .await;
    assert_eq!(told.1["origin"]["kind"], "dm", "{}", told.1);

    let keys = |list: &Value| -> Vec<String> {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["key"].as_str().unwrap().to_owned())
            .collect()
    };
    let (_, own) = call(
        &gateway,
        "GET",
        &format!("{base}?thread={}", id(&dm_admin)),
        admin,
        None,
    )
    .await;
    assert_eq!(keys(&own), ["private"]);
    let (_, other) = call(
        &gateway,
        "GET",
        &format!("{base}?thread={}", id(&dm_member)),
        x,
        None,
    )
    .await;
    assert!(keys(&other).is_empty(), "{other}");
    // Without a thread, everything is there and says where it came from.
    let (_, all) = call(&gateway, "GET", &base, admin, None).await;
    assert_eq!(keys(&all), ["private"]);
    // A thread the caller does not see is a 404, not an empty list.
    let (status, _) = call(
        &gateway,
        "GET",
        &format!("{base}?thread={}", id(&dm_admin)),
        x,
        None,
    )
    .await;
    assert_eq!(status, 404);
    gateway.stop().await;
}

#[tokio::test]
async fn who_does_not_manage_an_agent_reads_what_a_thread_of_theirs_may_have_and_changes_nothing() {
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let (admin, x) = (&side.admin_session, &side.member_session);
    let agent = made(
        &gateway,
        admin,
        "/v1/agents",
        json!({ "name": "shared", "visibility": "workspace" }),
    )
    .await;
    let dm = json!({ "kind": "dm", "agents": [id(&agent)] });
    let dm_admin = made(&gateway, admin, "/v1/threads", dm.clone()).await;
    let dm_member = made(&gateway, x, "/v1/threads", dm).await;
    let base = format!("/v1/agents/{}/memories", id(&agent));
    for (key, body) in [
        (
            "private",
            json!({ "content": "moving house", "thread": id(&dm_admin) }),
        ),
        ("known", json!({ "content": "the office opens at nine" })),
        ("open", json!({ "content": "closed on friday" })),
    ] {
        let path = format!("{base}/{key}");
        assert_eq!(
            call(&gateway, "PUT", &path, admin, Some(body)).await.0,
            200,
            "{key}"
        );
    }
    for other in ["private", "open"] {
        let path = format!("{base}/known/links/{other}");
        assert_eq!(call(&gateway, "PUT", &path, admin, None).await.0, 200);
    }

    // Not without a thread; and what is there or not there answers the same.
    for path in [
        base.clone(),
        format!("{base}?q=moving"),
        format!("{base}/private"),
        format!("{base}/known"),
        format!("{base}/never"),
    ] {
        let got = call(&gateway, "GET", &path, x, None).await;
        assert_eq!(got.0, 403, "{path}: {}", got.1);
        assert!(!got.1.to_string().contains("moving"), "{}", got.1);
    }
    // In a thread of theirs: what may come into it, and no link to anything else.
    let here = format!("thread={}", id(&dm_member));
    let (_, list) = call(&gateway, "GET", &format!("{base}?{here}"), x, None).await;
    let keys: Vec<_> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["known", "open"]);
    let known = call(&gateway, "GET", &format!("{base}/known?{here}"), x, None).await;
    assert_eq!(known.0, 200, "{}", known.1);
    assert_eq!(known.1["links"], json!(["open"]));
    let private = call(&gateway, "GET", &format!("{base}/private?{here}"), x, None).await;
    let never = call(&gateway, "GET", &format!("{base}/never?{here}"), x, None).await;
    assert_eq!(private.0, 404);
    assert_eq!(private, never);
    // Somebody else's thread is none of theirs.
    let theirs = format!("{base}/private?thread={}", id(&dm_admin));
    assert_eq!(call(&gateway, "GET", &theirs, x, None).await.0, 404);

    // Nothing is theirs to change, not even what they may read or what is not there.
    let write = json!({ "content": "mine", "thread": id(&dm_member) });
    for (method, path, body) in [
        ("PUT", format!("{base}/known"), Some(write.clone())),
        ("PUT", format!("{base}/new"), Some(write)),
        (
            "PUT",
            format!("{base}/everywhere"),
            Some(json!({ "content": "mine" })),
        ),
        ("DELETE", format!("{base}/known"), None),
        ("DELETE", format!("{base}/private"), None),
        ("PUT", format!("{base}/open/links/private"), None),
        ("DELETE", format!("{base}/known/links/open"), None),
    ] {
        let got = call(&gateway, method, &path, x, body).await;
        assert_eq!(got.0, 403, "{method} {path}: {}", got.1);
    }
    let (_, kept) = call(&gateway, "GET", &base, admin, None).await;
    let kept: Vec<_> = kept["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["key"].as_str().unwrap(), m["version"].as_i64().unwrap()))
        .collect();
    assert_eq!(kept, [("known", 1), ("open", 1), ("private", 1)]);
    let (_, linked) = call(&gateway, "GET", &format!("{base}/known"), admin, None).await;
    assert_eq!(linked["links"], json!(["open", "private"]));
    gateway.stop().await;
}

/// Managing is the maker's as well as an admin's: a member keeps the memories of an agent of their
/// own.
#[tokio::test]
async fn a_member_manages_the_memories_of_the_agent_they_made() {
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let x = &side.member_session;
    let grant =
        json!({ "accountId": side.member.account_id.to_string(), "grant": "agents.create" });
    let granted = call(
        &gateway,
        "POST",
        "/v1/grants",
        &side.admin_session,
        Some(grant),
    )
    .await;
    assert!(matches!(granted.0, 200..=204), "{}", granted.1);
    let agent = made(&gateway, x, "/v1/agents", json!({ "name": "mine" })).await;
    let base = format!("/v1/agents/{}/memories", id(&agent));
    let path = format!("{base}/likes");
    let write = Some(json!({ "content": "tea" }));
    assert_eq!(call(&gateway, "PUT", &path, x, write).await.0, 200);
    assert_eq!(call(&gateway, "GET", &base, x, None).await.0, 200);
    assert_eq!(call(&gateway, "DELETE", &path, x, None).await.0, 204);
    gateway.stop().await;
}

/// A person who corrects what the agent learned in a private chat has not told it to everybody: it
/// stays of that chat, with the people who were there.
#[tokio::test]
async fn a_memory_a_person_corrects_stays_where_it_was_learned() {
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let (admin, x) = (&side.admin_session, &side.member_session);
    let agent = json!({ "name": "shared", "visibility": "workspace" });
    let agent = made(&gateway, admin, "/v1/agents", agent).await;
    let dm = json!({ "kind": "dm", "agents": [id(&agent)] });
    let dm_admin = made(&gateway, admin, "/v1/threads", dm.clone()).await;
    let dm_member = made(&gateway, x, "/v1/threads", dm).await;
    let base = format!("/v1/agents/{}/memories", id(&agent));
    let path = format!("{base}/private");
    let put = async |body: Value| {
        let (status, answer) = call(&gateway, "PUT", &path, admin, Some(body)).await;
        assert_eq!(status, 200, "{answer}");
        answer
    };
    let told = put(json!({ "content": "moving hose", "thread": id(&dm_admin) })).await;
    let corrected = put(json!({ "content": "moving house", "expectedVersion": 1 })).await;
    assert_eq!(corrected["content"], "moving house");
    assert_eq!(corrected["version"], 2);
    assert_eq!(corrected["origin"], told["origin"]);
    assert_eq!(corrected["origin"]["kind"], "dm");
    let here = format!("{path}?thread={}", id(&dm_member));
    assert_eq!(call(&gateway, "GET", &here, x, None).await.0, 404);

    // What a person wrote outside any chat is theirs still; and one of no more is not gone back to.
    let path_of = |key: &str| format!("{base}/{key}");
    let note = Some(json!({ "content": "open at nine" }));
    for _ in 0..2 {
        let written = call(&gateway, "PUT", &path_of("hours"), admin, note.clone()).await;
        assert_eq!(written.1["origin"]["kind"], "manual", "{}", written.1);
    }
    assert_eq!(call(&gateway, "DELETE", &path, admin, None).await.0, 204);
    let again = put(json!({ "content": "new" })).await;
    assert_eq!(again["origin"]["kind"], "manual");
    gateway.stop().await;
}
