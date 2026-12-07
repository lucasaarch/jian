//! The skill library through the gateway: that a workspace's skills are its own, that whoever is
//! signed in changes any of them, the built-in ones being read-only, the limit of the library, what
//! an agent uses, and importing from a git host on a local port.

use std::time::Duration;

use jian_protocol::client::{ClientRequest, ClientResponse, DeltaPayload, Topic};
use jian_server::Settings;
use serde_json::{Value, json};

use super::support::start;
use super::support::{Client, Gateway, http_request};

#[path = "../../../jian-skills/tests/support/git_host.rs"]
mod git_host;
use git_host::GitHost;

/// A request counts against the address's attempts, and the clock is the test's: let it earn
/// them back, so a long test is not limited.
fn earn(gateway: &Gateway) {
    gateway.clock.advance(Duration::from_secs(1));
}

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    earn(gateway);
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

fn markdown(name: &str, body: &str) -> Value {
    json!({ "markdown": format!("---\nname: {name}\ndescription: Use for {name}.\n---\n{body}\n") })
}

async fn write(gateway: &Gateway, token: &str, name: &str, body: &str) -> (u16, Value) {
    call(
        gateway,
        "POST",
        "/v1/skills",
        token,
        Some(markdown(name, body)),
    )
    .await
}

fn names(list: &Value) -> Vec<String> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap().to_owned())
        .collect()
}

/// A git host with the one repository the tests import from, and a gateway that reaches it.
async fn start_with_git() -> (Gateway, jian_testkit::TwoTenants, GitHost) {
    let host = GitHost::start().await;
    let long = format!(
        "---\ndescription: {}\n---\n{}",
        "When. ".repeat(500),
        "Step by step. ".repeat(20_000)
    );
    host.commit(
        "acme/skills",
        &[
            (
                "brief/SKILL.md",
                "---\ndescription: Use for briefs.\n---\nfirst\n",
            ),
            ("long/SKILL.md", &long),
            (
                "big/SKILL.md",
                &"x".repeat(jian_skills::MAX_SKILL_FILE_BYTES + 1),
            ),
            ("about-jian/SKILL.md", "---\ndescription: d\n---\nx\n"),
        ],
    );
    let access = host.access();
    let (gateway, tenants) = start(Settings {
        skills_allow_internal: true,
        skills_git_config: access.git_config,
        ..jian_server::Settings::default()
    })
    .await;
    (gateway, tenants, host)
}

/// The body of an import of `path` in the test repository.
fn from_repo(host: &GitHost, path: &str) -> Value {
    json!({ "source": { "kind": "git", "url": host.url("acme/skills"), "path": path } })
}

