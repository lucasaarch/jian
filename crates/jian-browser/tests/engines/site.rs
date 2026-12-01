//! A web server on loopback that the tests point the browsers at, and that remembers what it was
//! asked for.

use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

pub struct Site {
    pub port: u16,
    hits: Arc<Mutex<Vec<String>>>,
}

impl Site {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&hits);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let seen = Arc::clone(&seen);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    // A connection that sends nothing is a speculative one (Chromium opens
                    // them ahead): not a request, so not a hit.
                    if n == 0 {
                        return;
                    }
                    let head = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = head.split_whitespace().nth(1).unwrap_or("/").to_owned();
                    seen.lock().unwrap().push(path.clone());
                    let (headers, body) = page(&path);
                    let (status, kind) = match path.as_str() {
                        "/missing" => ("404 Not Found", "text/html; charset=utf-8"),
                        "/password" => ("401 Unauthorized", "text/html; charset=utf-8"),
                        "/file" => ("200 OK", "application/octet-stream"),
                        _ => ("200 OK", "text/html; charset=utf-8"),
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n{headers}\r\n{body}",
                        body.len()
                    );
                    drop(socket.write_all(response.as_bytes()).await);
                    drop(socket.shutdown().await);
                });
            }
        });
        Self { port, hits }
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    /// The paths asked for so far.
    pub fn hits(&self) -> Vec<String> {
        self.hits.lock().unwrap().clone()
    }
}

fn page(path: &str) -> (&'static str, &'static str) {
    match path {
        "/" => (
            "",
            "<html><head><title>Home</title></head><body><h1>Hello readable world</h1>\
             <p>This is a local test page with enough words to be useful.</p></body></html>",
        ),
        // A cookie from the server and one from a script, and a value in local storage.
        "/set" => (
            "set-cookie: tenant=A; Path=/\r\n",
            "<html><body><p id=o>set</p><script>document.cookie='js=1; path=/';\
             try{localStorage.setItem('k','A')}catch(e){}</script></body></html>",
        ),
        "/read" => (
            "",
            "<html><body><p id=o>reading</p><script>var s='none';\
             try{s=localStorage.getItem('k')||'none'}catch(e){s='n/a'}\
             document.getElementById('o').textContent='cookie=['+document.cookie+'] storage='+s;\
             </script></body></html>",
        ),
        "/big" => (
            "",
            "<html><body style='margin:0'><div style='width:4000px;height:5000px;background:#36c;color:#fff'>\
             big page</div></body></html>",
        ),
        // Written by a script a while after it loaded: short while it waits, in two goes with the
        // first already long, and once it was answered.
        "/later" => (
            "",
            "<html><body><p id=o>loading</p><script>setTimeout(function(){\
             document.getElementById('o').textContent='all of it is here, after a while'},900)\
             </script></body></html>",
        ),
        "/twice" => (
            "",
            "<html><body><nav>The menu of the site, which is there from the start</nav><p id=o></p>\
             <script>setTimeout(function(){document.getElementById('o').textContent='Some of it';\
             setTimeout(function(){document.getElementById('o').textContent='all of it is here'},300)\
             },300)</script></body></html>",
        ),
        "/asked" => (
            "",
            "<html><body><div id=o></div><script>fetch('/').then(function(r){return r.text()})\
             .then(function(t){document.getElementById('o').textContent='all of it is here: '\
             +t.length})</script></body></html>",
        ),
        "/ticks" => (
            "",
            "<html><body><p id=o>a clock that never stops ticking</p><script>var n=0;\
             setInterval(function(){document.getElementById('o').textContent=\
             'a clock that never stops ticking '+new Array(n+=1).join('x')},100)</script></body></html>",
        ),
        // Moves to another page: while it loads, and once it has.
        "/moves" => (
            "",
            "<html><body><script>location.href='/'</script>not this one</body></html>",
        ),
        "/moves-late" => (
            "",
            "<html><body><p>a page that is not the one that will be read</p><script>\
             setTimeout(function(){location.href='/'},200)</script></body></html>",
        ),
        // Opens another by itself, at once and later, by what it calls and by a link it presses.
        "/opens" => (
            "",
            "<html><body><a id=a target=_blank href='/'>a link</a><script>\
             window.open('/');document.getElementById('a').click();\
             setTimeout(function(){window.open('/');document.getElementById('a').click()},200)\
             </script></body></html>",
        ),
        "/missing" => (
            "",
            "<html><body><p>there is no such page, says the site</p></body></html>",
        ),
        "/password" => (
            "www-authenticate: Basic realm=\"site\"\r\n",
            "<html><body><p>a password is wanted</p></body></html>",
        ),
        "/file" => ("", "\u{1}\u{2}\u{3}\u{4} not a page \u{0}\u{0}"),
        _ => ("", "<html><body>pixel</body></html>"),
    }
}
