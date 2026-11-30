import { h_flex, v_flex } from "gpui-base";
import { bar, buttons, chip, list, rail, stateTip, steps, str, tip, toneOf } from "./kit.js";

export function model(data) {
  const items = list(data?.items).map((it) => ({ label: str(it?.label), status: str(it?.status) || "pending" }));
  const p = data?.progress && typeof data.progress === "object" ? data.progress : null;
  return {
    items,
    progress: p ? { value: p.value, max: p.max, label: str(p.label) } : null,
    buttons: list(data?.buttons).filter((b) => typeof b?.action === "string"),
  };
}

export function header(t, data, ui) {
  const m = model(data);
  return m.items.length ? [h_flex().gap(4).items_center().min_w(0).overflow_hidden().children(m.items.map((it, i) => tip(t, chip(t, it.label, toneOf(it.status)), `${ui.key}-dc${i}`, stateTip(it.status))))] : [];
}

export function side(t, data, ui) {
  const m = model(data);
  return [v_flex().gap(6).min_w(0)
    .when(m.items.length > 0, (el) => el.child(rail(t, m.items, `demo-${ui.key}`)).child(steps(t, m.items, `demo-${ui.key}`)))
    .when(Boolean(m.progress), (el) => el.child(bar(t, m.progress.value, m.progress.max, { label: m.progress.label, w: 120 })))
    .when(m.buttons.length > 0, (el) => el.child(buttons(t, `demo-${ui.key}`, m.buttons, ui)))];
}
