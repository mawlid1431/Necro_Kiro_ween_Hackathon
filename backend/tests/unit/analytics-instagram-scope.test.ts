import { expect, test } from "vitest";
import { canReadAnalytics } from "../../lib/analytics/scopes";
import { authorizeUrl } from "../../lib/social/providers";

test("instagram authorize URL requests manage_insights and force_reauth", () => {
  const url = authorizeUrl("instagram", {
    clientId: "app",
    redirectUri: "https://necro.malitos.tech/api/social/instagram/callback",
    state: "abc",
  });
  expect(url).toContain("instagram_business_manage_insights");
  expect(url).toContain("force_reauth=true");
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
