// @vitest-environment node
// Media inspection (real MP4/MOV files made with FFmpeg) and the rule-based post quality checks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "vitest";
import { bytesReader, describeMedia, inspectMp4, resolutionClass, type MediaFacts } from "../../lib/media/mp4";
import { checkPost } from "../../lib/quality/check";

const fixture = (name: string) => bytesReader(new Uint8Array(readFileSync(join(__dirname, "../fixtures", name))));

test("a landscape MP4 with audio: size, duration, frame rate, codecs", async () => {
  const m = await inspectMp4(fixture("landscape.mp4"));
  expect(m).toMatchObject({ container: "mp4", width: 320, height: 180, rotation: 0, videoCodec: "avc1", audioCodec: "mp4a", hasAudio: true });
  expect(m!.durationSec).toBeGreaterThan(0.9);
  expect(m!.durationSec).toBeLessThan(1.2);
  expect(Math.round(m!.fps!)).toBe(30);
  expect(describeMedia(m!)).toContain("320×180 (16:9 horizontal)");
});

test("a vertical MP4 without audio", async () => {
  const m = await inspectMp4(fixture("vertical.mp4"));
  expect(m).toMatchObject({ width: 180, height: 320, hasAudio: false });
  expect(Math.round(m!.fps!)).toBe(25);
  expect(m!.durationSec).toBeCloseTo(2, 0);
});

test("a phone video stored sideways with a rotation matrix is reported as displayed", async () => {
  const m = await inspectMp4(fixture("rotated.mov"));
  expect([90, 270]).toContain(m!.rotation);
  expect(m).toMatchObject({ width: 180, height: 320 });
});

test("not a video: undefined, never a guess", async () => {
  expect(await inspectMp4(bytesReader(new TextEncoder().encode("not a video at all")))).toBeUndefined();
  expect(await inspectMp4(bytesReader(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])))).toBeUndefined(); // WebM
});

test("resolution class never rounds up (no fake 4K)", () => {
  expect(resolutionClass({ width: 3840, height: 2160 })).toBe("4K");
  expect(resolutionClass({ width: 3840, height: 2100 })).toBe("1440p");
  expect(resolutionClass({ width: 1080, height: 1920 })).toBe("1080p");
  expect(resolutionClass({ width: 1280, height: 719 })).toBe("480p");
});

const hd: MediaFacts = { container: "mp4", width: 1920, height: 1080, rotation: 0, durationSec: 60, fps: 30, hasAudio: true, videoCodec: "avc1" };
const yt = { title: "Why small models win", privacy: "public" as const, madeForKids: false, tags: ["ai", "models", "startups"] };

test("YouTube without a video is critical: an article is not a video", () => {
  const r = checkPost({ platform: "youtube", text: "A clear description of the article and why it matters to builders today.", hashtags: [], youtube: yt });
  expect(r.blocked).toBe(true);
  expect(r.issues[0]).toMatchObject({ severity: "critical", area: "media" });
});

test("a horizontal video cannot be a Short; a good one passes", () => {
  const text = "Small models now beat large ones on narrow tasks. Here is what the article found and what it means for you.";
  const bad = checkPost({ platform: "youtube", text, hashtags: [], youtube: { ...yt, short: true }, media: { kind: "video", facts: hd } });
  expect(bad.blocked).toBe(true);
  expect(bad.issues.some((i) => /Short must be vertical/.test(i.message))).toBe(true);
  const ok = checkPost({ platform: "youtube", text, hashtags: [], link: "https://example.com/a", youtube: yt, media: { kind: "video", facts: hd } });
  expect(ok.blocked).toBe(false);
  expect(ok.score).toBeGreaterThan(80);
});

test("writing: generic phrases, invented numbers and over-length are caught", () => {
  const r = checkPost({
    platform: "x",
    text: "In today's fast-paced world this game-changer grew 73% overnight. ".repeat(5),
    hashtags: ["#ai"],
    sourceText: "The startup grew 12% last quarter.",
  });
  expect(r.blocked).toBe(true); // over 280
  expect(r.issues.some((i) => i.area === "writing" && /Generic phrasing/.test(i.message))).toBe(true);
  expect(r.issues.some((i) => i.area === "facts" && /73%/.test(i.message))).toBe(true);
});

test("instagram needs a JPEG image or a Reel-ready video", () => {
  const caption = "A caption with enough words to be a real caption here.";
  const reel = { container: "mp4" as const, width: 1080, height: 1920, rotation: 0 as const, durationSec: 12, fps: 30, hasAudio: true, videoCodec: "avc1", audioCodec: "mp4a" };
  expect(checkPost({ platform: "instagram", text: caption, hashtags: [] }).blocked).toBe(true);
  expect(checkPost({ platform: "instagram", text: caption, hashtags: [], media: { kind: "image", contentType: "image/png" } }).blocked).toBe(true);
  expect(checkPost({ platform: "instagram", text: caption, hashtags: [], media: { kind: "image", contentType: "image/jpeg" } }).blocked).toBe(false);
  expect(checkPost({ platform: "instagram", text: caption, hashtags: [], media: { kind: "video", contentType: "video/mp4", facts: reel } }).blocked).toBe(false);
  const tooShort = checkPost({ platform: "instagram", text: caption, hashtags: [], media: { kind: "video", contentType: "video/mp4", facts: { ...reel, durationSec: 1 } } });
  expect(tooShort.blocked).toBe(true);
  expect(tooShort.issues.some((i) => /3 seconds to 15 minutes/.test(i.message))).toBe(true);
  const webm = checkPost({ platform: "instagram", text: caption, hashtags: [], media: { kind: "video", contentType: "video/webm", facts: reel } });
  expect(webm.blocked).toBe(false);
  expect(webm.issues.some((i) => /converted to an H\.264 MP4/.test(i.message))).toBe(true);
});
