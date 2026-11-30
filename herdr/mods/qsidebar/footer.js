import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { authText, usageRows } from "./format.js";

const MONO = "JetBrains Mono";

function cell(color, prefix, value) {
  return h_flex().flex_1().min_w(0).justify_end().gap(3).text_color(color)
    .child(div().flex_none().child(prefix))
    .child(div().truncate().child(value));
}

export function footer(t, snap, busy, total) {
  const auth = authText(snap.auth);
  const rows = usageRows(snap.usage);
  return v_flex()
    .id("qs-footer")
    .flex_none()
    .px(12)
    .py(6)
    .gap(2)
    .border_t(1)
    .border_color(t.border)
    .text_size(11.5)
    .font_family(MONO)
    .when(Boolean(auth), (el) => el.child(div().truncate().text_color(t.ansi5).child(auth)))
    .children(rows.map((r) => h_flex().gap(10)
      .child(div().w(28).flex_none().text_color(t.dim).child(r.label))
      .child(cell(t.ansi4, "↑", r.input))
      .child(cell(t.ansi3, "⟳", r.cacheRead))
      .child(cell(t.ansi5, "↓", r.output))
      .child(cell(t.ansi2, "$", r.cost))))
    .child(div().text_color(busy > 0 ? t.ansi3 : t.dim).child(`${busy}/${total} busy`));
}
