//! The relay contract as it is written on the wire.

// clippy.toml excuses `#[test]` bodies, not the helpers they call.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_protocol::relay::connect::*;
use jian_protocol::relay::link::*;
use jian_protocol::relay::token::*;
use jian_protocol::relay::*;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

fn round_trip<T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug>(
    value: &T,
    wire: &Value,
) {
    assert_eq!(&serde_json::to_value(value).unwrap(), wire);
    assert_eq!(&serde_json::from_value::<T>(wire.clone()).unwrap(), value);
}

fn event() -> RelayEvent {
    RelayEvent {
        id: "evt_1".into(),
        provider: "acme".into(),
        tenant: "t1".into(),
        headers: vec![
            ("x-delivery".into(), "d1".into()),
            ("x-delivery".into(), "d2".into()),
        ],
        body: vec![0, 159, 255, 10],
    }
}

#[test]
fn a_relay_event_round_trips_with_a_binary_body() {
    let frame = LinkFrame {
        stream: CONTROL_STREAM,
        kind: LinkKind::Event(event()),
    };
    round_trip(
        &frame,
        &json!({ "stream": 0, "type": "event", "id": "evt_1", "provider": "acme",
                 "tenant": "t1",
                 "headers": [["x-delivery", "d1"], ["x-delivery", "d2"]],
                 "body": "AJ//Cg==" }),
    );
    let text = encode_frame(&frame).unwrap();
    assert_eq!(decode_frame(&text).unwrap(), frame);
}

#[test]
fn an_invalid_body_or_unknown_code_is_rejected() {
    let bad = json!({ "stream": 0, "type": "event", "id": "e", "provider": "p", "tenant": "t",
                      "headers": [], "body": "not base64!" });
    assert!(serde_json::from_value::<LinkFrame>(bad).is_err());
    assert!(serde_json::from_value::<RefusalCode>(json!("teapot")).is_err());
    assert!(serde_json::from_value::<LinkFrame>(json!({ "stream": 0, "type": "nope" })).is_err());
}

#[test]
fn link_messages_are_exhaustive_in_serde_tags() {
    let cases = [
        (
            LinkKind::Hello {
                version: LINK_PROTOCOL_VERSION,
            },
            json!({ "type": "hello", "version": 1 }),
        ),
        (
            LinkKind::Ping { nonce: 9 },
            json!({ "type": "ping", "nonce": 9 }),
        ),
        (
            LinkKind::Pong { nonce: 9 },
            json!({ "type": "pong", "nonce": 9 }),
        ),
        (
            LinkKind::Ack { id: "evt_1".into() },
            json!({ "type": "ack", "id": "evt_1" }),
        ),
        (
            LinkKind::Open {
                route: "phone".into(),
            },
            json!({ "type": "open", "route": "phone" }),
        ),
        (
            LinkKind::Data {
                data: vec![1, 2, 3],
            },
            json!({ "type": "data", "data": "AQID" }),
        ),
        (
            LinkKind::Close { reason: None },
            json!({ "type": "close", "reason": null }),
        ),
        (
            LinkKind::Close {
                reason: Some(RelayRefusal {
                    code: RefusalCode::NotBound,
                    message: "no".into(),
                }),
            },
            json!({ "type": "close", "reason": { "code": "not_bound", "message": "no" } }),
        ),
    ];
    for (kind, mut wire) in cases {
        wire["stream"] = json!(7);
        round_trip(&LinkFrame { stream: 7, kind }, &wire);
    }
}

#[test]
fn a_frame_past_the_limit_is_refused_both_ways() {
    let big = LinkFrame {
        stream: 1,
        kind: LinkKind::Data {
            data: vec![0; MAX_LINK_FRAME_BYTES],
        },
    };
    assert!(matches!(encode_frame(&big), Err(FrameError::TooLarge(_))));
    assert!(matches!(
        decode_frame(&"x".repeat(MAX_LINK_FRAME_BYTES + 1)),
        Err(FrameError::TooLarge(_))
    ));
    let max_event = RelayEvent {
        body: vec![255; MAX_EVENT_BODY_BYTES],
        ..event()
    };
    assert!(
        encode_frame(&LinkFrame {
            stream: 0,
            kind: LinkKind::Event(max_event)
        })
        .is_ok()
    );
    let max_chunk = LinkKind::Data {
        data: vec![255; MAX_DATA_CHUNK_BYTES],
    };
    assert!(
        encode_frame(&LinkFrame {
            stream: 1,
            kind: max_chunk
        })
        .is_ok()
    );
}

