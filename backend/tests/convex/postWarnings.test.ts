import { describe, expect, it } from "vitest";
import { sameVideoMessage, videoKeyPrefix, manualKey } from "../../lib/social/dedupe";
import { tiktokAudienceError, tiktokAudited } from "../../lib/social/providers";

describe("post warnings (not blocks)", () => {
  it("finds the same video on the same platform whatever the caption", () => {
    const a = manualKey("instagram", "Caption one", "hashA");
    const b = manualKey("instagram", "A totally different caption", "hashA");
    const prefix = videoKeyPrefix("instagram", "hashA");
    expect(a.startsWith(prefix) && b.startsWith(prefix)).toBe(true);
    expect(manualKey("youtube", "Caption one", "hashA").startsWith(prefix)).toBe(false);
    expect(manualKey("instagram", "Caption one", "hashB").startsWith(prefix)).toBe(false);
  });
  it("says plainly that the video is already posted", () => {
    const fmt = () => "2026-12-19 15:54 UTC";
    expect(sameVideoMessage("Instagram", { status: "posted", createdAt: 1 }, fmt)).toMatch(/already posted to this Instagram account/);
    expect(sameVideoMessage("YouTube", { status: "scheduled", createdAt: 1 }, fmt)).toMatch(/already scheduled/);
  });
  it("warns about a TikTok audience until the app is approved", () => {
    expect(tiktokAudienceError("PUBLIC_TO_EVERYONE", {})).toMatch(/Only me/);
    expect(tiktokAudienceError("SELF_ONLY", {})).toMatch(/account is private/);
    expect(tiktokAudienceError("SELF_ONLY", { TIKTOK_APP_AUDITED: "1" })).toBeNull();
    expect(tiktokAudienceError("PUBLIC_TO_EVERYONE", { TIKTOK_APP_AUDITED: "1" })).toBeNull();
    expect(tiktokAudited({ TIKTOK_APP_AUDITED: "true" })).toBe(true);
  });
});
