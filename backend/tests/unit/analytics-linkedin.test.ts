import { expect, test } from "vitest";
import { normalizeLinkedInTotals, normalizeLinkedInDailySeries } from "../../lib/analytics/linkedin";

test("normalizeLinkedInTotals keeps only present metrics", () => {
  expect(normalizeLinkedInTotals("2026-12-17", { IMPRESSION: 10, REACTION: 2 })).toEqual([
    { day: "2026-12-17", impressions: 10, likes: 2 },
  ]);
  expect(normalizeLinkedInTotals("2026-12-17", {})).toEqual([]);
});

test("normalizeLinkedInDailySeries maps metric points", () => {
  expect(normalizeLinkedInDailySeries("IMPRESSION", [{ date: "2026-12-01", value: 5 }])).toEqual([{ day: "2026-12-01", impressions: 5 }]);
});
