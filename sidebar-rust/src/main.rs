mod config;
mod connection;
mod event;
mod input;
mod metrics;
mod protocol;
mod state;
mod ui;

use std::io::{self, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use crossterm::event::{
    DisableFocusChange, DisableMouseCapture, EnableFocusChange, EnableMouseCapture, Event,
};
use crossterm::execute;
use crossterm::terminal::{
    EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode,
};
use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};

use config::{config_path, load_style_params};
use connection::ConnManager;
use event::{AppEvent, event_aggregator};
use input::{InputResult, InputState};
use protocol::{IntentMsg, PROTO_VERSION};
use ui::cards::{SidebarWidget, ensure_cursor_visible};
use ui::context_menu::ContextMenuWidget;
use ui::menu::{AllHiddenWidget, MenuWidget};
use ui::pixel::compositor::Compositor;
use ui::pixel::sink::KittySink;
use ui::styles::Theme;
use ui::text::{truncate_to_width, visible_width};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() > 1 && args[1] == "--version" {
        println!("sidebar-rust 0.1.0 (proto {})", PROTO_VERSION);
        return;
    }
    if args.len() > 1 && args[1] == "render-card" {
        match ui::pixel::dev::render_card(&args[2..]) {
            Ok(msg) => println!("{msg}"),
            Err(e) => {
                eprintln!("sidebar-rust render-card: {e}\n{}", ui::pixel::dev::USAGE);
                std::process::exit(2);
            }
        }
        return;
    }

    if args.len() > 1 && args[1] == "config" {
        if let Err(e) = run_config_center() {
            eprintln!("sidebar-rust config: {}", e);
            std::process::exit(1);
        }
        return;
    }

    if let Err(e) = run() {
        eprintln!("sidebar-rust: {}", e);
        std::process::exit(1);
    }
}

/// Raw mode + alternate screen, restored on every exit path. A `?` from inside
/// the draw loop used to propagate with the alternate screen still up, so the
/// error `main` printed was invisible and the pty kept the raw-mode settings.
struct TerminalGuard;

impl TerminalGuard {
    fn enter() -> io::Result<Self> {
        enable_raw_mode()?;
        execute!(
            io::stdout(),
            EnterAlternateScreen,
            EnableMouseCapture,
            EnableFocusChange
        )?;
        Ok(TerminalGuard)
    }
}

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        let _ = disable_raw_mode();
        let _ = execute!(
            io::stdout(),
            LeaveAlternateScreen,
            DisableMouseCapture,
            DisableFocusChange,
            crossterm::cursor::Show
        );
    }
}

fn run_config_center() -> io::Result<()> {
    use ui::config_center::{ConfigCenter, ConfigCenterWidget, Outcome, Settings, areas};

    let mut cc = ConfigCenter::new(Settings::load());
    let _guard = TerminalGuard::enter()?;
    let mut terminal = Terminal::new(CrosstermBackend::new(io::stdout()))?;
    let theme = Theme::new();
    let path = config_path();
    let tick = Duration::from_millis(100);
    let mut last_tick = Instant::now();
    loop {
        let mut size = Rect::default();
        terminal.draw(|f| {
            size = f.area();
            f.render_widget(
                ConfigCenterWidget {
                    cc: &cc,
                    theme: &theme,
                    path: &path,
                },
                size,
            );
        })?;
        let timeout = tick.saturating_sub(last_tick.elapsed());
        if crossterm::event::poll(timeout)? {
            let outcome = match crossterm::event::read()? {
                Event::Key(k) if k.kind == crossterm::event::KeyEventKind::Press => {
                    cc.handle_key(k)
                }
                Event::Mouse(m) => cc.handle_mouse(m, &areas(size)),
                _ => Outcome::Continue,
            };
            match outcome {
                Outcome::Continue => {}
                Outcome::Discard => return Ok(()),
                Outcome::Save => {
                    if cc.changes() > 0 {
                        let s = cc.merged_onto(Settings::load());
                        config::save_settings(&s.style, &s.card);
                    }
                    return Ok(());
                }
            }
        }
        if last_tick.elapsed() >= tick {
            cc.frame += 1;
            last_tick = Instant::now();
        }
    }
}

