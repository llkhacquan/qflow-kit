---
name: local-page
description: Build a report, plan, findings or explainer as a local web page (.md source + .html), never published. Use whenever the user asks for a report, page, HTML, visual write-up, diagram or chart.
---

# local-page

Pages are local files. Never publish them to claude.ai.

Load the `artifact-design` skill before writing any page, Markdown included. Its fundamentals and design plan apply to every page; the rules below are the local mechanics.

## Default: markdown page

The look comes from `template.html`, not from you. Write plain Markdown plus the blocks below; `build-page` (pandoc) renders it for zero tokens.

1. Write `<name>.md` where it lives. A lasting page (design, explainer, threat model, team-share page) goes where the user keeps such pages, organized by topic, not repo; keep any index page there up to date and link pages relatively. A session record (plan, findings, run-only report) stays in `plans/<slug>/`. Else the scratchpad. Headline numbers first (a `stats` block), then detail.
2. Build and check: `~/.claude/skills/local-page/build-page <name>.md --check`. Prints text findings (OVERFLOW-X / CLIP-Y with element + top offset), exit 1 on horizontal overflow (CLIP-Y alone exits 0 but is still worth fixing), exit 3 = probe did not run (page blocks inline script or chrome failed). Fix what the findings name. One pass, no loops.
3. Visual pass only when needed: `check-page <name>.html --shots` prints screenshot paths (xwide light, wide/narrow x light/dark; a long page adds `wide-light-part-N` slices of the rest, needs `magick`). Read them when the text findings look wrong or zero findings but the page still seems off.
4. Never `open` the page or launch a visible browser. Give the user the `.html` path.
5. Later changes: edit the `.md`, rerun `build-page`. Never hand-edit the built `.html`.

### Blocks the template renders

| Write in the `.md` | Renders as |
|---|---|
| Front matter `title:`, `subtitle:`, `date:`, `tags: [a, b]` | Hero header: title, subtitle, date, tag chips |
| No front matter, first line `# Title` | Same hero, title only (else the file name) |
| 3+ `## ` sections | "On this page" side menu with scroll highlight (screens >= 1240px) |
| ` ```stats ` fence, one line per card: `label \| value \| delta \| good\|bad` | KPI cards; delta and tone optional, tone colors the delta green/red |
| `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!CAUTION]` as a quote's first line | Colored callout box |
| Table | Card, sorts on header click; a column of only `N %` cells gets inline bars. Right-align numbers with `\|---:\|` |
| `[text]{.badge .good}`; tones `good`, `warn`, `bad`, `muted`, none = accent | Inline status pill |
| `::: {.tabs}` with a `###` heading per tab | Tab box; any Markdown inside a tab |
| `::: {.cards}` around a list; `**Title** text` per item | Card grid, wraps by width |
| `:::: {.columns}` with one `::: {.column}` per column; optional `width="30%"` | 2, 3 or more columns; widths are ratios; stack on a phone |
| `::: {.steps}` around a numbered list | Numbered steps with a connecting line |
| `<details><summary>Title</summary>` ... `</details>` | Collapsible box (blank lines around the Markdown inside) |
| `- [x] done` / `- [ ] todo` | Checklist |
| `[^1]` footnote, `[term]{title="tip"}` | Footnotes at the end; dotted term with a hover tooltip |
| ` ```mermaid ` fence | Diagram, beautiful-mermaid, follows light/dark |
| `![alt](diagrams/x.svg)` | Standalone SVG file; use for any diagram headed to repo docs (rules: `artifact-diagramming` "Doc diagrams") |
| `<figure class="chart"><svg viewBox="0 0 480 220">...</svg><figcaption>` | Chart you draw by hand (load `dataviz`). Color only with classes: `s1`, `s2`, `good`, `bad`, `grid`, `axis`, `line`, `label`, `title`; never literal colors |
| `<!-- note -->` | Hidden from the reader: notes for the next LLM or editor (data source, rules) |
| Other raw HTML | Passes through as is |

Full gallery with the Markdown for each block: `~/.claude/skills/local-page/widgets.md`, built as `widgets.html` next to it. After any `template.html` change, rebuild `widgets.html` and commit both.

Text, callouts, cards, tables and diagrams share one left edge; text stops at 75ch, the rest fills the column. A top-left icon button cycles the side menu left / right / off; top-right icon buttons set text size (A- / A+), wide/fixed width and light/dark; the reader's choice is kept in `localStorage`.

````markdown
---
title: Gate latency
subtitle: Where the time goes per call.
date: 2026-11-04
tags: [perf]
---

```stats
p50 | 1.4 s | -0.3 s | good
Calls / day | ~800
```

> [!WARNING]
> Never widen the allowlist for speed.
````

A new block type goes into `template.html` (JS that rewrites the pandoc output) plus one row in this table. In the template, every literal `$` must be written `$$` (pandoc template syntax).

Hand-built `.html`: run `~/.claude/skills/local-page/check-page <name>.html` the same way. Headless Chrome cannot go below 500px wide.

Present state only. No history sections. Unresolved questions at the end.

## Transformation slides (step-by-step plan)

Use when a design changes the architecture across 2+ states that each ship alone: Now -> state 1 -> ... -> final state. A plan without that stays a plain markdown `plan.md`. One fixed diagram (boxes never move); each slide colors what is new / changed / removed, a side panel lists per-component before / after / why plus tickets, a gap strip shows which problems are open, filtered or closed per state. Back / next, arrow keys or `n` / `p`, `#N` hash, light / dark (`t`), hover a box or a change card to link them.

