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
import { cloudinaryConfig, sign } from "../../lib/media/cloudinary";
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
});

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "m_alice", tokenIdentifier: "clerk|m_alice" });
  const userId = await alice.mutation(api.users.store, {});
  /** A file as it is right after upload: in Convex storage, with its upload row. */
  const upload = (bytes: Uint8Array, type: string, ageMs = 0) =>
    t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type }));
      await ctx.db.insert("uploads", { userId, storageId, contentType: type, size: bytes.length, createdAt: Date.now() - ageMs });
      return storageId;
    });
  const row = (storageId: Id<"_storage">) => t.run((ctx) => ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique());
  const inConvex = (storageId: Id<"_storage">) => t.run(async (ctx) => !!(await ctx.db.system.get(storageId)));
  const post = (imageId: Id<"_storage">, status: "scheduled" | "posting" | "due" | "posted" | "failed" | "canceled", extra: { finishedAt?: number } = {}) =>
    t.run((ctx) => ctx.db.insert("publishes", { userId, kind: "manual", imageId, platform: "linkedin", status, createdAt: Date.now(), at: Date.now(), text: "hi", ...extra }));
  return { t, alice, userId, upload, row, inConvex, post };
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
});

describe("moving to Cloudinary", () => {
  it("an upload moves to Cloudinary byte for byte, leaves Convex storage, and keeps its id; links and reads follow it", async () => {
    const { t, userId, upload, row, inConvex } = await setup();
    const id = await upload(VIDEO, "video/mp4");
    const url = await t.action(internal.mediaNode.offload, { storageId: id });
    expect(url).toBe(`https://res.cloudinary.test/necro-test/video/upload/v1/necro/${userId}/${id}`);
    expect(cloud.assets.get(`necro/${userId}/${id}`)?.bytes).toEqual(VIDEO);
    expect(await inConvex(id)).toBe(false);
    expect((await row(id))?.cloud).toEqual({ publicId: `necro/${userId}/${id}`, url, resourceType: "video" });
    expect(await t.query(internal.media.urlOf, { storageId: id })).toBe(url);
    // Moving again does nothing; inspecting reads only byte ranges from the CDN.
    expect(await t.action(internal.mediaNode.offload, { storageId: id })).toBe(url);
    expect(cloud.calls.filter((c) => c.startsWith("upload"))).toHaveLength(1);
    const facts = await t.action(internal.media.inspect, { storageId: id });
    expect(facts).toMatchObject({ width: 720, height: 1280, hasAudio: true });
  });

  it("images go up as images; videos are inspected first (from Convex), then moved", async () => {
    const { t, upload, row } = await setup();
    const img = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { storageId: img });
    expect((await row(img))?.cloud?.resourceType).toBe("image");

    const vid = await upload(VIDEO, "video/mp4");
    await t.mutation(internal.media.saveFacts, { storageId: vid, facts: undefined }); // what inspect calls when done
    await t.finishAllScheduledFunctions(() => {});
    expect((await row(vid))?.cloud?.resourceType).toBe("video");
  });

  it("when Cloudinary fails the file stays in Convex (still usable), the reason is kept, and the cron retries it", async () => {
    const { t, upload, row, inConvex } = await setup();
    const id = await upload(PNG, "image/png", 10 * 60_000);
    cloud.failUploads = true;
    expect(await t.action(internal.mediaNode.offload, { storageId: id })).toBeNull();
    expect(await inConvex(id)).toBe(true);
    expect(await row(id)).toMatchObject({ offloadTries: 1, offloadError: expect.stringMatching(/Service unavailable/) });
    expect(await t.query(internal.media.urlOf, { storageId: id })).toMatch(/^https?:\/\//);
    cloud.failUploads = false;
    expect(await t.action(internal.mediaNode.offloadPending, {})).toBe(1);
    expect((await row(id))?.cloud).toBeTruthy();
    expect((await row(id))?.offloadError).toBeUndefined();
  });

  it("without Cloudinary keys nothing moves and nothing is sent anywhere", async () => {
    const { t, upload, inConvex } = await setup();
    for (const k of Object.keys(CLOUD)) delete process.env[k];
    const id = await upload(PNG, "image/png");
    expect(await t.action(internal.mediaNode.offload, { storageId: id })).toBeNull();
    expect(await inConvex(id)).toBe(true);
    expect(cloud.calls).toEqual([]);
  });

  it("an upload deleted while it was being moved leaves no copy on Cloudinary", async () => {
    const { t, upload, row } = await setup();
    const id = await upload(PNG, "image/png");
    const racing: FakeCloudinary = {
      ...cloud,
      handle: async (url, init) => {
        if (url.endsWith("/image/upload")) {
          const r = await row(id);
          if (r) await t.run((ctx) => ctx.db.delete(r._id)); // the post went out meanwhile
        }
        return cloud.handle(url, init);
      },
    };
    vi.stubGlobal("fetch", cloudFetch(racing));
    expect(await t.action(internal.mediaNode.offload, { storageId: id })).toBeNull();
    expect(cloud.calls).toEqual(["upload image", "destroy image"]);
    expect(cloud.assets.size).toBe(0);
  });
});

