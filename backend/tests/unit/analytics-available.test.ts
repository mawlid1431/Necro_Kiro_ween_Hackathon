import { describe, expect, it } from "vitest";
import { analyticsAvailable } from "../../lib/social/providers";

describe("analyticsAvailable", () => {
  it("LinkedIn is unavailable without an approved analytics app", () => {
    expect(analyticsAvailable("linkedin", {})).toBe(false);
    expect(analyticsAvailable("linkedin", { LINKEDIN_ANALYTICS_SCOPES: "0", LINKEDIN_ANALYTICS_CLIENT_ID: "id" })).toBe(false);
  });
  it("LinkedIn is available with analytics app keys or the scopes flag", () => {
    expect(analyticsAvailable("linkedin", { LINKEDIN_ANALYTICS_CLIENT_ID: "id", LINKEDIN_ANALYTICS_CLIENT_SECRET: "s" })).toBe(true);
    expect(analyticsAvailable("linkedin", { LINKEDIN_ANALYTICS_SCOPES: "1" })).toBe(true);
  });
  it("other platforms are always available", () => {
    for (const p of ["tiktok", "instagram", "youtube"] as const) expect(analyticsAvailable(p, {})).toBe(true);
  });
});
