// qboard, qheader and qsidebar carry byte-equal copies: mods cannot import across mods.

const isJSON = (name) => name.endsWith(".json");
const RESCAN_MS = 60000;

// watchFolder: [] on cancel or reclaim, the root path when its batch overflowed => null, rescan all
export function changedNames(dir, paths) {
  if (!paths?.length) return null;
  const tail = dir.slice(dir.lastIndexOf("/", dir.lastIndexOf("/") - 1));
  const names = new Set();
  for (const p of paths) {
    const cut = p.lastIndexOf("/");
    if (!p.slice(0, cut).endsWith(tail)) return null;
    const name = p.slice(cut + 1);
    if (isJSON(name)) names.add(name);
  }
  return [...names];
}

// copies of a mod share one store => share results, never a pending promise (gotchas.md)
export function feedStore(dir, io, now = Date.now) {
  const feeds = new Map();
  const seen = new Map();
  let seq = 0;
  let scannedAt = null;
  const newer = (name, s) => (seen.get(name) ?? 0) < s;

  async function read(name) {
    const s = ++seq;
    let text = null;
    try {
      text = await io.readText(`${dir}/${name}`);
    } catch {
      text = null;
    }
    if (!newer(name, s)) return;
    seen.set(name, s);
    if (text === null) return void feeds.delete(name);
    let f;
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (f?.sessionId && f.status !== "ended") feeds.set(name, f);
    else feeds.delete(name);
  }

  async function rescan() {
    const s = ++seq;
    let names = [];
    try {
      names = (await io.readdir(dir)).filter(isJSON);
    } catch {
      names = [];
    }
    const listed = new Set(names);
    for (const name of feeds.keys()) {
      if (!listed.has(name) && newer(name, s)) {
        seen.set(name, s);
        feeds.delete(name);
      }
    }
    for (const name of names) await read(name);
    scannedAt = now();
  }

  // a missed watch event or a quiet watch (gotchas.md) heals within RESCAN_MS
  const stale = () => scannedAt === null || now() - scannedAt >= RESCAN_MS;

  return {
    list: () => [...feeds.values()],
    async update(paths) {
      const names = changedNames(dir, paths);
      if (names === null || stale()) return rescan();
      for (const name of names) await read(name);
    },
    async refresh() {
      if (stale()) await rescan();
    },
  };
}
