//! Raw sockets and requests, and the clients and workers built on them.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use super::{Socket, WAIT};
use futures_util::{SinkExt, StreamExt};
use jian_protocol::client::{
    ApiError, CLIENT_PATH, CLIENT_PROTOCOL_VERSION, ClientHello, ClientMessage, ClientRequest,
    ClientResponse, Delta, RequestId, ServerMessage,
};
use jian_protocol::machine::{
    CONNECT_PATH, GatewayMessage, Hello, PROTOCOL_VERSION, UiState, WorkerMessage,
};
use jian_remote::files::FilesConfig;
use jian_remote::log::Logger;
use jian_remote::state::StateFile;
use jian_remote::transport::WsTransport;
use jian_remote::worker::{Exit, Timings, Worker, WorkerConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_util::sync::CancellationToken;

/// Opens a WebSocket at `path`, with the token as a bearer when there is one. A refusal before
/// the upgrade comes back as the HTTP status.
pub async fn dial(addr: SocketAddr, path: &str, token: Option<&str>) -> Result<Socket, u16> {
    let mut request = format!("ws://{addr}{path}").into_client_request().unwrap();
    if let Some(token) = token {
        request
            .headers_mut()
            .insert("authorization", format!("Bearer {token}").parse().unwrap());
    }
    match connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            Err(response.status().as_u16())
        }
        Err(other) => panic!("not an HTTP refusal: {other}"),
    }
}

/// Reads until the socket closes and says with which code; `None` for no close frame.
pub async fn closed_with(socket: &mut Socket) -> Option<u16> {
    let wait = async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Close(frame))) => return frame.map(|frame| u16::from(frame.code)),
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return None,
            }
        }
    };
    tokio::time::timeout(WAIT, wait)
        .await
        .expect("the socket closes")
}

/// A GET over plain HTTP: the status and the body.
pub async fn http_get(addr: SocketAddr, path: &str, token: Option<&str>) -> (u16, String) {
    http_request(addr, "GET", path, token, None).await
}

/// A POST with a JSON body over plain HTTP: the status and the body.
pub async fn http_post(
    addr: SocketAddr,
    path: &str,
    token: Option<&str>,
    json: &serde_json::Value,
) -> (u16, String) {
    http_request(addr, "POST", path, token, Some(&json.to_string())).await
}

pub async fn http_request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    token: Option<&str>,
    json: Option<&str>,
) -> (u16, String) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let auth = token.map_or_else(String::new, |token| {
        format!("Authorization: Bearer {token}\r\n")
    });
    let body = json.map_or_else(String::new, |json| {
        format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{json}",
            json.len()
        )
    });
    let end = if json.is_some() { "" } else { "\r\n" };
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\n{auth}Connection: close\r\n{body}{end}"
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    let status = answer.split(' ').nth(1).unwrap().parse().unwrap();
    let body = answer.split("\r\n\r\n").nth(1).unwrap_or_default();
    (status, body.to_owned())
}

/// A client of `/v1/ws`, after its hello and the welcome.
pub struct Client {
    pub socket: Socket,
    inbox: VecDeque<ServerMessage>,
    next_id: u32,
}

impl Client {
    pub async fn open(addr: SocketAddr, token: &str) -> Self {
        let socket = dial(addr, CLIENT_PATH, Some(token)).await.unwrap();
        Self::over(socket).await
    }

    /// Says hello on a socket that is already open, however it was authenticated.
    pub async fn over(mut socket: Socket) -> Self {
        let hello = ClientMessage::Hello(ClientHello {
            protocol_version: CLIENT_PROTOCOL_VERSION,
        });
        socket
            .send(Message::text(serde_json::to_string(&hello).unwrap()))
            .await
            .unwrap();
        let mut client = Self {
            socket,
            inbox: VecDeque::new(),
            next_id: 0,
        };
        assert!(matches!(
            client.read().await,
            ServerMessage::Welcome(welcome) if welcome.protocol_version == CLIENT_PROTOCOL_VERSION
        ));
        client
    }

