// The seed's Witching Hour posts (safe reminders, idempotent) and the YouTube posting rules (video, title,
// video only to YouTube, duplicates, editing a scheduled post).
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { createHash } from "node:crypto";
import { SAMPLE_VIDEO_BASE64, SAMPLE_VIDEO_SHA256 } from "../../lib/seed/sampleVideo";

const modules = import.meta.glob("../../convex/**/*.*s");
const HOUR = 3_600_000;

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "u_alice", tokenIdentifier: "clerk|u_alice" });
  const aliceId = await alice.mutation(api.users.store, {});
  return { t, alice, aliceId };
}

/** A stored file registered to the user, like registerUpload does after a real upload. Returns its media id. */
async function upload(t: ReturnType<typeof convexTest>, userId: Id<"users">, type: string, bytes = 1024) {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob([new Uint8Array(bytes).fill(7)], { type }));
    return await ctx.db.insert("uploads", { userId, storageId, contentType: type, size: bytes, createdAt: Date.now(), contentHash: `${type}-${bytes}` });
  });
}

const yt = { title: "How I read 100 feeds a day", privacy: "public" as const, madeForKids: false };

describe("seed: Witching Hour sample posts", () => {
  it("adds one shared post and two scheduled reminders, never auto posts, and a second run adds nothing", async () => {
    const { t, aliceId } = await setup();
    // Without the stored sample video, the video post waits; the other three are made.
    expect(await t.mutation(internal.seed.seedPosts, { userId: aliceId })).toEqual({ created: 3, total: 4 });
    expect(await t.mutation(internal.seed.seedPosts, { userId: aliceId })).toEqual({ created: 0, total: 4 });

    const rows = await t.run((ctx) => ctx.db.query("publishes").withIndex("by_user_at", (q) => q.eq("userId", aliceId)).collect());
    expect(rows).toHaveLength(4); // the LinkedIn + X post is one group of two rows
    expect(rows.every((r) => r.mode === "reminder" && r.kind === "manual" && r.via === "seed" && r.groupId)).toBe(true);
    expect(rows.filter((r) => r.status === "posted")).toHaveLength(1);
    const scheduled = rows.filter((r) => r.status === "scheduled");
    expect(scheduled).toHaveLength(3);
    expect(scheduled.every((r) => r.jobId && (r.at ?? 0) > Date.now())).toBe(true);
    const pair = scheduled.filter((r) => r.idemKey === "seed:scheduled-linkedin-x");
    expect(pair.map((r) => r.platform).sort()).toEqual(["linkedin", "x"]);
    expect(new Set(pair.map((r) => r.groupId)).size).toBe(1);
  });

  it("the sample video is a real MP4, and the video post goes to YouTube, TikTok and LinkedIn as reminders", async () => {
    const { t, alice, aliceId } = await setup();
    const bytes = Buffer.from(SAMPLE_VIDEO_BASE64, "base64");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(SAMPLE_VIDEO_SHA256);
    expect(bytes.subarray(4, 8).toString("ascii")).toBe("ftyp"); // MP4 header

    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([bytes], { type: "video/mp4" })));
    const videoId = await t.mutation(internal.seed.registerSampleVideo, { userId: aliceId, storageId, size: bytes.length });
    expect(await t.query(internal.seed.sampleVideoFor, { userId: aliceId })).toBe(videoId);
    expect(await t.mutation(internal.seed.seedPosts, { userId: aliceId, videoId })).toEqual({ created: 4, total: 4 });
    expect(await t.mutation(internal.seed.seedPosts, { userId: aliceId, videoId })).toEqual({ created: 0, total: 4 });

    const rows = await t.run((ctx) => ctx.db.query("publishes").withIndex("by_user_at", (q) => q.eq("userId", aliceId)).collect());
    const video = rows.filter((r) => r.idemKey === "seed:scheduled-video");
    expect(video.map((r) => r.platform).sort()).toEqual(["linkedin", "tiktok", "youtube"]);
    expect(video.every((r) => r.mode === "reminder" && r.imageId === videoId && r.status === "scheduled")).toBe(true);
    expect(video.find((r) => r.platform === "youtube")?.youtube).toMatchObject({ short: true, privacy: "private" });
    expect(video.find((r) => r.platform === "tiktok")?.tiktok).toMatchObject({ privacyLevel: "SELF_ONLY", aiGenerated: true });

    // It shows in Witching Hour as a video, ready to edit.
    const now = Date.now();
    const entries = await alice.query(api.social.timeline, { from: now, to: now + 4 * 24 * HOUR });
    expect(entries.filter((e) => e.mediaType === "video").map((e) => e.platform).sort()).toEqual(["linkedin", "tiktok", "youtube"]);
  });

  it("seeded posts show in the timeline with their caption, ready to edit", async () => {
    const { t, alice, aliceId } = await setup();
    await t.mutation(internal.seed.seedPosts, { userId: aliceId });
    const now = Date.now();
    const entries = await alice.query(api.social.timeline, { from: now - 3 * 24 * HOUR, to: now + 7 * 24 * HOUR });
    expect(entries).toHaveLength(4);
    expect(entries.every((e) => e.kind === "manual" && e.text && e.text.startsWith("Sample"))).toBe(true);
  });
});

