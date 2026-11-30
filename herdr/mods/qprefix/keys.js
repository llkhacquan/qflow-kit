export const HELP = "help";

export const BY_CHAR = {
  c: ["tab.new"],
  "%": ["pane.split", { direction: "right" }],
  '"': ["pane.split", { direction: "down" }],
  x: ["pane.close"],
  "&": ["tab.close"],
  z: ["pane.zoom"],
  n: ["tab.next"],
  p: ["tab.prev"],
  ",": ["tab.rename"],
  $: ["space.rename"],
  S: ["space.new"],
  T: ["layout.toggle", { id: "sidebar" }],
  q: ["layout.toggle", { id: "panel" }],
  t: ["layout.toggle", { id: "tabs" }],
  u: ["mod.open", { name: "qopen" }],
  ";": ["app.palette"],
  "/": HELP,
};

const BY_KEY = {
  left: ["pane.go", { direction: "left" }],
  right: ["pane.go", { direction: "right" }],
  up: ["qsidebar.up"],
  down: ["qsidebar.down"],
};

const NAV = {
  "go-left": ["left", "ctrl+h"],
  "go-down": ["down", "ctrl+j"],
  "go-up": ["up", "ctrl+k"],
  "go-right": ["right", "ctrl+l"],
};

const VIM_TMUX_NAVIGATOR_IS_VIM = /^g?(view|l?n?vim?x?|fzf)(diff)?$/;

export function navAction(command, processes) {
  const nav = NAV[command];
  if (!nav) return null;
  const [direction, keys] = nav;
  if (processes.some((name) => VIM_TMUX_NAVIGATOR_IS_VIM.test(name.split("/").pop().toLowerCase()))) return { keys };
  return { direction };
}

export const processNames = (pgrepOut) => pgrepOut.split("\n").map((l) => l.trim().split(/\s+/).slice(1).join(" ")).filter(Boolean);

export const SEND_PREFIX = "send-prefix";
export const LAST_AGENT = "last-agent";
export const OPEN_FORK = "open-fork";
export const NEEDS_YOU = "needs-you";
export const ATTN = ["qsidebar.attn"];
export const PREV_AGENT_KEY = "qflow.prev-agent";
export const OPENED_AT_KEY = "qflow.prefix-opened-at";
export const ACTIVE_KEY = "qflow.prefix-active";

export function action({ key, key_char: ch, modifiers }) {
  if (key === "tab") return ATTN;
  if (key === "f12" || (key === "space" && modifiers?.control)) return LAST_AGENT;
  if (key === "space") return SEND_PREFIX;
  if (ch === "g") return OPEN_FORK;
  if (ch && /^[1-9]$/.test(ch)) return ["tab.select", { index: Number(ch) }];
  return BY_CHAR[ch] ?? BY_KEY[key] ?? null;
}

export const HINT = [
  ["c", "new tab"],
  ['% "', "split"],
  ["x &", "close pane, tab"],
  ["z", "zoom"],
  ["n p 1-9", "tabs"],
  [", $", "rename tab, space"],
  ["S", "new space"],
  ["T", "sidebar"],
  ["q", "board"],
  ["t", "tabs"],
  ["g", "Fork"],
  ["u", "open links"],
  [";", "palette"],
  ["/", "help"],
  ["← →", "pane"],
  ["↑ ↓", "sidebar"],
  ["Tab", "needs you"],
  ["space", "send prefix"],
];

export const HELP_LINES = {
  c: "new tab in the focused terminal's folder (tmux new-window)",
  "%": "split the pane, the new one on the right",
  '"': "split the pane, the new one below",
  x: "close the focused pane",
  "&": "close the whole tab",
  z: "zoom the pane to fill the tab; again to unzoom",
  n: "go to the next tab, to the right",
  p: "go to the previous tab, to the left",
  ",": "rename the focused tab (tmux rename-window)",
  $: "rename the space (tmux rename-session)",
  S: "new space (a tmux session), with its own tabs",
  T: "show or hide the sidebar",
  q: "show or hide the side panel (qboard)",
  t: "show or hide the tab strip",
  u: "open the links and files the focused session touched (qopen)",
  ";": "command palette: search every Herdr and mod command",
  "/": "this help",
};

const MORE_PREFIX_LINES = [
  ["1-9", "go to tab 1 to 9"],
  ["g", "open the Fork git app on the focused terminal's folder"],
  ["← →", "move to the pane on the left or right"],
  ["↑ ↓", "move the sidebar cursor; the sidebar takes the keyboard"],
  ["Tab", "jump to the next agent that needs you: blocked, asked, then done"],
  ["ctrl-space F12", "prefix twice: back to the last focused terminal"],
  ["space", "send ctrl-space to the terminal"],
  ["Esc", "close the prefix and do nothing"],
];

const NAV_LINES = {
  "go-left": "move to the pane on the left",
  "go-down": "move to the pane below",
  "go-up": "move to the pane above",
  "go-right": "move to the pane on the right",
};

const digitTail = (s, sep) => {
  const i = s.lastIndexOf(sep);
  const tail = s.slice(i + 1);
  return i >= 0 && tail.length === 1 && tail >= "0" && tail <= "9" ? [s.slice(0, i + 1), tail] : null;
};

export function globalRows(bindings) {
  const rows = [];
  for (const { keys, action } of bindings) {
    const k = digitTail(keys, "-");
    const a = digitTail(action, ":");
    const last = rows.at(-1);
    if (k && a && k[1] === a[1] && last?.run && last.keys === k[0] && last.action === a[0] && Number(k[1]) === Number(last.to) + 1) {
      last.to = k[1];
      continue;
    }
    rows.push(k && a && k[1] === a[1] ? { run: true, keys: k[0], action: a[0], from: k[1], to: k[1] } : { keys, action });
  }
  return rows.map((r) => {
    if (!r.run) return [r.keys, r.action];
    const n = r.from === r.to ? r.from : `${r.from}..${r.to}`;
    return [`${r.keys}${n}`, `${r.action}${n}`];
  });
}

export function helpSections(bindings) {
  return [
    { title: "prefix (ctrl-space or F12), then", rows: [...Object.keys(BY_CHAR).map((ch) => [ch, HELP_LINES[ch]]), ...MORE_PREFIX_LINES] },
    { title: "no prefix, qflow layout (passes through to vim, nvim, fzf)", rows: Object.entries(NAV).map(([command, [, keys]]) => [keys.replace("+", "-"), NAV_LINES[command]]) },
    { title: "global keys (keys.json)", rows: globalRows(bindings.filter((b) => b.section === "global")) },
    { title: "commands", rows: [["prefix ;", "opens the command palette for every command, mods included"]] },
  ];
}

export const COMMON_HINT = [
  ["ctrl-space F12", "prefix"],
  ["prefix c", "new tab"],
  ['prefix % "', "split"],
  ["prefix Tab", "needs you"],
];
