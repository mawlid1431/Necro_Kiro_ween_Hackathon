import { expect, test } from "vitest";
import { normalizeInstagramAccountInsights, normalizeInstagramMedia } from "../../lib/analytics/instagram";

test("normalizeInstagramAccountInsights maps reach and profile views by day", () => {
  const daily = normalizeInstagramAccountInsights([
    {
      name: "reach",
      values: [
        { value: 12, end_time: "2025-12-16T08:00:00+0000" },
        { value: 40, end_time: "2025-12-17T08:00:00+0000" },
      ],
    },
    {
      name: "profile_views",
      values: [{ value: 3, end_time: "2025-12-17T08:00:00+0000" }],
    },
  ]);
  expect(daily).toEqual([
    { day: "2025-12-16", reach: 12 },
    { day: "2025-12-17", reach: 40, profileViews: 3 },
  ]);
});

test("normalizeInstagramMedia merges media fields with insight reach/views", () => {
  const rows = normalizeInstagramMedia([
    {
      id: "m1",
      caption: "Hello Meta",
      permalink: "https://instagram.com/p/x",
      like_count: 5,
      comments_count: 2,
      timestamp: "2025-12-16T12:00:00+0000",
      insights: [
        { name: "reach", values: [{ value: 90 }] },
        { name: "views", total_value: { value: 120 } },
        { name: "shares", values: [{ value: 1 }] },
      ],
    },
  ]);
  expect(rows[0]).toMatchObject({
    platformContentId: "m1",
    caption: "Hello Meta",
    url: "https://instagram.com/p/x",
    likes: 5,
    comments: 2,
    reach: 90,
    views: 120,
    shares: 1,
  });
});