fn run() -> io::Result<()> {
    let pane_id = tmux_pane_id();
    let window_id = tmux_window_id(&pane_id);

    let (conn_event_tx, conn_event_rx) = mpsc::channel();
    let (intent_tx, intent_rx) = mpsc::channel::<IntentMsg>();
    let (app_event_tx, app_event_rx) = mpsc::channel();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();

    // Re-read on resize / on losing visibility: join-pane and break-pane move
    // this pane to another window, and a startup-captured id would gate every
    // later frame against a window we no longer live in.
    let my_pane_id = pane_id.clone();
    let mut my_window_id = window_id.clone();
    let mgr = ConnManager {
        pane_id,
        window_id,
        event_tx: conn_event_tx,
        intent_rx,
    };
    std::thread::spawn(move || mgr.run(stop_rx));
    let pixel_tx = app_event_tx.clone();
    std::thread::spawn(move || event_aggregator(conn_event_rx, app_event_tx));

    let _guard = TerminalGuard::enter()?;
    let stdout = io::stdout();

    let orig_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = disable_raw_mode();
        let _ = execute!(
            io::stdout(),
            LeaveAlternateScreen,
            DisableMouseCapture,
            DisableFocusChange
        );
        orig_hook(info);
    }));

    let backend = CrosstermBackend::new(stdout);
    let mut terminal = Terminal::new(backend)?;
    let theme = Theme::new();

    let style_params = load_style_params();
    let cfg_path = config_path();
    let mut cfg_mtime = std::fs::metadata(&cfg_path)
        .ok()
        .and_then(|m| m.modified().ok());

    let mut last_snapshot: Option<state::StateSnapshot> = None;
    let mut connected = false;
    let mut spin_frame: usize = 0;
    let mut last_watch = Instant::now();
    let mut window_active = true;
    let mut input_state = InputState::new();
    input_state.tuner_state.params = style_params;
    // Monotonic: a wall-clock step (NTP, suspend/resume) must not make the pane
    // give up early or wait forever.
    let deadline = Instant::now() + std::time::Duration::from_secs(10);
    // Unrecoverable handshake failure: shown in place of the spinner until the
    // user quits or `qflow reload` respawns the pane.
    let mut fatal: Option<String> = None;
    // Draw only when something changed. A window the user isn't looking at
    // gets no frames at all: `terminal.draw` clones the whole snapshot and
    // re-renders every card, and nobody can see the result.
    let mut needs_draw = true;
    ui::logo::set_enabled(ui::logo::terminal_supported());
    let in_tmux = std::env::var_os("TMUX").is_some();
    let mut logos_sent = false;
    let mut pixel_cell: Option<(u32, u32)> = None;
    let mut shown_cards = ui::cards::ShownCards::new();
    let mut pixel_out: Vec<u8> = Vec::new();
    let mut compositor = Compositor::new(ui::pixel::compositor::DEFAULT_BUDGET, move || {
        let _ = pixel_tx.send(AppEvent::PixelReady);
    });
    let comet_epoch = Instant::now();
    let mut metrics = metrics::Metrics::new(metrics::log_path(), &my_pane_id);

    loop {
        if !window_active {
            event::TICK_MS.store(event::TICK_MS_DEFAULT, std::sync::atomic::Ordering::Relaxed);
        }
        // a hidden pane keeps its last frame: a draw before the snapshot that
        // says we are visible again would show text cards for a moment
        if needs_draw && (window_active || !connected || fatal.is_some() || last_snapshot.is_none())
        {
            needs_draw = false;
            if !logos_sent {
                compositor.invalidate();
                pixel_cell = None;
            }
            if ui::logo::enabled() && window_active && !logos_sent {
                logos_sent = true;
                let backend = terminal.backend_mut();
                let _ = backend.write_all(&ui::logo::transmit_all(in_tmux));
                let _ = backend.flush();
            }
            let mut pixel_cards: Option<ui::cards::PixelFrame> = None;
            if input_state.tuner_state.params.card_mode == ui::tuner::CardMode::Pixel
                && !input_state.menu_open
                && input_state.viewport_x_offset == 0
                && ui::logo::enabled()
                && window_active
                && fatal.is_none()
                && let Some(ref snap) = last_snapshot
                && let Ok(size) = terminal.size()
            {
                if pixel_cell.is_none() {
                    pixel_cell = ui::pixel::placeholder::cell_px();
                }
                if let Some(cell) = pixel_cell {
                    let (view, mut rs) = input_state.render_view(snap, spin_frame);
                    if input_state.cursor_visible {
                        rs.cursor_pane_id = input_state.cursor_pane_id.clone();
                    }
                    rs.search_matches = input_state.matches_for(&view.state.rows);
                    let rows = &view.state.rows;
                    let top = input_state
                        .viewport_offset
                        .min(rows.len().saturating_sub(1));
                    let height = match input_state.body_height {
                        0 => size.height as usize,
                        h => h,
                    };
                    let mut sink = KittySink {
                        out: Vec::new(),
                        in_tmux,
                    };
                    compositor.begin_frame();
                    let _ = compositor.pump(&mut sink);
                    pixel_cards = Some(ui::cards::request_pixel(
                        &mut compositor,
                        &mut shown_cards,
                        &mut sink,
                        rows,
                        &rs,
                        &rs.style_params.pixel,
                        (top, top + height),
                        size.width,
                        cell,
                        comet_epoch.elapsed(),
                        &theme,
                    ));
                    let _ = compositor.end_frame(&mut sink);
                    pixel_out = sink.out;
                }
            }
            let tick = ui::pixel::player::tick_interval(
                Duration::from_millis(event::TICK_MS_DEFAULT),
                input_state.tuner_state.params.pixel.fps,
                pixel_cards.iter().flat_map(ui::cards::PixelFrame::anims),
            );
            event::TICK_MS.store(
                tick.as_millis() as u64,
                std::sync::atomic::Ordering::Relaxed,
            );
            metrics.draw();
            terminal.draw(|frame| {
                let area = frame.area();
                input_state.viewport_height = area.height as usize;
                input_state.viewport_width = area.width as usize;
                // Ahead of last_snapshot: a proto mismatch after the first
                // snapshot leaves stale rows behind, and drawing them would hide
                // the only message explaining why the pane stopped updating.
                if let Some(ref msg) = fatal {
                    let y = area.height / 2;
                    for (i, text) in msg.lines().enumerate() {
                        let row = y + i as u16;
                        if row >= area.y + area.height {
                            break;
                        }
                        let line = Line::from(Span::styled(
                            truncate_to_width(text, area.width as usize),
                            theme.location,
                        ));
                        frame.render_widget(line, Rect::new(area.x, row, area.width, 1));
                    }
                } else if let Some(ref snap) = last_snapshot {
                    // Menu takes over the whole pane
                    if input_state.menu_open {
                        let hidden_pane_items: Vec<ui::menu::HiddenPaneItem> = input_state
                            .hidden_panes
                            .iter()
                            .map(|pid| {
                                let title = snap
                                    .state
                                    .rows
                                    .iter()
                                    .find(|r| r.pane_id == *pid && r.kind == "intent")
                                    .map(|r| r.text.trim().to_string())
                                    .unwrap_or_else(|| pid.clone());
                                ui::menu::HiddenPaneItem { title }
                            })
                            .collect();
                        let menu = MenuWidget {
                            workspaces: &input_state.workspaces,
                            hidden_panes: &hidden_pane_items,
                            group_windows: input_state.group_windows,
                            client_is_rust: input_state.client_is_rust,
                            theme: &theme,
                        };
                        frame.render_widget(menu, area);
                        return;
                    }

                    // All-hidden placeholder
                    let all_hidden = !input_state.workspaces.is_empty()
                        && input_state.workspaces.iter().all(|w| w.hidden);
                    if all_hidden {
                        frame.render_widget(AllHiddenWidget { theme: &theme }, area);
                        return;
                    }

                    let blink_on = (spin_frame / 3) % 2 == 0;
                    let (view_snap, mut rs) = input_state.render_view(snap, spin_frame);
                    if input_state.cursor_visible {
                        rs.cursor_pane_id = input_state.cursor_pane_id.clone();
                    }
                    rs.search_matches = input_state.matches_for(&view_snap.state.rows);

                    let (panes_total, panes_busy) = (snap.state.panes_total, snap.state.panes_busy);
                    let fi = build_footer(
                        &snap.usage,
                        panes_total,
                        panes_busy,
                        area.width as usize,
                        &theme,
                    );
                    let footer_rows = fi.rows.len();
                    let auth_spans = build_auth_row(&snap.auth, area.width as usize, &theme);
                    let has_auth = !auth_spans.is_empty();
                    let search_line = if input_state.search_active {
                        let cursor = if blink_on { "\u{2588}" } else { " " };
                        Some(format!("/{}{}", input_state.search_query, cursor))
                    } else if !input_state.search_query.is_empty() {
                        Some(format!("/{}", input_state.search_query))
                    } else {
                        None
                    };

                    let body_height = compute_body_height(
                        area.height as usize,
                        search_line.is_some(),
                        1 + footer_rows + usize::from(has_auth),
                    );

                    ensure_cursor_visible(
                        &mut input_state.viewport_offset,
                        &view_snap.state.rows,
                        &input_state.cursor_pane_id,
                        body_height,
                        input_state.viewport_pinned,
                        input_state.scrolloff,
                    );

                    input_state.body_height = body_height;
                    input_state.footer_row = None;

                    let widget = SidebarWidget {
                        snapshot: &view_snap,
                        theme: &theme,
                        render_state: &rs,
                        viewport_offset: input_state.viewport_offset,
                        footer_text: "",
                        pixel: pixel_cards.as_ref(),
                    };
                    let widget_height = body_height as u16;
                    let widget_area = Rect::new(area.x, area.y, area.width, widget_height);
                    if input_state.viewport_x_offset == 0 {
                        frame.render_widget(widget, widget_area);
                    } else {
                        ui::pan::render_panned(
                            frame.buffer_mut(),
                            widget,
                            widget_area,
                            input_state.viewport_x_offset,
                            input_state.content_width(),
                        );
                    }

                    let mut bottom_y = area.y + widget_height;

                    if bottom_y < area.y + area.height {
                        frame.render_widget(
                            Line::from(Span::styled(
                                "\u{2500}".repeat(area.width as usize),
                                theme.border_dim,
                            )),
                            Rect::new(area.x, bottom_y, area.width, 1),
                        );
                        bottom_y += 1;
                    }

                    if let Some(ref sl) = search_line {
                        if bottom_y < area.y + area.height {
                            let search_style = if input_state.search_active {
                                theme.search_prompt
                            } else {
                                theme.border_dim
                            };
                            let line = Line::from(Span::styled(
                                truncate_to_width(sl, area.width as usize),
                                search_style,
                            ));
                            frame.render_widget(line, Rect::new(area.x, bottom_y, area.width, 1));
                            bottom_y += 1;
                        }
                    }

                    if has_auth && bottom_y < area.y + area.height {
                        frame.render_widget(
                            Line::from(auth_spans),
                            Rect::new(area.x, bottom_y, area.width, 1),
                        );
                        bottom_y += 1;
                    }

                    let last_footer_row = fi.rows.len().saturating_sub(1);
                    for (i, row_spans) in fi.rows.into_iter().enumerate() {
                        if bottom_y >= area.y + area.height {
                            break;
                        }
                        frame.render_widget(
                            Line::from(row_spans),
                            Rect::new(area.x, bottom_y, area.width, 1),
                        );
                        if i == last_footer_row {
                            input_state.footer_row = Some(bottom_y);
                            input_state.config_col_start = fi.config_col;
                        }
                        bottom_y += 1;
                    }

                    // Without this the pane keeps drawing stale cards with live
                    // spinners, so a dead engine reads as a fleet of idle sessions.
                    if !connected {
                        let glyph = ui::spinner::spinner_frame_inactive(spin_frame);
                        let msg = format!(" daemon lost, reconnecting {glyph}");
                        frame.render_widget(
                            Line::from(Span::styled(
                                truncate_to_width(&msg, area.width as usize),
                                theme.border_peach,
                            )),
                            Rect::new(area.x, area.y, area.width, 1),
                        );
                    }

                    if let Some(ref ctx) = input_state.context_menu {
                        frame.render_widget(
                            ContextMenuWidget {
                                ctx,
                                area_width: area.width,
                                area_height: area.height,
                                hidden_count: input_state.hidden_panes.len(),
                            },
                            area,
                        );
                    }
                } else if connected {
                    let glyph = ui::spinner::spinner_frame_inactive(spin_frame);
                    let msg = format!("Waiting for snapshot... {glyph}");
                    let line = Line::from(Span::styled(msg, theme.location));
                    let y = area.height / 2;
                    frame.render_widget(line, Rect::new(area.x, y, area.width, 1));
                } else {
                    let glyph = ui::spinner::spinner_frame_inactive(spin_frame);
                    let msg = format!("Connecting to daemon... {glyph}");
                    let line = Line::from(Span::styled(msg, theme.location));
                    let y = area.height / 2;
                    frame.render_widget(line, Rect::new(area.x, y, area.width, 1));
                }
            })?;
            // text before images: a full re-put on wake is ~1.3 MB, and placeholders
            // queued behind it leave the old text cards on screen meanwhile
            if !pixel_out.is_empty() {
                let backend = terminal.backend_mut();
                let _ = backend.write_all(&std::mem::take(&mut pixel_out));
                let _ = backend.flush();
            }
        }

        let ev = match app_event_rx.recv_timeout(std::time::Duration::from_millis(500)) {
            Ok(ev) => ev,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if give_up_waiting(&last_snapshot, &fatal, deadline) {
                    break;
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        metrics.event(&ev);
        metrics.flush_due(window_active);

        match ev {
            AppEvent::Snapshot(snap) => {
                let was_active = window_active;
                window_active = window_is_active(&my_window_id, &snap.state.active_window);
                if was_active && !window_active {
                    // Only on the flip, so a hidden pane costs no tmux exec per
                    // snapshot. A pane moved while already hidden is caught by
                    // the resize re-read instead.
                    my_window_id = tmux_window_id(&my_pane_id);
                    window_active = window_is_active(&my_window_id, &snap.state.active_window);
                }
                input_state.update_from_snapshot(&snap);
                last_snapshot = Some(snap);
                needs_draw = window_active;
                logos_sent &= window_active;
            }
            AppEvent::Reconnected => {
                connected = true;
                needs_draw = true;
            }
            AppEvent::DaemonLost => {
                connected = false;
                needs_draw = true;
            }
            AppEvent::ProtoMismatch { client, daemon } => {
                connected = false;
                fatal = Some(format!(
                    "proto mismatch: client {client}, daemon {daemon}\nrebuild: make install\nq to quit"
                ));
                needs_draw = true;
            }
            AppEvent::PixelReady => {
                needs_draw |= window_active;
            }
            AppEvent::SpinTick => {
                // from the clock: the tick speeds up while a pixel animation is on screen
                spin_frame = (comet_epoch.elapsed().as_millis()
                    / u128::from(event::TICK_MS_DEFAULT)) as usize;
                if last_watch.elapsed() >= WATCH_EVERY {
                    last_watch = Instant::now();
                    let new_cfg_mtime = std::fs::metadata(&cfg_path)
                        .ok()
                        .and_then(|m| m.modified().ok());
                    if new_cfg_mtime != cfg_mtime {
                        cfg_mtime = new_cfg_mtime;
                        let new_params = load_style_params();
                        input_state.tuner_state.params = new_params;
                        input_state.drop_pan_in_pixel_mode();
                        needs_draw = true;
                    }
                }
                // Ticks are the only event that arrives while the daemon is
                // missing, so the give-up check has to live here too — the
                // recv_timeout branch above never fires at a 150ms tick rate.
                if give_up_waiting(&last_snapshot, &fatal, deadline) {
                    eprintln!("sidebar-rust: no daemon snapshot after 10s; exiting");
                    break;
                }
                if window_active {
                    needs_draw = true; // spinner/blink animation
                }
            }
            AppEvent::Terminal(ct_event) => {
                if matches!(ct_event, Event::Resize(_, _)) {
                    pixel_cell = None;
                    // Moving a pane between windows always resizes it, so this
                    // is the one signal that fires even while we are hidden.
                    my_window_id = tmux_window_id(&my_pane_id);
                    if let Some(ref snap) = last_snapshot {
                        window_active = window_is_active(&my_window_id, &snap.state.active_window);
                    }
                }
                let Some(ref snap) = last_snapshot else {
                    // Connecting / proto-mismatch screen. The input state
                    // machine needs a snapshot, but quit must work regardless
                    // or the pane can only be killed from outside.
                    if is_quit_event(&ct_event) {
                        break;
                    }
                    needs_draw = true;
                    continue;
                };
                if matches!(ct_event, Event::FocusGained) {
                    logos_sent = false;
                }
                let is_resize = matches!(ct_event, Event::Resize(_, _));
                let results = input_state.handle_event(&ct_event, snap);
                // Events that changed nothing (mouse move, an unbound key) must
                // not force a full re-render; a resize always must.
                needs_draw = is_resize || results.iter().any(|r| !matches!(r, InputResult::None));
                for result in results {
                    match result {
                        InputResult::Quit => {
                            let _ = stop_tx.send(());
                            return Ok(());
                        }
                        InputResult::Intent(intent) => {
                            let _ = intent_tx.send(intent);
                        }
                        InputResult::Redraw | InputResult::None => {}
                    }
                }
            }
        }
    }

    let _ = stop_tx.send(());
    let _ = intent_tx;

    Ok(())
}

/// True when we've waited past the deadline with nothing to show. A fatal
/// screen counts as something to show: it stays up until the user quits or
/// `qflow reload` respawns the pane.
fn give_up_waiting(
    last_snapshot: &Option<state::StateSnapshot>,
    fatal: &Option<String>,
    deadline: Instant,
) -> bool {
    last_snapshot.is_none() && fatal.is_none() && Instant::now() > deadline
}

/// Quit keys recognised before the first snapshot: `q` and Ctrl+C, matching
/// the bindings the full input state machine uses once a snapshot exists.
fn is_quit_event(ev: &crossterm::event::Event) -> bool {
    use crossterm::event::{Event, KeyCode, KeyEventKind, KeyModifiers};
    let Event::Key(key) = ev else { return false };
    if key.kind == KeyEventKind::Release {
        return false;
    }
    match key.code {
        KeyCode::Char('q') => true,
        KeyCode::Char('c') => key.modifiers.contains(KeyModifiers::CONTROL),
        _ => false,
    }
}

fn compute_body_height(total: usize, has_search: bool, footer_rows: usize) -> usize {
    let mut h = total;
    if has_search {
        h = h.saturating_sub(1);
    }
    h = h.saturating_sub(footer_rows);
    h.max(1)
}

/// Account row: which login the fleet is running on, and as whom. Drops detail
/// as the sidebar narrows; an unknown method (no daemon info) renders nothing.
fn build_auth_row(auth: &state::AuthInfo, width: usize, theme: &Theme) -> Vec<Span<'static>> {
    // Narrower than this the row is the icon plus a couple of letters: it costs
    // a body line and says nothing, so skip it.
    const MIN_WIDTH: usize = 12;
    if auth.method.is_empty() || width < MIN_WIDTH {
        return Vec::new();
    }
    // "(env)" because an env key is only what this machine is configured with:
    // Claude Code still bills the subscription until the user approves the key.
    let method_label = match auth.method.as_str() {
        "api" => "api key (env)",
        other => other,
    };
    let who = if auth.email.is_empty() {
        method_label.to_string()
    } else {
        auth.email.clone()
    };

    let mut tail = String::new();
    if !auth.org.is_empty() {
        tail.push_str(&format!(" \u{2502} {}", auth.org));
    }
    let plan = if auth.tier.is_empty() {
        method_label.to_string()
    } else {
        format!("{} {}", auth.tier, method_label)
    };

    let icon = "\u{f007} ";
    let full = format!("{icon}{who}{tail} \u{2502} {plan}");
    let med = format!("{icon}{who} \u{2502} {plan}");
    let text = if visible_width(&full) <= width {
        full
    } else if visible_width(&med) <= width {
        med
    } else {
        truncate_to_width(&format!("{icon}{who}"), width)
    };
    vec![Span::styled(text, Style::default().fg(theme.lavender))]
}

