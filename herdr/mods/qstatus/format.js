export const QUOTA_FILE = "ck-usage-limits-cache.json";
export const QUOTA_MAX_AGE_MS = 5 * 60 * 1000;

function bar(pct, resetsAt) {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  const reset = Date.parse(resetsAt ?? "");
  return { pct: Math.max(0, Math.min(100, Math.round(pct))), reset: Number.isFinite(reset) ? reset : null };
}

export function parseQuota(text, now) {
  let c;
  try {
    c = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  if (c?.status !== "available" || typeof c.timestamp !== "number" || now - c.timestamp > QUOTA_MAX_AGE_MS) return null;
  const five = bar(c.snapshot?.fiveHourPercent, c.data?.five_hour?.resets_at);
  const week = bar(c.snapshot?.weekPercent, c.data?.seven_day?.resets_at);
  return five || week ? { five, week } : null;
}

export function quotaTier(pct) {
  return pct >= 90 ? "red" : pct >= 70 ? "yellow" : "green";
}

export function untilLabel(reset, now) {
  if (reset == null) return "";
  const mins = Math.max(0, Math.round((reset - now) / 60000));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}