1. Write `<name>.slides.json` beside its design page when one exists, else in `plans/<slug>/`. Example to copy: `~/.claude/skills/local-page/example.slides.json`.
2. `~/.claude/skills/local-page/build-slides <name>.slides.json --check` validates the data (shape, unknown ids, bad status words, boxes / zones / arrow points / labels outside the viewBox, non right-angle segments, arrow ends off a box or zone border, labels on a box, gap string length), writes `<name>.html` from `slides-template.html`, runs `check-page`. Never hand-edit the built `.html`.

| Key | Holds |
|---|---|
| `title`, `subtitle`, `ariaLabel` | Header; subtitle has a default |
| `viewBox: [w, h]`, `nodeHeight` (56) | Diagram size |
| `zones: [{x,y,w,h,label}]` | Dashed group boxes (e.g. "one DB tx"). The label sits at the bottom-left inside the zone: leave about 35 px under the lowest box, else the label overlaps it |
| `nodes: {ID: {x,y,w,name}}` | Every box that ever appears, fixed place |
| `edges: {ID: {p: [[x,y],...], l, lx, ly}}` | Right-angle arrows; optional label at lx/ly |
| `slides[i].nodes: {ID: {s, name, sub: [line1, line2]}}` | `s`: new / changed / removed (omit = same). Unlisted boxes carry over; removed ones drop on the next slide |
| `slides[i].edges` | List of ids (= same), or `{ID: new / removed / gone / danger}`; `gone` hides it now |
| `slides[i].changes: [{n, k, t, b, a, w}]` | Card per component: node id, kind new / changed / removed / problem, title, before, after, why |
| `slides[i].tickets: [[name, size]]`, `note`, `gapsFlip: [k]` | Ticket table, warning note, gaps to outline on this slide |
| `gaps: [[label, "ooccc"]]` | One char per slide: `o` open, `f` filtered, `c` closed |

Slide 0 is "Now" (what runs today, cards of kind `problem`). The last slide is the full design. Each state must be safe to ship alone; say in the slide note what it still does not cover.

## Hand-built page (interactive, dashboard, custom layout)

Write `<name>.html` directly only when markdown cannot carry it. Rules:

- Title: 2-4 word name of the thing, no "X: explainer".
- Colors as tokens on bare `:root` (light), redefined under `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {...} }` and `:root[data-theme="dark"]`, with `color-scheme: dark` in both. `body` sets an explicit token background. No literal colors in components.
- Neutrals hue-biased toward the accent, not pure mid-grey.
- Works at 400px: gutter `padding-left/right: max(16px, env(safe-area-inset-left/right, 0px))`, `padding-block` for vertical. Rows wrap; text-holding flex/grid children get `min-width: 0`. Only tables, code, diagrams scroll sideways, each in its own `overflow-x: auto` box.
- Layout with flex/grid + `gap`, not margins. `tabular-nums` on number columns.
- Libraries: only when they do real work. Pin exact versions (`d3@7.9.0`), UMD build from cdnjs/jsdelivr.
- Complete at rest: nothing hidden behind scroll-triggered animation; a tool opens with realistic data marked as example.
- Card borders/shadows by role, not on every block. Numbered markers only for real sequences.
- Avoid AI-default looks: cream + serif + terracotta, near-black + acid green, purple-blue gradient hero, Inter everywhere, emoji section markers, everything centered, `rounded-lg` on everything.
- Copy: plain, active voice, user's words, no em dashes.
- Check once with `check-page` (text findings by default, `--shots` for screenshots), fix once. No check loops.

## Diagrams and charts

- Diagram: load the `artifact-diagramming` skill first. A ` ```mermaid ` fence (the template renders it with beautiful-mermaid, colors follow the theme toggle) or hand-drawn SVG (standalone file or inline). Never plain mermaid.js: its default look is poor.
- Every diagram gets a short note beside it and a subtitle in each box. A diagram with no text, or text with no diagram, both read badly.
- KPI row: a ` ```stats ` block. Chart: load the `dataviz` skill first. Check label collisions and scale with `check-page --shots` and read the screenshots.