const WATCH_EVERY: Duration = Duration::from_millis(4500);
const CONFIG_DISPLAY_LEN: usize = 8;

struct FooterInfo {
    rows: Vec<Vec<Span<'static>>>,
    config_col: usize,
}

fn build_footer(
    usage: &state::UsagePeriods,
    panes_total: usize,
    panes_busy: usize,
    width: usize,
    theme: &Theme,
) -> FooterInfo {
    let mut rows = usage_table(usage, width, theme);
    let (status_spans, config_col) = build_status_row(panes_total, panes_busy, width, theme);
    rows.push(status_spans);
    FooterInfo { rows, config_col }
}

const COL_GAP: usize = 2;

fn usage_table(
    usage: &state::UsagePeriods,
    width: usize,
    theme: &Theme,
) -> Vec<Vec<Span<'static>>> {
    if usage.updated.is_empty() {
        return Vec::new();
    }
    let cells: Vec<[(&str, String); 5]> = [("7d", &usage.last7), ("30d", &usage.last30)]
        .iter()
        .map(|(label, s)| {
            [
                ("", label.to_string()),
                ("\u{2191}", short_tokens(s.input_tokens + s.cache_create)),
                ("\u{27F3}", short_tokens(s.cache_read)),
                ("\u{2193}", short_tokens(s.output_tokens)),
                ("$", cost_text(s.cost_usd)),
            ]
        })
        .collect();

    let col_width = |i: usize| {
        cells
            .iter()
            .map(|c| visible_width(c[i].0) + visible_width(&c[i].1))
            .max()
            .unwrap_or(0)
    };
    let widths: Vec<usize> = (0..5).map(col_width).collect();
    let table_width =
        |cols: usize| widths[..cols].iter().sum::<usize>() + COL_GAP * cols.saturating_sub(1);

    let cols = (2..=5)
        .rev()
        .find(|&c| table_width(c) <= width)
        .unwrap_or(2);
    let styles = [
        Style::default().fg(theme.dim),
        Style::default().fg(theme.blue),
        Style::default().fg(theme.peach),
        Style::default().fg(theme.lavender),
        Style::default().fg(theme.green),
    ];

    let gaps = cols - 1;
    let slack = width.saturating_sub(widths[..cols].iter().sum::<usize>());
    let gap_base = (slack / gaps).max(COL_GAP);
    let gap_extra = if slack / gaps >= COL_GAP {
        slack % gaps
    } else {
        0
    };

    cells
        .iter()
        .map(|row| {
            let mut spans = Vec::new();
            for i in 0..cols {
                if i > 0 {
                    let gap = gap_base + usize::from(i <= gap_extra);
                    spans.push(Span::raw(" ".repeat(gap)));
                }
                let (prefix, value) = (&row[i].0, &row[i].1);
                let pad = widths[i].saturating_sub(visible_width(prefix) + visible_width(value));
                // pad goes between prefix and value: right-aligning the whole cell
                // slides the ↑/↓/$ glyph out of its column
                let text = if i == 0 {
                    format!("{prefix}{value}{}", " ".repeat(pad))
                } else {
                    format!("{prefix}{}{value}", " ".repeat(pad))
                };
                spans.push(Span::styled(text, styles[i]));
            }
            spans
        })
        .collect()
}

