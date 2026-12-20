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

import { audienceQuestion } from "../../lib/social/post";
describe("public or private is the user's call", () => {
  it("asks for each video platform with no audience, and nothing else", () => {
    expect(audienceQuestion(["youtube"], true, { title: "t", madeForKids: false }, undefined)).toMatch(/YouTube: public, unlisted or private/);
    expect(audienceQuestion(["tiktok"], true, undefined, undefined)).toMatch(/TikTok: who can see it/);
    expect(audienceQuestion(["tiktok"], false, undefined, undefined)).toBeNull(); // an image is only a reminder
    expect(audienceQuestion(["youtube", "tiktok"], true, { title: "t", privacy: "private", madeForKids: false }, { privacyLevel: "SELF_ONLY" })).toBeNull();
    expect(audienceQuestion(["linkedin"], true, undefined, undefined)).toBeNull();
  });
});
