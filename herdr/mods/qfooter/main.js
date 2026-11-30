import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, theme, updates } from "herdr";

export default class QFooter extends View {
  row(id, icon, label, color, action) {
    const t = theme();
    return h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
      .text_color(color).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .on_click(action).child(svg(`mods/qfooter/${icon}.svg`).size(14)).child(label);
  }
  render(_cx) {
    const t = theme();
    const settings = this.row("settings", "settings", "Settings", t.muted, () => run("app.settings"))
      .when(Boolean(updates().app.ready), (el) => el.child(div().size(6).rounded_full().bg(t.accent)));
    return v_flex().size_full().border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)
      .child(settings)
      .child(this.row("machine", "plus", "Add machine", t.dim, () => run("mod.open", { name: "machine-add" })));
  }
}
