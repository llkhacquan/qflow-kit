import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea } from "gpui-base";
import { CARD_TIP, PART_TIP, LINK_ICON, STATUS_GLYPH, STATUS_TIP, STATUS_TONE, THREAD_SHOWN, ageLabel, askedTip, autoLeft, cardFiles, chipLabels, foldTip, isFresh, kvRow, linkKind, leanOf, linkTip, listOf, openTip, panelIcon, pendingText, prTip, progressParts, spinSpot, STRIP_SHOWN, stripLinks, toneColor, viewModule, viewOf } from "./format.js";
import { VIEWS } from "./views/index.js";
import { actionTip, tip } from "./views/kit.js";

export const MONO = "JetBrains Mono";

function button(t, id, label, { primary = false, disabled = false, onClick, grow = false, tip: text = "", icon = "", maxW = 0 } = {}) {
  const el = h_flex().min_h(24).px(8).py(3).gap(6).items_center().rounded(6).border_1()
    .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12)
    .when(grow, (el) => el.w_full())
    .when(!grow, (el) => el.flex_none())
    .when(disabled, (el) => el.opacity(0.45))
    .when(maxW > 0, (el) => el.max_w(maxW))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onClick))
    .children(Array.isArray(label) ? label : [label]);
  return tip(t, el, id, text, { icon, fit: (p) => (grow ? p.w_full() : p.flex_none()) });
}

const answerTip = (id, n, opt) => `Answer ${id} with option ${n}: ${opt}`;

const idPill = (id, color) => div().px(6).h(18).flex().items_center().rounded(5).bg(color).text_color("#17191dff").text_size(11).font_semibold().child(id);

const foldBox = (t, id, part, folded, toggle) => tip(t, div().flex_none().size(18).flex().items_center().justify_center().rounded(3).border_1()
  .border_color(t.border).bg(t.raised).text_size(11).font_semibold().text_color(folded ? t.muted : t.foreground)
  .cursor_pointer().hover((s) => s.opacity(0.85))
  .on_click((_e, cx) => {
    cx.stop_propagation();
    toggle(cx);
  })
  .child(folded ? "+" : "\u2212"), id, foldTip(part, folded), { fit: (p) => p.flex_none() });

export function header(t, sec, onFocus) {
  const part = PART_TIP[sec.follower ? "follower" : "session"];
  return h_flex().id(`qb-h-${sec.key}`).pt(10).pb(2).gap(8).items_center().min_w(0)
    .child(tip(t, div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(sec.follower ? t.ansi4 : t.foreground)
      .when(Boolean(onFocus), (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onFocus))
      .child(sec.title), `qb-ht-${sec.key}`, onFocus ? `${part}. ${CARD_TIP.focus}` : part, { fit: (p) => p.flex_1().min_w(0) }))
    .when(sec.open > 0, (el) => el.child(tip(t, div().flex_none().text_size(11).font_semibold().text_color(t.blocked).child(`${sec.open} open`), `qb-ho-${sec.key}`, openTip(sec.open), { fit: (p) => p.flex_none() })))
    .child(foldBox(t, `qb-hf-${sec.key}`, sec.follower ? "follower" : "session", sec.folded, sec.toggle));
}

export function partBar(t, id, part, label, folded, toggle, tone) {
  return tip(t, h_flex().mt(8).min_h(22).gap(6).items_center().min_w(0)
    .child(h_flex().flex_none().max_w_full().gap(6).items_center().overflow_hidden().text_size(10.5).font_semibold().text_color(tone ?? t.muted).children(Array.isArray(label) ? label : [label]))
    .child(div().flex_1().min_w(8).h(1).bg(t.border))
    .child(foldBox(t, `${id}-f`, part, folded, toggle)), id, PART_TIP[part], { area: true, fit: (p) => p.w_full().min_w(0) });
}

