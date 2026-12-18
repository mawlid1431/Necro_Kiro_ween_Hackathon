import { expect, test } from "vitest";
import {
  linkedInUrnFromUrl,
  mergeLinkedInDaily,
  normalizeLinkedInTotals,
  normalizeLinkedInDailySeries,
} from "../../lib/analytics/linkedin";

test("normalizeLinkedInTotals keeps only present metrics", () => {
  expect(normalizeLinkedInTotals("2026-12-17", { IMPRESSION: 10, REACTION: 2 })).toEqual([
    { day: "2026-12-17", impressions: 10, likes: 2 },
  ]);
  expect(normalizeLinkedInTotals("2026-12-17", {})).toEqual([]);
});

test("normalizeLinkedInDailySeries maps metric points", () => {
  expect(normalizeLinkedInDailySeries("IMPRESSION", [{ date: "2026-12-01", value: 5 }])).toEqual([{ day: "2026-12-01", impressions: 5 }]);
});

test("mergeLinkedInDaily combines same-day metrics", () => {
  expect(
    mergeLinkedInDaily([
      { day: "2026-12-01", impressions: 5 },
      { day: "2026-12-01", likes: 2 },
      { day: "2026-12-02", comments: 1 },
    ]),
  ).toEqual([
    { day: "2026-12-01", impressions: 5, likes: 2 },
    { day: "2026-12-02", comments: 1 },
  ]);
});

test("linkedInUrnFromUrl extracts share and ugcPost URNs", () => {
  expect(linkedInUrnFromUrl("https://www.linkedin.com/feed/update/urn:li:share:123/")).toBe("urn:li:share:123");
  expect(linkedInUrnFromUrl("https://www.linkedin.com/feed/update/urn:li:ugcPost:456/")).toBe("urn:li:ugcPost:456");
  expect(linkedInUrnFromUrl("https://example.com")).toBeNull();
});
