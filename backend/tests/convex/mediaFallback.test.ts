// @vitest-environment node
// Cloudinary first, ImageKit when Cloudinary can't take a file. A file on ImageKit is read, posted and deleted on
// ImageKit, and follows the same "kept only while needed" rules: scheduled and failed posts keep it, a post that went
// out or was cancelled releases it, and the delete is confirmed. Browser tickets carry an ImageKit fallback that is
// locked to the user's folder.
import { convexTest } from "convex-test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { CLEANUP_RETRY_AFTER_MS, FAILED_KEEP_MS } from "../../convex/media";
import { folderFor } from "../../lib/media/cloudinary";
import { CLOUD, fakeCloudinary, type FakeCloudinary } from "./fakeCloudinary";
import { IK, fakeImageKit, type FakeImageKit } from "./fakeImageKit";

const modules = import.meta.glob("../../convex/**/*.*s");
const VIDEO = new Uint8Array(readFileSync(fileURLToPath(new URL("../fixtures/vertical720.mp4", import.meta.url))));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const HOUR = 3_600_000;

let cloud: FakeCloudinary;
let ik: FakeImageKit;
beforeEach(() => {
  Object.assign(process.env, CLOUD, IK);
  cloud = fakeCloudinary();
  ik = fakeImageKit();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return (await cloud.handle(url, init)) ?? (await ik.handle(url, init)) ?? new Response("unexpected request in test", { status: 500 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of [...Object.keys(CLOUD), ...Object.keys(IK)]) delete process.env[k];
});

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "m_alice", tokenIdentifier: "clerk|m_alice" });
  const bob = t.withIdentity({ subject: "m_bob", tokenIdentifier: "clerk|m_bob" });
  const userId = await alice.mutation(api.users.store, {});
  const bobId = await bob.mutation(api.users.store, {});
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
  const post = (imageId: Id<"uploads">, status: "scheduled" | "posting" | "posted" | "failed" | "canceled", extra: { finishedAt?: number } = {}) =>
    t.run((ctx) =>
      ctx.db.insert("publishes", { userId, kind: "manual", imageId, platform: "youtube", status, createdAt: Date.now(), at: Date.now(), text: "hi", mode: "auto", ...extra }),
    );
  return { t, alice, bob, userId, bobId, upload, row, liveRow, post };
}

describe("Cloudinary first, ImageKit fallback", () => {
  it("with Cloudinary working, files still go to Cloudinary and nothing touches ImageKit", async () => {
    const { t, upload, row } = await setup();
    const mediaId = await upload(VIDEO, "video/mp4");
    await t.action(internal.mediaNode.offload, { mediaId });
    expect((await row(mediaId))?.cloud?.provider).toBeUndefined();
    expect(cloud.assets.size).toBe(1);
    expect(ik.calls).toEqual([]);
  });

  it("when Cloudinary refuses the upload, the video goes to ImageKit byte for byte and is read from its original link", async () => {
    const { t, userId, upload, row } = await setup();
    cloud.failUploads = true;
    const mediaId = await upload(VIDEO, "video/mp4");
    const url = await t.action(internal.mediaNode.offload, { mediaId });
    const r = await row(mediaId);
    expect(r?.cloud).toMatchObject({ provider: "imagekit", resourceType: "video" });
    expect(url).toBe(`${IK.IMAGEKIT_URL_ENDPOINT}/${folderFor(userId)}/${mediaId}.mp4?tr=orig-true`);
    expect([...ik.files.values()][0].bytes).toEqual(VIDEO);
    expect(r?.storageId).toBeUndefined(); // left Convex storage
    // Posting reads the exact original (not ImageKit's re-encoded copy).
    const got = new Uint8Array(await (await fetch(url!)).arrayBuffer());
    expect(got).toEqual(VIDEO);
    expect(await t.action(internal.media.inspect, { mediaId })).toMatchObject({ width: 720, height: 1280 });
  });

  it("when both stores fail the file stays in Convex (still usable) and the cron retries it", async () => {
    const { t, upload, row } = await setup();
    cloud.failUploads = true;
    ik.failUploads = true;
    const mediaId = await upload(PNG, "image/png", 10 * 60_000); // the cron leaves brand-new uploads to their own move
    expect(await t.action(internal.mediaNode.offload, { mediaId })).toBeNull();
    expect((await row(mediaId))?.offloadError).toMatch(/Cloudinary: .*ImageKit: /);
    ik.failUploads = false;
    expect(await t.action(internal.mediaNode.offloadPending, {})).toBe(1);
    expect((await row(mediaId))?.cloud?.provider).toBe("imagekit");
  });
});

