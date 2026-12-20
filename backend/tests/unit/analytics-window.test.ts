import { describe, expect, it } from "vitest";
import { snapshotsToDaily, windowTotals } from "../../lib/analytics/types";

describe("analytics window totals", () => {
  it("adds up daily views but keeps followers at today's count (YouTube: 169 subscribers, not 3 x 169)", () => {
    const rows = [
      { day: "2026-12-18", views: 100, followers: 168 },
      { day: "2026-12-19", views: 200, followers: 169 },
      { day: "2026-12-20", views: 351, followers: 169 },
    ];
    expect(windowTotals(rows, false)).toEqual({ views: 651, followers: 169 });
  });

  it("uses TikTok's latest lifetime snapshot, not the sum of every day's snapshot (11 followers, not 22)", () => {
    const rows = [
      { day: "2026-12-20", views: 2004, likes: 52, followers: 11 },
      { day: "2026-12-19", views: 2003, likes: 52, followers: 11 },
    ];
    expect(windowTotals(rows, true)).toEqual({ views: 2004, likes: 52, followers: 11 });
  });

  it("charts what each TikTok day added, never a whole lifetime as one day's spike", () => {
    const rows = [
      { day: "2026-12-19", views: 2003, likes: 50 },
      { day: "2026-12-20", views: 2010, likes: 52 },
    ];
    expect(snapshotsToDaily(rows)).toEqual([{ day: "2026-12-19" }, { day: "2026-12-20", views: 7, likes: 2 }]);
    expect(snapshotsToDaily(rows, { views: 2000, likes: 50 })[0]).toEqual({ day: "2026-12-19", views: 3, likes: 0 });
  });
});