#[test]
fn the_https_calls_round_trip() {
    round_trip(
        &ConnectStartBody {
            tenant: "t1".into(),
            account_ref: "acc_1".into(),
            code_challenge: "ch".into(),
            return_to: "https://panel.example/done".into(),
            params: Some(json!({ "scopes": ["a"] })),
        },
        &json!({ "tenant": "t1", "account_ref": "acc_1", "code_challenge": "ch",
                 "return_to": "https://panel.example/done", "params": { "scopes": ["a"] } }),
    );
    let without: ConnectStartBody = serde_json::from_value(json!({
        "tenant": "t1", "account_ref": "a", "code_challenge": "c", "return_to": "r" }))
    .unwrap();
    assert_eq!(without.params, None);
    round_trip(
        &ConnectStartAnswer {
            authorize_url: "https://p.example/auth".into(),
        },
        &json!({ "authorize_url": "https://p.example/auth" }),
    );
    round_trip(
        &ConnectExchangeBody {
            handle: "h".into(),
            code_verifier: "v".into(),
        },
        &json!({ "handle": "h", "code_verifier": "v" }),
    );
    round_trip(
        &Exchanged {
            tokens: Some(TokenPair {
                access_token: "a".into(),
                refresh_token: Some("r".into()),
                expires_at: Some(1_800_000_000),
            }),
            external: External {
                id: "ext_1".into(),
                label: Some("Acme".into()),
                data: json!({ "bot": "b1" }),
            },
        },
        &json!({ "tokens": { "access_token": "a", "refresh_token": "r", "expires_at": 1_800_000_000 },
                 "external": { "id": "ext_1", "label": "Acme", "data": { "bot": "b1" } } }),
    );
    round_trip(
        &Exchanged {
            tokens: None,
            external: External {
                id: "9".into(),
                label: None,
                data: Value::Null,
            },
        },
        &json!({ "tokens": null, "external": { "id": "9", "label": null, "data": null } }),
    );
    round_trip(
        &UnbindBody {
            tenant: "t1".into(),
            external_id: "ext_1".into(),
        },
        &json!({ "tenant": "t1", "external_id": "ext_1" }),
    );
    round_trip(
        &RefreshBody {
            refresh_token: "r".into(),
        },
        &json!({ "refresh_token": "r" }),
    );
    round_trip(
        &TokenPair {
            access_token: "a".into(),
            refresh_token: None,
            expires_at: None,
        },
        &json!({ "access_token": "a", "refresh_token": null, "expires_at": null }),
    );
    round_trip(
        &BoundTokenBody {
            tenant: "t1".into(),
            external_id: "ext_1".into(),
        },
        &json!({ "tenant": "t1", "external_id": "ext_1" }),
    );
    round_trip(
        &BoundToken {
            token: "tok".into(),
            expires_at: 1_800_000_000,
        },
        &json!({ "token": "tok", "expires_at": 1_800_000_000 }),
    );
}

#[test]
fn refusals_carry_every_code_in_snake_case() {
    let codes = [
        (RefusalCode::InvalidReturnTo, "invalid_return_to"),
        (RefusalCode::HandleExpired, "handle_expired"),
        (RefusalCode::NotBound, "not_bound"),
        (RefusalCode::RefreshInvalid, "refresh_invalid"),
        (RefusalCode::AccessNotProven, "access_not_proven"),
        (RefusalCode::UnknownProvider, "unknown_provider"),
    ];
    for (code, name) in codes {
        round_trip(
            &RelayRefusal {
                code,
                message: "m".into(),
            },
            &json!({ "code": name, "message": "m" }),
        );
    }
}

#[test]
fn the_paths_are_the_ones_the_relay_serves() {
    assert_eq!(connect_start_path("p"), "/v1/connect/p/start");
    assert_eq!(connect_exchange_path("p"), "/v1/connect/p/exchange");
    assert_eq!(connect_unbind_path("p"), "/v1/connect/p/unbind");
    assert_eq!(token_refresh_path("p"), "/v1/token/p/refresh");
    assert_eq!(bound_token_path("p"), "/v1/token/p/installation");
    assert_eq!(LINK_PATH, "/v1/link");
}
