//! How a home is opened now that the gateway knows no people: the owner token and a session the
//! control plane asked for both act as the owner, and nothing signs anyone in with a password,
//! an invitation, GitHub or an e-mailed link. Tenant against tenant is in `isolation.rs`.

use jian_protocol::auth::Me;
use serde_json::json;

use super::support::{http_get, http_post, start};

#[tokio::test]
async fn there_is_no_password_sign_in() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let body = json!({ "email": "owner@example.test", "password": "correct horse battery" });
    for path in [
        "/v1/auth/login",
        "/v1/auth/password",
        "/v1/auth/invite/accept",
        "/v1/auth/magic-link",
        "/v1/auth/magic-link/redeem",
        "/v1/auth/github/start",
        "/v1/auth/github/callback",
    ] {
        let (status, answer) = http_post(gateway.addr, path, None, &body).await;
        assert_eq!(status, 404, "{path}: {answer}");
        let (status, answer) = http_post(gateway.addr, path, Some(&tenants.a.session), &body).await;
        assert_eq!(status, 404, "{path} with a session: {answer}");
    }
    for path in [
        "/v1/members",
        "/v1/invites",
        "/v1/settings/mail",
        "/v1/auth/github",
    ] {
        let (status, answer) = http_get(gateway.addr, path, Some(&tenants.a.owner_token)).await;
        assert_eq!(status, 404, "{path}: {answer}");
    }
    gateway.stop().await;
}

#[tokio::test]
async fn the_owner_token_and_a_session_both_open_the_home_and_only_a_session_signs_out() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    for (token, kind) in [(&side.owner_token, "owner"), (&side.session, "session")] {
        let (status, body) = http_get(gateway.addr, "/v1/me", Some(token)).await;
        assert_eq!(status, 200, "{body}");
        let me: Me = serde_json::from_str(&body).unwrap();
        assert_eq!(
            me,
            Me {
                tenant: side.id.to_string(),
                kind: kind.to_owned(),
                subject: None,
            }
        );
        // Both may do what the owner does, such as reading the providers.
        let (status, body) = http_get(gateway.addr, "/v1/providers", Some(token)).await;
        assert_eq!(status, 200, "{kind}: {body}");
    }
    // A phone's token is not the owner.
    let (status, _) = http_get(gateway.addr, "/v1/providers", Some(&side.device_token)).await;
    assert_eq!(status, 403);

    // The owner token is changed where it is configured, not signed out.
    let (status, _) = http_post(
        gateway.addr,
        "/v1/auth/logout",
        Some(&side.owner_token),
        &json!({}),
    )
    .await;
    assert_eq!(status, 403);
    assert_eq!(
        http_get(gateway.addr, "/v1/me", Some(&side.owner_token))
            .await
            .0,
        200
    );

    let (status, _) = http_post(
        gateway.addr,
        "/v1/auth/logout",
        Some(&side.session),
        &json!({}),
    )
    .await;
    assert_eq!(status, 204);
    assert_eq!(
        http_get(gateway.addr, "/v1/me", Some(&side.session))
            .await
            .0,
        401
    );

    // The control plane cuts every session of the home at once.
    let ttl = std::time::Duration::from_secs(60);
    let fresh = gateway.db.start_session(&side.ctx, ttl).await.unwrap();
    let token = fresh.token.expose();
    assert_eq!(http_get(gateway.addr, "/v1/me", Some(token)).await.0, 200);
    assert_eq!(gateway.db.revoke_sessions(&side.id).await.unwrap(), 1);
    assert_eq!(http_get(gateway.addr, "/v1/me", Some(token)).await.0, 401);
    gateway.stop().await;
}

/// What a restart with another `JIAN_API_TOKEN` does: the binary sets the new value as the home's
/// one owner token, and the old one stops opening anything at once.
#[tokio::test]
async fn changing_jian_api_token_cuts_the_old_owner_token() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let old = side.owner_token.as_str();
    assert_eq!(http_get(gateway.addr, "/v1/me", Some(old)).await.0, 200);
    let new = format!("a-new-owner-token-{}", "y".repeat(32));
    gateway.db.set_owner_token(&side.ctx, &new).await.unwrap();
    assert_eq!(http_get(gateway.addr, "/v1/me", Some(old)).await.0, 401);
    let (status, body) = http_get(gateway.addr, "/v1/me", Some(&new)).await;
    assert_eq!(status, 200, "{body}");
    assert!(body.contains(r#""kind":"owner""#), "{body}");
    // The other home's owner token is untouched.
    let theirs = tenants.b.owner_token.as_str();
    assert_eq!(http_get(gateway.addr, "/v1/me", Some(theirs)).await.0, 200);
    gateway.stop().await;
}