export function questionLine(t, sid, q, ui) {
  const k = `qb-${sid.slice(0, 8)}-${q.id}-line`;
  const lean = leanOf(q);
  const text = div().flex_1().min_w(0).truncate().child(q.text ?? "");
  return h_flex().id(k).mt(4).gap(6).items_center().min_w(0).font_family(MONO).text_size(12).text_color(t.foreground)
    .child(idPill(q.id, ui.follower ? t.ansi4 : t.blocked))
    .child(typeof ui.expand === "function" ? tip(t, text.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => ui.expand(cx)), `${k}-x`, CARD_TIP.expand, { fit: (p) => p.flex_1().min_w(0) }) : text)
    .when(Boolean(lean), (el) => el.child(button(t, `${k}-lean`, `${lean?.n} ${lean?.label}`, { primary: true, disabled: ui.locked, tip: CARD_TIP.lean, onClick: (_e, cx) => ui.press(cx, "option", lean.n) })));
}

export function foldedLine(t, text) {
  return div().pt(2).min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.muted).child(text);
}

export function meta(t, key, m) {
  const pr = m.pr;
  const row = h_flex().gap(8).items_center().min_w(0)
    .when(Boolean(m.branch), (el) => el.child(tip(t, h_flex().gap(4).items_center().min_w(0)
      .child(svg("mods/qboard/git-branch.svg").size(11).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().child(m.branch ?? "")), `qb-br-${key}`, CARD_TIP.branch, { icon: "mods/qboard/git-branch.svg", fit: (p) => p.min_w(0) })))
    .when(Boolean(pr), (el) => el.child(tip(t, h_flex().flex_none().h(20).px(4).rounded(4).gap(4).items_center()
      .cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(() => m.openPr())
      .child(svg("mods/qboard/git-pull-request.svg").size(11).flex_none().text_color(t.dim))
      .child(`#${pr?.n} ${pr?.label}`), `qb-pr-${key}`, prTip(pr), { icon: "mods/qboard/git-pull-request.svg", fit: (p) => p.flex_none() })));
  return tip(t, v_flex().gap(2).pb(2).min_w(0).font_family(MONO).text_size(11).text_color(t.dim)
    .when(Boolean(m.branch || pr), (el) => el.child(row))
    .when(Boolean(m.done), (el) => el.child(div().min_w(0).child(`done means ${m.done}`))), `qb-m-${key}`, PART_TIP.meta, { area: true, fit: (p) => p.w_full().min_w(0) });
}