#[tokio::test]
async fn skills_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants, host) = start_with_git().await;
    for (actor, victim) in tenants.crossings() {
        let (status, _) = write(&gateway, &victim.session, "theirs", "secret").await;
        assert_eq!(status, 201);
        let agent = call(
            &gateway,
            "POST",
            "/v1/agents",
            &victim.session,
            Some(json!({ "name": "theirs" })),
        )
        .await
        .1;
        let agent = agent["id"].as_str().unwrap().to_owned();
        let on = call(
            &gateway,
            "PUT",
            &format!("/v1/agents/{agent}/skills/theirs"),
            &victim.session,
            Some(json!({ "enabled": true })),
        )
        .await;
        assert_eq!(on.0, 200, "{}", on.1);

        let admin = actor.session.as_str();
        // The library the actor reads has none of the victim's.
        let list = call(&gateway, "GET", "/v1/skills", admin, None).await.1;
        assert!(!names(&list).contains(&"theirs".to_owned()), "{list}");
        // Naming theirs is the same 404 as naming one that never existed.
        let put = markdown("theirs", "mine");
        let aimed = [
            ("GET", "/v1/skills/theirs".to_owned(), None),
            ("PUT", "/v1/skills/theirs".to_owned(), Some(put)),
            (
                "PATCH",
                "/v1/skills/theirs".to_owned(),
                Some(json!({ "available": false })),
            ),
            ("DELETE", "/v1/skills/theirs".to_owned(), None),
            ("GET", "/v1/skills/theirs/versions".to_owned(), None),
            ("GET", format!("/v1/agents/{agent}/skills"), None),
            (
                "PUT",
                format!("/v1/agents/{agent}/skills/theirs"),
                Some(json!({ "enabled": true })),
            ),
        ];
        for (method, path, body) in aimed {
            let never = path.replace("theirs", "never").replace(&agent, "agt_never");
            let got = call(&gateway, method, &path, admin, body.clone()).await;
            assert_eq!(got.0, 404, "{method} {path}: {}", got.1);
            let body = body.map(|b| {
                let mut b = b;
                if b["markdown"].is_string() {
                    b = markdown("never", "mine");
                }
                b
            });
            assert_eq!(got, call(&gateway, method, &never, admin, body).await);
        }
        // The name is free in the actor's own library, and the victim's skill is untouched.
        assert_eq!(write(&gateway, admin, "theirs", "mine").await.0, 201);
        let theirs = call(&gateway, "GET", "/v1/skills/theirs", &victim.session, None).await;
        assert_eq!(theirs.1["instructions"], "secret");
        assert_eq!(theirs.1["version"], 1);
        // Importing creates in the actor's library only.
        let imported = call(
            &gateway,
            "POST",
            "/v1/skills/import",
            admin,
            Some(from_repo(&host, "brief")),
        )
        .await;
        assert_eq!(imported.0, 201, "{}", imported.1);
        let theirs = call(&gateway, "GET", "/v1/skills", &victim.session, None)
            .await
            .1;
        assert!(!names(&theirs).contains(&"brief".to_owned()), "{theirs}");
        // Clean up for the second crossing.
        for name in ["theirs", "brief"] {
            let path = format!("/v1/skills/{name}");
            assert_eq!(call(&gateway, "DELETE", &path, admin, None).await.0, 204);
        }
        let path = "/v1/skills/theirs";
        assert_eq!(
            call(&gateway, "DELETE", path, &victim.session, None)
                .await
                .0,
            204
        );
    }
    gateway.stop().await;
}

#[tokio::test]
async fn the_library_has_builtins_versions_and_a_limit() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (admin, member) = (&tenants.a.session, &tenants.a.session);

    let list = call(&gateway, "GET", "/v1/skills", member, None).await.1;
    assert_eq!(names(&list), ["about-jian", "coding", "computer", "people"]);
    assert_eq!(list["limit"], 60);
    assert_eq!(list["items"][0]["origin"]["kind"], "builtin");

    // A built-in skill is read-only, and its name is not for the library.
    let builtin = call(&gateway, "GET", "/v1/skills/about-jian", member, None)
        .await
        .1;
    assert!(builtin["instructions"].as_str().unwrap().contains("Jian"));
    let put = markdown("about-jian", "mine");
    assert_eq!(
        call(&gateway, "PUT", "/v1/skills/about-jian", admin, Some(put))
            .await
            .0,
        409
    );
    assert_eq!(
        call(&gateway, "DELETE", "/v1/skills/about-jian", admin, None)
            .await
            .0,
        409
    );
    assert_eq!(write(&gateway, member, "about-jian", "mine").await.0, 409);

    // Bad text is a 400, and a name that is taken a 409.
    let bad = call(
        &gateway,
        "POST",
        "/v1/skills",
        member,
        Some(json!({ "markdown": "# no" })),
    )
    .await;
    assert_eq!(bad.0, 400, "{}", bad.1);
    assert_eq!(write(&gateway, member, "mine", "v1").await.0, 201);
    assert_eq!(write(&gateway, admin, "mine", "other").await.0, 409);

    // An edit is a new version; saying the same again is not; a stale one is a 409.
    let path = "/v1/skills/mine";
    let edit = |body: &str| Some(markdown("mine", body));
    let v2 = call(&gateway, "PUT", path, member, edit("v2")).await;
    assert_eq!((v2.0, v2.1["version"].clone()), (200, json!(2)), "{}", v2.1);
    let same = call(&gateway, "PUT", path, member, edit("v2")).await;
    assert_eq!(same.1["version"], 2);
    let mut stale = markdown("mine", "v3");
    stale["expectedVersion"] = json!(1);
    assert_eq!(
        call(&gateway, "PUT", path, member, Some(stale)).await.0,
        409
    );
    let renamed = call(&gateway, "PUT", path, member, Some(markdown("other", "v3"))).await;
    assert_eq!(renamed.0, 400);
    let versions = call(&gateway, "GET", "/v1/skills/mine/versions", member, None)
        .await
        .1;
    let texts: Vec<&str> = versions["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["instructions"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["v2", "v1"]);

    // Whoever is signed in changes or deletes any of them.
    assert_eq!(write(&gateway, admin, "admins", "a").await.0, 201);
    let theirs = Some(markdown("admins", "b"));
    assert_eq!(
        call(&gateway, "PUT", "/v1/skills/admins", member, theirs)
            .await
            .0,
        200
    );
    assert_eq!(
        call(&gateway, "PUT", path, admin, edit("by admin")).await.0,
        200
    );
    assert_eq!(
        call(&gateway, "DELETE", "/v1/skills/admins", admin, None)
            .await
            .0,
        204
    );
    assert_eq!(
        call(&gateway, "DELETE", "/v1/skills/admins", admin, None)
            .await
            .0,
        404
    );

    // The library holds 60: one more is a 409, and room comes back by deleting.
    for n in 0..59 {
        assert_eq!(
            write(&gateway, admin, &format!("filler-{n}"), "x").await.0,
            201,
            "{n}"
        );
    }
    let full = write(&gateway, admin, "one-too-many", "x").await;
    assert_eq!(full.0, 409, "{}", full.1);
    assert_eq!(
        call(&gateway, "DELETE", "/v1/skills/filler-0", admin, None)
            .await
            .0,
        204
    );
    assert_eq!(write(&gateway, admin, "one-too-many", "x").await.0, 201);
    gateway.stop().await;
}

