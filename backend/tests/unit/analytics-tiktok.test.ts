import { expect, test } from "vitest";
import { normalizeTikTokVideos } from "../../lib/analytics/tiktok";

test("normalizeTikTokVideos maps engagement fields", () => {
  const rows = normalizeTikTokVideos([
    { item_id: "v1", caption: "Hi", video_views: 9, likes: 2, comments: 1, shares: 0, reach: 8, share_url: "https://tiktok.com/x" },
  ]);
  expect(rows[0]).toMatchObject({
    platformContentId: "v1",
    views: 9,
    likes: 2,
    comments: 1,
    reach: 8,
    url: "https://tiktok.com/x",
  });
});
