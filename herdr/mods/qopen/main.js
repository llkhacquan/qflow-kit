import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { exec, home, focused, theme, props, closeOverlay, notify, readTextFile, settings } from "herdr";
import { HEADER, filterRows, isMarkdown, mdBlocks, parseRows, stripAnsi, windowStart } from "./rows.js";

const ROW_H = 26;
const PREVIEW_DELAY_MS = 150;
const SCRIPT = () => `${home()}/.tmux/scripts/fzf-url-copy.sh`;

// herdr-app runs with PATH=/usr/bin:/bin:/usr/sbin:/sbin and /bin/bash is 3.2 (no declare -A)
function script(terminal, args, extraEnv = []) {
  const path = `${home()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
  return exec("/usr/bin/env", [`PATH=${path}`, ...extraEnv, "bash", SCRIPT(), "--herdr", terminal, ...args], { timeout: 20000 })
    .catch((err) => ({ code: -1, stdout: "", stderr: String(err) }));
}

export default class QOpen extends View {
  init(_props, cx) {
    const f = focused();
    this.terminal = f?.shown ?? f?.terminal ?? "";
    this.rows = null;
    this.status = "Scanning…";
    this.at = 0;
    this.start = 0;
    this.listHeight = 400;
    this.previews = new Map();
    this.input = InputState.new({ placeholder: "Filter links…" });
    this.input.on("change", (_e, cx) => {
      this.at = 0;
      this.start = 0;
      cx.notify();
    });
    this.input.on("submit", () => this.pick(""));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    cx.spawn(async (cx) => {
      const r = this.terminal ? await script(this.terminal, ["rows"]) : { code: 1, stdout: "", stderr: "No focused terminal" };
      this.rows = parseRows(r.stdout ?? "");
      if (!this.rows.length) this.status = (r.stderr ?? "").trim() || "Nothing found to open";
      cx.notify();
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(props().overlay);
  }

  visible() {
    return this.rows ? filterRows(this.rows, this.input.value()) : [];
  }

  selected(list) {
    return list.filter((r) => !r.sep)[this.at];
  }

  async pick(key) {
    const row = this.selected(this.visible());
    if (!row || this.picking) return;
    this.picking = true;
    const r = await script(this.terminal, ["open", key, row.kind, row.target]);
    this.close();
    const msg = (r.stderr ?? "").trim();
    if (r.code !== 0) notify({ title: "qopen: open failed", body: msg, level: "error" });
    else if (msg) notify({ title: msg, level: "info" });
  }

  preview(row, cx) {
    if (!row) return null;
    const hit = this.previews.get(row.target);
    if (hit !== undefined) return hit;
    if (this.waiting === row.target) return null;
    this.waiting = row.target;
    this.previewTask?.cancel();
    this.previewTask = cx.timer.after(PREVIEW_DELAY_MS, (cx) => {
      if (this.waiting === row.target) this.loadPreview(row, cx);
    });
    return null;
  }

  loadPreview(row, cx) {
    this.previews.set(row.target, null);
    cx.spawn(async (cx) => {
      let md;
      if (isMarkdown(row)) {
        md = (await readTextFile(row.target).catch(() => null)) ?? "(unreadable)";
      } else {
        const r = await script(this.terminal, ["preview", row.kind, row.target], ["FZF_URL_PREVIEW_MD=1", "FZF_URL_PREVIEW_LINES=400"]);
        md = stripAnsi(r.stdout || r.stderr || row.target);
      }
      this.previews.set(row.target, mdBlocks(md));
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const list = this.visible();
    const pickable = list.filter((r) => !r.sep);
    this.at = Math.max(0, Math.min(this.at, pickable.length - 1));
    const sel = pickable[this.at];
    const size = Math.max(1, Math.floor(this.listHeight / ROW_H));
    const selIndex = list.indexOf(sel);
    this.start = windowStart(this.start, Math.max(0, selIndex), size, list.length);
    const shown = list.slice(this.start, this.start + size);
    if (sel?.target !== this.scrollFor) {
      this.scrollFor = sel?.target;
      this.scroll = 0;
    }
    const blocks = this.preview(sel, cx);
    this.scroll = Math.max(0, Math.min(this.scroll, (blocks?.length ?? 1) - 1));

    const row = (r, i) => {
      if (r.sep) {
        return h_flex().id(`qo-sep-${i}`).h(ROW_H).px(10).items_center().text_size(11).text_color(t.dim).child("pinned links");
      }
      const on = r === sel;
      return h_flex()
        .id(`qo-${i}`)
        .h(ROW_H)
        .px(10)
        .gap(8)
        .rounded(6)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => {
          this.at = pickable.indexOf(r);
          this.pick("");
        })
        .child(div().flex_none().child(r.kind))
        .child(div().flex_none().w(56).text_size(11).text_color(t.dim).child(r.tag))
        .when(!!r.label, (el) => el.child(div().flex_none().max_w(220).truncate().text_color(t.accent).child(r.label)))
        .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(r.target));
    };

    const body = !this.rows || !this.rows.length
      ? div().flex_1().p(12).text_color(t.dim).child(this.status)
      : h_flex()
          .flex_1()
          .min_h(0)
          .gap(10)
          .child(
            v_flex()
              .id("qo-list")
              .w_1_2()
              .flex_none()
              .min_w(0)
              .h_full()
              .overflow_hidden()
              .on_size_change((s, cx) => {
                const h = s.height / settings().zoom;
                if (Math.abs(h - this.listHeight) > 1) {
                  this.listHeight = h;
                  cx.notify();
                }
              })
              .on_scroll_wheel((e, cx) => {
                const step = e.delta.y < 0 ? -1 : e.delta.y > 0 ? 1 : 0;
                this.at = Math.max(0, Math.min(this.at + step, pickable.length - 1));
                cx.notify();
              })
              .justify_end()
              .children(shown.map((r, i) => row(r, this.start + i)).reverse()),
          )
          .child(
            v_flex()
              .id("qo-preview")
              .flex_1()
              .h_full()
              .min_w(0)
              .min_h(0)
              .p(10)
              .rounded(8)
              .border_1()
              .border_color(t.border)
              .overflow_y_scrollbar()
              .text_size(12)
              .gap(8)
              .children(
                !sel ? []
                : !blocks ? [div().text_color(t.dim).child("…")]
                : blocks.slice(this.scroll).map((b, i) => TextView.markdown(`qo-md-${this.scroll + i}-${sel.target}`, b).selectable(true)),
              ),
          );

    return v_flex()
      .id("qopen")
      .size_full()
      .min_h(480)
      .p(14)
      .gap(8)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        const ctrl = e.modifiers?.control;
        if (k === "escape") return this.close();
        if (k === "down" && e.modifiers?.shift) this.scroll += 1;
        else if (k === "down" || (ctrl && k === "n")) this.at = Math.max(this.at - 1, 0);
        else if (k === "up" && e.modifiers?.shift) this.scroll = Math.max(this.scroll - 1, 0);
        else if (k === "up" || (ctrl && k === "p")) this.at = Math.min(this.at + 1, pickable.length - 1);
        else if (ctrl && k === "o") this.pick("ctrl-o");
        else if (ctrl && k === "y") this.pick("ctrl-y");
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(body)
      .child(div().flex_none().text_size(11).text_color(t.dim).truncate().child(HEADER))
      .child(
        h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1().border_color(t.accent).bg(t.background)
          .child(div().text_color(t.dim).child("leader+u"))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
          .child(div().text_size(11).text_color(t.dim).child(this.rows ? `${pickable.length}/${this.rows.filter((r) => !r.sep).length}` : "")),
      );
  }
}
