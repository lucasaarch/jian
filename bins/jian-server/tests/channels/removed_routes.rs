//! The routes that belonged to one provider are gone; nothing serves them.

use reqwest::Method;

use super::support::Gateway;

#[tokio::test]
async fn no_route_serves_slack_oauth_or_events() {
    let gateway = Gateway::start(
        jian_server_bin::channels::registry(None),
        jian_server::Settings::default(),
    )
    .await;
    let token = gateway.tenants.a.session.clone();
    for (method, path) in [
        (Method::POST, "/v1/channels/cha_x/slack/install"),
        (Method::GET, "/v1/slack/oauth/callback"),
        (Method::POST, "/v1/public/slack/events"),
    ] {
        let (status, _) = gateway.call(method.clone(), path, &token, None).await;
        assert_eq!(status, 404, "{method} {path}");
    }
    gateway.stop().await;
}