export function card(t, sid, q, ui) {
  const k = `qb-${sid.slice(0, 8)}-${q.id}`;
  const off = ui.locked;
  const queued = pendingText(q);
  const edge = ui.follower ? t.ansi4 : t.blocked;
  const options = (q.options ?? []).map((opt, i) => {
    const n = i + 1;
    const lean = q.lean === n;
    const label = [
      div().flex_none().text_color(lean ? t.solid_foreground : t.muted).child(String(n)),
      div().flex_1().min_w(0).child(opt),
    ];
    if (lean) label.push(div().flex_none().text_size(10.5).italic().child("recommended"));
    return v_flex().gap(2)
      .child(button(t, `${k}-o${n}`, label, { primary: lean, disabled: off, grow: true, tip: lean ? CARD_TIP.lean : answerTip(q.id, n, opt), onClick: (_e, cx) => ui.press(cx, "option", n) }))
      .when(Boolean(q.notes?.[i]), (el) => el.child(div().pl(8).text_size(11).text_color(t.muted).child(q.notes[i])));
  });
  const files = cardFiles(q, ui.files);
  const thread = (q.thread ?? []).slice(-THREAD_SHOWN);
  const age = ageLabel(q.at, ui.now);

  return v_flex().id(k).mt(8).p(8).gap(8).rounded(8).border_1().border_color(off ? t.border : edge).bg(t.background)
    .when(ui.follower, (el) => el.opacity(0.85))
    .font_family(MONO).text_size(12).text_color(t.foreground)
    .child(h_flex().gap(6).items_center().child(idPill(q.id, edge))
      .when(age !== "", (el) => el.child(tip(t, div().text_size(11).text_color(t.dim).child(`· ${age}`), `${k}-age`, askedTip(age))))
      .when(off && queued === null, (el) => el.child(tip(t, div().text_size(11).italic().text_color(t.muted).child("sent, waiting"), `${k}-sent`, CARD_TIP.sent)))
      .when(queued !== null, (el) => el.child(tip(t, div().flex_1().min_w(0).truncate().text_size(11).italic().text_color(t.muted).child(`queued: ${queued}, sends after the turn`), `${k}-queued`, CARD_TIP.queued, { fit: (p) => p.flex_1().min_w(0) })))
      .when(typeof ui.fold === "function", (el) => el.child(div().flex_1()).child(button(t, `${k}-fold`, "Fold", { tip: CARD_TIP.fold, onClick: (_e, cx) => ui.fold(cx) }))))
    .child(div().font_semibold().child(q.text ?? ""))
    .when(Boolean(q.context), (el) => el.child(div().min_w(0).pl(8).border_l(2).border_color(t.blocked).text_size(11.5).text_color(t.muted).child(q.context)))
    .when(Boolean(q.autoAt && q.lean), (el) => el.child(div().text_size(11).text_color(t.blocked).child(`Option ${q.lean} runs in ${autoLeft(q, ui.now)} min if no answer`)))
    .when(files.length > 0, (el) => el.child(h_flex().flex_wrap().gap(8).children(files.map((f, i) =>
      button(t, `${k}-f${i}`, [svg("mods/qboard/file-text.svg").size(13).flex_none(), div().min_w(0).truncate().child(f.label)], { tip: `Open ${f.abs}`, icon: "mods/qboard/file-text.svg", onClick: () => ui.open(f.abs) })))))
    .children(options)
    .children(thread.map((m) => h_flex().gap(6).items_start().text_size(11.5)
      .child(div().flex_none().font_semibold().text_color(m.who === "user" ? t.ansi4 : t.ansi2).child(m.who === "user" ? "you" : "claude"))
      .child(div().flex_1().min_w(0).text_color(t.muted).child(m.text ?? ""))))
    .when(!off && Boolean(ui.input), (el) => el.child(h_flex().gap(8).items_end()
      .child(Textarea.new(ui.input).flex_1().min_w(0).min_h(26).px(6).py(3).rounded(6).border_1().border_color(t.input).bg(t.surface).text_size(12))
      .child(button(t, `${k}-send`, "Answer", { tip: CARD_TIP.send, onClick: (_e, cx) => ui.press(cx, "text") }))
      .child(button(t, `${k}-ask`, "Ask Claude", { tip: CARD_TIP.ask, onClick: (_e, cx) => ui.press(cx, "ask") }))))
    .child(h_flex().gap(8)
      .child(button(t, `${k}-later`, "Later", { disabled: off, tip: CARD_TIP.later, onClick: (_e, cx) => ui.press(cx, "later") }))
      .child(button(t, `${k}-skip`, "Skip", { disabled: off, tip: CARD_TIP.skip, onClick: (_e, cx) => ui.press(cx, "skip") }))
      .child(button(t, `${k}-explain`, "Explain", { disabled: off, tip: CARD_TIP.explain, onClick: (_e, cx) => ui.press(cx, "explain") }))
      .child(button(t, `${k}-discuss`, "Discuss", { disabled: off, tip: CARD_TIP.discuss, onClick: (_e, cx) => ui.press(cx, "discuss") })));
}

export function laterLine(t, sid, qs, ui) {
  const k = `qb-${sid.slice(0, 8)}-later`;
  return h_flex().id(k).mt(8).gap(6).flex_wrap().items_center().min_w(0).font_family(MONO).text_size(11).text_color(t.muted)
    .child(div().flex_none().child("later:"))
    .children(qs.map((q) => tip(t, div().id(`${k}-${q.id}`).flex_none().px(6).h(18).flex().items_center().rounded(5).border_1().border_color(t.border)
      .text_color(t.foreground).cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => ui.unpark(cx, q.id))
      .child(q.id), `${k}-${q.id}-t`, CARD_TIP.unpark, { fit: (p) => p.flex_none() })));
}

