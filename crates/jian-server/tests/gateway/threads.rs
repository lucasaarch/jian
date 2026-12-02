//! Agents, threads and messages: what a workspace keeps apart. Between tenants (A's agents,
//! threads and messages are "no such thing" to B), and inside one tenant, between two members
//! (X is `member`, Y is `peer`): a private agent, a thread X shares with nobody, who may change
//! an agent, and who hears what happens in a thread. No test calls a model.

#[cfg(not(feature = "local"))]
use jian_protocol::client::ErrorCode;
use jian_protocol::client::{ClientRequest, ClientResponse, DeltaPayload, Topic};
use jian_protocol::threads::MessageView;
use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::support::{Client, Gateway, http_bytes, http_request};

const QUIET: std::time::Duration = std::time::Duration::from_millis(300);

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

fn text(words: &str) -> Value {
    json!({ "parts": [{ "type": "text", "text": words }] })
}

#[tokio::test]
async fn agent_fields_are_validated_on_create_and_patch() {
    let (gateway, tenants) = start(open_settings()).await;
    let admin = tenants.a.admin_session.as_str();
    // A role is set when the agent is made and never after.
    {
        let new = json!({ "name": "Pear", "role": "developer", "instructions": "Be brief." });
        let agent = made(&gateway, admin, "/v1/agents", new).await;
        // The role's own text is the gateway's: what is asked over it is all that is shown.
        assert_eq!(agent["role"], "developer");
        assert_eq!(agent["instructions"], "Be brief.");

        let path = format!("/v1/agents/{}", id(&agent));
        let other = json!({ "role": "writing-partner", "instructions": "Be thorough." });
        let (status, changed) = call(&gateway, "PATCH", &path, admin, Some(other)).await;
        assert_eq!(status, 200, "{changed}");
        assert_eq!(changed["role"], "developer");
        assert_eq!(changed["instructions"], "Be thorough.");

        for bad in ["pirate", "", "Developer"] {
            let new = json!({ "name": "Pear", "role": bad });
            let (status, answer) = call(&gateway, "POST", "/v1/agents", admin, Some(new)).await;
            assert_eq!(status, 400, "{bad}: {answer}");
        }
    }
    // At most one space in a name.
    {
        let valid = made(
            &gateway,
            admin,
            "/v1/agents",
            json!({ "name": "Jian Lucas" }),
        )
        .await;
        let path = format!("/v1/agents/{}", id(&valid));

        let (status, rejected) = call(
            &gateway,
            "PATCH",
            &path,
            admin,
            Some(json!({ "name": "Jian  Lucas" })),
        )
        .await;
        assert_eq!(status, 400, "{rejected}");

        let (status, unchanged) = call(&gateway, "GET", &path, admin, None).await;
        assert_eq!(status, 200);
        assert_eq!(unchanged["name"], "Jian Lucas");

        let (status, rejected) = call(
            &gateway,
            "POST",
            "/v1/agents",
            admin,
            Some(json!({ "name": "Jian Lucas Agent" })),
        )
        .await;
        assert_eq!(status, 400, "{rejected}");
    }
    // Every limit is accepted and a larger avatar is refused.
    {
        const PREFIX: &str = "bot:shape=";
        let avatar = format!("{PREFIX}{}", "A".repeat(100_000 - PREFIX.len()));
        let largest = json!({
            "name": "Mira",
            "description": "🦀".repeat(500),
            "instructions": "🦀".repeat(20_000),
            "avatar": avatar,
            "visibility": "private",
            "viewers": [],
        });
        let agent = made(&gateway, admin, "/v1/agents", largest.clone()).await;
        assert_eq!(agent["avatar"], avatar);

        let path = format!("/v1/agents/{}", id(&agent));
        let (status, answer) = call(&gateway, "PATCH", &path, admin, Some(largest)).await;
        assert_eq!(status, 200, "{answer}");

        let larger = json!({ "name": "Mira", "avatar": format!("{avatar}A") });
        let (status, answer) = call(&gateway, "POST", "/v1/agents", admin, Some(larger)).await;
        assert_eq!(status, 400, "{answer}");
        assert_eq!(answer["message"], "the avatar is too large");

        // A bot is the only face an agent has.
        for picture in ["data:image/png;base64,AAAA", "https://example.com/face.png"] {
            let body = json!({ "name": "Mira", "avatar": picture });
            let (status, answer) =
                call(&gateway, "POST", "/v1/agents", admin, Some(body.clone())).await;
            assert_eq!(status, 400, "{answer}");
            assert_eq!(
                call(&gateway, "PATCH", &path, admin, Some(body)).await.0,
                400
            );
        }
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_page_of_heavy_agents_is_cut_short_and_the_cursor_reaches_them_all() {
    let (gateway, tenants) = start(open_settings()).await;
    let admin = tenants.a.admin_session.as_str();
    let (_, seeded) = call(&gateway, "GET", "/v1/agents?limit=100", admin, None).await;
    let mut expected: Vec<String> = seeded["items"].as_array().unwrap().iter().map(id).collect();
    let avatar = format!("bot:shape={}", "A".repeat(99_000));
    for n in 0..15 {
        let body = json!({ "name": format!("Heavy{n}"), "avatar": avatar });
        expected.push(id(&made(&gateway, admin, "/v1/agents", body).await));
    }

    let mut seen = Vec::new();
    let mut path = "/v1/agents?limit=100".to_owned();
    loop {
        let (status, page) = call(&gateway, "GET", &path, admin, None).await;
        assert_eq!(status, 200, "{page}");
        let bytes = page.to_string().len();
        assert!(bytes < 1_200_000, "a page of {bytes} bytes");
        seen.extend(page["items"].as_array().unwrap().iter().map(id));
        let Some(cursor) = page["nextCursor"].as_str() else {
            break;
        };
        path = format!("/v1/agents?limit=100&cursor={cursor}");
    }
    assert_eq!(seen, expected);
    gateway.stop().await;
}

async fn follow(client: &mut Client) {
    let subscribed = client
        .call(ClientRequest::Subscribe {
            topic: Topic::Threads,
            resume: None,
        })
        .await
        .unwrap();
    assert!(matches!(subscribed, ClientResponse::Subscribed(_)));
}

#[tokio::test]
async fn agents_threads_and_messages_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants) = start(open_settings()).await;
    for (actor, victim) in tenants.crossings() {
        let agent = made(
            &gateway,
            &victim.admin_session,
            "/v1/agents",
            json!({ "name": "theirs", "visibility": "workspace" }),
        )
        .await;
        let thread = made(
            &gateway,
            &victim.admin_session,
            "/v1/threads",
            json!({ "kind": "dm", "agents": [id(&agent)] }),
        )
        .await;
        let posted = made(
            &gateway,
            &victim.admin_session,
            &format!("/v1/threads/{}/messages", id(&thread)),
            text("secret"),
        )
        .await;

        let files = format!("/v1/threads/{}/attachments", id(&thread));
        let (status, _, sent) = http_bytes(
            gateway.addr,
            "POST",
            &format!("{files}?name=a.txt"),
            &victim.admin_session,
            Some(b"secret"),
        )
        .await;
        assert_eq!(status, 201);
        let sent: Value = serde_json::from_slice(&sent).unwrap();
        let file = format!("{files}/{}", id(&sent));

        let admin = actor.admin_session.as_str();
        // Every way in is a 404, word for word what an id that never existed gets.
        let message = format!("/v1/threads/{}/messages/{}", id(&thread), id(&posted));
        let aimed = [
            ("GET", format!("/v1/agents/{}", id(&agent)), None),
            (
                "PATCH",
                format!("/v1/agents/{}", id(&agent)),
                Some(json!({ "name": "x" })),
            ),
            ("POST", format!("/v1/agents/{}/archive", id(&agent)), None),
            ("GET", format!("/v1/agents/{}/threads", id(&agent)), None),
            ("GET", format!("/v1/threads/{}", id(&thread)), None),
            (
                "PATCH",
                format!("/v1/threads/{}", id(&thread)),
                Some(json!({ "title": "x" })),
            ),
            ("DELETE", format!("/v1/threads/{}", id(&thread)), None),
            (
                "GET",
                format!("/v1/threads/{}/participants", id(&thread)),
                None,
            ),
            ("GET", format!("/v1/threads/{}/messages", id(&thread)), None),
            (
                "POST",
                format!("/v1/threads/{}/messages", id(&thread)),
                Some(text("hi")),
            ),
            ("PATCH", message.clone(), Some(text("hi"))),
            ("DELETE", message, None),
            (
                "POST",
                format!("/v1/threads/{}/attachments?name=x", id(&thread)),
                Some(text("hi")),
            ),
            ("GET", file.clone(), None),
            ("DELETE", file, None),
        ];
        for (method, path, body) in aimed {
            // Each is one more of the address's attempts: let it earn them back.
            gateway.clock.advance(std::time::Duration::from_secs(2));
            let never = path
                .replace(&id(&agent), "agt_never")
                .replace(&id(&thread), "thr_never")
                .replace(&id(&posted), "msg_never")
                .replace(&id(&sent), "att_never");
            let got = call(&gateway, method, &path, admin, body.clone()).await;
            assert_eq!(got.0, 404, "{method} {path}: {}", got.1);
            assert_eq!(got, call(&gateway, method, &never, admin, body).await);
        }
        // Their agent cannot be put in a thread of ours.
        let (status, _) = call(
            &gateway,
            "POST",
            "/v1/threads",
            admin,
            Some(json!({ "kind": "dm", "agents": [id(&agent)] })),
        )
        .await;
        assert_eq!(status, 404);

        // The lists hold only our own, and the thread is as it was.
        for (path, theirs) in [("/v1/agents", id(&agent)), ("/v1/threads", id(&thread))] {
            let (_, list) = call(&gateway, "GET", path, admin, None).await;
            assert!(!list.to_string().contains(&theirs), "{path}");
        }
        let (_, kept) = call(
            &gateway,
            "GET",
            &format!("/v1/threads/{}/messages", id(&thread)),
            &victim.admin_session,
            None,
        )
        .await;
        assert_eq!(kept["items"].as_array().unwrap().len(), 1);
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_member_sees_only_the_agents_and_threads_they_may() {
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let (admin, x, y) = (&a.admin_session, &a.member_session, &a.peer_session);
    let x_id = a.member.account_id.to_string();
    let y_id = a.peer.account_id.to_string();

    // Making an agent takes the admin, or a member the admin gave the grant.
    let new = json!({ "name": "mine", "instructions": "be brief" });
    assert_eq!(
        call(&gateway, "POST", "/v1/agents", x, Some(new.clone()))
            .await
            .0,
        403
    );
    let grant = json!({ "accountId": x_id, "grant": "agents.create" });
    assert_eq!(
        call(&gateway, "POST", "/v1/grants", x, Some(grant.clone()))
            .await
            .0,
        403
    );
    assert_eq!(call(&gateway, "GET", "/v1/grants", x, None).await.0, 403);
    assert_eq!(
        call(&gateway, "POST", "/v1/grants", admin, Some(grant.clone()))
            .await
            .0,
        204
    );
    let secret = made(&gateway, x, "/v1/agents", new).await;
    let agent = id(&secret);
    assert_eq!(secret["visibility"], "private");
    assert_eq!(secret["instructions"], "be brief");

    // Private: Y does not see it, and everything aimed at it is a 404.
    assert_eq!(
        call(&gateway, "GET", &format!("/v1/agents/{agent}"), y, None)
            .await
            .0,
        404
    );
    assert_eq!(
        call(
            &gateway,
            "GET",
            &format!("/v1/agents/{agent}/threads"),
            y,
            None
        )
        .await
        .0,
        404
    );
    let (_, list) = call(&gateway, "GET", "/v1/agents", y, None).await;
    assert!(list["items"].as_array().unwrap().is_empty());
    let dm = json!({ "kind": "dm", "agents": [agent] });
    assert_eq!(
        call(&gateway, "POST", "/v1/threads", y, Some(dm.clone()))
            .await
            .0,
        404
    );

    // Taking the grant back stops the next agent, not the one made.
    let revoked = call(&gateway, "POST", "/v1/grants/revoke", admin, Some(grant)).await;
    assert_eq!(revoked.0, 204);
    let again = json!({ "name": "again" });
    assert_eq!(
        call(&gateway, "POST", "/v1/agents", x, Some(again)).await.0,
        403
    );

    // X's direct chat with it: nobody else sees the thread or reads it, not even by id.
    let thread = made(&gateway, x, "/v1/threads", dm).await;
    let tid = id(&thread);
    let messages = format!("/v1/threads/{tid}/messages");
    let first = made(
        &gateway,
        x,
        &messages,
        json!({ "parts": [{ "type": "text", "text": "one" }], "clientKey": "k" }),
    )
    .await;
    let again = call(
        &gateway,
        "POST",
        &messages,
        x,
        Some(json!({ "parts": [{ "type": "text", "text": "one" }], "clientKey": "k" })),
    )
    .await;
    assert_eq!(
        (again.0, again.1["id"].as_str()),
        (200, Some(first["id"].as_str().unwrap()))
    );
    made(&gateway, x, &messages, text("two")).await;
    for token in [y, admin] {
        assert_eq!(
            call(&gateway, "GET", &format!("/v1/threads/{tid}"), token, None)
                .await
                .0,
            404
        );
        assert_eq!(call(&gateway, "GET", &messages, token, None).await.0, 404);
        assert_eq!(
            call(&gateway, "POST", &messages, token, Some(text("hi")))
                .await
                .0,
            404
        );
        let (_, list) = call(&gateway, "GET", "/v1/threads", token, None).await;
        assert!(list["items"].as_array().unwrap().is_empty());
    }

    // The two messages read back by cursor, both ways, with no gap.
    let (_, newest) = call(&gateway, "GET", &format!("{messages}?limit=1"), x, None).await;
    assert_eq!(newest["items"][0]["seq"], 2);
    let (_, older) = call(
        &gateway,
        "GET",
        &format!("{messages}?before=2&limit=1"),
        x,
        None,
    )
    .await;
    assert_eq!(older["items"][0]["seq"], 1);
    assert!(older["nextCursor"].is_null());
    let (_, newer) = call(&gateway, "GET", &format!("{messages}?after=1"), x, None).await;
    assert_eq!(newer["items"][0]["seq"], 2);
    assert_eq!(
        call(
            &gateway,
            "GET",
            &format!("{messages}?before=1&after=1"),
            x,
            None
        )
        .await
        .0,
        400
    );

    // Members visibility: Y sees it once listed, without its instructions, and may not change it.
    let listing = json!({ "visibility": "members", "viewers": [y_id] });
    let path = format!("/v1/agents/{agent}");
    assert_eq!(
        call(&gateway, "PATCH", &path, y, Some(listing.clone()))
            .await
            .0,
        404
    );
    assert_eq!(
        call(&gateway, "PATCH", &path, x, Some(listing)).await.0,
        200
    );
    let (status, seen) = call(&gateway, "GET", &path, y, None).await;
    assert_eq!(status, 200);
    assert!(seen["instructions"].is_null() && seen["canManage"] == false);
    assert_eq!(
        call(&gateway, "PATCH", &path, y, Some(json!({ "name": "y" })))
            .await
            .0,
        403
    );
    assert_eq!(
        call(&gateway, "POST", &format!("{path}/archive"), y, None)
            .await
            .0,
        403
    );
    // Y sees the agent, and still not X's thread with it.
    let (_, entered) = call(&gateway, "GET", &format!("{path}/threads"), y, None).await;
    assert!(entered["items"].as_array().unwrap().is_empty());
    let (_, entered) = call(&gateway, "GET", &format!("{path}/threads"), x, None).await;
    assert_eq!(entered["items"].as_array().unwrap().len(), 1);
    // An admin changes an agent they see, not one kept from them: X opens it to the workspace.
    let rename = json!({ "name": "renamed" });
    assert_eq!(
        call(&gateway, "PATCH", &path, admin, Some(rename.clone()))
            .await
            .0,
        404
    );
    let open = json!({ "visibility": "workspace" });
    assert_eq!(call(&gateway, "PATCH", &path, x, Some(open)).await.0, 200);
    assert_eq!(
        call(&gateway, "PATCH", &path, admin, Some(rename)).await.0,
        200
    );

    // A group of X and Y: only an author edits or deletes, and Y writes in it.
    let group = made(
        &gateway,
        x,
        "/v1/threads",
        json!({ "kind": "group", "members": [y_id], "agents": [agent] }),
    )
    .await;
    let gm = format!("/v1/threads/{}/messages", id(&group));
    let mine = made(&gateway, x, &gm, text("x says")).await;
    let one = format!("{gm}/{}", id(&mine));
    assert_eq!(
        call(&gateway, "PATCH", &one, y, Some(text("forged")))
            .await
            .0,
        403
    );
    assert_eq!(call(&gateway, "DELETE", &one, y, None).await.0, 403);
    assert_eq!(
        call(&gateway, "PATCH", &one, x, Some(text("x edited")))
            .await
            .0,
        200
    );
    let (status, deleted) = call(&gateway, "DELETE", &one, x, None).await;
    assert!(status == 200 && deleted["deleted"] == true);
    let theirs = made(&gateway, y, &gm, text("y says")).await;
    assert_eq!(theirs["seq"], 2);
    // Clients cannot send what only the import writes.
    let legacy = json!({ "parts": [{ "type": "legacy", "kind": "k", "json": "{}" }] });
    assert_eq!(call(&gateway, "POST", &gm, y, Some(legacy)).await.0, 400);
    gateway.stop().await;
}

#[tokio::test]
async fn a_member_hears_only_the_threads_they_are_in() {
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let y_id = a.peer.account_id.to_string();
    let agent = made(
        &gateway,
        &a.admin_session,
        "/v1/agents",
        json!({ "name": "shared", "visibility": "workspace" }),
    )
    .await;
    let agent = id(&agent);
    let mut x = Client::open(gateway.addr, &a.member_session).await;
    let mut y = Client::open(gateway.addr, &a.peer_session).await;
    follow(&mut x).await;
    follow(&mut y).await;

    // X's direct chat: X hears the thread and the message, Y hears nothing.
    let dm = made(
        &gateway,
        &a.member_session,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [agent] }),
    )
    .await;
    let posted = made(
        &gateway,
        &a.member_session,
        &format!("/v1/threads/{}/messages", id(&dm)),
        text("hello"),
    )
    .await;
    assert!(matches!(x.delta().await.payload, DeltaPayload::ThreadUpdated(t) if t.id == id(&dm)));
    let DeltaPayload::MessageCreated(seen) = x.delta().await.payload else {
        panic!("expected the message");
    };
    assert_eq!(seen.id, id(&posted));
    assert!(matches!(
        x.delta().await.payload,
        DeltaPayload::ThreadUpdated(_)
    ));
    assert!(y.quiet(QUIET).await, "Y heard of X's direct chat");

    // A group with Y: Y hears it, and a message, then leaves and hears the leaving and no more.
    let group = made(
        &gateway,
        &a.member_session,
        "/v1/threads",
        json!({ "kind": "group", "members": [y_id.clone()], "agents": [agent] }),
    )
    .await;
    let gid = id(&group);
    assert!(matches!(y.delta().await.payload, DeltaPayload::ThreadUpdated(t) if t.id == gid));
    made(
        &gateway,
        &a.member_session,
        &format!("/v1/threads/{gid}/messages"),
        text("hi Y"),
    )
    .await;
    let DeltaPayload::MessageCreated(MessageView { thread_id, .. }) = y.delta().await.payload
    else {
        panic!("expected the message");
    };
    assert_eq!(thread_id, gid);
    assert!(matches!(
        y.delta().await.payload,
        DeltaPayload::ThreadUpdated(_)
    ));

    let path = format!("/v1/threads/{gid}/participants/member/{y_id}");
    assert_eq!(
        call(&gateway, "DELETE", &path, &a.member_session, None)
            .await
            .0,
        204
    );
    assert!(
        matches!(y.delta().await.payload, DeltaPayload::ParticipantLeft(c) if c.participant.id == y_id)
    );
    made(
        &gateway,
        &a.member_session,
        &format!("/v1/threads/{gid}/messages"),
        text("Y is gone"),
    )
    .await;
    assert!(y.quiet(QUIET).await, "Y heard a thread they left");
    // X heard everything above, numbered with no gap: the chat (3), the group (3) and the leaving
    // and the last message (3).
    for seq in 4..=9 {
        assert_eq!(x.delta().await.seq, seq);
    }
    assert!(x.quiet(QUIET).await);

    // The local owner is the one local actor; other owner tokens have no member feed.
    let mut owner = Client::open(gateway.addr, &a.owner_token).await;
    #[cfg(feature = "local")]
    follow(&mut owner).await;
    #[cfg(not(feature = "local"))]
    {
        let refused = owner
            .call(ClientRequest::Subscribe {
                topic: Topic::Threads,
                resume: None,
            })
            .await
            .unwrap_err();
        assert_eq!(refused.code, ErrorCode::Forbidden);
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_body_over_a_routes_ceiling_is_refused_with_413_before_it_is_read() {
    let (gateway, tenants) = start(open_settings()).await;
    let admin = &tenants.a.admin_session;
    // A message may be long (160 KiB of JSON), but not this long.
    let long = text(&"x".repeat(170_000));
    let (status, _) = call(
        &gateway,
        "POST",
        "/v1/threads/anything/messages",
        admin,
        Some(long),
    )
    .await;
    assert_eq!(status, 413);
    // An account-sized route has a much smaller ceiling.
    let (status, _) = call(
        &gateway,
        "POST",
        "/v1/projects",
        admin,
        Some(json!({ "name": "x".repeat(20_000) })),
    )
    .await;
    assert_eq!(status, 413);
    gateway.stop().await;
}

#[tokio::test]
async fn a_file_is_sent_then_attached_and_read_as_a_download() {
    let (gateway, tenants) = start(open_settings()).await;
    let (x, y) = (
        tenants.a.member_session.as_str(),
        tenants.a.peer_session.as_str(),
    );
    let thread = json!({ "kind": "group", "members": [tenants.a.peer.account_id.to_string()] });
    let thread = made(&gateway, x, "/v1/threads", thread).await;
    let files = format!("/v1/threads/{}/attachments", id(&thread));
    let messages = format!("/v1/threads/{}/messages", id(&thread));
    let raw = async |method: &str, path: &str, token: &str, body: Option<&[u8]>| {
        gateway.clock.advance(std::time::Duration::from_secs(1));
        http_bytes(gateway.addr, method, path, token, body).await
    };
    let page = b"<script>alert(1)</script>";
    let (status, _, sent) = raw("POST", &format!("{files}?name=a.html"), x, Some(page)).await;
    assert_eq!(status, 201);
    let sent: Value = serde_json::from_slice(&sent).unwrap();
    assert_eq!((&sent["kind"], &sent["size"]), (&json!("text"), &json!(25)));
    let one = format!("{files}/{}", id(&sent));
    // Not sent, it is whoever sent it who has it.
    assert_eq!(raw("GET", &one, y, None).await.0, 404);
    assert_eq!(raw("DELETE", &one, y, None).await.0, 404);
    let with = json!({ "parts": [], "attachments": [id(&sent)] });
    let (status, _) = call(&gateway, "POST", &messages, y, Some(with.clone())).await;
    assert_eq!(status, 400);

    let posted = made(&gateway, x, &messages, with.clone()).await;
    let part = &posted["parts"][0];
    assert_eq!((&part["type"], &part["id"]), (&json!("file"), &sent["id"]));
    assert_eq!(part["name"], "a.html");
    let (status, head, body) = raw("GET", &one, y, None).await;
    let head = head.to_lowercase();
    assert_eq!((status, body.as_slice()), (200, page.as_slice()));
    assert!(head.contains("content-disposition: attachment"), "{head}");
    assert!(head.contains("nosniff") && head.contains("content-security-policy: sandbox"));
    // In one message only, and gone with it.
    let (status, _) = call(&gateway, "POST", &messages, x, Some(with)).await;
    assert_eq!(status, 400);
    assert_eq!(raw("DELETE", &one, x, None).await.0, 404);
    let own = format!("{messages}/{}", id(&posted));
    assert_eq!(call(&gateway, "DELETE", &own, x, None).await.0, 200);
    assert_eq!(raw("GET", &one, x, None).await.0, 404);

    // A part that says it is a file is not one, and a message of nothing is not one either.
    for body in [json!({ "parts": [part] }), json!({ "parts": [] })] {
        let (status, answer) = call(&gateway, "POST", &messages, x, Some(body)).await;
        assert_eq!(status, 400, "{answer}");
    }
    let over = vec![0_u8; 25 * 1024 * 1024 + 1];
    let (status, _, answer) = raw("POST", &format!("{files}?name=b"), x, Some(&over)).await;
    assert_eq!(status, 413, "{}", String::from_utf8_lossy(&answer));
    gateway.stop().await;
}

#[tokio::test]
async fn a_group_is_renamed_and_put_away_by_its_members_and_only_a_group_is() {
    let (gateway, tenants) = start(open_settings()).await;
    let admin = tenants.a.admin_session.as_str();
    let agent = made(&gateway, admin, "/v1/agents", json!({ "name": "Pear" })).await;
    let dm = made(
        &gateway,
        admin,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [id(&agent)] }),
    )
    .await;
    let group = made(
        &gateway,
        admin,
        "/v1/threads",
        json!({ "kind": "group", "title": "Plans", "agents": [id(&agent)] }),
    )
    .await;
    let path = format!("/v1/threads/{}", id(&group));

    let (status, renamed) = call(
        &gateway,
        "PATCH",
        &path,
        admin,
        Some(json!({ "title": " Trip " })),
    )
    .await;
    assert_eq!(
        (status, renamed["title"].as_str()),
        (200, Some("Trip")),
        "{renamed}"
    );
    let (status, _) = call(
        &gateway,
        "PATCH",
        &path,
        admin,
        Some(json!({ "title": " " })),
    )
    .await;
    assert_eq!(status, 400, "a group is never nameless");
    // An agent's home is not a group's to rename or put away.
    let home = format!("/v1/threads/{}", id(&dm));
    let (status, _) = call(
        &gateway,
        "PATCH",
        &home,
        admin,
        Some(json!({ "title": "x" })),
    )
    .await;
    assert_eq!(status, 400);
    let (status, _) = call(&gateway, "DELETE", &home, admin, None).await;
    assert_eq!(status, 400);

    let (status, _) = call(&gateway, "DELETE", &path, admin, None).await;
    assert_eq!(status, 204);
    let (_, page) = call(&gateway, "GET", "/v1/threads", admin, None).await;
    let ids: Vec<&str> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["id"].as_str())
        .collect();
    assert!(
        !ids.contains(&id(&group).as_str()) && ids.contains(&id(&dm).as_str()),
        "{page}"
    );
}

