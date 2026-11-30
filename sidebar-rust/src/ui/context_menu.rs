use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::state::FollowerView;
use crate::ui::tuner::CardMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextAction {
    Hide,
    Collapse,
    SetMode(CardMode),
    UnhideAll,
    Settings,
    Separator,
    FollowerView(FollowerView),
}

impl ContextAction {
    pub fn selectable(self) -> bool {
        self != ContextAction::Separator
    }
}

const SEPARATOR: (ContextAction, &str) = (ContextAction::Separator, "");

const MODE_ITEMS: [(ContextAction, &str); 2] = [
    (
        ContextAction::SetMode(CardMode::Bordered),
        "\u{25A1} Bordered",
    ),
    (ContextAction::SetMode(CardMode::Pixel), "\u{25A6} Pixel"),
];

const SETTINGS: (ContextAction, &str) = (ContextAction::Settings, "\u{2699} Settings\u{2026}");

#[derive(Debug, Clone)]
pub struct ContextMenu {
    pub row: u16,
    pub col: u16,
    pub pane_id: String,
    pub selected: usize,
    pub global: bool,
    // Target pane's current collapse state, so the Collapse item can render as
    // "Expand" when the card is already collapsed.
    pub collapsed: bool,
    // Some((group, current view)) only on a leader card that has followers.
    pub followers: Option<(String, FollowerView)>,
}

impl ContextMenu {
    pub const WIDTH: usize = 22;

    pub fn new(row: u16, col: u16, pane_id: String) -> Self {
        ContextMenu {
            row,
            col,
            pane_id,
            selected: 0,
            global: false,
            collapsed: false,
            followers: None,
        }
    }

    pub fn new_global(row: u16, col: u16) -> Self {
        ContextMenu {
            row,
            col,
            pane_id: String::new(),
            selected: 0,
            global: true,
            collapsed: false,
            followers: None,
        }
    }

    pub fn items(&self) -> Vec<(ContextAction, &'static str)> {
        let mut items = Vec::new();
        if self.global {
            items.extend(MODE_ITEMS);
            items.push(SEPARATOR);
            items.push((ContextAction::UnhideAll, "\u{21BA} Unhide all"));
            items.push(SETTINGS);
            return items;
        }
        items.push((ContextAction::Hide, "\u{2716} Hide"));
        items.push((ContextAction::Collapse, "\u{25A3} Collapse"));
        items.push(SEPARATOR);
        if let Some((_, view)) = &self.followers {
            items.push(match view {
                FollowerView::Compact => (
                    ContextAction::FollowerView(FollowerView::Normal),
                    "\u{25A1} Expand followers",
                ),
                _ => (
                    ContextAction::FollowerView(FollowerView::Compact),
                    "\u{25A3} Compact followers",
                ),
            });
            items.push(match view {
                FollowerView::Hidden => (
                    ContextAction::FollowerView(FollowerView::Normal),
                    "\u{25C9} Show followers",
                ),
                _ => (
                    ContextAction::FollowerView(FollowerView::Hidden),
                    "\u{2716} Hide followers",
                ),
            });
            items.push(SEPARATOR);
        }
        items.extend(MODE_ITEMS);
        items.push(SETTINGS);
        items
    }

    pub fn move_selection(&mut self, delta: i32) {
        let items = self.items();
        let n = items.len() as i32;
        let step = if delta >= 0 { 1 } else { -1 };
        let mut i = ((self.selected as i32 + delta) % n + n) % n;
        while !items[i as usize].0.selectable() {
            i = ((i + step) % n + n) % n;
        }
        self.selected = i as usize;
    }

    pub fn current_action(&self) -> ContextAction {
        let items = self.items();
        items[self.selected % items.len()].0
    }

    pub fn height(&self) -> usize {
        self.items().len() + 2
    }

    /// Top-left cell the menu is actually drawn at. Near the right or bottom
    /// edge the box shifts to stay on screen, so the click hit-test has to ask
    /// for the same origin or it addresses a box that was never drawn there.
    pub fn origin(&self, area_width: usize, area_height: usize) -> (usize, usize) {
        let mut x = self.col as usize;
        if x + Self::WIDTH > area_width {
            x = area_width.saturating_sub(Self::WIDTH);
        }
        let mut y = self.row as usize;
        if y + self.height() > area_height {
            y = area_height.saturating_sub(self.height());
        }
        (x, y)
    }
}

pub struct ContextMenuWidget<'a> {
    pub ctx: &'a ContextMenu,
    pub area_width: u16,
    pub area_height: u16,
    // Number of currently hidden panes, appended to the "Unhide all" label.
    pub hidden_count: usize,
}

const MENU_BG: Color = Color::Rgb(0x1E, 0x21, 0x29);
const MENU_SEL_BG: Color = Color::Rgb(0x35, 0x3B, 0x52);
const MENU_BORDER: Color = Color::Rgb(0x59, 0x60, 0x8A);
const MENU_RULE: Color = Color::Rgb(0x33, 0x38, 0x46);
const MENU_TEXT: Color = Color::Rgb(0xC8, 0xCC, 0xCC);
const MENU_TEXT_SEL: Color = Color::Rgb(0xE6, 0xE8, 0xEC);

impl Widget for ContextMenuWidget<'_> {
    fn render(self, _area: Rect, buf: &mut Buffer) {
        let w = ContextMenu::WIDTH;
        let inner = w - 2;
        let items = self.ctx.items();
        let (x, y) = self
            .ctx
            .origin(self.area_width as usize, self.area_height as usize);

        let bg = Style::default().bg(MENU_BG);
        let border = bg.fg(MENU_BORDER);
        let mut put = |row: usize, spans: Vec<Span<'static>>| {
            if (row as u16) < self.area_height {
                buf.set_line(x as u16, row as u16, &Line::from(spans), w as u16);
            }
        };

        put(
            y,
            vec![Span::styled(
                format!("\u{256D}{}\u{256E}", "\u{2500}".repeat(inner)),
                border,
            )],
        );
        for (i, (action, label)) in items.iter().enumerate() {
            let row = y + 1 + i;
            if *action == ContextAction::Separator {
                put(
                    row,
                    vec![
                        Span::styled("\u{2502}", border),
                        Span::styled("\u{2500}".repeat(inner), bg.fg(MENU_RULE)),
                        Span::styled("\u{2502}", border),
                    ],
                );
                continue;
            }
            let selected = i == self.ctx.selected && action.selectable();
            let row_bg = if selected { bg.bg(MENU_SEL_BG) } else { bg };
            let style = row_bg.fg(if selected { MENU_TEXT_SEL } else { MENU_TEXT });
            let text = match action {
                ContextAction::Collapse if self.ctx.collapsed => "\u{25A1} Expand".to_string(),
                ContextAction::UnhideAll => {
                    format!("\u{21BA} Unhide all ({})", self.hidden_count)
                }
                _ => label.to_string(),
            };
            let text = format!(" {text}");
            let pad = inner.saturating_sub(text.chars().count());
            put(
                row,
                vec![
                    Span::styled("\u{2502}", border),
                    Span::styled(format!("{text}{}", " ".repeat(pad)), style),
                    Span::styled("\u{2502}", border),
                ],
            );
        }
        put(
            y + 1 + items.len(),
            vec![Span::styled(
                format!("\u{2570}{}\u{256F}", "\u{2500}".repeat(inner)),
                border,
            )],
        );
    }
}
