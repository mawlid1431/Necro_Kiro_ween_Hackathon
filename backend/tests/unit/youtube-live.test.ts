// YouTube reports views 2–3 days late: the days since are filled from its live running counters.
import { describe, expect, it } from "vitest";
import { fillFromCounters } from "../../lib/analytics/types";

describe("YouTube live days from running counters", () => {
  it("fills days Analytics hasn't reported with counter differences, keeping official numbers where they exist", () => {
    const { rows, liveDays } = fillFromCounters(
      [
        { day: "2026-12-18", views: 363, likes: 9, lifetimeViews: 10_000, lifetimeLikes: 500 }, // seeded at the last reported day
        { day: "2026-12-19", followers: 169 }, // no counter saved that day
        { day: "2026-12-20", followers: 169, lifetimeViews: 10_045, lifetimeLikes: 503 },
      ],
    );
    expect(rows.map((r) => [r.day, r.views, r.likes])).toEqual([
      ["2026-12-18", 363, 9],
      ["2026-12-19", undefined, undefined],
      ["2026-12-20", 45, 3],
    ]);
    expect(liveDays).toEqual(["2026-12-20"]);
  });

  it("never counts a day twice once YouTube reports the day in between, and uses the counter before the window", () => {
    const { rows } = fillFromCounters(
      [
        { day: "2026-12-19", views: 30, likes: 1 }, // reported later, no counter of its own
        { day: "2026-12-20", lifetimeViews: 10_045, lifetimeLikes: 503 },
        { day: "2026-12-21", lifetimeViews: 10_100, lifetimeLikes: 503 },
      ],
      { lifetimeViews: 10_000, lifetimeLikes: 500 }, // end of Dec 18
    );
    expect(rows.map((r) => [r.day, r.views, r.likes])).toEqual([
      ["2026-12-19", 30, 1],
      ["2026-12-20", 15, 2], // 10,045 − (10,000 + 30)
      ["2026-12-21", 55, 0],
    ]);
  });

  it("shows nothing (not a lifetime spike) when there is no earlier counter to compare with", () => {
    const { rows, liveDays } = fillFromCounters([{ day: "2026-12-20", followers: 169, lifetimeViews: 10_045 }]);
    expect(rows[0].views).toBeUndefined();
    expect(liveDays).toEqual([]);
  });
});
