---
title: Widget gallery
subtitle: Every block the local-page template renders, with the Markdown that makes it. All data is example data.
date: 2026-11-04
tags: [local-page, demo]
---

<!-- Notes like this one are for the LLM. Pandoc keeps them as HTML comments, so the reader never sees them. -->

<!-- stats: one line per card = label | value | delta | tone. delta and tone are optional; tone good|bad colors the delta. Headline numbers go first on a page. -->
```stats
Blocks | 15
Render cost | 0 tokens | pandoc only | good
Build time | ~0.3 s
Libraries | 1 | beautiful-mermaid, only when used
```

## Callouts

Write `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]` or `> [!CAUTION]` as the first line of a quote.

<!-- callout: the quote's first line is [!NOTE], [!TIP], [!WARNING] or [!CAUTION]. One point per callout, keep it short. -->

> [!NOTE]
> Plain info the reader should see.

> [!TIP]
> A shortcut or a better way.

> [!WARNING]
> Something that can go wrong.

> [!CAUTION]
> Something that breaks things or loses data.

## Badges

Inline status with `[text]{.badge .good}`. Tones: `good`, `warn`, `bad`, `muted`, or none for the accent.

<!-- badge: [text]{.badge .TONE}, TONE = good|warn|bad|muted, or none for the accent. Short status words only. -->

Deploy [passed]{.badge .good} · Review [2 open]{.badge .warn} · CI [failed]{.badge .bad} · Owner [backend]{.badge} · [archived]{.badge .muted}

## Tabs

A `::: {.tabs}` block. Each `###` heading inside becomes a tab.

<!-- tabs: each ### inside starts a tab. Use ###, not ##: a ## also lands in the side menu. -->

::: {.tabs}
### Go

```go
func add(a, b int) int { return a + b }
```

### Python

```python
def add(a, b):
    return a + b
```

### Notes

Tabs hold any Markdown: lists, tables, callouts.

- one
- two
:::

## Cards

A `::: {.cards}` block around a list. Bold first words become the card title.

<!-- cards: a list inside ::: {.cards}; each item starts with **Title**. 2-6 items read best. -->

::: {.cards}
- **Fast** Renders with pandoc in well under a second.
- **Cheap** Zero model tokens per render.
- **Local** One `.html` file, never published.
- **Themed** Light and dark, wide and fixed width.
:::

## Columns

`:::: {.columns}` with one `::: {.column}` per column. Two, three or more; they stack on a phone.

<!-- columns: outer fence has 4 colons, each column 3. width="30%" is a ratio, not a pixel size. Columns stack below ~220px each. -->

:::: {.columns}
::: {.column}
**Before**

- Markdown rendered as a plain doc
- Agent hand-writes HTML for anything nicer
:::
::: {.column}
**After**

- Same Markdown, rich page
- Zero tokens to render
:::
::::

Three columns:

:::: {.columns}
::: {.column}
**Write** the `.md` with blocks.
:::
::: {.column}
**Build** with `build-page`.
:::
::: {.column}
**Read** the `.html`.
:::
::::

Uneven split with `width="30%"` and `width="70%"`:

:::: {.columns}
::: {.column width="30%"}
> [!TIP]
> Side note in the narrow column.
:::
::: {.column width="70%"}
The wide column carries the main text. Widths are ratios, so `30%` + `70%` gives a 3 to 7 split. On a small screen both columns stack.
:::
::::

## Steps

A `::: {.steps}` block around a numbered list.

<!-- steps: a numbered list inside ::: {.steps}; the bold first word is the action. -->

::: {.steps}
1. **Write** `report.md` in the plan folder.
2. **Build** with `build-page report.md --check`.
3. **Check** the screenshots once and fix what looks broken.
4. **Share** the `.html` path.
:::

## Collapse

Raw `<details>` passes through.

<!-- details: keep blank lines around the Markdown inside, or pandoc reads it as raw HTML. -->

<details>
<summary>Show the raw build command</summary>

```bash
~/.claude/skills/local-page/build-page report.md --check
```

</details>

## Checklist

<!-- checklist: - [x] done, - [ ] todo. -->

- [x] Callouts
- [x] Tabs and cards
- [ ] Charts from data

## Footnotes and tooltips

Pandoc footnotes work[^1]. Hover a [dotted term]{title="A tooltip from a span title attribute"} to see its tooltip.

[^1]: Footnotes collect at the bottom of the page.

## Table

<!-- table: right-align number columns with |---:|. A column of only "N %" cells gets inline bars. Header click sorts. -->

| Widget | Syntax | Cost |
|---|---|---:|
| Callout | `> [!NOTE]` | 0 % |
| Tabs | `::: {.tabs}` | 0 % |
| Chart | inline `<svg>` | 100 % |

## Chart

Charts are inline `<svg>` the agent writes once, inside `<figure class="chart">`. Color with classes (`s1`, `s2`, `good`, `bad`, `grid`, `axis`, `label`, `title`), never literal colors, so both themes work.

<!-- chart: hand-written svg, load the dataviz skill first. Color only via classes s1 s2 good bad grid axis line label title, never fill="#...". Bars start at 0; every label must match its bar. -->

<figure class="chart">
<svg viewBox="0 0 480 220" role="img" aria-label="Builds per day, example data">
<text class="title" x="0" y="14">Builds per day (example)</text>
<line class="grid" x1="40" y1="40" x2="480" y2="40"/>
<line class="grid" x1="40" y1="90" x2="480" y2="90"/>
<line class="grid" x1="40" y1="140" x2="480" y2="140"/>
<line class="axis" x1="40" y1="190" x2="480" y2="190"/>
<text x="30" y="44" text-anchor="end">30</text>
<text x="30" y="94" text-anchor="end">20</text>
<text x="30" y="144" text-anchor="end">10</text>
<text x="30" y="194" text-anchor="end">0</text>
<rect class="s1" x="60" y="130" width="44" height="60" rx="3"/>
<rect class="s1" x="130" y="100" width="44" height="90" rx="3"/>
<rect class="s1" x="200" y="70" width="44" height="120" rx="3"/>
<rect class="s1" x="270" y="85" width="44" height="105" rx="3"/>
<rect class="good" x="340" y="40" width="44" height="150" rx="3"/>
<rect class="s1" x="410" y="115" width="44" height="75" rx="3"/>
<text x="82" y="208" text-anchor="middle">Mon</text>
<text x="152" y="208" text-anchor="middle">Tue</text>
<text x="222" y="208" text-anchor="middle">Wed</text>
<text x="292" y="208" text-anchor="middle">Thu</text>
<text x="362" y="208" text-anchor="middle">Fri</text>
<text x="432" y="208" text-anchor="middle">Sat</text>
<text class="label" x="362" y="32" text-anchor="middle">30</text>
</svg>
<figcaption>Friday peak = release day.</figcaption>
</figure>

## Diagram

<!-- mermaid fence: rendered with beautiful-mermaid, colors follow light/dark. Nested subgraphs misroute edges; hand-write svg for those (artifact-diagramming skill). -->

```mermaid
flowchart LR
  A[.md] --> B[pandoc + template] --> C[.html]
```