export function autoRow(t, sid, q, ui) {
  const k = `qb-${sid.slice(0, 8)}-${q.id}-auto`;
  const n = q.answer?.option ?? 0;
  return h_flex().id(k).mt(8).p(8).gap(6).items_center().rounded(8).border_1().border_color(t.ansi2).bg(t.background)
    .font_family(MONO).text_size(12).text_color(t.foreground)
    .child(idPill(q.id, ui.follower ? t.ansi4 : t.ansi2))
    .child(tip(t, v_flex().flex_1().min_w(0)
      .child(div().truncate().child(`Auto picked ${n}: ${q.options?.[n - 1] ?? ""}`))
      .child(div().truncate().text_size(11).text_color(t.muted).child(q.text ?? "")), `${k}-q`, q.text ?? "", { fit: (p) => p.flex_1().min_w(0) }))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(ageLabel(q.answer?.at, ui.now)))
    .child(button(t, `${k}-undo`, "Undo", { disabled: ui.locked, tip: CARD_TIP.undo, onClick: (_e, cx) => ui.undo(cx) }))
    .child(tip(t, div().id(`${k}-dismiss`).flex_none().size(18).flex().items_center().justify_center().rounded_full()
      .when(ui.locked, (el) => el.opacity(0.4))
      .when(!ui.locked, (el) => el.cursor_pointer().hover((s) => s.bg(t.input)).on_click((_e, cx) => ui.dismiss(cx)))
      .child(svg("mods/qboard/x.svg").size(10).text_color(t.muted)), `${k}-dismiss-t`, CARD_TIP.dismiss, { fit: (p) => p.flex_none() }));
}

const linkIcon = (l) => `mods/qboard/${LINK_ICON[linkKind(l.target)]}.svg`;

export function linkButton(t, id, l, ui) {
  const showX = typeof ui.remove === "function" && ui.showX !== false;
  const chip = h_flex().id(id).flex_none().max_w(200).h(22).pl(6).pr(showX ? 2 : 8).gap(5).items_center().rounded_full().border_1()
    .border_color(t.input).bg(t.raised).text_size(11.5).text_color(t.foreground)
    .when(typeof ui.hover === "function", (el) => el.on_hover((on, cx) => ui.hover(id, on, cx)))
    .child(tip(t, h_flex().min_w(0).gap(5).items_center().cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => {
      cx.stop_propagation();
      ui.open(l.target);
    })
      .child(svg(linkIcon(l)).size(12).flex_none())
      .child(div().min_w(0).truncate().child(ui.label ?? l.label ?? ""))
      .when(ui.fresh === true, (el) => el.child(div().flex_none().size(6).rounded_full().bg(t.accent))), `${id}-o`, linkTip(l, ui.home), { icon: linkIcon(l), fit: (p) => p.min_w(0) }))
    .when(showX, (el) => el.child(tip(t, div().flex_none().size(16).flex().items_center().justify_center().rounded_full().cursor_pointer().hover((s) => s.bg(t.input))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        ui.remove(cx, l);
      })
      .child(svg("mods/qboard/x.svg").size(9).text_color(t.muted)), `${id}-x`, CARD_TIP.unlink, { fit: (p) => p.flex_none() })));
  return chip;
}

export function moreChip(t, id, text, tipText, toggle) {
  return tip(t, h_flex().flex_none().h(22).px(8).items_center().rounded_full().border_1().border_color(t.border).text_size(11).text_color(t.dim)
    .cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => {
      cx.stop_propagation();
      toggle(cx);
    })
    .child(text), id, tipText, { fit: (p) => p.flex_none() });
}

export function linkStrip(t, sid, links, ui) {
  const k = `qb-${sid.slice(0, 8)}`;
  const { shown, more } = stripLinks(links, ui.now, ui.expanded);
  const labels = chipLabels(shown);
  const id = (l) => `${k}-lk-${l.target}`;
  return v_flex().id(`${k}-links`).mt(6).gap(4).min_w(0)
    .child(h_flex().flex_wrap().gap(6).min_w(0)
      .children(shown.map((l, i) => linkButton(t, id(l), l, {
        home: ui.home,
        label: labels[i],
        fresh: isFresh(l, ui.now),
        open: ui.open,
        remove: ui.remove,
        showX: ui.expanded || ui.hovered === id(l),
        hover: ui.hover,
      })))
      .when(more > 0, (el) => el.child(moreChip(t, `${k}-lk-more`, `+${more}`, CARD_TIP.moreLinks, ui.toggle)))
      .when(ui.expanded && shown.length > STRIP_SHOWN, (el) => el.child(moreChip(t, `${k}-lk-less`, "less", CARD_TIP.lessLinks, ui.toggle))))
    .when(Boolean(ui.removed), (el) => el.child(h_flex().gap(6).items_center().text_size(11)
      .child(div().flex_1().min_w(0).truncate().italic().text_color(t.muted).child(`removed ${ui.removed?.label ?? ""}`))
      .child(button(t, `${k}-undo`, "Undo", { tip: CARD_TIP.relink, onClick: (_e, cx) => ui.undo(cx) }))));
}

