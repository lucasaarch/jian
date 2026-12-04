//! Routes tenant HTTP requests and socket upgrades to the instance holding their slot lease.

use std::collections::HashSet;
use std::io;
use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{CloseFrame as AxumCloseFrame, Message as AxumMessage, WebSocket};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt, TryStreamExt};
use jian_protocol::client::CLOSE_RECONNECT;
use jian_store::TenantId;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message as TungsteniteMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};
use url::Url;

use crate::AppState;
use crate::http::auth::{authenticate_bearer, bearer};

const FORWARDED: &str = "x-jian-forwarded";
const RECONNECT_REASON: &str = "reconnect: another instance serves this tenant";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

static HTTP_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

/// A socket is local, forwarded once, or should be told to reconnect/refused before upgrade.
pub(crate) enum SocketTarget {
    Local,
    Remote(Box<WebSocketStream<MaybeTlsStream<TcpStream>>>),
    Reconnect,
    Refused(StatusCode),
}

/// Tenant HTTP reaches the same process-local event bus and machine hub as its `WebSockets`.
pub(crate) async fn request(
    State(app): State<AppState>,
    mut request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    if request.headers().contains_key(header::UPGRADE)
        && request.headers().contains_key(header::SEC_WEBSOCKET_KEY)
        || path == "/health"
        || path == "/"
        || path.starts_with("/assets/")
        || path == "/v1/artifact-frame.html"
        || path.starts_with("/v1/public/")
    {
        return next.run(request).await;
    }
    if bearer(request.headers()).is_none() {
        return next.run(request).await;
    }
    let principal = match authenticate_bearer(&app, request.headers(), request.extensions()).await {
        Ok(principal) => principal,
        Err(rejection) => return rejection.into_response(),
    };
    if app.slots.owns(&principal.tenant) {
        request.extensions_mut().insert(principal);
        return next.run(request).await;
    }
    if request.headers().contains_key(FORWARDED) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let address = match app
        .db
        .slot_owner_address(&principal.tenant, &app.instance)
        .await
    {
        Ok(Some(address)) => address,
        Ok(None) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        Err(error) => {
            tracing::warn!(%error, "could not locate the tenant's gateway instance");
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
    };
    let target = match target_url(&address, request.uri(), false) {
        Ok(target) => target,
        Err(error) => {
            tracing::warn!(%error, "the tenant's gateway address is invalid");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };
    let Some(client) = http_client() else {
        tracing::error!("could not build the internal HTTP client");
        return StatusCode::BAD_GATEWAY.into_response();
    };
    let (parts, body) = request.into_parts();
    let mut headers = forward_headers(&parts.headers);
    headers.insert(FORWARDED, HeaderValue::from_static("1"));
    let body = reqwest::Body::wrap_stream(
        body.into_data_stream()
            .map_err(|error| io::Error::other(error.to_string())),
    );
    let response = match client
        .request(parts.method, target)
        .headers(headers)
        .body(body)
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(%error, "the tenant's gateway instance did not answer");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };
    let status =
        StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let response_headers = forward_headers(response.headers());
    let mut forwarded = Response::new(Body::from_stream(
        response
            .bytes_stream()
            .map_err(|error| io::Error::other(error.to_string())),
    ));
    *forwarded.status_mut() = status;
    *forwarded.headers_mut() = response_headers;
    forwarded
}

/// Looks up the owner only after the ingress instance has authenticated the tenant.
pub(crate) async fn socket_target(
    app: &AppState,
    tenant: &TenantId,
    uri: &Uri,
    headers: &HeaderMap,
) -> SocketTarget {
    if app.slots.owns(tenant) {
        return SocketTarget::Local;
    }
    if headers.contains_key(FORWARDED) {
        return SocketTarget::Reconnect;
    }
    let address = match app.db.slot_owner_address(tenant, &app.instance).await {
        Ok(Some(address)) => address,
        Ok(None) => return SocketTarget::Reconnect,
        Err(error) => {
            tracing::warn!(%error, "could not locate the tenant's gateway instance");
            return SocketTarget::Reconnect;
        }
    };
    let target = match target_url(&address, uri, true) {
        Ok(target) => target,
        Err(error) => {
            tracing::warn!(%error, "the tenant's gateway address is invalid");
            return SocketTarget::Reconnect;
        }
    };
    let mut request = match target.as_str().into_client_request() {
        Ok(request) => request,
        Err(error) => {
            tracing::warn!(%error, "could not prepare the tenant's socket forwarding request");
            return SocketTarget::Reconnect;
        }
    };
    for name in [
        header::AUTHORIZATION,
        header::SEC_WEBSOCKET_PROTOCOL,
        header::ORIGIN,
    ] {
        for value in &headers.get_all(&name) {
            request.headers_mut().append(name.clone(), value.clone());
        }
    }
    request
        .headers_mut()
        .insert(FORWARDED, HeaderValue::from_static("1"));
    match timeout(CONNECT_TIMEOUT, connect_async(request)).await {
        Ok(Ok((socket, _))) => SocketTarget::Remote(Box::new(socket)),
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response))) => SocketTarget::Refused(
            StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
        ),
        Ok(Err(error)) => {
            tracing::warn!(%error, "the tenant's gateway instance did not answer the socket");
            SocketTarget::Reconnect
        }
        Err(_) => SocketTarget::Reconnect,
    }
}

