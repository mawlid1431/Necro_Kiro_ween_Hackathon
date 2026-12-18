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

test("normalizeTikTokVideos maps Display API field names", () => {
  const rows = normalizeTikTokVideos([
    {
      id: "v2",
      title: "Clip",
      view_count: 100,
      like_count: 4,
      comment_count: 1,
      share_count: 2,
      cover_image_url: "https://cdn/x.jpg",
      share_url: "https://tiktok.com/y",
      create_time: 1_700_000_000,
    },
  ]);
  expect(rows[0]).toMatchObject({
    platformContentId: "v2",
    title: "Clip",
    views: 100,
    likes: 4,
    comments: 1,
    shares: 2,
    thumbnailUrl: "https://cdn/x.jpg",
    publishedAt: 1_700_000_000_000,
  });
});
