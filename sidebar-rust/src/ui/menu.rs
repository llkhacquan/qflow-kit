use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::ui::styles::Theme;

const MENU_HEADER_LINES: usize = 2;

pub fn menu_row_to_workspace(y: usize) -> Option<usize> {
    y.checked_sub(MENU_HEADER_LINES)
}

pub fn menu_group_windows_row(workspace_count: usize) -> usize {
    let n = if workspace_count == 0 {
        1
    } else {
        workspace_count
    };
    MENU_HEADER_LINES + n + 3
}

pub fn menu_client_toggle_row(workspace_count: usize) -> usize {
    menu_group_windows_row(workspace_count) + 1
}

pub fn menu_hidden_pane_start(workspace_count: usize, hidden_count: usize) -> usize {
    if hidden_count == 0 {
        return usize::MAX;
    }
    // client toggle, then sep + " Hidden (k)" + sep before the first pane row.
    menu_client_toggle_row(workspace_count) + 4
}

pub fn menu_row_to_hidden_pane(
    y: usize,
    workspace_count: usize,
    hidden_count: usize,
) -> Option<usize> {
    if hidden_count == 0 {
        return None;
    }
    let start = menu_hidden_pane_start(workspace_count, hidden_count);
    if y >= start && y < start + hidden_count {
        Some(y - start)
    } else {
        None
    }
}

#[derive(Debug, Clone)]
pub struct WorkspaceItem {
    pub name: String,
    pub count: usize,
    pub hidden: bool,
}

#[derive(Debug, Clone)]
pub struct HiddenPaneItem {
    pub title: String,
}

pub struct MenuWidget<'a> {
    pub workspaces: &'a [WorkspaceItem],
    pub hidden_panes: &'a [HiddenPaneItem],
    pub group_windows: bool,
    pub client_is_rust: bool,
    pub theme: &'a Theme,
}

impl Widget for MenuWidget<'_> {
    fn render(self, area: Rect, buf: &mut Buffer) {
        let h = area.height as usize;
        let w = area.width as usize;
        if h == 0 || w == 0 {
            return;
        }

        let mut lines: Vec<Line<'static>> = Vec::new();

        // Header
        lines.push(Line::from(Span::styled(
            " Workspaces".to_string(),
            self.theme.menu_title,
        )));
        let sep: String = "\u{2500}".repeat(w);
        lines.push(Line::from(Span::styled(sep.clone(), self.theme.border_dim)));

        // Workspace rows
        if self.workspaces.is_empty() {
            lines.push(Line::from(Span::styled(
                " (no claude panes)".to_string(),
                self.theme.border_dim,
            )));
        } else {
            for ws in self.workspaces {
                lines.push(workspace_line(ws, w, self.theme));
            }
        }

        // Settings section
        lines.push(Line::from(Span::styled(sep.clone(), self.theme.border_dim)));
        lines.push(Line::from(Span::styled(
            " Settings".to_string(),
            self.theme.menu_title,
        )));
        lines.push(Line::from(Span::styled(sep.clone(), self.theme.border_dim)));
        lines.push(toggle_line(
            "Group windows",
            self.group_windows,
            w,
            self.theme,
        ));
        let client_label = if self.client_is_rust {
            "Client: rust"
        } else {
            "Client: go"
        };
        lines.push(toggle_line(
            client_label,
            self.client_is_rust,
            w,
            self.theme,
        ));

        if !self.hidden_panes.is_empty() {
            lines.push(Line::from(Span::styled(sep.clone(), self.theme.border_dim)));
            lines.push(Line::from(Span::styled(
                format!(" Hidden ({})", self.hidden_panes.len()),
                self.theme.menu_title,
            )));
            lines.push(Line::from(Span::styled(sep.clone(), self.theme.border_dim)));
            for hp in self.hidden_panes {
                lines.push(hidden_pane_line(&hp.title, w, self.theme));
            }
        }

        lines.push(Line::from(Span::styled(sep, self.theme.border_dim)));
        lines.push(Line::from(Span::styled(
            " right-click / esc: close".to_string(),
            self.theme.border_dim,
        )));

        // Pad to pane height
        while lines.len() < h {
            lines.push(Line::raw(""));
        }
        lines.truncate(h);

        for (i, line) in lines.into_iter().enumerate() {
            let y = area.y + i as u16;
            if y < area.y + area.height {
                buf.set_line(area.x, y, &line, area.width);
            }
        }
    }
}