    async fn read(&mut self) -> ServerMessage {
        loop {
            let frame = tokio::time::timeout(WAIT, self.socket.next())
                .await
                .expect("the gateway says something")
                .expect("the socket is open")
                .expect("a readable frame");
            if let Message::Text(text) = frame {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    pub async fn send_raw(&mut self, text: &str) {
        self.socket.send(Message::text(text)).await.unwrap();
    }

    /// Sends a request and waits for its answer; deltas that arrive first are kept for
    /// [`Client::delta`].
    pub async fn call(&mut self, request: ClientRequest) -> Result<ClientResponse, ApiError> {
        self.next_id += 1;
        let id = RequestId::from(format!("r{}", self.next_id));
        let message = ClientMessage::Request {
            id: id.clone(),
            request,
        };
        self.send_raw(&serde_json::to_string(&message).unwrap())
            .await;
        loop {
            match self.read().await {
                ServerMessage::Reply { id: got, response } if got == id => return Ok(response),
                ServerMessage::Error {
                    id: Some(got),
                    error,
                } if got == id => return Err(error),
                other => self.inbox.push_back(other),
            }
        }
    }

    /// The next message that is not an answer.
    pub async fn next(&mut self) -> ServerMessage {
        match self.inbox.pop_front() {
            Some(message) => message,
            None => self.read().await,
        }
    }

    pub async fn delta(&mut self) -> Delta {
        match self.next().await {
            ServerMessage::Delta(delta) => delta,
            other => panic!("expected a delta, got {other:?}"),
        }
    }

    /// Whether nothing arrives for a while.
    pub async fn quiet(&mut self, wait: Duration) -> bool {
        if !self.inbox.is_empty() {
            return false;
        }
        tokio::time::timeout(wait, self.read()).await.is_err()
    }
}

/// A worker that is only a socket: says hello with the capabilities it is given.
pub struct RawWorker {
    pub socket: Socket,
}

impl RawWorker {
    pub async fn connect(addr: SocketAddr, token: &str) -> Result<Self, u16> {
        Ok(Self {
            socket: dial(addr, CONNECT_PATH, Some(token)).await?,
        })
    }

    pub async fn say_hello(&mut self, version: u32, capabilities: &[&str]) {
        let hello = WorkerMessage::Hello(Hello {
            protocol_version: version,
            worker_version: "0.0.0-test".into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            hostname: "raw".into(),
            system: "Test OS".into(),
            capabilities: capabilities.iter().map(|cap| (*cap).to_owned()).collect(),
            ui_state: UiState::Unknown,
        });
        self.socket
            .send(Message::text(serde_json::to_string(&hello).unwrap()))
            .await
            .unwrap();
    }

    /// Connects, says hello and returns once welcomed.
    pub async fn welcomed(addr: SocketAddr, token: &str, capabilities: &[&str]) -> Self {
        let mut worker = Self::connect(addr, token).await.unwrap();
        worker.say_hello(PROTOCOL_VERSION, capabilities).await;
        match worker.next().await {
            GatewayMessage::Welcome(welcome) => {
                assert_eq!(welcome.protocol_version, PROTOCOL_VERSION);
                assert!(welcome.machine_id.is_some());
            }
            other => panic!("expected a welcome, got {other:?}"),
        }
        worker
    }

    pub async fn next(&mut self) -> GatewayMessage {
        loop {
            let frame = tokio::time::timeout(WAIT, self.socket.next())
                .await
                .expect("the gateway says something")
                .expect("the socket is open")
                .expect("a readable frame");
            if let Message::Text(text) = frame {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }
}

/// The real worker of `jian-remote`, connected to `url` with `token`.
pub struct RealWorker {
    stop: CancellationToken,
    handle: JoinHandle<Exit>,
}

impl RealWorker {
    pub fn start(url: &str, token: &str) -> Self {
        Self::with_browser(url, token, None)
    }

    /// The same, offering `browser` as the desktop app offers its web view.
    pub fn with_browser(
        url: &str,
        token: &str,
        browser: Option<Arc<dyn jian_browser::Browser>>,
    ) -> Self {
        Self::with_state(url, token, browser, None)
    }

    /// A worker with persistent state and a package cache alongside it.
    pub fn with_state(
        url: &str,
        token: &str,
        browser: Option<Arc<dyn jian_browser::Browser>>,
        path: Option<std::path::PathBuf>,
    ) -> Self {
        let worker = Worker::new(
            Box::new(WsTransport::new(url, token).unwrap()),
            WorkerConfig {
                version: "0.0.0-test".into(),
                files: FilesConfig::default(),
                helper: None,
                update: None,
                state: StateFile::new(path, "0.0.0-test"),
                log: Arc::new(Logger::silent()),
                timings: Timings {
                    ping: Duration::from_millis(500),
                    silence: Duration::from_secs(30),
                    welcome: Duration::from_secs(5),
                    backoff_base: Duration::from_millis(50),
                    backoff_max: Duration::from_millis(300),
                    update_grace: Duration::from_millis(100),
                    ui_state: Duration::from_secs(60),
                    computer_tick: Duration::from_secs(60),
                },
                browser,
            },
        );
        let stop = CancellationToken::new();
        let handle = tokio::spawn(worker.run(stop.clone()));
        Self { stop, handle }
    }

    pub async fn stop(self) -> Exit {
        self.stop.cancel();
        tokio::time::timeout(WAIT, self.handle)
            .await
            .expect("the worker stops")
            .unwrap()
    }
}

/// A request with a body of raw bytes and the answer as bytes: the status, the head and the body.
pub async fn http_bytes(
    addr: SocketAddr,
    method: &str,
    path: &str,
    token: &str,
    body: Option<&[u8]>,
) -> (u16, String, Vec<u8>) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let length = body.map_or_else(String::new, |b| format!("Content-Length: {}\r\n", b.len()));
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/octet-stream\r\n{length}Connection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    if let Some(body) = body {
        stream.write_all(body).await.unwrap();
    }
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await.unwrap();
    let split = answer
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("a head");
    let head = String::from_utf8_lossy(&answer[..split]).into_owned();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, head, answer[split + 4..].to_vec())
}
