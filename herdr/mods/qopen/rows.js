export const HEADER = "filter: @link @typed @ticket @wrote @made @edit @file @tool @prose   enter=open   ctrl-o=browser   ctrl-y=copy   shift-up/down=scroll preview";

export function parseRows(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [kind, tag, score, target, label] = line.split("\t");
    if (!target) {
      rows.push({ sep: true });
      continue;
    }
    rows.push({ kind, tag, score: Number(score), target, label: label ?? "" });
  }
  return rows;
}

function fuzzy(hay, term) {
  let i = 0;
  for (const ch of term) {
    i = hay.indexOf(ch, i);
    if (i < 0) return false;
    i++;
  }
  return true;
}

export function filterRows(rows, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (r) => {
    const hay = `${r.tag} ${r.label} ${r.target}`.toLowerCase();
    return terms.every((t) => fuzzy(hay, t));
  };
  const sep = rows.findIndex((r) => r.sep);
  const pins = (sep < 0 ? [] : rows.slice(0, sep)).filter(hit);
  const scan = (sep < 0 ? rows : rows.slice(sep + 1)).filter(hit);
  return pins.length && scan.length ? [...pins, { sep: true }, ...scan] : [...pins, ...scan];
}

export function isMarkdown(row) {
  return row.kind === "📄" && /\.(md|markdown)$/i.test(row.target);
}

export function stripAnsi(text) {
  return text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export function windowStart(start, at, size, total) {
  if (at < start) start = at;
  if (at >= start + size) start = at - size + 1;
  return Math.max(0, Math.min(start, Math.max(0, total - size)));
}

export function mdBlocks(text) {
  text = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  const blocks = [];
  let cur = [];
  let fence = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (m && !fence) fence = m[1];
    else if (m && m[1].startsWith(fence) && !m[2].trim()) fence = null;
    if (!fence && !line.trim()) {
      if (cur.length) blocks.push(cur.join("\n"));
      cur = [];
    } else cur.push(line);
  }
  if (cur.length) blocks.push(cur.join("\n"));
  return blocks;
}
