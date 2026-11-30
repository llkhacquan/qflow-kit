import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, hc, exec, focused, nextCommand, theme, props, closeOverlay, openOverlay, keys, notify, shared, setShared } from "herdr";
import { ACTIVE_KEY, ATTN, COMMON_HINT, action, HELP, helpSections, HINT, LAST_AGENT, NEEDS_YOU, navAction, OPENED_AT_KEY, processNames, OPEN_FORK, PREV_AGENT_KEY, SEND_PREFIX } from "./keys.js";

const DOUBLE_PRESS_MS = 1000;
let keysBound = false;
let current = null;

// the hint bar copy is the one always shown, so it takes the ctrl-h/j/k/l commands from keys.json
async function navigate(command) {
  const f = focused();
  const terminal = f?.shown ?? f?.terminal ?? null;
  const a = navAction(command, terminal ? await foregroundJob(terminal) : []);
  if (!a) return;
  if (a.direction) return run("pane.go", { direction: a.direction });
  const r = await hc(["keys", terminal, a.keys]).catch((err) => ({ code: -1, stderr: String(err) }));
  if (r.code !== 0) notify({ title: `qprefix: ${a.keys} not sent`, body: r.stderr, level: "error" });
}

// hc foreground names only the group leader (git for `git commit`'s vim, zsh for a `$(fzf)` widget) => list the whole group
async function foregroundJob(terminal) {
  const got = await hc(["get", terminal, "--json"]).catch(() => null);
  const pgid = got?.code === 0 ? JSON.parse(got.stdout)?.foreground?.pid : null;
  if (!pgid) return [];
  const r = await exec("/usr/bin/pgrep", ["-l", "-g", String(pgid)]).catch(() => null);
  return r?.code === 0 ? processNames(r.stdout) : [];
}

export default class QPrefix extends View {
  init(_props, cx) {
    if (props()?.help) {
      this.items = helpSections(keys()).flatMap((s) => [{ title: s.title }, ...s.rows.map(([k, line]) => ({ k, line }))]);
      this.top = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
      cx.timer.after(600, () => this.handle.focus());
      return;
    }
    if (!props()?.overlay) {
      cx.spawn(async () => {
        for (;;) navigate(await nextCommand()).catch((err) => notify({ title: "qprefix: pane move failed", body: String(err), level: "error" }));
      });
      return;
    }
    const prev = current;
    const prevOpen = !!prev && !prev.closed && prev.handle.is_focused();
    if (prev && !prev.closed) prev.close();
    current = this;
    setShared(ACTIVE_KEY, true);
    this.handle = cx.focus_handle();
    this.handle.focus();
    const f = focused();
    this.terminal = f?.shown ?? f?.terminal ?? null;
    this.cwd = f?.cwd ?? null;
    if (!keysBound) {
      keysBound = true;
      cx.bind_keys([
        { keystroke: "tab", action: NEEDS_YOU, context: "QPrefix" },
        ...["f12", "ctrl-space"].map((keystroke) => ({ keystroke, action: LAST_AGENT, context: "QPrefix" })),
      ]);
    }
    const now = Date.now();
    const last = shared(OPENED_AT_KEY);
    setShared(OPENED_AT_KEY, now);
    if (prevOpen || (typeof last === "number" && now - last < DOUBLE_PRESS_MS)) {
      this.close();
      this.lastAgent();
    }
  }

  lastAgent() {
    setShared(OPENED_AT_KEY, 0);
    const prev = shared(PREV_AGENT_KEY);
    if (typeof prev === "string") run("pane.focus", { terminal: prev });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    setShared(OPENED_AT_KEY, 0);
    setShared(ACTIVE_KEY, false);
    closeOverlay(props().overlay);
  }

  press(e) {
    if (this.closed || e.is_held) return;
    setShared(OPENED_AT_KEY, 0);
    const a = action(e);
    this.close();
    if (a === SEND_PREFIX) {
      if (this.terminal) this.sendPrefix();
    } else if (a === LAST_AGENT) {
      this.lastAgent();
    } else if (a === HELP) {
      openOverlay({ mod: "qprefix", kind: "dialog", width: 0.7, height: 0.85, props: { help: true } });
    } else if (a === OPEN_FORK) {
      if (this.cwd) this.openFork();
    } else if (a) {
      run(a[0], a[1] ?? {});
    }
  }

  async openFork() {
    const r = await exec("open", ["-a", "Fork", this.cwd]).catch((err) => ({ code: -1, stderr: String(err) }));
    if (r.code !== 0) notify({ title: "qprefix: Fork did not open", body: r.stderr, level: "error" });
  }

  async sendPrefix() {
    const r = await hc(["keys", this.terminal, "ctrl+space"]).catch((err) => ({ code: -1, stderr: String(err) }));
    if (r.code !== 0) notify({ title: "qprefix: ctrl+space not sent", body: r.stderr, level: "error" });
  }

  renderHelp(t) {
    const item = (it, i) => it.title
      ? div().id(`qh-${i}`).pt(i ? 10 : 0).text_size(11).font_semibold().text_color(t.dim).child(it.title)
      : h_flex().id(`qh-${i}`).gap(12).items_start()
        .child(div().flex_none().w(150).text_color(t.accent).child(it.k))
        .child(div().flex_1().min_w(0).text_color(t.foreground).child(it.line));
    return v_flex()
      .id("qprefix-help")
      .track_focus(this.handle)
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const step = { down: 1, j: 1, up: -1, k: -1, pagedown: 10, space: 10, pageup: -10 }[e.key];
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (step) this.top = Math.max(0, Math.min(this.top + step, this.items.length - 1));
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(v_flex().id("qh-list").flex_1().min_h(0).gap(4).overflow_y_scrollbar()
        .children(this.items.slice(this.top).map((it, i) => item(it, this.top + i))))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("↑ ↓ j k scroll   space page down   Esc closes"));
  }

  render(cx) {
    const t = theme();
    if (props()?.help) return this.renderHelp(t);
    if (!props()?.overlay) {
      const active = shared(ACTIVE_KEY) === true;
      return h_flex().size_full().px(14).items_center().gap(10).text_size(12)
        .child(div().font_semibold().text_color(active ? t.accent : t.dim).child("◆"))
        .child(h_flex().flex_1().min_w(0).flex_wrap().gap_x(12).gap_y(2).children((active ? HINT : COMMON_HINT).map(([keys, label]) => h_flex().gap(4).flex_none()
          .child(div().text_color(t.foreground).child(keys))
          .child(div().text_color(t.dim).child(label)))));
    }
    return div()
      .id("qprefix")
      .track_focus(this.handle)
      .key_context("QPrefix")
      .on_action(LAST_AGENT, () => {
        if (this.closed) return;
        this.close();
        this.lastAgent();
      })
      .on_action(NEEDS_YOU, () => {
        if (this.closed) return;
        this.close();
        run(...ATTN);
      })
      .on_mouse_down_out(() => this.close())
      .size_full()
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        this.press(e);
      });
  }
}