#[tokio::test]
async fn an_agent_uses_the_skills_the_home_switches_on() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (admin, member) = (&tenants.a.session, &tenants.a.session);
    assert_eq!(write(&gateway, admin, "helper", "x").await.0, 201);
    let agent = call(
        &gateway,
        "POST",
        "/v1/agents",
        admin,
        Some(json!({ "name": "bot" })),
    )
    .await
    .1["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/v1/agents/{agent}/skills");
    let enabled = |list: &Value| -> Vec<(String, bool)> {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                (
                    s["name"].as_str().unwrap().to_owned(),
                    s["enabled"].as_bool().unwrap(),
                )
            })
            .collect()
    };

    // A built-in skill is always on; a library one is on once someone says so.
    let list = call(&gateway, "GET", &base, member, None).await.1;
    assert_eq!(
        enabled(&list),
        [
            ("about-jian".to_owned(), true),
            ("coding".to_owned(), true),
            ("computer".to_owned(), true),
            ("people".to_owned(), true),
            ("helper".to_owned(), false)
        ]
    );
    // Whoever is signed in chooses.
    let on = Some(json!({ "enabled": true }));
    let done = call(&gateway, "PUT", &format!("{base}/helper"), member, on).await;
    assert_eq!(
        (done.0, done.1["enabled"].clone()),
        (200, json!(true)),
        "{}",
        done.1
    );
    let off = Some(json!({ "enabled": false }));
    assert_eq!(
        call(&gateway, "PUT", &format!("{base}/about-jian"), admin, off)
            .await
            .0,
        409
    );
    let list = call(&gateway, "GET", &base, admin, None).await.1;
    assert_eq!(
        enabled(&list),
        [
            ("about-jian".to_owned(), true),
            ("coding".to_owned(), true),
            ("computer".to_owned(), true),
            ("people".to_owned(), true),
            ("helper".to_owned(), true)
        ]
    );
    let none = Some(json!({ "enabled": true }));
    assert_eq!(
        call(&gateway, "PUT", &format!("{base}/ghost"), admin, none)
            .await
            .0,
        404
    );
    // Deleting a skill takes it off every agent.
    assert_eq!(
        call(&gateway, "DELETE", "/v1/skills/helper", admin, None)
            .await
            .0,
        204
    );
    let list = call(&gateway, "GET", &base, admin, None).await.1;
    assert_eq!(
        enabled(&list),
        [
            ("about-jian".to_owned(), true),
            ("coding".to_owned(), true),
            ("computer".to_owned(), true),
            ("people".to_owned(), true)
        ]
    );
    gateway.stop().await;
}