fn workspace_line(ws: &WorkspaceItem, w: usize, theme: &Theme) -> Line<'static> {
    let check = if ws.hidden { "  " } else { "\u{2713} " };
    let label = format!(" {}{}", check, ws.name);
    let count = ws.count.to_string();
    let label_len = label.chars().count();
    let count_len = count.len();
    let gap = w.saturating_sub(label_len + count_len + 1).max(1);
    let text = format!("{}{}{} ", label, " ".repeat(gap), count);
    let style = if ws.hidden {
        theme.border_dim
    } else {
        theme.menu_visible
    };
    Line::from(Span::styled(text, style))
}

fn toggle_line(label: &str, on: bool, w: usize, theme: &Theme) -> Line<'static> {
    let check = if on { "\u{2713} " } else { "  " };
    let text = format!(" {}{}", check, label);
    let text_len = text.chars().count();
    let gap = w.saturating_sub(text_len + 1).max(0);
    let padded = format!("{}{} ", text, " ".repeat(gap));
    let style = if on {
        theme.menu_visible
    } else {
        theme.border_dim
    };
    Line::from(Span::styled(padded, style))
}

fn hidden_pane_line(title: &str, w: usize, theme: &Theme) -> Line<'static> {
    let text = format!("   \u{25CB} {}", title);
    let text_len = text.chars().count();
    let gap = w.saturating_sub(text_len + 1);
    let padded = format!("{}{} ", text, " ".repeat(gap));
    Line::from(Span::styled(padded, theme.border_dim))
}

pub struct AllHiddenWidget<'a> {
    pub theme: &'a Theme,
}

impl Widget for AllHiddenWidget<'_> {
    fn render(self, area: Rect, buf: &mut Buffer) {
        let lines = [
            Line::from(Span::styled(
                " all workspaces hidden".to_string(),
                self.theme.border_dim,
            )),
            Line::from(Span::styled(
                " right-click to show".to_string(),
                self.theme.border_dim,
            )),
        ];
        for (i, line) in lines.iter().enumerate() {
            let y = area.y + i as u16;
            if y < area.y + area.height {
                buf.set_line(area.x, y, line, area.width);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_row_mapping() {
        assert_eq!(menu_row_to_workspace(0), None); // title
        assert_eq!(menu_row_to_workspace(1), None); // separator
        assert_eq!(menu_row_to_workspace(2), Some(0)); // first workspace
        assert_eq!(menu_row_to_workspace(3), Some(1));
    }

    #[test]
    fn group_windows_row_with_workspaces() {
        // 2 header + 3 workspaces + 3 (sep+Settings+sep) = 8
        assert_eq!(menu_group_windows_row(3), 8);
    }

    #[test]
    fn group_windows_row_no_workspaces() {
        // 2 header + 1 placeholder + 3 = 6
        assert_eq!(menu_group_windows_row(0), 6);
    }

    // Click mapping vs render order: an off-by-one here unhides the wrong pane.
    #[test]
    fn hidden_pane_rows_match_the_rendered_menu() {
        let workspaces: Vec<WorkspaceItem> = (0..3)
            .map(|i| WorkspaceItem {
                name: format!("ws{i}"),
                count: 1,
                hidden: false,
            })
            .collect();
        let hidden: Vec<HiddenPaneItem> = (0..2)
            .map(|i| HiddenPaneItem {
                title: format!("hiddenpane{i}"),
            })
            .collect();
        let theme = Theme::new();
        let area = Rect::new(0, 0, 40, 30);
        let mut buf = Buffer::empty(area);
        MenuWidget {
            workspaces: &workspaces,
            hidden_panes: &hidden,
            group_windows: true,
            client_is_rust: true,
            theme: &theme,
        }
        .render(area, &mut buf);

        let row_text = |y: u16| -> String {
            (0..area.width)
                .map(|x| buf.cell((x, y)).map(|c| c.symbol()).unwrap_or(" "))
                .collect()
        };

        for (i, hp) in hidden.iter().enumerate() {
            let y = menu_hidden_pane_start(workspaces.len(), hidden.len()) + i;
            assert!(
                row_text(y as u16).contains(&hp.title),
                "row {y} is {:?}, expected {}",
                row_text(y as u16),
                hp.title
            );
            assert_eq!(
                menu_row_to_hidden_pane(y, workspaces.len(), hidden.len()),
                Some(i)
            );
        }
    }
}
