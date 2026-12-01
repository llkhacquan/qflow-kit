---
name: artifact-diagramming
description: Diagramming know-how for local pages - when a picture earns its place, how to draw one that shows the real mechanism, and the inline-SVG mechanics that keep it legible in both themes.
---

Local use: copied from Claude Code 2.1.316's built-in `artifact-diagramming`. "Artifact" means a local page built with the `local-page` skill, never published. On the markdown path, inline `<svg>` passes through pandoc.

**Mermaid is OK, rendered with beautiful-mermaid only**, never plain mermaid.js or `mmdc` defaults: they look ugly. Hand-drawn SVG stays the choice when a diagram needs exact layout. beautiful-mermaid misroutes edges that cross nested subgraphs: avoid nesting, check the render, or hand-draw that one.

Draw as the engineer who has to live with the decision, not as a decorator: a diagram earns its place when it lets a cold reader see a mechanism they would otherwise have to assemble from prose - where data flows, which components talk, what changes between two options, what state a request moves through. If a sentence says it faster, write the sentence.

## What to draw

**Depict the mechanism, not its name.** A box labeled "cache" says less than the prose; the path a request takes through it, the two stores it sits between, and the arrow that disappears when the cache is removed say what the words can't. Show the parts that the argument hinges on - the boundary being crossed, the hop being added, the data that moves - and leave out the parts that don't.

**Comparing options?** Draw the difference. Two architectures side by side, a before and an after, the one edge that each option adds or removes - the reader should be able to point at what they are choosing between. A separate labeled box per option, with nothing connecting them to the system, is not a comparison; it is a restated option list.

**Match complexity to the stakes.** A one-hop question is a three-box diagram; a migration that reroutes writes through a queue needs the queue, the writer, the reader, and the ordering arrow. Draw as much as the decision actually turns on - no forced minimalism, no inventory of the whole system either.

**Label the arrows.** An unlabeled arrow is "related somehow"; `writes`, `invalidates`, `polls every 30s` is information. A legend is only worth it when the same encoding (dashed, colored, doubled) repeats; otherwise put the meaning on the mark itself.

**Pair each diagram with a few words.** A diagram alone shows the shape but not the meaning; a wall of text hides the shape. Give each diagram:

- a short subtitle in each box (what the step does, 2-5 words), not only its name;
- 2-4 plain sentences beside it (side by side on wide screens, below on a phone): what to take away, who decides, what it costs. Do not repeat the box labels.

**Draw tall, not wide.** Keep the viewBox at most ~480 wide so it stays legible at 400px. Put two diagrams side by side instead of one wide one.

## Pick the kind, then keep it small

Rules in this section and the next are adapted from [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT, Copyright (c) 2025 Cathryn Lavery).

Most backend diagrams are one of five kinds. Pick by the question the reader asks:

| Reader asks | Kind | Keys that make it readable |
|---|---|---|
| Who calls whom, in what order? (API call, auth refresh, settlement) | Sequence | Actors in a row on top, time flows down. Call = solid arrow; reply = dashed arrow with a filled head; fire-and-forget = dashed with an open head. A branch (valid vs invalid, retry) goes in one labeled `alt` / `opt` / `loop` frame, not loose arrows. Max 5 actors, 2 `alt` branches, no nested frames. |
| What states can this thing be in? (order, withdraw, job) | State machine | Every transition labeled with its trigger. A "from any state" edge is one note (`* -> failed on timeout`), not an arrow from every state. More transitions than 2x states => it is two machines. |
| Which parts talk to each other? | Architecture | Arrow one way unless both ways carry meaning. A managed service (RDS, SQS) sits outside the VPC box; only its endpoint goes inside. |
| Which entities relate, and how many? | ER | Cardinality at both ends, same notation. Max 8 entities; with many FKs, group by cluster instead of one arrow per FK. Real tables with types and indexes => a table schema, not ER. |
| What runs where, how many copies? | Deployment | Zones are real boundaries (env, network), not grouping. One node with an `x3` badge, not three nodes. Every network line says protocol and port (`HTTPS:443`). Image boxes carry the version. If no zone, replica count or version matters, draw Architecture instead. |

Limits per diagram: about 9 boxes and 12 arrows; the accent color on 1-2 elements. Past that the main path stops standing out: split into an overview plus a detail, unless the decision really needs the whole picture. Before calling it done, try to remove each box, arrow and label; keep only what the reader would miss.

## Lines and labels

For hand-drawn SVG. A Mermaid render places lines itself: check the render against these and hand-draw the diagram if it breaks them.