const BAR_W = 120;
const RUNNER_W = 30;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function styled(el, t, x, base) {
  const st = x?.style ?? {};
  return el.text_color(toneColor(t, x?.tone, base))
    .when(st.mono === true, (e) => e.font_family(MONO))
    .when(st.weight === "bold", (e) => e.font_semibold())
    .when(st.italic === true, (e) => e.italic())
    .when(st.dim === true, (e) => e.opacity(0.6));
}

function iconOf(t, name, color) {
  const file = panelIcon(name);
  return file ? svg(`mods/qboard/${file}.svg`).size(11).flex_none().text_color(color) : null;
}

const glyph = (t, status, spin, id) => tip(t, div().flex_none().text_color(toneColor(t, STATUS_TONE[status], t.dim))
  .map((el) => (spin ? el.frames(SPINNER, 90) : el.child(STATUS_GLYPH[status] ?? "·"))), id, Object.hasOwn(STATUS_TIP, status ?? "") ? STATUS_TIP[status] : "", { fit: (p) => p.flex_none() });

const withIcon = (t, x, color, el) => {
  const icon = iconOf(t, x?.icon, color);
  return icon ? [icon, el] : [el];
};

const pill = (t, it, ui, statusGlyph = null) => h_flex().px(6).h(18).gap(4).items_center().rounded(5).bg(t.raised).text_size(11)
  .when(Boolean(it?.status) && statusGlyph !== null, (el) => el.child(statusGlyph))
  .children(withIcon(t, it, t.dim, styled(div(), t, it, ui.base).child(String(it?.text ?? ""))));

const PANEL_KINDS = {
  steps: (t, k, sec, ui) => v_flex().gap(2).children(listOf(sec.items).map((it, j) => h_flex().gap(6).items_center().min_w(0)
    .child(glyph(t, it?.status, ui.spin === `${ui.at}/${j}`, `${k}-g${ui.at}-${j}`))
    .children(withIcon(t, it, t.dim, styled(div().min_w(0).truncate(), t, it, ui.base).child(String(it?.label ?? "")))))),
  kv: (t, k, sec, ui) => v_flex().gap(2).children(listOf(sec.rows).map(kvRow).filter(Boolean).map((r) => h_flex().gap(8).min_w(0)
    .child(div().flex_none().text_color(t.dim).child(r.key))
    .child(styled(div().flex_1().min_w(0).truncate(), t, { tone: r.tone }, ui.base).child(r.value)))),
  text: (t, k, sec, ui) => h_flex().gap(6).items_start().min_w(0).children(withIcon(t, sec, ui.base, div().flex_1().min_w(0).child(String(sec.text ?? "")))),
  badge: (t, k, sec, ui) => h_flex().flex_wrap().gap(4).children(listOf(sec.items).map((it, j) => pill(t, it, ui, glyph(t, it?.status, ui.spin === `${ui.at}/${j}`, `${k}-g${ui.at}-${j}`)))),
  progress: (t, k, sec, ui) => {
    const { fraction, text } = progressParts(sec.value, sec.max, sec.status);
    const isEnded = sec.status === "complete" || sec.status === "error";
    const color = toneColor(t, sec.tone ?? STATUS_TONE[sec.status], t.accent);
    const fill = fraction === null
      ? (ui.spin === `${ui.at}` ? div().absolute().top(0).h_full().w(RUNNER_W).rounded_full().bg(color).loop("left", { from: 0, to: BAR_W - RUNNER_W, period: 1400 }) : null)
      : (fraction > 0 ? div().h_full().rounded_full().bg(color).w(Math.max(3, Math.round(BAR_W * fraction))).transition("width", 400) : null);
    return h_flex().gap(6).items_center().min_w(0)
      .children(withIcon(t, sec, t.dim, div().flex_1().min_w(0).truncate().text_color(ui.base).child(String(sec.label ?? ""))))
      .child(div().relative().flex_none().w(BAR_W).h(5).rounded_full().bg(t.border).when(Boolean(fill), (el) => el.child(fill)))
      .child(div().flex_none().text_size(11).text_color(isEnded ? color : t.dim).child(text));
  },
  actions: (t, k, sec, ui) => h_flex().flex_wrap().gap(8).items_center()
    .when(isObjectLike(sec.pill), (el) => el.child(tip(t, pill(t, sec.pill, ui), `${k}-${sec.id}-pill`, typeof sec.pill.tip === "string" ? sec.pill.tip : "")))
    .children(listOf(sec.buttons).map((b, i) => {
      const label = styled(div(), t, b, ui.base).child(String(b?.label ?? ""));
      const icon = iconOf(t, b?.icon, t.muted);
      const text = typeof b?.tip === "string" && b.tip ? b.tip : actionTip(b?.label, b?.action);
      return button(t, `${k}-${sec.id}-b${i}`, icon ? [icon, label] : label, { disabled: ui.locked(b?.action), tip: text, onClick: (_e, cx) => ui.act(cx, b?.action) });
    })),
};

