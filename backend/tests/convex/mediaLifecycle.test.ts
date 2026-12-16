// @vitest-environment node
// Post media lives on Cloudinary only while something needs it: moved out of Convex storage right after upload,
// read back for posting, and deleted (Cloudinary and the upload row) once its posts went out or were cancelled.
// Scheduled, posting, reminder, recently failed and drafted posts keep it; unused uploads go after 24 hours.
import { convexTest } from "convex-test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { FAILED_KEEP_MS, UNUSED_KEEP_MS } from "../../convex/media";
import { cloudinaryConfig, cloudinaryExpected, folderFor, sign } from "../../lib/media/cloudinary";
import { CLOUD, cloudFetch, fakeCloudinary, type FakeCloudinary } from "./fakeCloudinary";

const modules = import.meta.glob("../../convex/**/*.*s");
const VIDEO = new Uint8Array(readFileSync(fileURLToPath(new URL("../fixtures/vertical720.mp4", import.meta.url)))); // 720×1280, 30 fps
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const HOUR = 3_600_000;

let cloud: FakeCloudinary;
beforeEach(() => {
  Object.assign(process.env, CLOUD);
  cloud = fakeCloudinary();
  vi.stubGlobal("fetch", cloudFetch(cloud));
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(CLOUD)) delete process.env[k];
  delete process.env.APP_URL;
});

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "m_alice", tokenIdentifier: "clerk|m_alice" });
  const userId = await alice.mutation(api.users.store, {});
  /** A file as it is right after upload: in Convex storage, with its upload row. Returns the media id. */
  const upload = (bytes: Uint8Array, type: string, ageMs = 0) =>
    t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type }));
      return await ctx.db.insert("uploads", { userId, storageId, contentType: type, size: bytes.length, createdAt: Date.now() - ageMs });
    });
  const row = (mediaId: Id<"uploads">) => t.run((ctx) => ctx.db.get(mediaId));
  const liveRow = async (mediaId: Id<"uploads">) => {
    const r = await row(mediaId);
    return r && (r.status ?? "ready") === "ready" ? r : null;
  };
  const inConvex = (mediaId: Id<"uploads">) =>
    t.run(async (ctx) => {
      const r = await ctx.db.get(mediaId);
      return !!(r?.storageId && (await ctx.db.system.get(r.storageId)));
    });
  const post = (imageId: Id<"uploads">, status: "scheduled" | "posting" | "due" | "posted" | "failed" | "canceled", extra: { finishedAt?: number; mode?: "auto" | "reminder" } = {}) =>
    t.run((ctx) =>
      ctx.db.insert("publishes", {
        userId,
        kind: "manual",
        imageId,
        platform: "linkedin",
        status,
        createdAt: Date.now(),
        at: Date.now(),
        text: "hi",
        mode: extra.mode ?? "auto",
        ...extra,
      }),
    );
  return { t, alice, userId, upload, row, liveRow, inConvex, post };
}

describe("Cloudinary client", () => {
  it("signs like Cloudinary's documented example, and reads its keys from the environment", async () => {
    // https://cloudinary.com/documentation/authentication_signatures (example values)
    expect(await sign({ eager: "w_400,h_300,c_pad|w_260,h_200,c_crop", public_id: "sample_image", timestamp: 1315060510 }, "abcd")).toBe(
      "bfd09f95f331f558cbd1320e67aa8d488770583e",
    );
    expect(cloudinaryConfig()).toEqual({ cloudName: CLOUD.CLOUDINARY_CLOUD_NAME, apiKey: CLOUD.CLOUDINARY_API_KEY, apiSecret: CLOUD.CLOUDINARY_API_SECRET });
    expect(cloudinaryConfig({ CLOUDINARY_CLOUD_NAME: "x" })).toBeNull();
  });

  it("treats non-localhost APP_URL as requiring Cloudinary", () => {
    expect(cloudinaryExpected({ APP_URL: "https://necro.malitos.tech" })).toBe(true);
    expect(cloudinaryExpected({ APP_URL: "http://localhost:3000" })).toBe(false);
    expect(cloudinaryExpected({})).toBe(false);
  });
});

