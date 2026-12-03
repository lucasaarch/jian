//! The real `jian-relay` binary on a test Postgres: it boots, migrates as a role of its own,
//! answers `/health`, serves only the providers it has an app for, and stops on SIGTERM.

#![cfg(unix)]
// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::Read as _;
use std::net::TcpListener;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use jian_relay::RelayStore;
use jian_store::DatabaseUrl;
use jian_testkit::{TestDb, unique};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, Connection as _, PgConnection};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const STATE_SECRET: &str = "synthetic-state-secret-for-boot-tests-0123456789";
const ROLE_PASSWORD: &str = "synthetic-relay-password";
/// A connect and a migration; generous for a busy test machine.
const BOOT_DEADLINE: Duration = Duration::from_secs(60);
/// The binary drains for 8 s at most.
const STOP_DEADLINE: Duration = Duration::from_secs(15);
/// The PKCE example of RFC 7636: any 43 base64url characters will do.
const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// The running binary. Dropped before a clean stop (a failing test), it is killed, so no relay is
/// left behind.
struct Relay {
    child: Child,
    port: u16,
}

impl Relay {
    /// Starts the binary with `env` and nothing else from the test's environment, so a stray
    /// `JIAN_RELAY_*` cannot change what is under test.
    fn spawn(database: &DatabaseUrl, env: &[(&str, &str)]) -> Self {
        let port = free_port();
        let child = Command::new(env!("CARGO_BIN_EXE_jian-relay"))
            .env_clear()
            .env("JIAN_RELAY_DATABASE_URL", database.expose())
            .env("JIAN_RELAY_PUBLIC_ORIGIN", "https://relay.example")
            .env("JIAN_RELAY_STATE_SECRET", STATE_SECRET)
            .env("JIAN_RELAY_LISTEN", format!("127.0.0.1:{port}"))
            .envs(env.iter().copied())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        Self { child, port }
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    /// Waits for `/health` to answer 200, and answers its body.
    async fn healthy(&mut self, http: &reqwest::Client) -> Value {
        let started = Instant::now();
        loop {
            if let Ok(answer) = http.get(self.url("/health")).send().await
                && answer.status() == reqwest::StatusCode::OK
            {
                return answer.json().await.unwrap();
            }
            assert!(
                self.child.try_wait().unwrap().is_none(),
                "the relay exited while booting"
            );
            assert!(
                started.elapsed() < BOOT_DEADLINE,
                "the relay never became healthy"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    /// Sends SIGTERM, as `docker stop` does, and answers how it exited and what it logged.
    fn stop(mut self) -> (ExitStatus, String) {
        let sent = Command::new("kill")
            .args(["-TERM", &self.child.id().to_string()])
            .status()
            .unwrap();
        assert!(sent.success());
        let started = Instant::now();
        let status = loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                break status;
            }
            assert!(
                started.elapsed() < STOP_DEADLINE,
                "the relay did not stop after SIGTERM"
            );
            std::thread::sleep(Duration::from_millis(100));
        };
        let mut log = String::new();
        self.child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut log)
            .unwrap();
        (status, log)
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn http() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::new()
}

async fn run(url: &DatabaseUrl, sql: &str) {
    let mut conn = PgConnection::connect(url.expose()).await.unwrap();
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
}

async fn scalar<T>(url: &DatabaseUrl, sql: &str) -> T
where
    T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
{
    let mut conn = PgConnection::connect(url.expose()).await.unwrap();
    let value = sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    value
}

/// A login role on the test server, as the README has the operator create the relay's own. Roles
/// belong to the whole server, which tests share, so the name is unique and the role is dropped
/// once the test's database is gone.
struct Role {
    name: String,
    /// The test database, as this role.
    url: DatabaseUrl,
}

impl Role {
    /// A role that may log in to `db` and nothing more; `create` also lets it create schemas in
    /// it, as the relay's own role does in its database.
    async fn create(db: &TestDb, prefix: &str, create: bool) -> Self {
        let name = format!("{prefix}_{}", unique());
        run(
            &db.url,
            &format!("CREATE ROLE {name} LOGIN PASSWORD '{ROLE_PASSWORD}'"),
        )
        .await;
        if create {
            let database: String = scalar(&db.url, "SELECT current_database()").await;
            run(
                &db.url,
                &format!("GRANT CREATE ON DATABASE \"{database}\" TO {name}"),
            )
            .await;
        }
        let mut url = reqwest::Url::parse(db.url.expose()).unwrap();
        url.set_username(&name).unwrap();
        url.set_password(Some(ROLE_PASSWORD)).unwrap();
        Self {
            name,
            url: DatabaseUrl::new(url.to_string()),
        }
    }

    /// Drops the roles once `db` is gone, with what they owned in it.
    async fn drop_after(db: TestDb, roles: &[Self]) {
        let admin = jian_testkit::cluster::with_database(&db.url, "postgres");
        db.stop().await;
        for role in roles {
            run(&admin, &format!("DROP ROLE {}", role.name)).await;
        }
    }
}

#[tokio::test]
async fn the_binary_boots_migrates_and_answers_health() {
    let db = TestDb::start(SCRATCH).await;
    let own = Role::create(&db, "relay", true).await;
    let mut relay = Relay::spawn(&own.url, &[]);
    let http = http();

    let health = relay.healthy(&http).await;
    assert_eq!(health, json!({ "status": "ok", "database": "up" }));

    // The relay's own role owns the schema and every table in it, and every migration ran once.
    let owner: String = scalar(
        &db.url,
        "SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'relay'",
    )
    .await;
    assert_eq!(owner, own.name);
    let foreign: i64 = scalar(
        &db.url,
        &format!(
            "SELECT count(*) FROM pg_tables WHERE schemaname = 'relay' AND tableowner <> '{}'",
            own.name
        ),
    )
    .await;
    assert_eq!(foreign, 0);
    let applied: i64 = scalar(
        &db.url,
        "SELECT count(*) FROM relay._sqlx_migrations WHERE success",
    )
    .await;
    let files = std::fs::read_dir(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../crates/jian-relay/migrations"
    ))
    .unwrap()
    .count();
    assert_eq!(applied, i64::try_from(files).unwrap());

    let (status, log) = relay.stop();
    assert!(status.success(), "the relay exited with {status}: {log}");
    assert!(log.contains("draining"), "{log}");
    assert!(!log.contains(STATE_SECRET) && !log.contains(ROLE_PASSWORD));
    Role::drop_after(db, &[own]).await;
}

#[tokio::test]
async fn a_missing_provider_app_makes_only_that_provider_answer_not_configured() {
    let db = TestDb::start(SCRATCH).await;
    // Linear whole; Slack with one variable of four; GitHub with none.
    let mut relay = Relay::spawn(
        &db.url,
        &[
            ("JIAN_RELAY_LINEAR_CLIENT_ID", "synthetic-linear-client"),
            ("JIAN_RELAY_LINEAR_CLIENT_SECRET", "synthetic-linear-secret"),
            ("JIAN_RELAY_LINEAR_WEBHOOK_SECRET", "synthetic-linear-hook"),
            ("JIAN_RELAY_SLACK_CLIENT_SECRET", "synthetic-slack-secret"),
        ],
    );
    let http = http();
    relay.healthy(&http).await;
    let store = RelayStore::connect(&db.url, 1).await.unwrap();
    let (_, key) = store
        .issue_key("home", "https://home.example")
        .await
        .unwrap();
    store.close().await;
    let start = |provider: &str| {
        http.post(relay.url(&format!("/v1/connect/{provider}/start")))
            .bearer_auth(key.expose())
            .json(&json!({
                "tenant": "tenant-a",
                "accountRef": "account-1",
                "codeChallenge": CHALLENGE,
                "returnTo": "https://home.example/connected",
            }))
            .send()
    };

    // The configured provider works.
    let answer = start("linear").await.unwrap();
    assert_eq!(answer.status(), reqwest::StatusCode::OK);
    let body: Value = answer.json().await.unwrap();
    let authorize = body["authorizeUrl"].as_str().unwrap();
    assert!(
        authorize.starts_with("https://linear.app/")
            && authorize.contains("client_id=synthetic-linear-client"),
        "{authorize}"
    );

    // The ones without a whole app say so, on every route, without a key too.
    for answer in [
        start("github").await.unwrap(),
        start("slack").await.unwrap(),
        http.post(relay.url("/v1/webhook/slack"))
            .body("{}")
            .send()
            .await
            .unwrap(),
    ] {
        assert_eq!(answer.status(), reqwest::StatusCode::NOT_FOUND);
        let body: Value = answer.json().await.unwrap();
        assert_eq!(body["code"], "unknown_provider");
        assert!(
            body["message"].as_str().unwrap().contains("not configured"),
            "{body}"
        );
    }
    // A provider the relay does not know at all is told apart.
    let answer = start("nowhere").await.unwrap();
    assert_eq!(answer.status(), reqwest::StatusCode::NOT_FOUND);
    let body: Value = answer.json().await.unwrap();
    assert_eq!(body["message"], "no such provider here");

    let (status, log) = relay.stop();
    assert!(status.success(), "the relay exited with {status}: {log}");
    // The half-configured provider is named with what it lacks, and no value is logged.
    assert!(log.contains("JIAN_RELAY_SLACK_CLIENT_ID"), "{log}");
    assert!(!log.contains("JIAN_RELAY_SLACK_CLIENT_SECRET"), "{log}");
    assert!(!log.contains("synthetic-slack-secret"), "{log}");
    assert!(!log.contains("synthetic-linear-secret"), "{log}");
    db.stop().await;
}

#[tokio::test]
async fn a_role_without_a_grant_cannot_read_the_relay_schema() {
    let db = TestDb::start(SCRATCH).await;
    let own = Role::create(&db, "relay", true).await;
    let store = RelayStore::connect(&own.url, 1).await.unwrap();
    store.migrate().await.unwrap();
    store
        .issue_key("home", "https://home.example")
        .await
        .unwrap();
    store.close().await;
    let outsider = Role::create(&db, "outsider", false).await;

    let mut conn = PgConnection::connect(outsider.url.expose()).await.unwrap();
    for sql in [
        "SELECT * FROM relay.keys",
        "SELECT * FROM relay.outbox",
        "CREATE TABLE relay.mine (id int)",
    ] {
        let error = sqlx::query(sql).execute(&mut conn).await.unwrap_err();
        let code = error
            .as_database_error()
            .and_then(sqlx::error::DatabaseError::code)
            .map(std::borrow::Cow::into_owned);
        // 42501: insufficient privilege.
        assert_eq!(code.as_deref(), Some("42501"), "{sql}");
    }
    conn.close().await.unwrap();
    Role::drop_after(db, &[own, outsider]).await;
}

#[test]
fn without_its_settings_the_binary_exits_naming_what_is_missing() {
    let output = Command::new(env!("CARGO_BIN_EXE_jian-relay"))
        .env_clear()
        .output()
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("JIAN_RELAY_DATABASE_URL"), "{stderr}");
}