fn cost_text(cost: f64) -> String {
    if cost < 100.0 {
        format!("{cost:.2}")
    } else {
        format!("{cost:.0}")
    }
}

// config_col must be columns, not bytes: clicks right of it open the config menu
fn build_status_row(
    panes_total: usize,
    panes_busy: usize,
    width: usize,
    theme: &Theme,
) -> (Vec<Span<'static>>, usize) {
    let config_span = Span::styled("\u{2699} Config", theme.config_btn);
    if width < CONFIG_DISPLAY_LEN {
        return (vec![config_span], 0);
    }

    let counts = format!("{panes_busy}/{panes_total} busy");
    let counts_style = if panes_busy > 0 {
        Style::default().fg(theme.yellow)
    } else {
        Style::default().fg(theme.dim)
    };
    let mut spans: Vec<Span<'static>> = Vec::new();
    let mut used = 0;
    if visible_width(&counts) + 1 + CONFIG_DISPLAY_LEN <= width {
        used = visible_width(&counts);
        spans.push(Span::styled(counts, counts_style));
    }

    let config_col = width - CONFIG_DISPLAY_LEN;
    spans.push(Span::raw(" ".repeat(config_col - used)));
    spans.push(config_span);
    (spans, config_col)
}

fn short_tokens(n: i64) -> String {
    let (value, unit) = if n >= 1_000_000_000 {
        (n as f64 / 1e9, "B")
    } else if n >= 1_000_000 {
        (n as f64 / 1e6, "M")
    } else if n >= 1_000 {
        (n as f64 / 1e3, "K")
    } else {
        return format!("{n}");
    };
    if value < 10.0 {
        format!("{value:.1}{unit}")
    } else {
        format!("{value:.0}{unit}")
    }
}

