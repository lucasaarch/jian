//! Retry before the first byte, how refusals are sorted, and cancelling by drop.

use std::time::Duration;

use jian_core::{AccountMode, ProviderKind};
use jian_llm::{Event, LimitsBoard, LlmError, Provider, StopReason, Usage};

use crate::support::{Fake, KEY, Reply, all_ok, ask, drain, http, provider};

const OK: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";

fn status(status: u16, headers: &[(&'static str, &'static str)], body: &str) -> Reply {
    Reply::Status {
        status,
        headers: headers.to_vec(),
        body: body.to_owned(),
    }
}

async fn open(fake: &Fake) -> Result<jian_llm::EventStream, LlmError> {
    provider(ProviderKind::OpenAiCompatible, &fake.url)
        .stream(&ask())
        .await
}

#[tokio::test]
async fn a_rate_limit_with_retry_after_is_waited_out_then_the_answer_comes() {
    let fake = Fake::start(vec![
        status(429, &[("retry-after", "0")], "{}"),
        Reply::sse(OK, 9),
    ])
    .await;
    let events = all_ok(drain(open(&fake).await.unwrap()).await);
    assert_eq!(events[0], Event::Text("ok".to_owned()));
    assert_eq!(
        events[1..],
        [
            Event::Usage(Usage::default()),
            Event::Done(StopReason::EndTurn)
        ]
    );
    assert_eq!(fake.requests(), 2);
}

/// The usual speed is there meanwhile: the caller asks for that, and does not wait for this.
#[tokio::test]
async fn a_fast_answer_that_is_refused_is_not_asked_for_again_here() {
    let body = r#"{"type":"error","error":{"type":"rate_limit_error","message":"no"}}"#;
    let fake = Fake::start((0..3).map(|_| status(429, &[], body)).collect()).await;
    let claude = provider(ProviderKind::Anthropic, &fake.url);
    let mut request = ask();
    request.params.fast = true;
    let limited = LlmError::RateLimited { retry_after: None };
    assert_eq!(claude.stream(&request).await.err(), Some(limited));
    assert_eq!(fake.requests(), 1);
}

#[tokio::test]
async fn retries_stop_after_the_configured_number() {
    // Overload and server errors before the first byte are retried until the answer comes.
    let fake = Fake::start(vec![
        status(
            529,
            &[],
            r#"{"type":"error","error":{"type":"overloaded_error"}}"#,
        ),
        status(503, &[], "busy"),
        Reply::sse(OK, 100),
    ])
    .await;
    assert!(open(&fake).await.is_ok());
    assert_eq!(fake.requests(), 3);

    let fake = Fake::start((0..5).map(|_| status(503, &[], "busy")).collect()).await;
    assert!(matches!(open(&fake).await, Err(LlmError::Overloaded)));
    // The first try and two retries.
    assert_eq!(fake.requests(), 3);
}

#[tokio::test]
async fn a_retry_after_longer_than_the_client_waits_goes_to_the_caller() {
    let fake = Fake::start(vec![status(429, &[("retry-after", "3600")], "{}")]).await;
    let error = open(&fake).await.err().unwrap();
    assert_eq!(
        error,
        LlmError::RateLimited {
            retry_after: Some(Duration::from_secs(3600))
        }
    );
    assert_eq!(fake.requests(), 1);
}

#[tokio::test]
async fn a_context_error_is_not_retried_and_says_so() {
    for body in [
        r#"{"error":{"message":"This model's maximum context length is 8192 tokens."}}"#,
        r#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 250000 tokens > 200000 maximum"}}"#,
    ] {
        let fake = Fake::start(vec![status(400, &[], body)]).await;
        assert!(matches!(open(&fake).await, Err(LlmError::ContextTooLong)));
        assert_eq!(fake.requests(), 1);
    }
}

type MakeProvider<'a> = Box<dyn Fn(&str) -> Box<dyn Provider> + 'a>;