describe("kept only while needed", () => {
  it("a post that went out releases its media at once: the upload row, Convex copy and Cloudinary asset are gone", async () => {
    const { t, upload, row, post } = await setup();
    const id = await upload(VIDEO, "video/mp4");
    await t.action(internal.mediaNode.offload, { storageId: id });
    const a = await post(id, "posting");
    const b = await post(id, "posting"); // the same video to a second platform
    await t.mutation(internal.social.finishPublish, { publishId: a, status: "posted", url: "https://example.com/1" });
    await t.finishAllScheduledFunctions(() => {});
    expect(await row(id)).not.toBeNull(); // the other platform is still posting
    await t.mutation(internal.social.finishPublish, { publishId: b, status: "posted", url: "https://example.com/2" });
    await t.finishAllScheduledFunctions(() => {});
    expect(await row(id)).toBeNull();
    expect(cloud.assets.size).toBe(0);
    expect(cloud.calls).toContain("destroy video");
  });

  it("scheduled, posting, reminder, recently failed and drafted posts keep it; posted, cancelled and old failures do not", async () => {
    const { t, userId, upload, row, post } = await setup();
    const keep = async (status: "scheduled" | "posting" | "due" | "failed", extra = {}) => {
      const id = await upload(PNG, "image/png");
      await post(id, status, extra);
      expect(await t.mutation(internal.media.release, { storageId: id }), status).toBe(false);
      expect(await row(id), status).not.toBeNull();
    };
    await keep("scheduled");
    await keep("posting");
    await keep("due");
    await keep("failed", { finishedAt: Date.now() - FAILED_KEEP_MS + HOUR }); // can still be retried

    const drafted = await upload(PNG, "image/png");
    const keyId = await t.mutation(internal.apiKeys.insert, { userId, name: "Agent", hash: "b".repeat(64), prefix: "bbbbbbbb", scope: "write" });
    await t.run((ctx) => ctx.db.insert("postDrafts", { userId, keyId, text: "draft", platforms: ["linkedin"], imageId: drafted, createdAt: Date.now(), updatedAt: Date.now() }));
    expect(await t.mutation(internal.media.release, { storageId: drafted })).toBe(false);

    for (const [status, extra] of [["posted", {}], ["canceled", {}], ["failed", { finishedAt: Date.now() - FAILED_KEEP_MS - HOUR }]] as const) {
      const id = await upload(PNG, "image/png");
      await post(id, status, extra);
      expect(await t.mutation(internal.media.release, { storageId: id }), status).toBe(true);
      expect(await row(id), status).toBeNull();
    }
  });

  it("cancelling a scheduled post deletes its media; a reminder shared by hand does too", async () => {
    const { t, alice, upload, row, post } = await setup();
    const a = await upload(PNG, "image/png");
    const scheduled = await post(a, "scheduled");
    await alice.mutation(api.social.cancelScheduled, { publishId: scheduled });
    await t.finishAllScheduledFunctions(() => {});
    expect(await row(a)).toBeNull();

    const b = await upload(PNG, "image/png");
    const due = await post(b, "due");
    await alice.mutation(api.social.markShared, { publishId: due });
    await t.finishAllScheduledFunctions(() => {});
    expect(await row(b)).toBeNull();
  });

  it("the hourly sweep deletes unused uploads after 24 hours and anything no post needs; fresh and scheduled ones stay", async () => {
    const { t, upload, row, post } = await setup();
    const fresh = await upload(PNG, "image/png", HOUR);
    const unused = await upload(PNG, "image/png", UNUSED_KEEP_MS + HOUR);
    const waiting = await upload(VIDEO, "video/mp4", UNUSED_KEEP_MS + HOUR);
    await post(waiting, "scheduled");
    const done = await upload(PNG, "image/png", UNUSED_KEEP_MS + HOUR);
    await post(done, "posted");
    await t.action(internal.mediaNode.offload, { storageId: unused });

    expect(await t.mutation(internal.media.sweep, {})).toEqual({ dropped: 2 });
    await t.finishAllScheduledFunctions(() => {});
    expect(await row(fresh)).not.toBeNull();
    expect(await row(waiting)).not.toBeNull();
    expect(await row(unused)).toBeNull();
    expect(await row(done)).toBeNull();
    expect(cloud.assets.size).toBe(0); // the moved one was deleted on Cloudinary too
  });

  it("deleting the account deletes its media on Cloudinary", async () => {
    const { t, userId, upload } = await setup();
    const id = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { storageId: id });
    expect(cloud.assets.size).toBe(1);
    await t.mutation(internal.users.deleteBatch, { userId });
    await t.finishAllScheduledFunctions(() => {});
    expect(cloud.assets.size).toBe(0);
  });
});