fn tmux_pane_id() -> String {
    std::env::var("TMUX_PANE").unwrap_or_default()
}

/// Whether this pane's window is the one the user is looking at. An unknown id
/// on either side means we cannot tell, and a frozen sidebar is worse than a
/// redundant redraw, so assume visible.
fn window_is_active(my_window_id: &str, active_window: &str) -> bool {
    my_window_id.is_empty() || active_window.is_empty() || active_window == my_window_id
}

fn tmux_window_id(pane_id: &str) -> String {
    if pane_id.is_empty() {
        return String::new();
    }
    std::process::Command::new("tmux")
        .args(["display-message", "-p", "-t", pane_id, "#{window_id}"])
        .output()
        .ok()
        .and_then(|o| {
            if o.status.success() {
                Some(String::from_utf8_lossy(&o.stdout).trim().to_string())
            } else {
                None
            }
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{
        CONFIG_DISPLAY_LEN, Theme, build_auth_row, build_footer, compute_body_height, short_tokens,
        state, window_is_active,
    };
    use crate::ui::text::visible_width;

    fn usage() -> state::UsagePeriods {
        state::UsagePeriods {
            today: stats(2_194, 609_654, 4_233_056, 136_997_416, 66.12),
            last7: stats(268_790, 10_820_870, 65_650_948, 2_278_504_621, 1092.79),
            last30: stats(738_745, 42_338_774, 250_804_486, 8_158_807_350, 6116.73),
            updated: "2026-08-16T23:32:33+07:00".to_string(),
        }
    }

    fn stats(input: i64, output: i64, create: i64, read: i64, cost: f64) -> state::UsageStats {
        state::UsageStats {
            input_tokens: input,
            output_tokens: output,
            cache_create: create,
            cache_read: read,
            cost_usd: cost,
            ..Default::default()
        }
    }

    fn footer_text(width: usize) -> Vec<String> {
        build_footer(&usage(), 12, 3, width, &Theme::new())
            .rows
            .iter()
            .map(|spans| spans.iter().map(|s| s.content.to_string()).collect())
            .collect()
    }

    fn auth() -> state::AuthInfo {
        state::AuthInfo {
            method: "sub".to_string(),
            email: "user@example.com".to_string(),
            org: "ACME".to_string(),
            tier: "max5x".to_string(),
        }
    }

    fn auth_text(a: &state::AuthInfo, width: usize) -> String {
        build_auth_row(a, width, &Theme::new())
            .iter()
            .map(|s| s.content.to_string())
            .collect()
    }

    #[test]
    fn auth_row_full_width_shows_org_and_plan() {
        let text = auth_text(&auth(), 60);
        assert!(text.contains("user@example.com"));
        assert!(text.contains("ACME"));
        assert!(text.contains("max5x sub"));
    }

    #[test]
    fn auth_row_drops_org_then_plan_as_width_shrinks() {
        let med = auth_text(&auth(), 32);
        assert!(!med.contains("ACME"));
        assert!(med.contains("max5x sub"));

        let narrow = auth_text(&auth(), 20);
        assert!(!narrow.contains("max5x"));
        assert!(narrow.contains("user@"));
    }

    #[test]
    fn auth_row_empty_without_method() {
        assert!(build_auth_row(&state::AuthInfo::default(), 60, &Theme::new()).is_empty());
    }

    #[test]
    fn auth_row_falls_back_to_method_without_email() {
        let a = state::AuthInfo {
            method: "api".to_string(),
            ..Default::default()
        };
        assert!(auth_text(&a, 60).contains("api key (env)"));
    }

    #[test]
    fn auth_row_empty_when_too_narrow_for_any_text() {
        assert!(build_auth_row(&auth(), 1, &Theme::new()).is_empty());
    }

    #[test]
    fn body_height_reserves_one_line_per_footer_row() {
        assert_eq!(compute_body_height(20, false, 0), 20);
        assert_eq!(compute_body_height(20, false, 2), 18);
        assert_eq!(compute_body_height(20, true, 2), 17);
        // A sidebar too short for its own chrome still draws one body line.
        assert_eq!(compute_body_height(2, true, 2), 1);
    }

    #[test]
    fn footer_has_token_cost_and_pane_rows() {
        let rows = footer_text(48);
        assert_eq!(rows.len(), 3);
        assert!(rows[0].starts_with("7d "));
        assert!(rows[0].contains("66M"));
        assert!(rows[0].contains("2.3B"));
        assert!(rows[0].contains("11M"));
        assert!(rows[0].contains("1093"));
        assert!(rows[1].starts_with("30d"));
        assert!(rows[1].contains("\u{2191}252M"));
        assert!(rows[1].contains("\u{27F3}8.2B"));
        assert!(rows[1].contains("\u{2193}42M"));
        assert!(rows[1].contains("$6117"));
        assert!(rows[2].contains("3/12 busy"));
        assert!(rows[2].contains("Config"));
    }

    #[test]
    fn footer_rows_never_exceed_width() {
        for width in [20, 24, 32, 40, 48, 80] {
            for row in footer_text(width) {
                assert!(visible_width(&row) <= width, "width {width}: {row}");
            }
        }
    }

    #[test]
    fn table_columns_line_up_across_periods() {
        let rows = footer_text(48);
        let col = |row: &str, needle: &str| row.find(needle).map(|i| row[..i].chars().count());
        assert_eq!(col(&rows[0], "\u{27F3}"), col(&rows[1], "\u{27F3}"));
        assert_eq!(col(&rows[0], "\u{2193}"), col(&rows[1], "\u{2193}"));
        assert_eq!(col(&rows[0], "$"), col(&rows[1], "$"));
    }

    #[test]
    fn table_fills_the_pane_width() {
        for width in [40, 48, 80] {
            assert_eq!(visible_width(&footer_text(width)[0]), width);
        }
    }

    #[test]
    fn table_drops_columns_right_to_left_as_width_shrinks() {
        let med = footer_text(28);
        assert!(!med[0].contains('$'));
        assert!(med[0].contains("\u{2193}"));

        let narrow = footer_text(18);
        assert!(!narrow[0].contains("\u{2193}"));
        assert!(narrow[0].contains("\u{27F3}"));

        let tiny = footer_text(12);
        assert!(!tiny[0].contains("\u{27F3}"));
        assert!(tiny[0].contains("\u{2191}"));
    }

    #[test]
    fn config_button_sits_at_the_right_edge() {
        let fi = build_footer(&usage(), 12, 3, 48, &Theme::new());
        assert_eq!(fi.config_col, 48 - CONFIG_DISPLAY_LEN);
    }

    #[test]
    fn footer_without_usage_keeps_only_the_pane_row() {
        let fi = build_footer(&state::UsagePeriods::default(), 0, 0, 48, &Theme::new());
        assert_eq!(fi.rows.len(), 1);
    }

    #[test]
    fn short_tokens_scales_past_a_billion() {
        assert_eq!(short_tokens(8_158_807_350), "8.2B");
        assert_eq!(short_tokens(136_997_416), "137M");
        assert_eq!(short_tokens(4_233_056), "4.2M");
        assert_eq!(short_tokens(609_654), "610K");
        assert_eq!(short_tokens(42), "42");
    }

    #[test]
    fn active_when_ids_match() {
        assert!(window_is_active("@3", "@3"));
    }

    #[test]
    fn inactive_when_ids_differ() {
        assert!(!window_is_active("@3", "@4"));
    }

    #[test]
    fn active_when_either_id_is_unknown() {
        assert!(window_is_active("", "@4"));
        assert!(window_is_active("@3", ""));
    }
}