#[tokio::test]
async fn a_skill_is_switched_off_for_the_whole_workspace() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (admin, member) = (&tenants.a.session, &tenants.a.session);
    assert_eq!(write(&gateway, admin, "helper", "x").await.0, 201);
    let body = json!({ "name": "bot" });
    let agent = call(&gateway, "POST", "/v1/agents", admin, Some(body))
        .await
        .1["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let of_agent = format!("/v1/agents/{agent}/skills");
    let on = Some(json!({ "enabled": true }));
    let path = format!("{of_agent}/helper");
    assert_eq!(call(&gateway, "PUT", &path, admin, on).await.0, 200);

    let off = || Some(json!({ "available": false }));
    let path = "/v1/skills/helper";
    let done = call(&gateway, "PATCH", path, member, off()).await;
    assert_eq!((done.0, &done.1["available"]), (200, &json!(false)));
    let read = call(&gateway, "GET", path, member, None).await.1;
    assert_eq!(read["available"], json!(false));

    let path = "/v1/skills/about-jian";
    let done = call(&gateway, "PATCH", path, member, off()).await;
    assert_eq!((done.0, &done.1["error"]), (409, &json!("builtin_skill")));
    let read = call(&gateway, "GET", path, member, None).await.1;
    assert_eq!(read["available"], json!(true));
    let ghost = call(&gateway, "PATCH", "/v1/skills/ghost", admin, off()).await;
    assert_eq!(ghost.0, 404);

    // What was chosen for the agent is as it was; that it is off is said beside it.
    let list = call(&gateway, "GET", &of_agent, admin, None).await.1;
    let items = list["items"].as_array().unwrap();
    for (name, available) in [("helper", false), ("about-jian", true)] {
        let one = items.iter().find(|s| s["name"] == name).unwrap();
        assert_eq!(
            (&one["enabled"], &one["available"]),
            (&json!(true), &json!(available))
        );
    }
    // Changing what it says does not switch it on.
    let changed = markdown("helper", "y");
    let put = call(&gateway, "PUT", "/v1/skills/helper", admin, Some(changed)).await;
    assert_eq!((put.0, &put.1["available"]), (200, &json!(false)));
    gateway.stop().await;
}

#[tokio::test]
async fn a_skill_imported_from_git_is_a_new_version_when_imported_again() {
    let (gateway, tenants, host) = start_with_git().await;
    let admin = &tenants.a.session;
    let import = |path: &str| Some(from_repo(&host, path));
    let url = "/v1/skills/import";

    let first = call(&gateway, "POST", url, admin, import("brief")).await;
    assert_eq!(first.0, 201, "{}", first.1);
    // No name in the file: the folder's.
    assert_eq!(first.1["name"], "brief");
    assert_eq!(first.1["origin"]["kind"], "git");
    assert_eq!(first.1["origin"]["url"], host.url("acme/skills"));
    assert_eq!(first.1["origin"]["reference"], "HEAD");
    assert_eq!(first.1["version"], 1);
    assert_eq!(first.1["instructions"], "first");
    // Importing what has not changed is no new version.
    let again = call(&gateway, "POST", url, admin, import("brief")).await;
    assert_eq!((again.0, again.1["version"].clone()), (200, json!(1)));
    // The source changes: importing again is version 2, and the first text is kept.
    host.commit(
        "acme/skills",
        &[(
            "brief/SKILL.md",
            "---\ndescription: Use for briefs.\n---\nsecond\n",
        )],
    );
    let newer = call(&gateway, "POST", url, admin, import("brief")).await;
    assert_eq!(
        (newer.0, newer.1["version"].clone()),
        (200, json!(2)),
        "{}",
        newer.1
    );
    assert_eq!(newer.1["instructions"], "second");
    let versions = call(&gateway, "GET", "/v1/skills/brief/versions", admin, None)
        .await
        .1;
    assert_eq!(versions["items"].as_array().unwrap().len(), 2);

    // What the host says is told as it is: nothing there, too big.
    assert_eq!(
        call(&gateway, "POST", url, admin, import("nothing"))
            .await
            .0,
        404
    );
    assert_eq!(
        call(&gateway, "POST", url, admin, import("big")).await.0,
        413
    );
    // A built-in name is refused, and so is a name another source holds.
    assert_eq!(
        call(&gateway, "POST", url, admin, import("about-jian"))
            .await
            .0,
        409
    );
    assert_eq!(write(&gateway, admin, "mine", "x").await.0, 201);
    assert_eq!(
        call(&gateway, "DELETE", "/v1/skills/brief", admin, None)
            .await
            .0,
        204
    );
    assert_eq!(write(&gateway, admin, "brief", "mine").await.0, 201);
    assert_eq!(
        call(&gateway, "POST", url, admin, import("brief")).await.0,
        409
    );
    // An address that is not an https repository is a 400.
    let bad = json!({ "source": { "kind": "git", "url": "git@git.example.test:a/b.git" } });
    assert_eq!(call(&gateway, "POST", url, admin, Some(bad)).await.0, 400);
    gateway.stop().await;
}

