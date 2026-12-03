//! The signals that ask the relay to stop, as `bins/jian-server` listens for them.

use std::io;

/// Listens for the signals that mean "stop": SIGINT and SIGTERM on Unix (`docker stop` sends
/// SIGTERM), Ctrl-C elsewhere.
///
/// Built before the database is reached: a signal that arrives during a slow start is kept and
/// seen by [`Shutdown::wait`], instead of killing the process half started.
pub struct Shutdown {
    #[cfg(unix)]
    interrupt: tokio::signal::unix::Signal,
    #[cfg(unix)]
    terminate: tokio::signal::unix::Signal,
}

impl Shutdown {
    /// Registers the handlers.
    #[cfg_attr(
        not(unix),
        allow(clippy::unnecessary_wraps, reason = "only Unix registration can fail")
    )]
    pub fn install() -> io::Result<Self> {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            Ok(Self {
                interrupt: signal(SignalKind::interrupt())?,
                terminate: signal(SignalKind::terminate())?,
            })
        }
        #[cfg(not(unix))]
        {
            Ok(Self {})
        }
    }

    /// Returns when the first stop signal arrives.
    #[cfg_attr(
        not(unix),
        allow(clippy::unused_self, reason = "the Unix signals live in self")
    )]
    pub async fn wait(&mut self) {
        #[cfg(unix)]
        tokio::select! {
            _ = self.interrupt.recv() => {}
            _ = self.terminate.recv() => {}
        }
        #[cfg(not(unix))]
        {
            // If the handler cannot be installed there is nothing to wait for, so stop.
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}
