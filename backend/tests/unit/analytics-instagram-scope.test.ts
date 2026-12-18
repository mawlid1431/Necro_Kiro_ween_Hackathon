import { expect, test } from "vitest";
import { canReadAnalytics } from "../../lib/analytics/scopes";
import { authorizeUrl, requestedScopes } from "../../lib/social/providers";

test("instagram authorize URL requests manage_insights and force_reauth", () => {
  const url = authorizeUrl("instagram", {
    clientId: "app",
    redirectUri: "https://necro.malitos.tech/api/social/instagram/callback",
    state: "abc",
  });
  expect(url).toContain("instagram_business_manage_insights");
  expect(url).toContain("force_reauth=true");
});

test("youtube / linkedin / tiktok authorize URLs keep posting scopes and add analytics extras", () => {
  const yt = authorizeUrl("youtube", { clientId: "c", redirectUri: "https://r", state: "s" });
  expect(yt).toContain("youtube.upload");
  expect(yt).toContain("yt-analytics.readonly");
  expect(yt).toContain("prompt=consent");

  delete process.env.LINKEDIN_ANALYTICS_SCOPES;
  delete process.env.TIKTOK_ANALYTICS_SCOPES;
  const li = authorizeUrl("linkedin", { clientId: "c", redirectUri: "https://r", state: "s" });
  expect(li).toContain("w_member_social");
  expect(li).not.toContain("r_member_postAnalytics");
  expect(li).toContain("prompt=consent");

  process.env.LINKEDIN_ANALYTICS_SCOPES = "1";
  const liWithAnalytics = authorizeUrl("linkedin", { clientId: "c", redirectUri: "https://r", state: "s" });
  expect(liWithAnalytics).toContain("w_member_social");
  expect(liWithAnalytics).toContain("r_member_postAnalytics");
  delete process.env.LINKEDIN_ANALYTICS_SCOPES;

  const tt = authorizeUrl("tiktok", { clientId: "c", redirectUri: "https://r", state: "s" });
  expect(tt).toContain("video.publish");
  expect(tt).not.toContain("video.list");
  expect(tt).toContain("disable_auto_auth=1");
  process.env.TIKTOK_ANALYTICS_SCOPES = "1";
  const ttAnalytics = authorizeUrl("tiktok", { clientId: "c", redirectUri: "https://r", state: "s" });
  expect(ttAnalytics).toContain("video.list");
  expect(ttAnalytics).toContain("user.info.stats");
  delete process.env.TIKTOK_ANALYTICS_SCOPES;

  expect(requestedScopes("youtube")).toContain("yt-analytics.readonly");
  expect(requestedScopes("linkedin")).toContain("w_member_social");
  expect(requestedScopes("linkedin")).not.toContain("r_member_postAnalytics");
});

test("instagram analytics unlocks when manage_insights is in stored scope", () => {
  expect(canReadAnalytics("instagram", undefined)).toBe(false);
  expect(canReadAnalytics("instagram", "instagram_business_basic,instagram_business_content_publish")).toBe(false);
  expect(
    canReadAnalytics(
      "instagram",
      "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights",
    ),
  ).toBe(true);
});
