import { expect, test } from "vitest";
import { canReadAnalytics } from "../../lib/analytics/scopes";

test("youtube needs yt-analytics.readonly", () => {
  expect(canReadAnalytics("youtube", "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload")).toBe(false);
  expect(canReadAnalytics("youtube", "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly")).toBe(true);
});

test("linkedin needs r_member_postAnalytics", () => {
  expect(canReadAnalytics("linkedin", "openid profile w_member_social")).toBe(false);
  expect(canReadAnalytics("linkedin", "openid profile w_member_social r_member_postAnalytics")).toBe(true);
});

test("tiktok needs video.list", () => {
  expect(canReadAnalytics("tiktok", "user.info.basic,video.publish")).toBe(false);
  expect(canReadAnalytics("tiktok", "user.info.basic,video.publish,video.list")).toBe(true);
});

test("instagram needs manage_insights", () => {
  expect(canReadAnalytics("instagram", "instagram_business_basic,instagram_business_content_publish")).toBe(false);
  expect(
    canReadAnalytics(
      "instagram",
      "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights",
    ),
  ).toBe(true);
});

test("x stays false without an analytics product", () => {
  expect(canReadAnalytics("x", "tweet.read tweet.write")).toBe(false);
});
