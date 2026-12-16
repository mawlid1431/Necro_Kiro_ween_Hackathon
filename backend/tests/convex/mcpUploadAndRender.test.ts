// request_upload_link + create_video_from_script (recipe queued; render worker is separate).
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";

const modules = import.meta.glob("../../convex/**/*.*s");
const SECRET = "s".repeat(40);

afterEach(() => {
  delete process.env.MCP_SERVER_SECRET;
  delete process.env.APP_URL;
});

async function connect() {
  process.env.MCP_SERVER_SECRET = SECRET;
  process.env.APP_URL = "https://necro.malitos.tech";
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "u_link", tokenIdentifier: "clerk|u_link" });
  const userId = await alice.mutation(api.users.store, {});
  await t.mutation(internal.apiKeys.insert, {
    userId,
    name: "Claude",
    hash: "b".repeat(64),
    prefix: "bbbbbbbb",
    scope: "write",
    expiresAt: Date.now() + 30 * 86_400_000,
  });
  const who = await t.mutation(api.mcp.authenticate, { hash: "b".repeat(64), secret: SECRET });
  if (!who.ok) throw new Error("auth");
  return { t, userId, keyId: who.keyId, k: { secret: SECRET, userId, keyId: who.keyId } };
}

describe("request_upload_link", () => {
  it("mints a waiting link and completes when the user finishes", async () => {
    const { t, userId, k } = await connect();
    const link = await t.mutation(api.mcpUploadLink.request, { ...k, kind: "video", appOrigin: "https://necro.malitos.tech" });
    expect(link).toMatchObject({ status: "waiting", url: expect.stringMatching(/^https:\/\/necro\.malitos\.tech\/u\//) });
    const pub = await t.query(api.mcpUploadLink.publicGet, { code: link.code });
    expect(pub).toMatchObject({ status: "waiting", kind: "video" });

    const mediaId = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([new Uint8Array(64)], { type: "video/mp4" }));
      return await ctx.db.insert("uploads", { userId, storageId, contentType: "video/mp4", size: 64, createdAt: Date.now() });
    });
    await t.mutation(api.mcpUploadLink.markUploading, { code: link.code });
    await t.mutation(api.mcpUploadLink.complete, { code: link.code, mediaId });
    const st = await t.query(api.mcpUploadLink.status, { ...k, code: link.code });
    expect(st).toMatchObject({ status: "done", videoId: mediaId });
  });
});

describe("create_video_from_script", () => {
  it("queues a validated recipe and exposes status", async () => {
    const { t, k } = await connect();
    const created = await t.mutation(api.mcpVideoRender.create, {
      ...k,
      recipe: {
        scenes: [
          { id: "a", durationSec: 2, template: "title", texts: [{ text: "Hi", role: "title" }] },
          { id: "b", durationSec: 1, template: "end", texts: [{ text: "Bye", role: "title" }] },
        ],
      },
    });
    expect(created).toMatchObject({ status: "queued", durationSec: 3, next: expect.stringMatching(/get_render_status/) });
    const st = await t.query(api.mcpVideoRender.status, { ...k, renderId: created.renderId });
    expect(st).toMatchObject({ status: "queued", videoId: null });
    await t.mutation(api.mcpVideoRender.workerMark, {
      secret: SECRET,
      renderId: created.renderId,
      status: "done",
      videoId: await t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob([new Uint8Array(8)], { type: "video/mp4" }));
        return await ctx.db.insert("uploads", {
          userId: k.userId,
          storageId,
          contentType: "video/mp4",
          size: 8,
          createdAt: Date.now(),
        });
      }),
    });
    expect(await t.query(api.mcpVideoRender.status, { ...k, renderId: created.renderId })).toMatchObject({ status: "done" });
  });

  it("rejects an invalid recipe", async () => {
    const { t, k } = await connect();
    await expect(t.mutation(api.mcpVideoRender.create, { ...k, recipe: { scenes: [] } })).rejects.toThrow();
  });
});
