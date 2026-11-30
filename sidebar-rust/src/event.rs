use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub const TICK_MS_DEFAULT: u64 = 150;
pub static TICK_MS: AtomicU64 = AtomicU64::new(TICK_MS_DEFAULT);

use crossterm::event::{self, Event as CtEvent};

use crate::connection::ConnEvent;
use crate::state::StateSnapshot;

pub enum AppEvent {
    Terminal(CtEvent),
    Snapshot(StateSnapshot),
    Reconnected,
    DaemonLost,
    ProtoMismatch { client: i32, daemon: i32 },
    SpinTick,
    PixelReady,
}

/// Merges terminal events and daemon connection events into a single channel.
/// Runs in its own thread.
pub fn event_aggregator(conn_rx: mpsc::Receiver<ConnEvent>, tx: mpsc::Sender<AppEvent>) {
    // Terminal event polling thread
    let tx_term = tx.clone();
    std::thread::spawn(move || {
        // Deadline, not poll timeout: spinners, the config
        // reload and the give-up timer all hang off this tick, and an event
        // stream above ~7/s (a drag, key repeat, a paste) never lets a poll
        // time out, so the tick would stop entirely while the user interacts.
        let interval = || Duration::from_millis(TICK_MS.load(Ordering::Relaxed));
        let mut next_tick = Instant::now() + interval();
        loop {
            let timeout = next_tick.saturating_duration_since(Instant::now());
            match event::poll(timeout) {
                Ok(true) => {
                    if let Ok(ev) = event::read() {
                        if tx_term.send(AppEvent::Terminal(ev)).is_err() {
                            return;
                        }
                    }
                }
                Ok(false) => {}
                Err(_) => return,
            }
            if Instant::now() >= next_tick {
                if tx_term.send(AppEvent::SpinTick).is_err() {
                    return;
                }
                // From now, not next_tick + interval: a stall must not queue a
                // burst of catch-up ticks.
                next_tick = Instant::now() + interval();
            }
        }
    });

    // Connection event forwarding (runs on caller's thread)
    for ev in conn_rx {
        let app_ev = match ev {
            ConnEvent::Snapshot(s) => AppEvent::Snapshot(s),
            ConnEvent::Reconnected => AppEvent::Reconnected,
            ConnEvent::DaemonLost => AppEvent::DaemonLost,
            ConnEvent::ProtoMismatch { client, daemon } => {
                AppEvent::ProtoMismatch { client, daemon }
            }
        };
        if tx.send(app_ev).is_err() {
            return;
        }
    }
}
