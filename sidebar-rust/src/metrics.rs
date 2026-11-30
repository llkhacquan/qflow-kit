use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::event::AppEvent;

pub const FLUSH_EVERY: Duration = Duration::from_secs(60);
const MAX_LOG_BYTES: u64 = 1 << 20;
const KINDS: [&str; 6] = ["snapshot", "tick", "term", "pixel", "conn", "draw"];

pub struct Metrics {
    path: PathBuf,
    pane: String,
    since: Instant,
    cpu_at_since: Duration,
    counts: [u64; KINDS.len()],
}

fn kind(ev: &AppEvent) -> usize {
    match ev {
        AppEvent::Snapshot(_) => 0,
        AppEvent::SpinTick => 1,
        AppEvent::Terminal(_) => 2,
        AppEvent::PixelReady => 3,
        AppEvent::Reconnected | AppEvent::DaemonLost | AppEvent::ProtoMismatch { .. } => 4,
    }
}

fn cpu_time() -> Duration {
    let mut ru: libc::rusage = unsafe { std::mem::zeroed() };
    if unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut ru) } != 0 {
        return Duration::ZERO;
    }
    let tv = |t: libc::timeval| Duration::new(t.tv_sec as u64, t.tv_usec as u32 * 1000);
    tv(ru.ru_utime) + tv(ru.ru_stime)
}

pub fn log_path() -> PathBuf {
    crate::input::shared_state_dir().join("metrics-rust.log")
}

impl Metrics {
    pub fn new(path: PathBuf, pane: &str) -> Self {
        Metrics {
            path,
            pane: pane.to_string(),
            since: Instant::now(),
            cpu_at_since: cpu_time(),
            counts: [0; KINDS.len()],
        }
    }

    pub fn event(&mut self, ev: &AppEvent) {
        self.counts[kind(ev)] += 1;
    }

    pub fn draw(&mut self) {
        self.counts[KINDS.len() - 1] += 1;
    }

    pub fn flush_due(&mut self, window_active: bool) {
        if self.since.elapsed() >= FLUSH_EVERY {
            let line = self.line(window_active, cpu_time());
            self.write(&line);
            self.since = Instant::now();
            self.cpu_at_since = cpu_time();
            self.counts = [0; KINDS.len()];
        }
    }

    fn line(&self, window_active: bool, cpu_now: Duration) -> String {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let secs = self.since.elapsed().as_secs_f64();
        let cpu_ms = cpu_now.saturating_sub(self.cpu_at_since).as_millis();
        let mut out = format!(
            "ts={ts} pid={} pane={} active={} secs={secs:.0} cpu_ms={cpu_ms}",
            std::process::id(),
            self.pane,
            u8::from(window_active),
        );
        for (k, n) in KINDS.iter().zip(self.counts) {
            out.push_str(&format!(" {k}={n}"));
        }
        out
    }

    fn write(&self, line: &str) {
        if std::fs::metadata(&self.path).is_ok_and(|m| m.len() > MAX_LOG_BYTES) {
            let _ = std::fs::rename(&self.path, self.path.with_extension("log.1"));
        }
        if let Ok(mut f) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
        {
            let _ = writeln!(f, "{line}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_events_by_kind_into_one_line() {
        let mut m = Metrics::new(PathBuf::from("/dev/null"), "%7");
        for _ in 0..3 {
            m.event(&AppEvent::SpinTick);
        }
        m.event(&AppEvent::PixelReady);
        m.event(&AppEvent::DaemonLost);
        m.draw();
        let line = m.line(false, m.cpu_at_since + Duration::from_millis(12));
        assert!(line.contains("pane=%7 active=0"), "{line}");
        assert!(line.contains("cpu_ms=12"), "{line}");
        assert!(
            line.ends_with("snapshot=0 tick=3 term=0 pixel=1 conn=1 draw=1"),
            "{line}"
        );
    }

    #[test]
    fn flush_appends_and_resets() {
        let dir = std::env::temp_dir().join(format!("sidebar-metrics-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("metrics-rust.log");
        let mut m = Metrics::new(path.clone(), "%1");
        m.event(&AppEvent::SpinTick);
        m.since -= FLUSH_EVERY;
        m.flush_due(true);
        m.flush_due(true);
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().count(), 1, "{text}");
        assert!(text.contains("tick=1"), "{text}");
        assert_eq!(m.counts, [0; KINDS.len()]);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
