//! Agents, threads and messages: between tenants, A's agents, threads and messages are "no such
//! thing" to B; inside one home, whoever is signed in sees, changes and hears all of it. No test
//! calls a model.

use jian_protocol::client::{ClientRequest, ClientResponse, DeltaPayload, Topic};
use serde_json::{Value, json};

use super::support::start;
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
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let admin = tenants.a.session.as_str();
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
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let admin = tenants.a.session.as_str();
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
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    for (actor, victim) in tenants.crossings() {
        let agent = made(
            &gateway,
            &victim.session,
            "/v1/agents",
            json!({ "name": "theirs" }),
        )
        .await;
        let thread = made(
            &gateway,
            &victim.session,
            "/v1/threads",
            json!({ "kind": "dm", "agents": [id(&agent)] }),
        )
        .await;
        let posted = made(
            &gateway,
            &victim.session,
            &format!("/v1/threads/{}/messages", id(&thread)),
            text("secret"),
        )
        .await;

        let files = format!("/v1/threads/{}/attachments", id(&thread));
        let (status, _, sent) = http_bytes(
            gateway.addr,
            "POST",
            &format!("{files}?name=a.txt"),
            &victim.session,
            Some(b"secret"),
        )
        .await;
        assert_eq!(status, 201);
        let sent: Value = serde_json::from_slice(&sent).unwrap();
        let file = format!("{files}/{}", id(&sent));

        let admin = actor.session.as_str();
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
            &victim.session,
            None,
        )
        .await;
        assert_eq!(kept["items"].as_array().unwrap().len(), 1);
    }
    gateway.stop().await;
}

#[tokio::test]
async fn everything_in_a_home_is_visible_to_its_owner_session_and_owner_token() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let a = &tenants.a;
    let (session, token) = (a.session.as_str(), a.owner_token.as_str());
    for (maker, reader) in [(session, token), (token, session)] {
        let agent = made(&gateway, maker, "/v1/agents", json!({ "name": "Kept" })).await;
        let project = made(&gateway, maker, "/v1/projects", json!({ "name": "Home" })).await;
        let thread = made(
            &gateway,
            maker,
            "/v1/threads",
            json!({ "kind": "dm", "agents": [id(&agent)] }),
        )
        .await;
        for (path, made) in [
            ("/v1/agents", &agent),
            ("/v1/projects", &project),
            ("/v1/threads", &thread),
        ] {
            let (status, list) = call(&gateway, "GET", path, reader, None).await;
            assert_eq!(status, 200, "{path}: {list}");
            let ids: Vec<&str> = list["items"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|item| item["id"].as_str())
                .collect();
            assert!(ids.contains(&id(made).as_str()), "{path}: {list}");
        }
    }
    gateway.stop().await;
}

#[tokio::test]
async fn messages_read_back_by_cursor_and_a_person_edits_or_deletes_their_own() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let a = &tenants.a;
    let x = a.session.as_str();
    let agent = made(&gateway, x, "/v1/agents", json!({ "name": "Pal" })).await;
    let thread = made(
        &gateway,
        x,
        "/v1/threads",
        json!({ "kind": "group", "agents": [id(&agent)] }),
    )
    .await;
    let messages = format!("/v1/threads/{}/messages", id(&thread));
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

    let one = format!("{messages}/{}", id(&first));
    assert_eq!(
        call(&gateway, "PATCH", &one, x, Some(text("x edited")))
            .await
            .0,
        200
    );
    let (status, deleted) = call(&gateway, "DELETE", &one, x, None).await;
    assert!(status == 200 && deleted["deleted"] == true);
    // Clients cannot send what only the import writes.
    let legacy = json!({ "parts": [{ "type": "legacy", "kind": "k", "json": "{}" }] });
    assert_eq!(
        call(&gateway, "POST", &messages, x, Some(legacy)).await.0,
        400
    );
    gateway.stop().await;
}

#[tokio::test]
async fn the_owners_session_and_token_hear_every_thread_on_one_feed() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let a = &tenants.a;
    let agent = made(
        &gateway,
        &a.session,
        "/v1/agents",
        json!({ "name": "shared" }),
    )
    .await;
    let mut session = Client::open(gateway.addr, &a.session).await;
    let mut token = Client::open(gateway.addr, &a.owner_token).await;
    let mut other = Client::open(gateway.addr, &tenants.b.owner_token).await;
    for client in [&mut session, &mut token, &mut other] {
        follow(client).await;
    }

    let dm = made(
        &gateway,
        &a.owner_token,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [id(&agent)] }),
    )
    .await;
    let posted = made(
        &gateway,
        &a.session,
        &format!("/v1/threads/{}/messages", id(&dm)),
        text("hello"),
    )
    .await;
    for client in [&mut session, &mut token] {
        let made = client.delta().await;
        assert_eq!(made.seq, 1);
        assert!(matches!(made.payload, DeltaPayload::ThreadUpdated(t) if t.id == id(&dm)));
        let DeltaPayload::MessageCreated(seen) = client.delta().await.payload else {
            panic!("expected the message");
        };
        assert_eq!(seen.id, id(&posted));
        assert!(matches!(
            client.delta().await.payload,
            DeltaPayload::ThreadUpdated(_)
        ));
        assert!(client.quiet(QUIET).await);
    }
    assert!(other.quiet(QUIET).await, "another tenant heard it");
    gateway.stop().await;
}

#[tokio::test]
async fn a_body_over_a_routes_ceiling_is_refused_with_413_before_it_is_read() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let admin = &tenants.a.session;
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
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let x = tenants.a.session.as_str();
    let agent = made(&gateway, x, "/v1/agents", json!({ "name": "Reader" })).await;
    let thread = json!({ "kind": "group", "agents": [id(&agent)] });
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
    let with = json!({ "parts": [], "attachments": [id(&sent)] });

    let posted = made(&gateway, x, &messages, with.clone()).await;
    let part = &posted["parts"][0];
    assert_eq!((&part["type"], &part["id"]), (&json!("file"), &sent["id"]));
    assert_eq!(part["name"], "a.html");
    let (status, head, body) = raw("GET", &one, x, None).await;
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