#[tokio::test]
async fn a_change_to_the_library_is_heard_by_the_homes_clients() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let mut client = Client::open(gateway.addr, &tenants.a.session).await;
    let subscribed = client
        .call(ClientRequest::Subscribe {
            topic: Topic::Skills,
            resume: None,
        })
        .await
        .unwrap();
    assert!(matches!(subscribed, ClientResponse::Subscribed(_)));
    assert_eq!(
        write(&gateway, &tenants.a.session, "heard", "x").await.0,
        201
    );
    let DeltaPayload::SkillUpdated(skill) = client.delta().await.payload else {
        panic!("expected skill.updated");
    };
    assert_eq!(skill.name, "heard");
    let path = "/v1/skills/heard";
    assert_eq!(
        call(&gateway, "DELETE", path, &tenants.a.session, None)
            .await
            .0,
        204
    );
    assert!(matches!(
        client.delta().await.payload,
        DeltaPayload::SkillDeleted(gone) if gone.name == "heard"
    ));
    // Another workspace's change is not heard here.
    assert_eq!(
        write(&gateway, &tenants.b.session, "theirs", "x").await.0,
        201
    );
    assert!(client.quiet(Duration::from_millis(300)).await);
    gateway.stop().await;
}

/// The largest value each route takes is accepted: a skill is brought in, written, changed and
/// kept whole, and what a memory and a schedule may hold, the request that brings it may hold too.
#[tokio::test]
async fn the_largest_values_each_route_takes_are_accepted() {
    let (gateway, tenants, host) = start_with_git().await;
    let admin = &tenants.a.session;
    let from = from_repo(&host, "long");
    let brought = call(&gateway, "POST", "/v1/skills/import", admin, Some(from)).await;
    assert_eq!(brought.0, 201, "{}", brought.1);
    let text = brought.1["instructions"].as_str().unwrap();
    assert_eq!(text.len(), "Step by step. ".repeat(20_000).trim().len());

    // Every character of it may take six in the request.
    let body = "\u{1}é".repeat(60_000);
    assert_eq!(write(&gateway, admin, "mine", &body).await.0, 201);
    let changed = format!("{body} and more");
    let put = Some(markdown("mine", &changed));
    let put = call(&gateway, "PUT", "/v1/skills/mine", admin, put).await;
    assert_eq!(put.0, 200, "{}", put.1);
    let (_, kept) = call(&gateway, "GET", "/v1/skills/mine", admin, None).await;
    assert_eq!(kept["instructions"], changed);
    let (_, versions) = call(&gateway, "GET", "/v1/skills/mine/versions", admin, None).await;
    assert_eq!(versions["items"][1]["instructions"], body);
    // A memory and a schedule at their longest.
    let agent = call(
        &gateway,
        "POST",
        "/v1/agents",
        admin,
        Some(json!({ "name": "a" })),
    )
    .await;
    let base = format!("/v1/agents/{}", agent.1["id"].as_str().unwrap());
    let long = "é".repeat(20_000);
    let memory = json!({ "content": long });
    let written = call(
        &gateway,
        "PUT",
        &format!("{base}/memories/long"),
        admin,
        Some(memory),
    )
    .await;
    assert_eq!(written.0, 200, "{}", written.1);
    let schedule = json!({ "name": "long", "instruction": long, "cron": "0 9 * * *" });
    let path = format!("{base}/schedules");
    let made = call(&gateway, "POST", &path, admin, Some(schedule)).await;
    assert_eq!(made.0, 201, "{}", made.1);
    gateway.stop().await;
}