#[tokio::test]
async fn no_error_shows_the_secret_even_when_the_provider_echoes_it() {
    const TOKEN: &str = "sk-ant-oat01-SECRET-subscription-token";
    let board = LimitsBoard::new();
    let sink = || Some(board.sink("acct"));
    let http = http();
    let cases: [(&str, MakeProvider<'_>); 2] = [
        (
            KEY,
            Box::new(|url| provider(ProviderKind::OpenAiCompatible, url)),
        ),
        (
            TOKEN,
            Box::new(|url| {
                jian_llm::connect_account(
                    ProviderKind::Anthropic,
                    AccountMode::Subscription,
                    TOKEN,
                    Some(url),
                    sink(),
                    &http,
                )
                .unwrap()
            }),
        ),
    ];
    for (secret, build) in &cases {
        for code in [401, 400] {
            let body =
                format!(r#"{{"error":{{"message":"bad value near {secret} in the request"}}}}"#);
            let fake = Fake::start(vec![status(code, &[], &body)]).await;
            let error = build(&fake.url).stream(&ask()).await.err().unwrap();
            assert!(!format!("{error} {error:?}").contains(secret), "{error:?}");
            // Bad credentials are Auth; a refusal that echoes the secret is cut before it is kept.
            match (&error, code) {
                (LlmError::Auth, 401) => {}
                (LlmError::InvalidRequest(reason), 400) => assert!(reason.contains("[redacted]")),
                _ => panic!("{error:?}"),
            }
            assert_eq!(fake.requests(), 1);
        }
    }
}

#[tokio::test]
async fn a_silent_stream_fails_with_a_network_error() {
    let fake = Fake::start(vec![Reply::sse_then_hang(
        "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n",
    )])
    .await;
    let events = drain(open(&fake).await.unwrap()).await;
    assert_eq!(events[0], Ok(Event::Text("Hel".to_owned())));
    assert!(matches!(events[1], Err(LlmError::Network(_))));
    assert_eq!(events.len(), 2);
    assert_eq!(fake.requests(), 1);
}

#[tokio::test]
async fn dropping_the_stream_closes_the_request() {
    use futures_util::StreamExt;

    let fake = Fake::start(vec![
        Reply::sse_then_hang("data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n"),
        Reply::sse(OK, 9),
    ])
    .await;
    let config = http();
    let account = || {
        jian_llm::connect(
            ProviderKind::OpenAiCompatible,
            KEY,
            Some(&fake.url),
            &config,
        )
        .unwrap()
    };
    let mut stream = account().stream(&ask()).await.unwrap();
    assert_eq!(stream.next().await, Some(Ok(Event::Text("Hel".to_owned()))));
    drop(stream);
    assert!(
        fake.closed().await,
        "the fake never saw the connection close"
    );
    // Giving one answer up leaves the client good for the next.
    let said = all_ok(drain(account().stream(&ask()).await.unwrap()).await);
    assert_eq!(said[0], Event::Text("ok".to_owned()));
}

#[tokio::test]
async fn providers_made_one_after_another_share_a_connection_and_each_sends_its_own_key() {
    let models = || status(200, &[], "{\"data\":[{\"id\":\"one\"}]}");
    let fake = Fake::start(vec![models(), models(), Reply::sse(OK, 9), models()]).await;
    // As a gateway does: a provider per run, with the run's account, from one config.
    let config = http();
    let account = |key: &str| {
        jian_llm::connect(
            ProviderKind::OpenAiCompatible,
            key,
            Some(&fake.url),
            &config.clone(),
        )
        .unwrap()
    };
    account("sk-test-first").list_models().await.unwrap();
    account("sk-test-second").list_models().await.unwrap();
    let said = drain(account("sk-test-third").stream(&ask()).await.unwrap()).await;
    assert_eq!(said[0], Ok(Event::Text("ok".to_owned())));
    assert_eq!(fake.connections(), 1);
    for (index, key) in ["first", "second", "third"].iter().enumerate() {
        fake.seen(index, |seen| {
            assert_eq!(
                seen.headers["authorization"],
                format!("Bearer sk-test-{key}")
            );
            assert!(!seen.headers.contains_key("cookie"));
        });
    }
    // Another config has connections of its own.
    let other = jian_llm::connect(
        ProviderKind::OpenAiCompatible,
        "sk-test-fourth",
        Some(&fake.url),
        &http(),
    );
    other.unwrap().list_models().await.unwrap();
    assert_eq!(fake.connections(), 2);
}

#[tokio::test]
async fn a_list_that_is_never_answered_stops_at_its_own_limit() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let http = jian_llm::HttpConfig {
        json_timeout: Duration::from_millis(50),
        max_retries: 0,
        ..jian_llm::HttpConfig::default()
    };
    let provider =
        jian_llm::connect(ProviderKind::OpenAiCompatible, KEY, Some(&url), &http).unwrap();
    let listed = tokio::time::timeout(Duration::from_secs(10), provider.list_models()).await;
    assert!(
        matches!(listed, Ok(Err(LlmError::Network(_)))),
        "{listed:?}"
    );
}