#[tokio::test]
async fn a_group_put_away_is_gone_stops_its_runs_and_tells_the_windows() {
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let admin = a.admin_session.as_str();
    let agent = id(&made(&gateway, admin, "/v1/agents", json!({ "name": "Pear" })).await);
    let group = made(
        &gateway,
        admin,
        "/v1/threads",
        json!({ "kind": "group", "title": "Plans", "agents": [agent] }),
    )
    .await;
    let gid = id(&group);
    let path = format!("/v1/threads/{gid}");
    made(&gateway, admin, &format!("{path}/messages"), text("one")).await;

    // A message that is not there cannot be the one to answer.
    let runs = format!("{path}/runs");
    let (status, _) = call(
        &gateway,
        "POST",
        &runs,
        admin,
        Some(json!({ "agentId": agent, "answersSeq": 9 })),
    )
    .await;
    assert_eq!(status, 400);
    let (status, run) = call(
        &gateway,
        "POST",
        &runs,
        admin,
        Some(json!({ "agentId": agent, "answersSeq": 1 })),
    )
    .await;
    assert_eq!(status, 202, "{run}");

    let mut window = Client::open(gateway.addr, admin).await;
    follow(&mut window).await;
    assert_eq!(call(&gateway, "DELETE", &path, admin, None).await.0, 204);
    let DeltaPayload::ThreadUpdated(told) = window.delta().await.payload else {
        panic!("expected the news of the group");
    };
    assert_eq!((told.id, told.archived), (gid.clone(), Some(true)));

    // Nothing reads it, writes in it, renames it or starts a run in it.
    for (method, url, body) in [
        ("GET", path.clone(), None),
        ("PATCH", path.clone(), Some(json!({ "title": "x" }))),
        ("GET", format!("{path}/messages"), None),
        ("POST", format!("{path}/messages"), Some(text("late"))),
        ("POST", runs.clone(), Some(json!({ "agentId": agent }))),
        ("DELETE", path.clone(), None),
    ] {
        assert_eq!(
            call(&gateway, method, &url, admin, body).await.0,
            404,
            "{method} {url}"
        );
    }
    let held = gateway
        .db
        .list_runs(&a.ctx, &jian_store::ThreadId::new(gid), 10)
        .await
        .unwrap();
    assert!(
        held.iter()
            .all(|r| r.state.is_terminal() || r.stop_requested),
        "a run of {} was left going",
        run["id"]
    );
    gateway.stop().await;
}