describe("moving to Cloudinary", () => {
  it("an upload moves to Cloudinary byte for byte, leaves Convex storage, and keeps its id; links and reads follow it", async () => {
    const { t, userId, upload, row, inConvex } = await setup();
    const mediaId = await upload(VIDEO, "video/mp4");
    const publicId = `${folderFor(userId)}/${mediaId}`;
    const url = await t.action(internal.mediaNode.offload, { mediaId });
    expect(url).toBe(`https://res.cloudinary.test/necro-test/video/upload/v1/${publicId}`);
    expect(cloud.assets.get(publicId)?.bytes).toEqual(VIDEO);
    expect(await inConvex(mediaId)).toBe(false);
    expect((await row(mediaId))?.cloud).toEqual({ publicId, url, resourceType: "video" });
    expect(await t.query(internal.media.urlOf, { id: mediaId })).toBe(url);
    // Moving again does nothing; inspecting reads only byte ranges from the CDN.
    expect(await t.action(internal.mediaNode.offload, { mediaId })).toBe(url);
    expect(cloud.calls.filter((c) => c.startsWith("upload"))).toHaveLength(1);
    const facts = await t.action(internal.media.inspect, { mediaId });
    expect(facts).toMatchObject({ width: 720, height: 1280, hasAudio: true });
  });

  it("images go up as images; videos are inspected first (from Convex), then moved", async () => {
    const { t, upload, row } = await setup();
    const img = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { mediaId: img });
    expect((await row(img))?.cloud?.resourceType).toBe("image");

    const vid = await upload(VIDEO, "video/mp4");
    await t.mutation(internal.media.saveFacts, { mediaId: vid, facts: undefined }); // what inspect calls when done
    await t.finishAllScheduledFunctions(() => {});
    expect((await row(vid))?.cloud?.resourceType).toBe("video");
  });

  it("when Cloudinary fails the file stays in Convex (still usable), the reason is kept, and the cron retries it", async () => {
    const { t, upload, row, inConvex } = await setup();
    const mediaId = await upload(PNG, "image/png", 10 * 60_000);
    cloud.failUploads = true;
    expect(await t.action(internal.mediaNode.offload, { mediaId })).toBeNull();
    expect(await inConvex(mediaId)).toBe(true);
    expect(await row(mediaId)).toMatchObject({ offloadTries: 1, offloadError: expect.stringMatching(/Service unavailable/) });
    expect(await t.query(internal.media.urlOf, { id: mediaId })).toMatch(/^https?:\/\//);
    cloud.failUploads = false;
    expect(await t.action(internal.mediaNode.offloadPending, {})).toBe(1);
    expect((await row(mediaId))?.cloud).toBeTruthy();
    expect((await row(mediaId))?.offloadError).toBeUndefined();
  });

  it("after MAX_OFFLOAD_TRIES the counter is reset so the cron can try again (never abandon forever)", async () => {
    const { t, upload, row } = await setup();
    const mediaId = await upload(PNG, "image/png", 10 * 60_000);
    cloud.failUploads = true;
    for (let i = 0; i < 5; i++) expect(await t.action(internal.mediaNode.offload, { mediaId })).toBeNull();
    expect(await row(mediaId)).toMatchObject({ offloadTries: 5 });
    expect(await t.action(internal.mediaNode.offloadPending, {})).toBe(0); // spent for this batch
    // Cool-down job clears the counter (same mutation the scheduler runs after OFFLOAD_RETRY_AFTER_MS).
    await t.mutation(internal.media.resetOffloadTries, { mediaId });
    expect(await row(mediaId)).toMatchObject({ offloadTries: 0 });
    cloud.failUploads = false;
    expect(await t.action(internal.mediaNode.offloadPending, {})).toBe(1);
    expect((await row(mediaId))?.cloud).toBeTruthy();
  });

  it("without Cloudinary keys nothing moves and nothing is sent anywhere", async () => {
    const { t, upload, inConvex } = await setup();
    for (const k of Object.keys(CLOUD)) delete process.env[k];
    const mediaId = await upload(PNG, "image/png");
    expect(await t.action(internal.mediaNode.offload, { mediaId })).toBeNull();
    expect(await inConvex(mediaId)).toBe(true);
    expect(cloud.calls).toEqual([]);
  });

  it("an upload deleted while it was being moved leaves no copy on Cloudinary", async () => {
    const { t, upload, row } = await setup();
    const mediaId = await upload(PNG, "image/png");
    const racing: FakeCloudinary = {
      ...cloud,
      handle: async (url, init) => {
        if (url.endsWith("/image/upload")) {
          const r = await row(mediaId);
          if (r) await t.run((ctx) => ctx.db.delete(r._id)); // the post went out meanwhile
        }
        return cloud.handle(url, init);
      },
    };
    vi.stubGlobal("fetch", cloudFetch(racing));
    expect(await t.action(internal.mediaNode.offload, { mediaId })).toBeNull();
    expect(cloud.calls).toEqual(["upload image", "destroy image"]);
    expect(cloud.assets.size).toBe(0);
  });
});

