//! A browser cannot set `Authorization` on a WebSocket, so the panel offers its token as the
//! subprotocol `jian.token.<token>` beside `jian.v1`. Only `/v1/ws` reads it.

use std::net::SocketAddr;

use jian_protocol::client::CLIENT_PATH;
#[cfg(feature = "machines")]
use jian_protocol::machine::CONNECT_PATH;
use jian_testkit::TwoTenants;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Error;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use super::support::{Client, Gateway, Socket, http_get};

async fn start() -> (Gateway, TwoTenants) {
    super::support::start(jian_server::Settings::default()).await
}

/// Opens `path` offering `protocols` as `Sec-WebSocket-Protocol`: the socket and the protocol the
/// gateway chose, or the HTTP status of a refusal.
async fn dial_offering(
    addr: SocketAddr,
    path: &str,
    protocols: &str,
) -> Result<(Socket, Option<String>), u16> {
    let mut request = format!("ws://{addr}{path}").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("sec-websocket-protocol", protocols.parse().unwrap());
    match connect_async(request).await {
        Ok((socket, response)) => {
            let chosen = response
                .headers()
                .get("sec-websocket-protocol")
                .map(|value| value.to_str().unwrap().to_owned());
            Ok((socket, chosen))
        }
        Err(Error::Http(response)) => Err(response.status().as_u16()),
        Err(other) => panic!("not an HTTP refusal: {other}"),
    }
}

fn offer(token: &str) -> String {
    format!("jian.v1, jian.token.{token}")
}

#[tokio::test]
async fn a_socket_with_the_owner_token_subprotocol_is_the_owner() {
    let (gateway, tenants) = start().await;
    let (socket, chosen) = dial_offering(gateway.addr, CLIENT_PATH, &offer(&tenants.a.owner_token))
        .await
        .unwrap();
    // The gateway answers the protocol, never the token.
    assert_eq!(chosen.as_deref(), Some("jian.v1"));
    // `over` checks the welcome.
    Client::over(socket).await;
    gateway.stop().await;
}

#[tokio::test]
async fn a_socket_with_a_session_token_subprotocol_is_the_owner() {
    let (gateway, tenants) = start().await;
    let (socket, chosen) = dial_offering(gateway.addr, CLIENT_PATH, &offer(&tenants.a.session))
        .await
        .unwrap();
    assert_eq!(chosen.as_deref(), Some("jian.v1"));
    Client::over(socket).await;
    gateway.stop().await;
}

#[tokio::test]
async fn a_socket_with_a_machine_token_subprotocol_is_refused() {
    let (gateway, tenants) = start().await;
    let refused = dial_offering(gateway.addr, CLIENT_PATH, &offer(&tenants.a.machine_token)).await;
    assert_eq!(refused.err(), Some(403));
    gateway.stop().await;
}

#[cfg(feature = "machines")]
#[tokio::test]
async fn a_socket_with_a_token_of_another_tenant_never_sees_this_tenants_events() {
    use jian_protocol::client::{ClientRequest, ClientResponse};

    let (gateway, tenants) = start().await;
    for (actor, victim) in tenants.crossings() {
        let (socket, _) = dial_offering(gateway.addr, CLIENT_PATH, &offer(&actor.owner_token))
            .await
            .unwrap();
        let mut client = Client::over(socket).await;
        let ClientResponse::Machines(page) = client
            .call(ClientRequest::ListMachines {
                cursor: None,
                limit: Some(100),
            })
            .await
            .unwrap()
        else {
            panic!("expected a page");
        };
        let ids: Vec<&str> = page.items.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, [actor.machine.id.as_str()]);
        assert!(!ids.contains(&victim.machine.id.as_str()));
    }
    gateway.stop().await;
}

#[tokio::test]
async fn the_subprotocol_token_is_ignored_on_plain_http_routes() {
    let (gateway, tenants) = start().await;
    let token = &tenants.a.owner_token;
    let mut raw = tokio::net::TcpStream::connect(gateway.addr).await.unwrap();
    let request = format!(
        "GET /v1/me HTTP/1.1\r\nHost: {}\r\nSec-WebSocket-Protocol: {}\r\nConnection: close\r\n\r\n",
        gateway.addr,
        offer(token)
    );
    raw.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    raw.read_to_string(&mut answer).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 401"), "{answer}");
    // Nor does the worker's socket take it: it is not the client socket. Only an edition with
    // machines has that route at all.
    #[cfg(feature = "machines")]
    {
        let refused = dial_offering(gateway.addr, CONNECT_PATH, &offer(token)).await;
        assert_eq!(refused.err(), Some(401));
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_token_in_the_query_string_is_not_accepted() {
    let (gateway, tenants) = start().await;
    let token = &tenants.a.owner_token;
    let path = format!("{CLIENT_PATH}?token={token}");
    let refused = dial_offering(gateway.addr, &path, "jian.v1").await;
    assert_eq!(refused.err(), Some(401));
    let (status, _) = http_get(gateway.addr, &format!("/v1/me?token={token}"), None).await;
    assert_eq!(status, 401);
    gateway.stop().await;
}