/// The request was already upgraded; ask the client to retry through the current owner.
pub(crate) async fn close_for_reconnect(mut socket: WebSocket) {
    let _ = socket
        .send(AxumMessage::Close(Some(AxumCloseFrame {
            code: CLOSE_RECONNECT,
            reason: RECONNECT_REASON.into(),
        })))
        .await;
}

/// Copies frames without interpreting either protocol; the owner remains the authenticator.
pub(crate) async fn bridge(client: WebSocket, owner: WebSocketStream<MaybeTlsStream<TcpStream>>) {
    let (mut client_sink, mut client_stream) = client.split();
    let (mut owner_sink, mut owner_stream) = owner.split();
    let to_owner = async {
        while let Some(Ok(message)) = client_stream.next().await {
            let closed = matches!(&message, AxumMessage::Close(_));
            if owner_sink.send(to_tungstenite(message)).await.is_err() || closed {
                break;
            }
        }
    };
    let to_client = async {
        while let Some(Ok(message)) = owner_stream.next().await {
            let closed = matches!(&message, TungsteniteMessage::Close(_));
            if let Some(message) = to_axum(message)
                && client_sink.send(message).await.is_err()
            {
                break;
            }
            if closed {
                break;
            }
        }
    };
    tokio::select! {
        () = to_owner => {},
        () = to_client => {},
    }
}

/// The owner refused before upgrading, for example because the credential is not a machine token.
pub(crate) fn refused(status: StatusCode) -> Response {
    status.into_response()
}

fn to_tungstenite(message: AxumMessage) -> TungsteniteMessage {
    match message {
        AxumMessage::Text(text) => TungsteniteMessage::Text(text.to_string().into()),
        AxumMessage::Binary(bytes) => TungsteniteMessage::Binary(bytes.to_vec().into()),
        AxumMessage::Ping(bytes) => TungsteniteMessage::Ping(bytes.to_vec().into()),
        AxumMessage::Pong(bytes) => TungsteniteMessage::Pong(bytes.to_vec().into()),
        AxumMessage::Close(frame) => TungsteniteMessage::Close(frame.map(|frame| {
            tokio_tungstenite::tungstenite::protocol::CloseFrame {
                code: frame.code.into(),
                reason: frame.reason.to_string().into(),
            }
        })),
    }
}

fn to_axum(message: TungsteniteMessage) -> Option<AxumMessage> {
    match message {
        TungsteniteMessage::Text(text) => Some(AxumMessage::Text(text.to_string().into())),
        TungsteniteMessage::Binary(bytes) => Some(AxumMessage::Binary(bytes.to_vec().into())),
        TungsteniteMessage::Ping(bytes) => Some(AxumMessage::Ping(bytes.to_vec().into())),
        TungsteniteMessage::Pong(bytes) => Some(AxumMessage::Pong(bytes.to_vec().into())),
        TungsteniteMessage::Close(frame) => {
            Some(AxumMessage::Close(frame.map(|frame| AxumCloseFrame {
                code: frame.code.into(),
                reason: frame.reason.to_string().into(),
            })))
        }
        TungsteniteMessage::Frame(_) => None,
    }
}

fn target_url(address: &str, uri: &Uri, websocket: bool) -> Result<Url, url::ParseError> {
    let mut base = Url::parse(address)?;
    if base.path() != "/" || base.query().is_some() || base.fragment().is_some() {
        return Err(url::ParseError::RelativeUrlWithoutBase);
    }
    if websocket {
        let scheme = match base.scheme() {
            "http" => "ws",
            "https" => "wss",
            _ => return Err(url::ParseError::RelativeUrlWithoutBase),
        };
        base.set_scheme(scheme)
            .map_err(|()| url::ParseError::RelativeUrlWithoutBase)?;
    } else if !matches!(base.scheme(), "http" | "https") {
        return Err(url::ParseError::RelativeUrlWithoutBase);
    }
    let path_and_query = uri.path_and_query().map_or("/", |value| value.as_str());
    Url::parse(&format!(
        "{}{}",
        base.as_str().trim_end_matches('/'),
        path_and_query
    ))
}

fn http_client() -> Option<&'static reqwest::Client> {
    HTTP_CLIENT
        .get_or_init(|| {
            drop(rustls::crypto::ring::default_provider().install_default());
            reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(CONNECT_TIMEOUT)
                .build()
                .ok()
        })
        .as_ref()
}

fn forward_headers(headers: &HeaderMap) -> HeaderMap {
    let connection_headers: HashSet<String> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|name| name.trim().to_ascii_lowercase())
        .collect();
    let mut forwarded = HeaderMap::new();
    for (name, value) in headers {
        if is_hop_header(name) || name == FORWARDED || connection_headers.contains(name.as_str()) {
            continue;
        }
        forwarded.append(name.clone(), value.clone());
    }
    forwarded
}

fn is_hop_header(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "connection"
            | "host"
            | "content-length"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}