const isObjectLike = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const unsupported = (t, k, sec) => div().text_color(t.dim).child(`${sec?.type ?? "?"}: unsupported`);

const viewErrors = new Set();
const elementsOf = (v) => listOf(v).filter((x) => x !== null && (typeof x === "object" || typeof x === "function"));

function viewSide(t, k, panel, spin, ui) {
  const name = viewOf(panel);
  const view = viewModule(VIEWS, name);
  if (!view || typeof view.side !== "function") return null;
  const vui = {
    key: k,
    now: ui.now,
    spin: spin === null,
    press: (action, cx) => ui.act(cx, action),
    locked: ui.locked,
    open: ui.open,
    focus: ui.focus,
    get followers() {
      return ui.followers();
    },
    questions: ui.questions ?? [],
    links: ui.links ?? [],
    questionsOf: ui.questionsOf,
    linksOf: ui.linksOf,
    questionCard: ui.questionCard,
    linkButton: ui.linkButton,
    stripOpen: ui.stripOpen,
    toggleStrip: ui.toggleStrip,
    linkStrip: ui.linkStrip,
  };
  const draw = () => elementsOf(view.side(t, panel.data && typeof panel.data === "object" ? panel.data : {}, vui));
  try {
    return ui.claims ? ui.claims.run(draw) : draw();
  } catch (e) {
    if (!viewErrors.has(name)) {
      viewErrors.add(name);
      console.error(`qboard: view ${name} failed, drawing sections: ${e?.stack ?? e}`);
    }
    return null;
  }
}

export function panelLabel(t, sid, panel, spin) {
  const k = `qb-${sid.slice(0, 8)}-panel-bar`;
  return [
    ...(panel.status ? [glyph(t, panel.status, spin, `${k}-g`)] : []),
    div().min_w(0).truncate().child(panel.title || viewOf(panel) || "panel"),
  ];
}

export function panelCard(t, sid, panel, ui) {
  const k = `qb-${sid.slice(0, 8)}-panel`;
  const spin = spinSpot(panel);
  const side = viewSide(t, k, panel, spin, ui);
  const note = viewOf(panel) && !side && !listOf(panel.sections).length ? `view ${viewOf(panel)}` : null;
  return v_flex().id(k).mt(8).p(8).gap(6).rounded(8).border_1().border_color(t.border).bg(t.background)
    .font_family(MONO).text_size(12)
    .children(side ?? [])
    .when(Boolean(note), (el) => el.child(div().text_size(11).text_color(t.dim).child(note ?? "")))
    .children(listOf(panel.sections).map((sec, at) => {
      const kind = Object.hasOwn(PANEL_KINDS, sec?.type) ? PANEL_KINDS[sec.type] : unsupported;
      return styled(div().min_w(0), t, { style: sec?.style }, t.foreground)
        .child(kind(t, k, sec, { ...ui, at, spin, base: toneColor(t, sec?.tone, t.foreground) }));
    }));
}