1. **Right angles only.** A line between two boxes that do not share an x or y bends at right angles with a small round corner (r 6-8). No slanted lines. A line leaves and enters a box straight out of the edge, at least 8px from a corner, never sliding along the border.
2. **Label next to the line, not on it.** Short label (about 14 chars), above a horizontal line or beside a vertical one, with a 6-10px gap to the stroke. Put it on an opaque plate filled with the page background in both themes (on a local page `var(--surface)` inside a `.chart` figure, `var(--bg)` on the bare page; in a standalone file the color its dark media query sets), never a fixed white.
3. **No stacked lines.** Two lines never share a stretch. Run parallel lines at least 12px apart; where two must cross, draw a small hop.
4. **Spread ports.** N lines on one edge of length L attach at `L*k/(N+1)` (k = 1..N), at least 12px apart.
5. **No line behind a box** that is not its start or end. Reroute. If the box truly blocks the only path, dash that line and put its label at the visible end.
6. **Paint order:** zones, then lines, then labels, then boxes. A label plate must not overlap a box painted after it: the box fill hides part of the label.

## Inline SVG mechanics

These mechanics apply where the page renders inline SVG natively (HTML pages); a markdown-rendered page draws its diagrams in whatever fence that lane's renderer supports, and the skill that owns the lane says which. Hand-author inline `<svg>` with native shapes (`rect`, `circle`, `line`, `polyline`, `path`) and `<text>` - no libraries, no runtime, no external images.

- **Size by `viewBox`.** Set `viewBox="0 0 W H"` and let CSS scale it (`max-width: 100%; height: auto`); choose W and H for the content, not a preset. Wide flows read left-to-right; layered stacks read top-to-bottom.
- **Theme with `currentColor`.** Strokes, text, and arrowheads in `currentColor` inherit the page's foreground in light and dark themes alike; reserve a literal hue for the one element that carries meaning (the option leaned toward, the hop under discussion), and make sure it reads on both grounds.
- **Arrowheads are markers or polygons.** A `<defs><marker>` referenced by `marker-end="url(#arrow)"` (fragment-internal id) or a small `<polygon>` at the line's end - never an image.
- **Keep text legible.** Roughly 11-13px at the drawn scale, `text-anchor` for alignment, short labels (a word or three); explanatory sentences belong in the caption below the figure, not in the drawing.
- **Align to a grid.** Shared baselines and even gaps are most of what makes a hand diagram read as deliberate; eyeballed offsets read as noise.
- **One figure, one claim.** Wrap the `<svg>` in `<figure>` with a `<figcaption>` that states what the picture shows, and give the `<svg>` `role="img"` plus an `aria-label` carrying the same claim for readers who cannot see it.
- **Stay self-contained.** No `<script>`, `<style>`, or `<foreignObject>` inside the SVG; gradients, patterns, and `<use>` reference ids in the same fragment (`href="#id"`). Long decorative path data is a sign the drawing wants a real graphics tool - simplify instead.

## Doc diagrams: standalone SVG files

A diagram that will land in repo docs (architecture, flow, state) is drawn once as a file and used twice: first in the plan page, then in `docs/`. Throwaway sketches for one plan can stay inline `<svg>` or a ` ```mermaid ` fence (the local-page template renders it with beautiful-mermaid).

- **Mermaid as a file.** Write `<name>.mmd`, then `~/.claude/skills/artifact-diagramming/render-mermaid <name>.mmd` writes `<name>.svg` beside it: beautiful-mermaid, transparent, light colors with a dark media query (the theme rule below, already done). Commit the `.mmd` next to the `.svg` so the next edit re-renders instead of hand-patching.

- **Where.** A lasting design page draws into a `diagrams/` folder next to it. A plan draws into `plans/<slug>/diagrams/<doc>-<what>.svg`. Embed in the plan `.md` as `![alt](diagrams/<name>.svg)`. After approval copy to the repo's diagram folder if it has one, else `docs/assets/diagrams/`, and reference with a relative `![alt](...)` from the doc.
- **Theme inside the file.** The page's `currentColor` and template classes do not reach an `<img>`, and GitHub renders the file alone. Put one `<style>` in the SVG: literal light colors on classes, redefined under `@media (prefers-color-scheme: dark)`. No background rect - transparent sits on the host's own ground in both themes. A repo that pairs files instead (`x.svg` + `x-dark.svg`) keeps its pairs.
- **Describe it.** Root `<svg xmlns=... viewBox=... width=... height=... role="img" aria-labelledby="t d">` with `<title id="t">` (the claim) and `<desc id="d">` (the path in one or two sentences). The `![alt]` text states what the picture shows, not "diagram".
- **Check.** `rsvg-convert -w 1600 x.svg -o "$TMPDIR/x.png"` and read the PNG (light only, rsvg ignores the media query). Dark is checked by the plan page's `check-page` dark screenshots.
- **Commit** the SVGs with the doc and the code they describe.
