import { View, div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, checking, exec, readTextFile } from "herdr";
import { QUOTA_FILE, parseQuota, quotaTier, untilLabel } from "./format.js";

const QUOTA_EVERY_MS = 30000;

export default class QStatus extends View {
  init(_props, cx) {
    this.quota = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'printf %s "${TMPDIR:-/tmp}"']).catch(() => null);
      this.quotaPath = `${(r?.stdout || "/tmp").replace(/\/+$/, "")}/${QUOTA_FILE}`;
      await this.loadQuota();
      cx.notify();
    });
    cx.timer.every(QUOTA_EVERY_MS, (cx) => cx.spawn(async (cx) => {
      await this.loadQuota();
      cx.notify();
    }));
  }

  async loadQuota() {
    if (!this.quotaPath) return;
    this.quota = parseQuota(await readTextFile(this.quotaPath).catch(() => null), Date.now());
  }

  quotaBar(t, short, name, q) {
    const color = { green: t.ansi2, yellow: t.ansi3, red: t.ansi1 }[quotaTier(q.pct)];
    const until = untilLabel(q.reset, Date.now());
    return h_flex().id(`quota-${short}`).gap(5).items_center().tooltip(`${name} quota ${q.pct}%${until ? `, resets in ${until}` : ""}`)
      .child(div().text_color(t.dim).child(short))
      .child(div().w(28).h(4).rounded(2).bg(t.border).child(div().w(Math.max(1, Math.round(28 * q.pct / 100))).h_full().rounded(2).bg(color)))
      .child(`${q.pct}%`);
  }

  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const q = this.quota;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/qstatus/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .when(Boolean(q), el => el.child(h_flex().gap(10).items_center()
        .child(image("mods/qstatus/claude.png").w(12).h(12))
        .when(Boolean(q.five), el => el.child(this.quotaBar(t, "5h", "5h", q.five)))
        .when(Boolean(q.week), el => el.child(this.quotaBar(t, "wk", "Week", q.week)))))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
