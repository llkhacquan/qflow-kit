use std::io::{self, BufWriter, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use crate::protocol::{Envelope, HelloMsg, IntentMsg, PROTO_VERSION, WelcomeMsg};
use crate::protocol::{MSG_BYE, MSG_HELLO, MSG_INTENT, MSG_SNAPSHOT, MSG_WELCOME};
use crate::state::StateSnapshot;

/// Socket read timeout. Short so the serve loop can interleave intent writes
/// between snapshot reads without a second thread.
const READ_TIMEOUT: Duration = Duration::from_millis(50);
const RETRY_MIN: Duration = Duration::from_millis(25);
const RETRY_MAX: Duration = Duration::from_secs(1);

/// How long to wait for the daemon's welcome before giving up on this
/// connection. Without it a daemon that accepts but never answers wedges the
/// connection thread forever.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(2);

/// Ceiling on one newline-delimited frame. A daemon that streams bytes without
/// a newline would otherwise grow the framer's buffer until the pane is OOM-
/// killed, and `next_line` would never return to check the stop channel. Far
/// above any real snapshot (a 40-pane tree is tens of KiB).
const MAX_FRAME: usize = 8 * 1024 * 1024;

pub fn daemon_socket_path() -> PathBuf {
    if let Ok(d) = std::env::var("TMUX_SIDEBAR_STATE_DIR") {
        return PathBuf::from(d).join("daemon.sock");
    }
    if let Ok(xdg) = std::env::var("XDG_STATE_HOME") {
        return PathBuf::from(xdg).join("tmux-sidebar").join("daemon.sock");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home)
        .join(".local")
        .join("state")
        .join("tmux-sidebar")
        .join("daemon.sock")
}

#[derive(Debug)]
pub enum ConnEvent {
    Snapshot(StateSnapshot),
    DaemonLost,
    Reconnected,
    /// Daemon refused the handshake. Carries both versions so the UI can say which side
    /// is stale.
    ProtoMismatch {
        client: i32,
        daemon: i32,
    },
}

/// Why `serve` returned. Distinguishes "reconnect" from the two terminal
/// outcomes, so `run` never spins on an unrecoverable condition.
enum ServeOutcome {
    /// EOF, socket error, or stop requested. Caller reconnects.
    Disconnected,
    /// Handshake rejected. Caller gives up.
    ProtoMismatch(i32),
}

/// Newline framer over the daemon socket.
///
/// `BufRead::lines()` cannot be used with a read timeout: when the timeout
/// fires mid-frame, the partially-buffered bytes are dropped along with the
/// error, so the tail of a large snapshot line is lost and the next `lines()`
/// item starts mid-JSON and fails to parse. Snapshots then vanish silently.
/// Keeping our own buffer across timeouts reassembles the line instead.
struct Framer<R> {
    inner: R,
    buf: Vec<u8>,
    /// Bytes of `buf` already scanned for a newline; avoids rescanning the
    /// whole accumulated frame on every partial read.
    scanned: usize,
    chunk: [u8; 8192],
}

impl<R: Read> Framer<R> {
    fn new(inner: R) -> Self {
        Framer {
            inner,
            buf: Vec::with_capacity(16 * 1024),
            scanned: 0,
            chunk: [0u8; 8192],
        }
    }

    /// `Ok(Some(line))` = one complete frame (newline stripped).
    /// `Ok(None)` = read timed out with a frame still in flight; call again.
    /// `Err(_)` = EOF or a real socket error.
    fn next_line(&mut self) -> io::Result<Option<Vec<u8>>> {
        loop {
            if let Some(off) = self.buf[self.scanned..].iter().position(|&b| b == b'\n') {
                let end = self.scanned + off;
                let line = self.buf[..end].to_vec();
                self.buf.drain(..=end);
                self.scanned = 0;
                return Ok(Some(line));
            }
            self.scanned = self.buf.len();

            if self.buf.len() > MAX_FRAME {
                return Err(io::ErrorKind::InvalidData.into());
            }

            match self.inner.read(&mut self.chunk) {
                Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
                Ok(n) => self.buf.extend_from_slice(&self.chunk[..n]),
                Err(ref e)
                    if e.kind() == io::ErrorKind::WouldBlock
                        || e.kind() == io::ErrorKind::TimedOut =>
                {
                    return Ok(None);
                }
                Err(e) => return Err(e),
            }
        }
    }
}

pub struct ConnManager {
    pub pane_id: String,
    pub window_id: String,
    pub event_tx: mpsc::Sender<ConnEvent>,
    pub intent_rx: mpsc::Receiver<IntentMsg>,
}

impl ConnManager {
    pub fn run(self, stop: mpsc::Receiver<()>) {
        let mut spawned = false;
        // 25ms keeps a just-spawned daemon feeling instant; without a backoff a
        // daemon that stays down costs 40 connect attempts a second forever.
        let mut retry = RETRY_MIN;
        loop {
            if stop.try_recv().is_ok() {
                return;
            }

            let sock_path = daemon_socket_path();
            let conn = UnixStream::connect(&sock_path);

            match conn {
                Err(_) => {
                    if !spawned {
                        try_start_daemon();
                        spawned = true;
                    }
                    if !sleep_or_stop(&stop, retry) {
                        return;
                    }
                    retry = (retry * 2).min(RETRY_MAX);
                    continue;
                }
                Ok(stream) => {
                    spawned = false;
                    retry = RETRY_MIN;
                    match self.serve(stream, &stop) {
                        ServeOutcome::ProtoMismatch(daemon) => {
                            let _ = self.event_tx.send(ConnEvent::ProtoMismatch {
                                client: PROTO_VERSION,
                                daemon,
                            });
                            return;
                        }
                        ServeOutcome::Disconnected => {
                            let _ = self.event_tx.send(ConnEvent::DaemonLost);
                            if !sleep_or_stop(&stop, retry) {
                                return;
                            }
                            retry = (retry * 2).min(RETRY_MAX);
                        }
                    }
                }
            }
        }
    }

    fn serve(&self, stream: UnixStream, stop: &mpsc::Receiver<()>) -> ServeOutcome {
        let read_stream = match stream.try_clone() {
            Ok(s) => s,
            Err(_) => return ServeOutcome::Disconnected,
        };

        // One timeout for the whole session: it bounds the handshake and then
        // lets the read loop interleave intent writes.
        let _ = stream.set_read_timeout(Some(READ_TIMEOUT));

        let mut write_buf = BufWriter::new(&stream);
        let mut framer = Framer::new(read_stream);

        // Handshake: send hello
        let hello = HelloMsg {
            proto: PROTO_VERSION,
            pid: std::process::id() as i32,
            pane_id: self.pane_id.clone(),
            window_id: self.window_id.clone(),
        };
        let hello_env = match Envelope::new(MSG_HELLO, &hello) {
            Ok(e) => e,
            Err(_) => return ServeOutcome::Disconnected,
        };
        if write_envelope(&mut write_buf, &hello_env).is_err() {
            return ServeOutcome::Disconnected;
        }

        // Read welcome
        let welcome_line = match read_line_before(&mut framer, HANDSHAKE_TIMEOUT, stop) {
            Some(l) => l,
            None => return ServeOutcome::Disconnected,
        };
        let welcome_env: Envelope = match serde_json::from_slice(&welcome_line) {
            Ok(e) => e,
            Err(_) => return ServeOutcome::Disconnected,
        };
        if welcome_env.t != MSG_WELCOME {
            return ServeOutcome::Disconnected;
        }
        let welcome: WelcomeMsg = match welcome_env.decode_payload() {
            Ok(w) => w,
            Err(_) => return ServeOutcome::Disconnected,
        };
        if !welcome.ok {
            return ServeOutcome::ProtoMismatch(welcome.proto);
        }

        let _ = self.event_tx.send(ConnEvent::Reconnected);

        let intent_rx = &self.intent_rx;

        // Read loop: decode envelopes, fan snapshots. Intents are written
        // between reads (the read timeout is what yields us the chance), so no
        // writer thread is needed and `intent_rx` can stay borrowed.
        loop {
            if stop.try_recv().is_ok() {
                send_bye(&mut write_buf);
                return ServeOutcome::Disconnected;
            }

            while let Ok(intent) = intent_rx.try_recv() {
                if let Ok(env) = Envelope::new(MSG_INTENT, &intent) {
                    let _ = write_envelope(&mut write_buf, &env);
                }
            }

            let line = match framer.next_line() {
                Ok(Some(l)) => l,
                Ok(None) => continue, // read timeout; frame may still be in flight
                Err(_) => return ServeOutcome::Disconnected,
            };

            if line.is_empty() {
                continue;
            }

            let env: Envelope = match serde_json::from_slice(&line) {
                Ok(e) => e,
                Err(_) => continue,
            };

            match env.t.as_str() {
                MSG_SNAPSHOT => {
                    if let Ok(snap) = env.decode_payload::<StateSnapshot>() {
                        let _ = self.event_tx.send(ConnEvent::Snapshot(snap));
                    }
                }
                _ => {}
            }
        }
    }
}

/// Reads one frame, giving up after `budget`. Returns None on timeout, stop,
/// or socket error.
fn read_line_before<R: Read>(
    framer: &mut Framer<R>,
    budget: Duration,
    stop: &mpsc::Receiver<()>,
) -> Option<Vec<u8>> {
    let deadline = Instant::now() + budget;
    loop {
        if stop.try_recv().is_ok() {
            return None;
        }
        match framer.next_line() {
            Ok(Some(line)) => return Some(line),
            Ok(None) if Instant::now() < deadline => continue,
            _ => return None,
        }
    }
}

fn write_envelope<W: Write>(w: &mut BufWriter<W>, env: &Envelope) -> io::Result<()> {
    serde_json::to_writer(&mut *w, env).map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    w.write_all(b"\n")?;
    w.flush()
}

fn send_bye<W: Write>(w: &mut BufWriter<W>) {
    if let Ok(env) = serde_json::to_string(&Envelope::empty(MSG_BYE)) {
        let _ = w.write_all(env.as_bytes());
        let _ = w.write_all(b"\n");
        let _ = w.flush();
    }
}

fn sleep_or_stop(stop: &mpsc::Receiver<()>, d: Duration) -> bool {
    match stop.recv_timeout(d) {
        Err(mpsc::RecvTimeoutError::Timeout) => true, // keep going
        _ => false,                                   // stop signaled or disconnected
    }
}

fn try_start_daemon() {
    use std::process::Command;

    let home = std::env::var("HOME").unwrap_or_default();
    if home.is_empty() {
        return;
    }
    let qflow_bin = format!("{home}/.local/bin/qflow");
    if std::fs::metadata(&qflow_bin).is_err() {
        return;
    }

    let _ = Command::new(qflow_bin)
        .arg("serve")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daemon_socket_path_ends_with_daemon_sock() {
        let path = daemon_socket_path();
        assert!(path.ends_with("daemon.sock"));
        assert!(path.to_string_lossy().contains("tmux-sidebar"));
    }

    /// Reader that hands out scripted chunks, injecting a read timeout between
    /// them — exactly what the daemon socket does mid-snapshot.
    struct ChunkedReader {
        chunks: Vec<Vec<u8>>,
        idx: usize,
        timeout_next: bool,
    }

    impl ChunkedReader {
        fn new(chunks: &[&str]) -> Self {
            ChunkedReader {
                chunks: chunks.iter().map(|c| c.as_bytes().to_vec()).collect(),
                idx: 0,
                timeout_next: false,
            }
        }
    }

    impl Read for ChunkedReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.idx >= self.chunks.len() {
                return Ok(0); // EOF
            }
            // Alternate: timeout, then deliver the next chunk.
            if !self.timeout_next {
                self.timeout_next = true;
                return Err(io::ErrorKind::WouldBlock.into());
            }
            self.timeout_next = false;
            let chunk = &self.chunks[self.idx];
            self.idx += 1;
            let n = chunk.len().min(buf.len());
            buf[..n].copy_from_slice(&chunk[..n]);
            Ok(n)
        }
    }

    #[test]
    fn framer_reassembles_line_split_across_timeouts() {
        let mut f = Framer::new(ChunkedReader::new(&[
            r#"{"t":"snap"#,
            r#"shot","d":{"a":1}}"#,
            "\n",
        ]));
        // Each timeout surfaces as Ok(None); the frame must survive them.
        let mut line = None;
        for _ in 0..16 {
            match f.next_line() {
                Ok(Some(l)) => {
                    line = Some(l);
                    break;
                }
                Ok(None) => continue,
                Err(e) => panic!("unexpected error: {e}"),
            }
        }
        let line = line.expect("frame never completed");
        assert_eq!(
            String::from_utf8(line).unwrap(),
            r#"{"t":"snapshot","d":{"a":1}}"#
        );
    }

    #[test]
    fn framer_yields_multiple_lines_from_one_chunk() {
        let mut f = Framer::new(ChunkedReader::new(&["a\nbb\nccc\n"]));
        let mut got = Vec::new();
        for _ in 0..16 {
            match f.next_line() {
                Ok(Some(l)) => got.push(String::from_utf8(l).unwrap()),
                Ok(None) => continue,
                Err(_) => break, // EOF after the chunk drains
            }
        }
        assert_eq!(got, vec!["a", "bb", "ccc"]);
    }

    #[test]
    fn framer_eof_is_error_not_empty_line() {
        let mut f = Framer::new(ChunkedReader::new(&[]));
        assert!(matches!(f.next_line(), Err(_)));
    }
}
