import { test } from "node:test";
import assert from "node:assert/strict";
import { QUOTA_MAX_AGE_MS, parseQuota, quotaTier, untilLabel } from "../mods/qstatus/format.js";

const NOW = Date.parse("2026-11-25T10:00:00Z");
const cache = (over = {}) => JSON.stringify({
  timestamp: NOW - 60000,
  status: "available",
  data: { five_hour: { resets_at: "2026-11-25T14:40:00+00:00" }, seven_day: { resets_at: "2026-11-30T03:00:00+00:00" } },
  snapshot: { fiveHourPercent: 38, weekPercent: 72 },
  ...over,
});

test("a fresh available cache gives both bars with reset times", () => {
  assert.deepEqual(parseQuota(cache(), NOW), {
    five: { pct: 38, reset: Date.parse("2026-11-25T14:40:00Z") },
    week: { pct: 72, reset: Date.parse("2026-11-30T03:00:00Z") },
  });
});

test("error status, stale cache, missing or broken file => hidden", () => {
  assert.equal(parseQuota(cache({ status: "error" }), NOW), null);
  assert.equal(parseQuota(cache({ timestamp: NOW - QUOTA_MAX_AGE_MS - 1 }), NOW), null);
  assert.equal(parseQuota(null, NOW), null);
  assert.equal(parseQuota("{", NOW), null);
  assert.equal(parseQuota(cache({ snapshot: {} }), NOW), null);
});

test("one window missing keeps the other; no reset time => null", () => {
  const q = parseQuota(cache({ snapshot: { weekPercent: 5 }, data: {} }), NOW);
  assert.deepEqual(q, { five: null, week: { pct: 5, reset: null } });
});

test("percent is clamped to 0..100", () => {
  assert.equal(parseQuota(cache({ snapshot: { fiveHourPercent: 130, weekPercent: -3 } }), NOW).five.pct, 100);
  assert.equal(parseQuota(cache({ snapshot: { fiveHourPercent: 130, weekPercent: -3 } }), NOW).week.pct, 0);
});

test("tiers: green, yellow at 70, red at 90", () => {
  assert.deepEqual([0, 69, 70, 89, 90, 100].map(quotaTier), ["green", "green", "yellow", "yellow", "red", "red"]);
});

test("until label picks days, hours or minutes", () => {
  assert.equal(untilLabel(NOW + (4 * 60 + 40) * 60000, NOW), "4h 40m");
  assert.equal(untilLabel(NOW + (4 * 1440 + 17 * 60) * 60000, NOW), "4d 17h");
  assert.equal(untilLabel(NOW + 9 * 60000, NOW), "9m");
  assert.equal(untilLabel(NOW - 60000, NOW), "0m");
  assert.equal(untilLabel(null, NOW), "");
});