describe("ImageKit files are kept only while needed", () => {
  it("a scheduled post keeps its ImageKit video; once posted it is deleted on ImageKit and confirmed gone", async () => {
    const { t, upload, liveRow, post } = await setup();
    cloud.failUploads = true;
    const mediaId = await upload(VIDEO, "video/mp4");
    await t.action(internal.mediaNode.offload, { mediaId });
    const p = await post(mediaId, "scheduled");
    expect(await t.mutation(internal.media.release, { id: mediaId })).toBe(false);
    await t.finishAllScheduledFunctions(() => {});
    expect(ik.files.size).toBe(1); // still there for the scheduled post

    await t.run((ctx) => ctx.db.patch(p, { status: "posting" }));
    await t.mutation(internal.social.finishPublish, { publishId: p, status: "posted", url: "https://youtube.com/watch?v=x" });
    await t.finishAllScheduledFunctions(() => {});
    expect(await liveRow(mediaId)).toBeNull();
    expect(ik.files.size).toBe(0);
    expect(ik.calls).toContain("delete");
    expect(cloud.calls.filter((c) => c.startsWith("destroy"))).toEqual([]); // never sent to the wrong store
  });

  it("a recently failed post keeps it (for retry); cancelling a scheduled post deletes it", async () => {
    const { t, upload, liveRow, post, row } = await setup();
    cloud.failUploads = true;
    const failed = await upload(VIDEO, "video/mp4");
    await t.action(internal.mediaNode.offload, { mediaId: failed });
    await post(failed, "failed", { finishedAt: Date.now() - FAILED_KEEP_MS + HOUR });
    expect(await t.mutation(internal.media.release, { id: failed })).toBe(false);
    expect(await liveRow(failed)).not.toBeNull();

    const canceled = await upload(VIDEO, "video/mp4");
    await t.action(internal.mediaNode.offload, { mediaId: canceled });
    await post(canceled, "canceled");
    expect(await t.mutation(internal.media.release, { id: canceled })).toBe(true);
    await t.finishAllScheduledFunctions(() => {});
    expect((await row(canceled))?.status).toBe("deleted");
    expect(ik.files.size).toBe(1); // only the failed post's video is left
  });

  it("a delete ImageKit doesn't confirm is retried until it is gone", async () => {
    const { t, upload, row, post } = await setup();
    cloud.failUploads = true;
    const mediaId = await upload(PNG, "image/png");
    await t.action(internal.mediaNode.offload, { mediaId });
    await post(mediaId, "posted");
    ik.failDeletes = 1;
    await t.mutation(internal.media.release, { id: mediaId });
    await t.finishAllScheduledFunctions(() => {});
    expect((await row(mediaId))?.status).toBe("cleanup"); // first delete failed: not marked deleted
    expect(ik.files.size).toBe(1);
    // The half-hourly cleanup cron tries again once the delete is older than CLEANUP_RETRY_AFTER_MS.
    await t.run((ctx) => ctx.db.patch(mediaId, { deletedAt: Date.now() - CLEANUP_RETRY_AFTER_MS - 60_000 }));
    expect(await t.action(internal.mediaNode.cleanupPending, {})).toBe(1);
    expect((await row(mediaId))?.status).toBe("deleted");
    expect(ik.files.size).toBe(0);
  });
});

describe("browser and assistant tickets", () => {
  it("a ticket has an ImageKit fallback locked to the user's folder; a fallback upload becomes the user's media", async () => {
    const { alice, userId, row } = await setup();
    const ticket = (await alice.action(api.mediaNode.uploadTicket, { contentType: "video/mp4", size: VIDEO.length }))!;
    expect(ticket.provider).toBe("cloudinary");
    expect(ticket.fallback?.provider).toBe("imagekit");
    expect(ticket.fallback?.publicId).toMatch(new RegExp(`^${folderFor(userId)}/[a-f0-9]{20}\\.mp4$`));

    // Cloudinary refuses; the browser sends the same file to the fallback.
    cloud.failUploads = true;
    const form = new FormData();
    for (const [k, v] of Object.entries(ticket.fallback!.fields)) form.append(k, v);
    form.append("file", new File([VIDEO], "clip.mp4", { type: "video/mp4" }));
    expect((await fetch(ticket.fallback!.url, { method: "POST", body: form })).status).toBe(200);
    const r = await alice.action(api.mediaNode.registerBrowserUpload, { publicId: ticket.fallback!.publicId, resourceType: "video" });
    expect(r.contentType).toBe("video/mp4");
    expect((await row(r.mediaId))?.cloud).toMatchObject({ provider: "imagekit", url: expect.stringContaining("?tr=orig-true") });
  });

  it("a ticket can't be used for another folder, and another user's upload can't be registered", async () => {
    const { alice, bob, userId } = await setup();
    const ticket = (await alice.action(api.mediaNode.uploadTicket, { contentType: "video/mp4", size: VIDEO.length }))!;
    const fb = ticket.fallback!;
    const form = new FormData();
    for (const [k, v] of Object.entries({ ...fb.fields, folder: "/necro/posts/someone-else" })) form.append(k, v);
    form.append("file", new File([VIDEO], "clip.mp4"));
    expect((await fetch(fb.url, { method: "POST", body: form })).status).toBe(400);

    const ok = new FormData();
    for (const [k, v] of Object.entries(fb.fields)) ok.append(k, v);
    ok.append("file", new File([VIDEO], "clip.mp4"));
    await fetch(fb.url, { method: "POST", body: ok });
    await expect(bob.action(api.mediaNode.registerBrowserUpload, { publicId: fb.publicId, resourceType: "video" })).rejects.toThrow(/not yours/);
    expect(fb.publicId.startsWith(folderFor(userId))).toBe(true);
  });
});
