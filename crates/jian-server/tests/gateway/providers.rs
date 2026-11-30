//! `/v1/providers`: an admin's alone, and one workspace's accounts and keys are out of reach of
//! another's. No test calls a model.

use jian_protocol::providers::{
    ModelCatalog, ProviderAccountSummary, ProvidersPage, SubscriptionUsage,
};
use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::support::{Gateway, http_get, http_post, http_request};

const KEY_A: &str = "sk-workspace-a-PLAINTEXT-0001";

async fn create(gateway: &Gateway, token: &str, body: &Value) -> (u16, String) {
    http_post(gateway.addr, "/v1/providers", Some(token), body).await
}

async fn listed(gateway: &Gateway, token: &str) -> Vec<ProviderAccountSummary> {
    let (status, body) = http_get(gateway.addr, "/v1/providers", Some(token)).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str::<ProvidersPage>(&body).unwrap().items
}

#[tokio::test]
async fn provider_accounts_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants) = start(open_settings()).await;
    let (a, b) = (&tenants.a, &tenants.b);

    // Admin only: a member and a caller with no token get nothing, not even the list.
    for token in [Some(a.member_session.as_str()), None] {
        let (status, _) = http_get(gateway.addr, "/v1/providers", token).await;
        assert!(matches!(status, 401 | 403), "{status}");
        let body = json!({ "provider": "openai", "apiKey": KEY_A });
        let (status, _) = http_post(gateway.addr, "/v1/providers", token, &body).await;
        assert!(matches!(status, 401 | 403), "{status}");
    }
    assert!(listed(&gateway, &a.admin_session).await.is_empty());

    // A makes an account: inactive, with a key the answer never shows.
    let body = json!({
        "provider": "openai-compatible",
        "label": "fake",
        "baseUrl": "http://127.0.0.1:9/v1",
        "apiKey": KEY_A,
    });
    let (status, text) = create(&gateway, &a.admin_session, &body).await;
    assert_eq!(status, 201, "{text}");
    assert!(!text.contains(KEY_A));
    let made: ProviderAccountSummary = serde_json::from_str(&text).unwrap();
    assert!(made.has_key && !made.active && made.mode == "api");

    // Refused with a reason, before anything is stored.
    for bad in [
        json!({ "provider": "nobody" }),
        json!({ "provider": "openai-compatible" }),
        json!({ "provider": "openai", "mode": "subscription" }),
        json!({ "provider": "nobody", "mode": "subscription" }),
        json!({ "provider": "openai", "label": "  " }),
    ] {
        let (status, text) = create(&gateway, &a.admin_session, &bad).await;
        assert_eq!(status, 400, "{bad}: {text}");
    }
    assert_eq!(listed(&gateway, &a.admin_session).await.len(), 1);

    // B sees nothing of it, and cannot activate or revoke it: 404, as for an id that never was.
    assert!(listed(&gateway, &b.admin_session).await.is_empty());
    let activate = format!("/v1/providers/{}/activate", made.id);
    let revoke = format!("/v1/providers/{}/revoke", made.id);
    let (status, text) =
        http_post(gateway.addr, &activate, Some(&b.admin_session), &json!({})).await;
    assert_eq!(status, 404, "{text}");
    let (status, other) = http_post(
        gateway.addr,
        "/v1/providers/prv_nothing/revoke",
        Some(&b.admin_session),
        &json!({}),
    )
    .await;
    assert_eq!(status, 404);
    let (status, text) = http_post(gateway.addr, &revoke, Some(&b.admin_session), &json!({})).await;
    assert_eq!(status, 404);
    assert_eq!(text, other);
    // Nor name it: not B, not a member of A, not a caller with no token.
    let rename = async |id: &str, token: Option<&str>, label: &str| {
        let path = format!("/v1/providers/{id}");
        let body = json!({ "label": label }).to_string();
        http_request(gateway.addr, "PATCH", &path, token, Some(&body)).await
    };
    let refused = rename(&made.id, Some(&b.admin_session), "Mine now").await;
    assert_eq!(refused.0, 404);
    assert_eq!(
        refused,
        rename("prv_nothing", Some(&b.admin_session), "Mine now").await
    );
    for token in [Some(a.member_session.as_str()), None] {
        let (status, _) = rename(&made.id, token, "Mine now").await;
        assert!(matches!(status, 401 | 403), "{status}");
    }
    let long = "x".repeat(61);
    for bad in ["  ", "two\nlines", long.as_str()] {
        let (status, text) = rename(&made.id, Some(&a.admin_session), bad).await;
        assert_eq!(status, 400, "{bad:?}: {text}");
    }
    assert_eq!(listed(&gateway, &a.admin_session).await[0].label, "fake");
    let (status, text) = rename(&made.id, Some(&a.admin_session), " Work ").await;
    assert_eq!(status, 200, "{text}");
    let theirs = listed(&gateway, &a.admin_session).await;
    assert_eq!(theirs[0].label, "Work");
    assert_eq!(theirs.len(), 1);
    assert!(theirs[0].has_key && !theirs[0].active);

    // A Claude subscription is added by its token, which no answer shows. Its usage is the
    // admin's of that workspace alone: B gets the 404 of an id that never was.
    let token = "sk-ant-oat01-WORKSPACE-A-TOKEN";
    let body = json!({ "provider": "anthropic", "mode": "subscription", "apiKey": token });
    let (status, text) = create(&gateway, &a.admin_session, &body).await;
    assert_eq!(status, 201, "{text}");
    assert!(!text.contains(token));
    let claude: ProviderAccountSummary = serde_json::from_str(&text).unwrap();
    assert!(claude.has_key && claude.mode == "subscription");
    for bad in [
        // No token, an API key where a token belongs, and a vendor that signs in another way.
        json!({ "provider": "anthropic", "mode": "subscription" }),
        json!({ "provider": "anthropic", "mode": "subscription", "apiKey": "sk-ant-api03-x" }),
        json!({ "provider": "groq", "mode": "subscription", "apiKey": token }),
    ] {
        let (status, text) = create(&gateway, &a.admin_session, &bad).await;
        assert_eq!(status, 400, "{bad}: {text}");
        assert!(!text.contains(token));
    }
    let usage = format!("/v1/providers/{}/usage", claude.id);
    let (status, text) = http_get(gateway.addr, &usage, Some(&a.admin_session)).await;
    assert_eq!(status, 200, "{text}");
    let seen: SubscriptionUsage = serde_json::from_str(&text).unwrap();
    assert_eq!(seen.status, "unavailable");
    let (status, other) = http_get(
        gateway.addr,
        "/v1/providers/prv_nothing/usage",
        Some(&b.admin_session),
    )
    .await;
    assert_eq!(status, 404);
    let (status, text) = http_get(gateway.addr, &usage, Some(&b.admin_session)).await;
    assert_eq!(status, 404);
    assert_eq!(text, other);
    let (status, _) = http_get(gateway.addr, &usage, Some(&a.member_session)).await;
    assert!(matches!(status, 401 | 403), "{status}");
    // A key account has no windows to show.
    let (status, _) = http_get(
        gateway.addr,
        &format!("/v1/providers/{}/usage", made.id),
        Some(&a.admin_session),
    )
    .await;
    assert_eq!(status, 400);
    let revoke_claude = format!("/v1/providers/{}/revoke", claude.id);
    let (status, _) = http_post(
        gateway.addr,
        &revoke_claude,
        Some(&a.admin_session),
        &json!({}),
    )
    .await;
    assert_eq!(status, 204);

    // An account that is not in use is not called and offers no models.
    let (status, text) =
        http_get(gateway.addr, "/v1/providers/models", Some(&a.admin_session)).await;
    assert_eq!(status, 200, "{text}");
    let none: ModelCatalog = serde_json::from_str(&text).unwrap();
    assert!(none.accounts.is_empty());
    // The owner activates their own.
    let (status, text) =
        http_post(gateway.addr, &activate, Some(&a.admin_session), &json!({})).await;
    assert_eq!(status, 200, "{text}");
    assert!(
        serde_json::from_str::<ProviderAccountSummary>(&text)
            .unwrap()
            .active
    );

    // The models are read from each active account of the workspace, as an admin. A's one account
    // points at a closed port: it is listed with a reason that names no key, and no list from
    // memory stands in. B has no accounts, so nothing of A's shows there.
    let (status, text) =
        http_get(gateway.addr, "/v1/providers/models", Some(&a.admin_session)).await;
    assert_eq!(status, 200, "{text}");
    assert!(!text.contains(KEY_A));
    let seen: ModelCatalog = serde_json::from_str(&text).unwrap();
    assert_eq!(seen.accounts.len(), 1);
    assert_eq!(seen.accounts[0].account_id, made.id);
    assert!(seen.accounts[0].models.is_empty() && seen.accounts[0].error.is_some());
    let (status, text) =
        http_get(gateway.addr, "/v1/providers/models", Some(&b.admin_session)).await;
    assert_eq!(status, 200, "{text}");
    assert!(
        serde_json::from_str::<ModelCatalog>(&text)
            .unwrap()
            .accounts
            .is_empty()
    );
    let (status, _) = http_get(
        gateway.addr,
        "/v1/providers/models",
        Some(&a.member_session),
    )
    .await;
    assert!(matches!(status, 401 | 403), "{status}");

    // The owner revokes their own.
    let (status, _) = http_post(gateway.addr, &revoke, Some(&a.admin_session), &json!({})).await;
    assert_eq!(status, 204);
    assert!(listed(&gateway, &a.admin_session).await.is_empty());
    // What was revoked has no name to change.
    let (status, _) = rename(&made.id, Some(&a.admin_session), "Again").await;
    assert_eq!(status, 404);

    let (status, _) = http_get(gateway.addr, "/v1/providers/models", None).await;
    assert_eq!(status, 401);
    gateway.stop().await;
}
