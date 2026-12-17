import { expect, test } from "vitest";
import { normalizeYoutubeDayReport, normalizeYoutubeVideos } from "../../lib/analytics/youtube";

test("normalizeYoutubeDayReport maps day rows and skips bad days", () => {
  const daily = normalizeYoutubeDayReport({
    columnHeaders: [
      { name: "day" },
      { name: "views" },
      { name: "likes" },
      { name: "comments" },
      { name: "shares" },
      { name: "estimatedMinutesWatched" },
      { name: "subscribersGained" },
      { name: "subscribersLost" },
    ],
    rows: [
      ["2026-12-01", 100, 4, 1, 2, 10, 3, 1],
      ["bad", 1, 0, 0, 0, 0, 0, 0],
    ],
  });
  expect(daily).toHaveLength(1);
  expect(daily[0]).toMatchObject({
    day: "2026-12-01",
    views: 100,
    likes: 4,
    comments: 1,
    shares: 2,
    watchTimeSec: 600,
    followersDelta: 2,
  });
});

test("normalizeYoutubeVideos maps statistics", () => {
  const rows = normalizeYoutubeVideos([
    {
      id: "abc",
      snippet: { title: "Hello", publishedAt: "2026-01-01T00:00:00Z", thumbnails: { default: { url: "https://i.yt/d.jpg" } } },
      statistics: { viewCount: "50", likeCount: "3", commentCount: "1" },
    },
  ]);
  expect(rows[0]).toMatchObject({
    platformContentId: "abc",
    title: "Hello",
    url: "https://www.youtube.com/watch?v=abc",
    views: 50,
    likes: 3,
    comments: 1,
  });
});
