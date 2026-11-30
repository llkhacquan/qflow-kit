import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme } from "herdr";
import { TABS, stackActive } from "./format.js";

const STACK = "panel-body";

export default class QPanel extends View {
  render(_cx) {
    const t = theme();
    const active = stackActive(layout(), STACK);
    return h_flex().size_full().px(8).gap(2).items_center().border_b(1).border_color(t.border).text_size(12)
      .children(TABS.map(([id, label]) => {
        const on = id === active;
        return div().id(`qp-${id}`).px(8).h(22).flex().items_center().rounded(5)
          .text_color(on ? t.foreground : t.muted)
          .when(on, (el) => el.bg(t.raised).font_semibold())
          .when(!on, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click(() => run("layout.select", { stack: STACK, child: id })))
          .child(label);
      }))
      .child(div().flex_1())
      .child(div().id("qp-close").w(22).h(22).flex().items_center().justify_center().rounded(5)
        .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("layout.hide", { id: "panel" }))
        .child("×"));
  }
}