describe("kept only while needed", () => {
  it("a post that went out releases its media: Cloudinary is destroyed and the row is no longer usable", async () => {
    const { t, upload, liveRow, post } = await setup();
    const mediaId = await upload(VIDEO, "video/mp4");
    await t.action(internal.mediaNode.offload, { mediaId });
    const a = await post(mediaId, "posting");
    const b = await post(mediaId, "posting"); // the same video to a second platform
    await t.mutation(internal.social.finishPublish, { publishId: a, status: "posted", url: "https://example.com/1" });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(mediaId)).not.toBeNull(); // the other platform is still posting
    await t.mutation(internal.social.finishPublish, { publishId: b, status: "posted", url: "https://example.com/2" });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(mediaId)).toBeNull();
    expect(cloud.assets.size).toBe(0);
    expect(cloud.calls).toContain("destroy video");
  });

  it("failed publish keeps media; scheduled keeps media; posted (auto) releases", async () => {
    const { t, upload, liveRow, post } = await setup();

    const scheduled = await upload(PNG, "image/png");
    await post(scheduled, "scheduled");
    expect(await t.mutation(internal.media.release, { id: scheduled })).toBe(false);
    expect(await liveRow(scheduled)).not.toBeNull();

    const failed = await upload(PNG, "image/png");
    await post(failed, "failed", { finishedAt: Date.now() - FAILED_KEEP_MS + HOUR });
    expect(await t.mutation(internal.media.release, { id: failed })).toBe(false);
    expect(await liveRow(failed)).not.toBeNull();

    const oldFail = await upload(PNG, "image/png");
    await post(oldFail, "failed", { finishedAt: Date.now() - FAILED_KEEP_MS - HOUR });
    expect(await t.mutation(internal.media.release, { id: oldFail })).toBe(true);
    expect(await liveRow(oldFail)).toBeNull();

    const posted = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { mediaId: posted });
    await post(posted, "posted");
    expect(await t.mutation(internal.media.release, { id: posted })).toBe(true);
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(posted)).toBeNull();
    expect(cloud.assets.size).toBe(0);
  });

  it("scheduled, posting, reminder, recently failed and drafted posts keep it; posted, cancelled and old failures do not", async () => {
    const { t, userId, upload, liveRow, post } = await setup();
    const keep = async (status: "scheduled" | "posting" | "due" | "failed", extra = {}) => {
      const mediaId = await upload(PNG, "image/png");
      await post(mediaId, status, extra);
      expect(await t.mutation(internal.media.release, { id: mediaId }), status).toBe(false);
      expect(await liveRow(mediaId), status).not.toBeNull();
    };
    await keep("scheduled");
    await keep("posting");
    await keep("due");
    await keep("failed", { finishedAt: Date.now() - FAILED_KEEP_MS + HOUR }); // can still be retried

    const drafted = await upload(PNG, "image/png");
    const keyId = await t.mutation(internal.apiKeys.insert, { userId, name: "Agent", hash: "b".repeat(64), prefix: "bbbbbbbb", scope: "write" });
    await t.run((ctx) => ctx.db.insert("postDrafts", { userId, keyId, text: "draft", platforms: ["linkedin"], imageId: drafted, createdAt: Date.now(), updatedAt: Date.now() }));
    expect(await t.mutation(internal.media.release, { id: drafted })).toBe(false);

    for (const [status, extra] of [["posted", {}], ["canceled", {}], ["failed", { finishedAt: Date.now() - FAILED_KEEP_MS - HOUR }]] as const) {
      const mediaId = await upload(PNG, "image/png");
      await post(mediaId, status, extra);
      expect(await t.mutation(internal.media.release, { id: mediaId }), status).toBe(true);
      expect(await liveRow(mediaId), status).toBeNull();
    }
  });

  it("kept library media is never auto-deleted after its posts finish", async () => {
    const { t, alice, upload, liveRow, post } = await setup();
    const mediaId = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { mediaId });
    await alice.mutation(api.media.setKept, { mediaId, kept: true });
    const pub = await post(mediaId, "posting");
    await t.mutation(internal.social.finishPublish, { publishId: pub, status: "posted", url: "https://example.com/k" });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(mediaId)).not.toBeNull();
    expect(cloud.assets.size).toBe(1);
    // Sweep also leaves it alone.
    await t.run(async (ctx) => {
      const r = await ctx.db.get(mediaId);
      if (r) await ctx.db.patch(mediaId, { createdAt: Date.now() - UNUSED_KEEP_MS - HOUR });
    });
    await t.mutation(internal.media.sweep, {});
    expect(await liveRow(mediaId)).not.toBeNull();
    expect(cloud.assets.size).toBe(1);
  });

  it("cancelling a scheduled post deletes its media; a reminder shared by hand does too", async () => {
    const { t, alice, upload, liveRow, post } = await setup();
    const a = await upload(PNG, "image/png");
    const scheduled = await post(a, "scheduled");
    await alice.mutation(api.social.cancelScheduled, { publishId: scheduled });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(a)).toBeNull();

    const b = await upload(PNG, "image/png");
    const due = await post(b, "due");
    await alice.mutation(api.social.markShared, { publishId: due });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(b)).toBeNull();
  });

  it("the hourly sweep deletes unused uploads after 24 hours and anything no post needs; fresh and scheduled ones stay", async () => {
    const { t, upload, liveRow, post } = await setup();
    const fresh = await upload(PNG, "image/png", HOUR);
    const unused = await upload(PNG, "image/png", UNUSED_KEEP_MS + HOUR);
    const waiting = await upload(VIDEO, "video/mp4", UNUSED_KEEP_MS + HOUR);
    await post(waiting, "scheduled");
    const done = await upload(PNG, "image/png", UNUSED_KEEP_MS + HOUR);
    await post(done, "posted");
    await t.action(internal.mediaNode.offload, { mediaId: unused });

    expect(await t.mutation(internal.media.sweep, {})).toEqual({ dropped: 2, purged: 0 });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(fresh)).not.toBeNull();
    expect(await liveRow(waiting)).not.toBeNull();
    expect(await liveRow(unused)).toBeNull();
    expect(await liveRow(done)).toBeNull();
    expect(cloud.assets.size).toBe(0); // the moved one was deleted on Cloudinary too
  });

  it("deleting the account deletes its media on Cloudinary", async () => {
    const { t, userId, upload } = await setup();
    const mediaId = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { mediaId });
    expect(cloud.assets.size).toBe(1);
    await t.mutation(internal.users.deleteBatch, { userId });
    await t.finishAllScheduledFunctions(() => {});
    expect(cloud.assets.size).toBe(0);
  });
});