describe("YouTube posting", () => {
  it("schedules a video with its title, privacy and Short flag; it is a reminder until YouTube is connected", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const at = Date.now() + 2 * HOUR;
    const res = await alice.mutation(api.social.composePost, { caption: "Behind the scenes. #necro", platforms: ["youtube"], storageId: video, at, youtube: { ...yt, short: true } });
    expect(res).toEqual([expect.objectContaining({ platform: "youtube", mode: "reminder" })]);
    const row = await t.run((ctx) => ctx.db.get(res[0].publishId));
    expect(row?.youtube).toEqual({ ...yt, short: true });
    expect(row?.imageId).toBe(video);

    const [entry] = await alice.query(api.social.timeline, { from: at - HOUR, to: at + HOUR });
    expect(entry).toMatchObject({ platform: "youtube", mediaType: "video", itemTitle: yt.title, youtube: { ...yt, short: true } });
  });

  it("refuses YouTube without a video or a title, and a video for other platforms", async () => {
    const { t, alice, aliceId } = await setup();
    const at = Date.now() + 2 * HOUR;
    const video = await upload(t, aliceId, "video/mp4");
    const image = await upload(t, aliceId, "image/jpeg");
    await expect(alice.mutation(api.social.composePost, { caption: "Hi", platforms: ["youtube"], storageId: image, at, youtube: yt })).rejects.toThrow(/needs a video/);
    await expect(alice.mutation(api.social.composePost, { caption: "Hi", platforms: ["youtube"], storageId: video, at })).rejects.toThrow(/title/);
    await expect(alice.mutation(api.social.composePost, { caption: "Hi", platforms: ["youtube"], storageId: video, at, youtube: { ...yt, title: "a".repeat(101) } })).rejects.toThrow(/100 characters/);
    await expect(alice.mutation(api.social.composePost, { caption: "Hi", platforms: ["youtube", "x"], storageId: video, at, youtube: yt })).rejects.toThrow(/YouTube, TikTok, Instagram and LinkedIn only/);
    await expect(alice.mutation(api.social.composePost, { caption: "a <b> tag", platforms: ["youtube"], storageId: video, at, youtube: yt })).rejects.toThrow(/< or >/);
  });

  it("refuses the same video and caption twice, like LinkedIn", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const args = { caption: "Same video", platforms: ["youtube" as const], storageId: video, at: Date.now() + 2 * HOUR, youtube: yt };
    await alice.mutation(api.social.composePost, args);
    await expect(alice.mutation(api.social.composePost, { ...args, at: Date.now() + 3 * HOUR })).rejects.toThrow(/Already scheduled for YouTube/);
  });

  it("edits a scheduled YouTube post from Witching Hour: caption, title and time, keeping the video", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const [first] = await alice.mutation(api.social.composePost, { caption: "Old caption", platforms: ["youtube"], storageId: video, at: Date.now() + 2 * HOUR, youtube: yt });
    const newAt = Date.now() + 5 * HOUR;
    await alice.mutation(api.social.editScheduled, { publishId: first.publishId, text: "New caption", at: newAt, youtube: { ...yt, title: "A better title", privacy: "unlisted" } });
    const rows = await t.run((ctx) => ctx.db.query("publishes").withIndex("by_user_at", (q) => q.eq("userId", aliceId)).collect());
    const live = rows.filter((r) => r.status === "scheduled");
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ text: "New caption", at: newAt, imageId: video, youtube: { title: "A better title", privacy: "unlisted", madeForKids: false } });
  });

  it("an article (Resurrect) can never be sent to YouTube", async () => {
    const { alice } = await setup();
    const fake = "jd7000000000000000000000000000" as Id<"drafts">;
    await expect(alice.mutation(api.social.schedule, { draftId: fake, platform: "youtube", text: "x", at: Date.now() + HOUR })).rejects.toThrow();
  });
});
