//! Where the log goes. Writing it must never hold up the gateway: a terminal that stopped reading,
//! or a full disk, blocks whoever writes to it, and that must be a thread nobody waits for. What
//! does not fit while nothing is read is dropped.

use std::io::{self, Write};
use std::sync::mpsc::{SyncSender, sync_channel};

use tracing_subscriber::fmt::MakeWriter;

/// The lines that wait to be written. A line is a few hundred bytes.
const WAITING: usize = 1_024;

/// A log that is written behind whoever logs.
#[derive(Clone)]
pub struct Log(SyncSender<Vec<u8>>);

impl Log {
    /// Writes to `out` from a thread of its own.
    ///
    /// # Errors
    /// When the system gives no thread.
    pub fn behind(mut out: impl Write + Send + 'static) -> io::Result<Self> {
        let (lines, waiting) = sync_channel::<Vec<u8>>(WAITING);
        std::thread::Builder::new()
            .name("jian-log".to_owned())
            .spawn(move || {
                while let Ok(line) = waiting.recv() {
                    // There is nowhere to say that the log cannot be written.
                    let _ = out.write_all(&line).and_then(|()| out.flush());
                }
            })?;
        Ok(Self(lines))
    }
}

impl Write for Log {
    fn write(&mut self, line: &[u8]) -> io::Result<usize> {
        // Full, or the thread is gone: the line is lost and the gateway goes on.
        let _ = self.0.try_send(line.to_vec());
        Ok(line.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for Log {
    type Writer = Self;

    fn make_writer(&'a self) -> Self {
        self.clone()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{Receiver, Sender, channel};
    use std::time::Duration;

    use super::*;

    /// A terminal nobody reads: the first write never returns while the test holds its end.
    struct Stuck(Receiver<()>);

    impl Write for Stuck {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            let _ = self.0.recv();
            Err(io::ErrorKind::BrokenPipe.into())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct Heard(Sender<Vec<u8>>);

    impl Write for Heard {
        fn write(&mut self, line: &[u8]) -> io::Result<usize> {
            let _ = self.0.send(line.to_vec());
            Ok(line.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_log_nobody_reads_holds_up_no_one() {
        let (held, stuck) = channel();
        let log = Log::behind(Stuck(stuck)).unwrap();
        let (done, finished) = channel();
        let mut writer = log.make_writer();
        std::thread::spawn(move || {
            for _ in 0..WAITING * 4 {
                writer.write_all(b"a line\n").unwrap();
            }
            done.send(()).unwrap();
        });
        let wrote = finished.recv_timeout(Duration::from_secs(10));
        drop(held);
        assert!(wrote.is_ok(), "a full log held up who wrote to it");
    }

    #[test]
    fn lines_are_written_whole_and_in_order() {
        let (said, heard) = channel();
        let log = Log::behind(Heard(said)).unwrap();
        for line in ["one\n", "two\n"] {
            log.make_writer().write_all(line.as_bytes()).unwrap();
        }
        let wait = Duration::from_secs(10);
        assert_eq!(heard.recv_timeout(wait).unwrap(), b"one\n");
        assert_eq!(heard.recv_timeout(wait).unwrap(), b"two\n");
    }
}
