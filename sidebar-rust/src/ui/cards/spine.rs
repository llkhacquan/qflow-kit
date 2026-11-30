use std::cmp::Ordering;
use std::collections::HashMap;

use crate::state::{
    KIND_BORDER_MID, KIND_BORDER_TOP, KIND_PILL, PaneRole, ROLE_FOLLOWER, ROLE_LEADER, Row,
};
use crate::ui::text::visible_width;
use crate::ui::tuner::SPINNER_PRESETS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpinePos {
    Lead,
    Mid,
    Last,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gutter {
    Branch,
    LastBranch,
    Pass,
    Blank,
}

pub struct SpineGlyphs {
    pub indent: u16,
    pub branch: &'static str,
    pub last: &'static str,
    pub pass: &'static str,
    pub blank: &'static str,
    pub badge: (char, &'static str),
    pub follow_badge: (char, &'static str),
    pub folded: char,
    pub join: char,
    pub trunk_root: char,
}

pub const TREE: SpineGlyphs = SpineGlyphs {
    indent: 2,
    branch: "\u{251C}\u{2500}",
    last: "\u{2570}\u{2500}",
    pass: "\u{2502} ",
    blank: "  ",
    badge: ('\u{25C6}', "lead"),
    follow_badge: ('\u{25C7}', "follow"),
    folded: '\u{25B8}',
    join: '\u{2524}',
    trunk_root: '\u{251C}',
};

pub struct RollupLook {
    pub lead: &'static str,
    pub asking: (char, &'static str),
    pub working: &'static str,
    pub spinner: &'static [char],
    pub waiting: (char, &'static str),
    pub idle: (char, &'static str),
    pub open: (char, &'static str),
    pub gap: &'static str,
}

pub const ROLLUP: RollupLook = RollupLook {
    lead: "  ",
    asking: ('?', "asking"),
    working: "working",
    spinner: SPINNER_PRESETS[0].1,
    waiting: ('w', "waiting"),
    idle: ('z', "idle"),
    open: ('\u{F0625}', "open"),
    gap: "  ",
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Dim,
    Asking,
    Working,
    Waiting,
    Open,
}

pub use crate::state::Rollup;

impl Rollup {
    pub fn parts(&self, width: usize, spin: char) -> Vec<Part> {
        let buckets: Vec<(usize, char, &str, Tone)> = [
            (self.asking, ROLLUP.asking.0, ROLLUP.asking.1, Tone::Asking),
            (self.working, spin, ROLLUP.working, Tone::Working),
            (
                self.waiting,
                ROLLUP.waiting.0,
                ROLLUP.waiting.1,
                Tone::Waiting,
            ),
            (self.idle, ROLLUP.idle.0, ROLLUP.idle.1, Tone::Dim),
            (self.open, ROLLUP.open.0, ROLLUP.open.1, Tone::Open),
        ]
        .into_iter()
        .filter(|&(n, ..)| n > 0)
        .collect();
        let build = |words: bool| {
            buckets
                .iter()
                .enumerate()
                .map(|(i, &(n, glyph, word, tone))| Part {
                    sep: match (i, words) {
                        (0, _) => "",
                        (_, true) => ROLLUP.gap,
                        (_, false) => " ",
                    },
                    chip: Some(glyph),
                    text: if words {
                        format!(" {n} {word}")
                    } else {
                        n.to_string()
                    },
                    tone,
                })
                .collect::<Vec<_>>()
        };
        let len = |p: &[Part]| p.iter().map(Part::width).sum::<usize>();
        let full = build(true);
        if len(&full) <= width {
            return full;
        }
        let short = build(false);
        if len(&short) <= width {
            short
        } else {
            vec![Part {
                sep: "",
                chip: None,
                text: self.followers.to_string(),
                tone: Tone::Dim,
            }]
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    pub sep: &'static str,
    pub chip: Option<char>,
    pub text: String,
    pub tone: Tone,
}

impl Part {
    pub fn width(&self) -> usize {
        let chip = self.chip.map_or(0, |g| visible_width(&g.to_string()) + 2);
        visible_width(self.sep) + chip + visible_width(&self.text)
    }
}

impl SpineGlyphs {
    pub fn cell(&self, g: Gutter) -> &'static str {
        match g {
            Gutter::Branch => self.branch,
            Gutter::LastBranch => self.last,
            Gutter::Pass => self.pass,
            Gutter::Blank => self.blank,
        }
    }
}

/// Lead/follow groups laid over the cards: a leader card followed, in row
/// order, by the cards of its group's followers. Rows are never reordered.
#[derive(Debug, Default, Clone)]
pub struct Spine {
    pub pos: HashMap<String, SpinePos>,
    gutter: Vec<Option<Gutter>>,
}

impl Spine {
    pub fn build(
        rows: &[Row],
        card_range: &HashMap<String, (usize, usize)>,
        roles: &HashMap<String, PaneRole>,
    ) -> Spine {
        let mut spine = Spine::default();
        if roles.is_empty() {
            return spine;
        }
        let mut cards: Vec<(&String, (usize, usize))> =
            card_range.iter().map(|(p, r)| (p, *r)).collect();
        cards.sort_by_key(|(_, r)| r.0);

        let mut open: Option<&str> = None;
        let mut run: Vec<(&String, (usize, usize))> = Vec::new();
        let mut runs = Vec::new();
        for (pid, range) in cards {
            let role = roles.get(pid.as_str());
            let own_top = rows
                .get(range.0)
                .is_some_and(|r| r.kind == KIND_BORDER_TOP || r.kind == KIND_PILL);
            match role {
                Some(r) if r.role == ROLE_FOLLOWER && own_top && open == Some(r.group.as_str()) => {
                    run.push((pid, range));
                    continue;
                }
                _ => {}
            }
            runs.push(std::mem::take(&mut run));
            open = None;
            if let Some(r) = role.filter(|r| r.role == ROLE_LEADER) {
                spine.pos.insert(pid.clone(), SpinePos::Lead);
                open = Some(r.group.as_str());
            }
        }
        runs.push(run);

        spine.gutter = vec![None; rows.len()];
        for run in runs {
            let n = run.len();
            for (i, (pid, (top, bot))) in run.into_iter().enumerate() {
                let last = i + 1 == n;
                spine.pos.insert(
                    pid.clone(),
                    if last { SpinePos::Last } else { SpinePos::Mid },
                );
                let end = if rows.get(bot).is_some_and(|r| r.kind == KIND_BORDER_MID) {
                    bot - 1
                } else {
                    bot
                };
                let spike = top + (bot - top) / 2;
                for (r, cell) in spine.gutter.iter_mut().enumerate().take(end + 1).skip(top) {
                    *cell = Some(match (r.cmp(&spike), last) {
                        (Ordering::Less, _) | (Ordering::Greater, false) => Gutter::Pass,
                        (Ordering::Equal, false) => Gutter::Branch,
                        (Ordering::Equal, true) => Gutter::LastBranch,
                        (Ordering::Greater, true) => Gutter::Blank,
                    });
                }
            }
        }
        spine
    }

    pub fn for_rows(rows: &[Row], roles: &HashMap<String, PaneRole>) -> Spine {
        Spine::build(rows, &super::layout::compute_card_ranges(rows), roles)
    }

    pub fn gutter_at(&self, row: usize) -> Option<Gutter> {
        self.gutter.get(row).copied().flatten()
    }

    pub fn indent_at(&self, row: usize) -> u16 {
        self.gutter_at(row).map_or(0, |_| TREE.indent)
    }

    pub fn indent_of(&self, pane: &str) -> u16 {
        match self.pos.get(pane) {
            Some(SpinePos::Mid | SpinePos::Last) => TREE.indent,
            _ => 0,
        }
    }

    pub fn is_lead(&self, pane: &str) -> bool {
        self.pos.get(pane) == Some(&SpinePos::Lead)
    }

    pub fn badge_of(&self, pane: &str) -> Option<(char, &'static str)> {
        match self.pos.get(pane)? {
            SpinePos::Lead => Some(TREE.badge),
            SpinePos::Mid | SpinePos::Last => Some(TREE.follow_badge),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{KIND_BORDER_BOT, KIND_INTENT};
    use crate::ui::cards::layout::compute_card_ranges;

    fn card(pane: &str) -> Vec<Row> {
        let row = |kind: &str, pane: &str| Row {
            kind: kind.into(),
            pane_id: pane.into(),
            ..Default::default()
        };
        vec![
            row(KIND_BORDER_TOP, ""),
            row(KIND_INTENT, pane),
            row(KIND_INTENT, pane),
            row(KIND_BORDER_BOT, ""),
        ]
    }

    fn roles(list: &[(&str, &str, &str)]) -> HashMap<String, PaneRole> {
        list.iter()
            .map(|(p, role, group)| {
                (
                    p.to_string(),
                    PaneRole {
                        role: role.to_string(),
                        group: group.to_string(),
                    },
                )
            })
            .collect()
    }

    fn spine(panes: &[&str], r: &[(&str, &str, &str)]) -> (Vec<Row>, Spine) {
        let rows: Vec<Row> = panes.iter().flat_map(|p| card(p)).collect();
        let s = Spine::build(&rows, &compute_card_ranges(&rows), &roles(r));
        (rows, s)
    }

    fn pos(s: &Spine, p: &str) -> Option<SpinePos> {
        s.pos.get(p).copied()
    }

    fn flat(p: &[Part]) -> String {
        p.iter()
            .map(|p| match p.chip {
                Some(g) => format!("{}({g}){}", p.sep, p.text),
                None => format!("{}{}", p.sep, p.text),
            })
            .collect()
    }

    #[test]
    fn rollup_ends_with_the_leaders_open_count() {
        let c = Rollup {
            followers: 6,
            asking: 1,
            working: 1,
            waiting: 1,
            idle: 3,
            open: 2,
        };
        assert_eq!(
            flat(&c.parts(80, '*')),
            "(?) 1 asking  (*) 1 working  (w) 1 waiting  (z) 3 idle  (\u{F0625}) 2 open"
        );
        assert_eq!(c.parts(80, '*')[2].tone, Tone::Waiting);
        assert_eq!(c.parts(80, '*').last().unwrap().tone, Tone::Open);
        let none = Rollup { open: 0, ..c };
        assert!(
            !flat(&none.parts(80, '*')).contains("open"),
            "0 open => no chip"
        );
    }

    #[test]
    fn rollup_text_falls_back_with_width() {
        let c = Rollup {
            followers: 2,
            asking: 1,
            working: 1,
            ..Default::default()
        };
        assert_eq!(
            flat(&c.parts(60, '*')),
            "(?) 1 asking  (*) 1 working",
            "zero buckets and the total are gone"
        );
        assert_eq!(flat(&c.parts(26, '*')), "(?)1 (*)1");
        assert_eq!(flat(&c.parts(8, '*')), "2");
        assert_eq!(
            flat(&c.parts(10, '\u{1F311}')),
            "(?)1 (\u{1F311})1",
            "a wide spinner counts 2 cols"
        );
        assert_eq!(flat(&c.parts(9, '\u{1F311}')), "2");
        let idle = Rollup {
            followers: 3,
            idle: 3,
            ..Default::default()
        };
        assert_eq!(flat(&idle.parts(60, '*')), "(z) 3 idle");
        assert_eq!(flat(&idle.parts(5, '*')), "(z)3");
    }

    #[test]
    fn leader_then_two_followers() {
        let (rows, s) = spine(
            &["%1", "%2", "%3", "%4"],
            &[
                ("%1", "leader", "g"),
                ("%2", "follower", "g"),
                ("%3", "follower", "g"),
            ],
        );
        assert_eq!(pos(&s, "%1"), Some(SpinePos::Lead));
        assert_eq!(pos(&s, "%2"), Some(SpinePos::Mid));
        assert_eq!(pos(&s, "%3"), Some(SpinePos::Last));
        assert_eq!(pos(&s, "%4"), None);
        let g: Vec<_> = (0..rows.len()).map(|i| s.gutter_at(i)).collect();
        assert_eq!(&g[0..4], &[None; 4], "leader is full width");
        assert_eq!(
            &g[4..8],
            &[
                Some(Gutter::Pass),
                Some(Gutter::Branch),
                Some(Gutter::Pass),
                Some(Gutter::Pass)
            ],
            "even height: spike on the upper middle row"
        );
        assert_eq!(
            &g[8..12],
            &[
                Some(Gutter::Pass),
                Some(Gutter::LastBranch),
                Some(Gutter::Blank),
                Some(Gutter::Blank)
            ]
        );
        assert_eq!(&g[12..16], &[None; 4]);
        assert_eq!(s.indent_of("%2"), TREE.indent);
        assert_eq!(s.indent_of("%1"), 0);
    }

    #[test]
    fn spike_hits_the_middle_row_of_an_odd_card() {
        let mut rows = card("%1");
        let mut tall = card("%2");
        tall.insert(1, tall[1].clone());
        rows.extend(tall);
        let s = Spine::build(
            &rows,
            &compute_card_ranges(&rows),
            &roles(&[("%1", "leader", "g"), ("%2", "follower", "g")]),
        );
        let g: Vec<_> = (4..9).map(|i| s.gutter_at(i)).collect();
        assert_eq!(
            g,
            [
                Some(Gutter::Pass),
                Some(Gutter::Pass),
                Some(Gutter::LastBranch),
                Some(Gutter::Blank),
                Some(Gutter::Blank)
            ]
        );
    }

    #[test]
    fn follower_ending_on_a_shared_row_spikes_inside_its_own_rows() {
        let row = |kind: &str, pane: &str| Row {
            kind: kind.into(),
            pane_id: pane.into(),
            ..Default::default()
        };
        let mut rows = card("%1");
        rows.extend([
            row(KIND_BORDER_TOP, ""),
            row(KIND_INTENT, "%2"),
            row(KIND_INTENT, "%2"),
            row(KIND_BORDER_MID, ""),
            row(KIND_INTENT, "%3"),
            row(KIND_BORDER_BOT, ""),
        ]);
        let s = Spine::build(
            &rows,
            &compute_card_ranges(&rows),
            &roles(&[("%1", "leader", "g"), ("%2", "follower", "g")]),
        );
        let g: Vec<_> = (4..8).map(|i| s.gutter_at(i)).collect();
        assert_eq!(
            g,
            [
                Some(Gutter::Pass),
                Some(Gutter::LastBranch),
                Some(Gutter::Blank),
                None
            ]
        );
    }

    #[test]
    fn stray_follower_gets_no_spine() {
        let (_, s) = spine(
            &["%1", "%2", "%3"],
            &[("%1", "leader", "g"), ("%3", "follower", "g")],
        );
        assert_eq!(pos(&s, "%1"), Some(SpinePos::Lead));
        assert_eq!(pos(&s, "%3"), None, "a plain card closes the run");
    }

    #[test]
    fn follower_before_its_leader_gets_no_spine() {
        let (_, s) = spine(
            &["%2", "%1"],
            &[("%1", "leader", "g"), ("%2", "follower", "g")],
        );
        assert_eq!(pos(&s, "%2"), None);
        assert_eq!(pos(&s, "%1"), Some(SpinePos::Lead));
    }

    #[test]
    fn follower_of_another_group_closes_the_run() {
        let (_, s) = spine(
            &["%1", "%2", "%3"],
            &[
                ("%1", "leader", "a"),
                ("%2", "follower", "b"),
                ("%3", "follower", "a"),
            ],
        );
        assert_eq!(pos(&s, "%2"), None);
        assert_eq!(pos(&s, "%3"), None);
    }

    #[test]
    fn two_groups_back_to_back() {
        let (_, s) = spine(
            &["%1", "%2", "%3", "%4"],
            &[
                ("%1", "leader", "a"),
                ("%2", "follower", "a"),
                ("%3", "leader", "b"),
                ("%4", "follower", "b"),
            ],
        );
        assert_eq!(pos(&s, "%2"), Some(SpinePos::Last));
        assert_eq!(pos(&s, "%3"), Some(SpinePos::Lead));
        assert_eq!(pos(&s, "%4"), Some(SpinePos::Last));
    }

    #[test]
    fn no_roles_no_gutter() {
        let (rows, s) = spine(&["%1", "%2"], &[]);
        assert!((0..rows.len()).all(|i| s.indent_at(i) == 0));
    }

    #[test]
    fn leader_alone_has_badge_but_no_gutter() {
        let (rows, s) = spine(&["%1"], &[("%1", "leader", "g")]);
        assert!(s.is_lead("%1"));
        assert!((0..rows.len()).all(|i| s.indent_at(i) == 0));
    }
}
