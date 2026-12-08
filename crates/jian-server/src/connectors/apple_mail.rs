//! A narrowly scoped TLS tunnel for the Apple Mail protocols. The plugin gets a byte stream,
//! never a socket, hostname, resolver, or TLS configuration it could redirect elsewhere.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use jian_plugin_api::{AppleMailEndpoint, HostError};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::net::{TcpStream, lookup_host};
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::{ClientConfig, RootCertStore, pki_types::ServerName};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const SMTP_LINE_LIMIT: usize = 8192;
const STREAM_BUFFER: usize = 128 * 1024;

fn endpoint_address(endpoint: AppleMailEndpoint) -> (&'static str, u16) {
    match endpoint {
        AppleMailEndpoint::Imap => ("imap.mail.me.com", 993),
        AppleMailEndpoint::Smtp => ("smtp.mail.me.com", 587),
    }
}

fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, d] = ip.octets();
            !(a == 0
                || a == 10
                || a == 127
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && b == 168)
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 0 && c == 2)
                || (a == 198 && (b == 18 || b == 19))
                || (a == 198 && b == 51 && c == 100)
                || (a == 203 && b == 0 && c == 113)
                || (a == 255 && b == 255 && c == 255 && d == 255))
        }
        IpAddr::V6(ip) => {
            let segments = ip.segments();
            // Public unicast is currently within 2000::/3. Reject mapped IPv4 and the
            // documentation and benchmarking ranges even if their prefix appears global.
            (segments[0] & 0xe000) == 0x2000
                && !(segments[0] == 0x2001 && segments[1] == 0x0db8)
                && !(segments[0] == 0x2001 && segments[1] == 0x0002)
        }
    }
}

async fn dial(host: &'static str, port: u16) -> Result<TcpStream, HostError> {
    let addresses = timeout(CONNECT_TIMEOUT, lookup_host((host, port)))
        .await
        .map_err(|_| HostError::Failed("iCloud Mail connection timed out".to_owned()))?
        .map_err(|_| HostError::Failed("iCloud Mail could not be reached".to_owned()))?
        .filter(|address| public_address(address.ip()))
        .collect::<Vec<SocketAddr>>();
    if addresses.is_empty() {
        return Err(HostError::Refused(
            "iCloud Mail resolved to no public addresses".to_owned(),
        ));
    }
    for address in addresses {
        match timeout(CONNECT_TIMEOUT, TcpStream::connect(address)).await {
            Ok(Ok(stream)) => return Ok(stream),
            Ok(Err(_)) => continue,
            Err(_) => {
                return Err(HostError::Failed(
                    "iCloud Mail connection timed out".to_owned(),
                ));
            }
        }
    }
    Err(HostError::Failed(
        "iCloud Mail could not be reached".to_owned(),
    ))
}

async fn smtp_reply(stream: &mut TcpStream) -> Result<Vec<String>, HostError> {
    let mut lines = Vec::new();
    loop {
        let mut line = Vec::with_capacity(128);
        loop {
            let byte = timeout(CONNECT_TIMEOUT, stream.read_u8())
                .await
                .map_err(|_| HostError::Failed("iCloud Mail server timed out".to_owned()))?
                .map_err(|_| {
                    HostError::Failed("iCloud Mail server closed the connection".to_owned())
                })?;
            line.push(byte);
            if line.len() > SMTP_LINE_LIMIT {
                return Err(HostError::Refused(
                    "iCloud Mail returned an oversized response".to_owned(),
                ));
            }
            if byte == b'\n' {
                break;
            }
        }
        let line = String::from_utf8_lossy(&line).trim().to_owned();
        let continuation = line.as_bytes().get(3) == Some(&b'-');
        lines.push(line);
        if !continuation || lines.len() > 100 {
            return Ok(lines);
        }
    }
}

async fn start_smtp_tls(stream: &mut TcpStream) -> Result<(), HostError> {
    let greeting = smtp_reply(stream).await?;
    if !greeting.first().is_some_and(|line| line.starts_with("220")) {
        return Err(HostError::Failed(
            "iCloud Mail rejected the SMTP connection".to_owned(),
        ));
    }
    stream
        .write_all(b"EHLO jian.local\r\n")
        .await
        .map_err(|_| HostError::Failed("iCloud Mail connection failed".to_owned()))?;
    let capabilities = smtp_reply(stream).await?;
    if !capabilities
        .first()
        .is_some_and(|line| line.starts_with("250"))
        || !capabilities
            .iter()
            .any(|line| line.to_ascii_uppercase().contains("STARTTLS"))
    {
        return Err(HostError::Refused(
            "iCloud Mail did not offer STARTTLS".to_owned(),
        ));
    }
    stream
        .write_all(b"STARTTLS\r\n")
        .await
        .map_err(|_| HostError::Failed("iCloud Mail connection failed".to_owned()))?;
    let response = smtp_reply(stream).await?;
    if !response.first().is_some_and(|line| line.starts_with("220")) {
        return Err(HostError::Refused(
            "iCloud Mail refused STARTTLS".to_owned(),
        ));
    }
    Ok(())
}

async fn tls(endpoint: AppleMailEndpoint) -> Result<TlsStream<TcpStream>, HostError> {
    let (host, port) = endpoint_address(endpoint);
    let mut socket = dial(host, port).await?;
    if endpoint == AppleMailEndpoint::Smtp {
        timeout(CONNECT_TIMEOUT, start_smtp_tls(&mut socket))
            .await
            .map_err(|_| HostError::Failed("iCloud Mail server timed out".to_owned()))??;
    }
    let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let connector = TlsConnector::from(Arc::new(config));
    let server_name = ServerName::try_from(host.to_owned())
        .map_err(|_| HostError::Failed("iCloud Mail TLS setup failed".to_owned()))?;
    timeout(CONNECT_TIMEOUT, connector.connect(server_name, socket))
        .await
        .map_err(|_| HostError::Failed("iCloud Mail TLS setup timed out".to_owned()))?
        .map_err(|_| HostError::Failed("iCloud Mail TLS certificate validation failed".to_owned()))
}

/// Connects to a fixed Apple endpoint, establishes TLS, and returns a bounded duplex stream.
pub(crate) async fn open_stream(endpoint: AppleMailEndpoint) -> Result<DuplexStream, HostError> {
    let mut tls = tls(endpoint).await?;
    let (mut application, proxy) = tokio::io::duplex(STREAM_BUFFER);
    tokio::spawn(async move {
        let _ = timeout(
            Duration::from_secs(15 * 60),
            tokio::io::copy_bidirectional(&mut application, &mut tls),
        )
        .await;
    });
    Ok(proxy)
}
