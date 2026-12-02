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
        provider: "acme".try_into().unwrap(),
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
            LinkKind::Close {
                reason: CloseReason::UnknownRoute,
            },
            json!({ "type": "close", "reason": "unknown_route" }),
        ),
        (
            LinkKind::Unbound {
                provider: "acme".try_into().unwrap(),
                tenant: "t1".into(),
                external_id: "ext_1".into(),
                reason: UnboundReason::Suspended,
            },
            json!({ "type": "unbound", "provider": "acme", "tenant": "t1",
                    "externalId": "ext_1", "reason": "suspended" }),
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
        &json!({ "tenant": "t1", "accountRef": "acc_1", "codeChallenge": "ch",
                 "returnTo": "https://panel.example/done", "params": { "scopes": ["a"] } }),
    );
    let without: ConnectStartBody = serde_json::from_value(json!({
        "tenant": "t1", "accountRef": "a", "codeChallenge": "c", "returnTo": "r" }))
    .unwrap();
    assert_eq!(without.params, None);
    round_trip(
        &ConnectStartAnswer {
            authorize_url: "https://p.example/auth".into(),
        },
        &json!({ "authorizeUrl": "https://p.example/auth" }),
    );
    round_trip(
        &ConnectExchangeBody {
            handle: "h".into(),
            code_verifier: "v".into(),
            params: Some(json!({ "k": 1 })),
        },
        &json!({ "handle": "h", "codeVerifier": "v", "params": { "k": 1 } }),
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
        &json!({ "tokens": { "accessToken": "a", "refreshToken": "r", "expiresAt": 1_800_000_000 },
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
        &json!({ "external": { "id": "9", "data": null } }),
    );
    round_trip(
        &UnbindBody {
            tenant: "t1".into(),
            external_id: "ext_1".into(),
        },
        &json!({ "tenant": "t1", "externalId": "ext_1" }),
    );
    round_trip(
        &RefreshBody {
            refresh_token: "r".into(),
        },
        &json!({ "refreshToken": "r" }),
    );
    round_trip(
        &TokenPair {
            access_token: "a".into(),
            refresh_token: None,
            expires_at: None,
        },
        &json!({ "accessToken": "a" }),
    );
    round_trip(
        &AccessTokenBody {
            tenant: "t1".into(),
            external_id: "ext_1".into(),
        },
        &json!({ "tenant": "t1", "externalId": "ext_1" }),
    );
    round_trip(
        &AccessToken {
            token: "tok".into(),
            expires_at: 1_800_000_000,
        },
        &json!({ "token": "tok", "expiresAt": 1_800_000_000 }),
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
    let p = ProviderId::try_from("p").unwrap();
    assert_eq!(connect_start_path(&p), "/v1/connect/p/start");
    assert_eq!(connect_exchange_path(&p), "/v1/connect/p/exchange");
    assert_eq!(connect_unbind_path(&p), "/v1/connect/p/unbind");
    assert_eq!(token_refresh_path(&p), "/v1/token/p/refresh");
    assert_eq!(access_token_path(&p), "/v1/token/p/access");
    assert_eq!(LINK_PATH, "/v1/link");
}

#[test]
fn optional_fields_are_left_out_not_null() {
    let start = ConnectStartBody {
        tenant: "t".into(),
        account_ref: "a".into(),
        code_challenge: "c".into(),
        return_to: "r".into(),
        params: None,
    };
    assert!(
        serde_json::to_value(&start)
            .unwrap()
            .get("params")
            .is_none()
    );
    let nulls: TokenPair =
        serde_json::from_value(json!({ "accessToken": "a", "refreshToken": null })).unwrap();
    assert_eq!(nulls.refresh_token, None);
}

#[test]
fn provider_ids_are_one_safe_path_segment() {
    for bad in [
        "",
        "../x",
        "a/b",
        "a?b",
        "A",
        "a b",
        "a.b",
        "é",
        &"a".repeat(33),
    ] {
        assert!(ProviderId::try_from(bad).is_err(), "{bad:?}");
        assert!(
            serde_json::from_value::<ProviderId>(json!(bad)).is_err(),
            "{bad:?}"
        );
    }
    let id = ProviderId::try_from("my-plugin_2").unwrap();
    assert_eq!(connect_start_path(&id), "/v1/connect/my-plugin_2/start");
    assert_eq!(serde_json::to_value(&id).unwrap(), json!("my-plugin_2"));
    let ok = ProviderId::try_from("a".repeat(32)).unwrap();
    assert_eq!(ok.as_str().len(), 32);
}

#[test]
fn decoded_limits_are_enforced_by_serde_itself() {
    use base64::Engine as _;
    let b64 = |n: usize| base64::engine::general_purpose::STANDARD.encode(vec![1u8; n]);
    let event = |body: String| {
        json!({ "stream": 0, "type": "event", "id": "e", "provider": "p", "tenant": "t",
                "headers": [], "body": body })
    };
    let chunk = |data: String| json!({ "stream": 1, "type": "data", "data": data });

    assert!(serde_json::from_value::<LinkFrame>(event(b64(MAX_EVENT_BODY_BYTES))).is_ok());
    assert!(serde_json::from_value::<LinkFrame>(event(b64(MAX_EVENT_BODY_BYTES + 1))).is_err());
    // Too long as text, refused before it is decoded.
    let huge = "A".repeat(MAX_EVENT_BODY_BYTES.div_ceil(3) * 4 + 4);
    assert!(serde_json::from_value::<LinkFrame>(event(huge)).is_err());

    assert!(serde_json::from_value::<LinkFrame>(chunk(b64(MAX_DATA_CHUNK_BYTES))).is_ok());
    assert!(serde_json::from_value::<LinkFrame>(chunk(b64(MAX_DATA_CHUNK_BYTES + 1))).is_err());
}

#[test]
fn debug_never_prints_a_secret() {
    const S: &str = "s3cr3t-value";
    let pair = TokenPair {
        access_token: S.into(),
        refresh_token: Some(S.into()),
        expires_at: Some(5),
    };
    let external = External {
        id: "ext_1".into(),
        label: None,
        data: json!({ "k": S }),
    };
    let rendered = [
        format!("{pair:?}"),
        format!(
            "{:?}",
            RefreshBody {
                refresh_token: S.into()
            }
        ),
        format!(
            "{:?}",
            AccessToken {
                token: S.into(),
                expires_at: 5
            }
        ),
        format!(
            "{:?}",
            ConnectExchangeBody {
                handle: S.into(),
                code_verifier: S.into(),
                params: Some(json!(S)),
            }
        ),
        format!(
            "{:?}",
            Exchanged {
                tokens: Some(pair),
                external: external.clone()
            }
        ),
        format!("{external:?}"),
        format!(
            "{:?}",
            LinkFrame {
                stream: 0,
                kind: LinkKind::Event(RelayEvent {
                    headers: vec![
                        ("X-Hub-Signature-256".into(), S.into()),
                        ("Authorization".into(), S.into()),
                        ("X-Api-Key".into(), S.into()),
                        ("X-Delivery".into(), "visible-1".into()),
                    ],
                    body: S.as_bytes().to_vec(),
                    ..event()
                }),
            }
        ),
    ];
    let tunnel = LinkKind::Data {
        data: S.as_bytes().to_vec(),
    };
    let wrapped = LinkFrame {
        stream: 3,
        kind: tunnel.clone(),
    };
    let tunnel_text = format!("{tunnel:?} {wrapped:?}");
    assert!(tunnel_text.contains("data_len"));
    assert!(
        !tunnel_text.contains(S) && !tunnel_text.contains("115"),
        "{tunnel_text}"
    );
    for text in &rendered {
        assert!(!text.contains(S), "{text}");
    }
    let last = rendered.last().unwrap();
    assert!(last.contains("visible-1") && last.contains("body_len"));
}
