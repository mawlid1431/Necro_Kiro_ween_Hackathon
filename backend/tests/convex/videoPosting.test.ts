// Video posting to TikTok and LinkedIn, from the app and through an AI assistant (MCP): the TikTok choices TikTok's
// rules require, LinkedIn MP4 videos, duplicates, editing and deleting a scheduled post, and the real send code run
// against MOCK TikTok and LinkedIn APIs (global fetch is stubbed: nothing leaves the test).
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { seal } from "../../lib/social/crypto";
import { tiktokChunks } from "../../lib/social/providers";

const modules = import.meta.glob("../../convex/**/*.*s");
const SECRET = "s".repeat(40);
const HOUR = 3_600_000;
const ENV = ["MCP_SERVER_SECRET", "SOCIAL_TOKEN_KEY", "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) delete process.env[k];
});

async function setup() {
  process.env.MCP_SERVER_SECRET = SECRET;
  process.env.SOCIAL_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "v_alice", tokenIdentifier: "clerk|v_alice" });
  const aliceId = await alice.mutation(api.users.store, {});
  return { t, alice, aliceId };
}
type T = Awaited<ReturnType<typeof setup>>["t"];

async function upload(t: T, userId: Id<"users">, type: string, bytes = 2048) {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob([new Uint8Array(bytes).fill(9)], { type }));
    await ctx.db.insert("uploads", { userId, storageId, contentType: type, size: bytes, createdAt: Date.now(), contentHash: `${type}-${bytes}` });
    return storageId;
  });
}

function connect(t: T, userId: Id<"users">, platform: "tiktok" | "linkedin") {
  if (platform === "tiktok") {
    process.env.TIKTOK_CLIENT_KEY = "test-key";
    process.env.TIKTOK_CLIENT_SECRET = "test-secret";
  } else {
    process.env.LINKEDIN_CLIENT_ID = "test-id";
    process.env.LINKEDIN_CLIENT_SECRET = "test-secret";
  }
  return t.run((ctx) =>
    ctx.db.insert("connections", { userId, platform, accountId: platform === "tiktok" ? "open1" : "person1", name: "Test", accessToken: seal(`${platform}-token`), status: "active", connectedAt: Date.now() }),
  );
}

async function writeKey(t: T, userId: Id<"users">, scope: "read" | "write" = "write", ch = "7") {
  await t.mutation(internal.apiKeys.insert, {
    userId, name: `Claude ${scope}`, hash: ch.repeat(64), prefix: `necro_sk_${ch.repeat(8)}`, scope, expiresAt: scope === "write" ? Date.now() + 30 * 86_400_000 : undefined,
  });
  const who = await t.mutation(api.mcp.authenticate, { hash: ch.repeat(64), secret: SECRET });
  if (!who.ok) throw new Error("auth");
  return { secret: SECRET, userId, keyId: who.keyId };
}

const tk = {
  privacyLevel: "SELF_ONLY" as const,
  allowComments: true,
  allowDuet: false,
  allowStitch: false,
  yourBrand: false,
  brandedContent: false,
  aiGenerated: true,
  consentAt: 1,
};
const rows = (t: T, userId: Id<"users">) => t.run((ctx) => ctx.db.query("publishes").withIndex("by_user_at", (q) => q.eq("userId", userId)).collect());

describe("TikTok video posts from Necro", () => {
  it("a connected TikTok posts a video on its own with the creator's saved choices", async () => {
    const { t, alice, aliceId } = await setup();
    await connect(t, aliceId, "tiktok");
    const video = await upload(t, aliceId, "video/mp4");
    const [r] = await alice.mutation(api.social.composePost, { caption: "My AI video #necro", platforms: ["tiktok"], storageId: video, at: Date.now() + 2 * HOUR, tiktok: tk });
    expect(r).toMatchObject({ platform: "tiktok", mode: "auto" });
    const [row] = await rows(t, aliceId);
    expect(row.tiktok).toEqual(tk);
    expect(row.imageId).toBe(video);
  });

  it("without TikTok connected, or without choices, a TikTok video is a reminder", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const [r] = await alice.mutation(api.social.composePost, { caption: "Later", platforms: ["tiktok"], storageId: video, at: Date.now() + 2 * HOUR });
    expect(r.mode).toBe("reminder");
  });

  it("refuses choices TikTok forbids: no consent, branded content kept private", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const at = Date.now() + 2 * HOUR;
    await expect(alice.mutation(api.social.composePost, { caption: "x", platforms: ["tiktok"], storageId: video, at, tiktok: { ...tk, consentAt: 0 } })).rejects.toThrow(/Music Usage/);
    await expect(alice.mutation(api.social.composePost, { caption: "x", platforms: ["tiktok"], storageId: video, at, tiktok: { ...tk, brandedContent: true } })).rejects.toThrow(/Branded content cannot be private/);
  });

  it("one video goes to YouTube, TikTok and LinkedIn together; the same post twice is refused", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const args = {
      caption: "Launch day",
      platforms: ["youtube" as const, "tiktok" as const, "linkedin" as const],
      storageId: video,
      at: Date.now() + 2 * HOUR,
      youtube: { title: "Launch day", privacy: "public" as const, madeForKids: false },
      tiktok: tk,
    };
    const res = await alice.mutation(api.social.composePost, args);
    expect(res.map((r) => r.platform).sort()).toEqual(["linkedin", "tiktok", "youtube"]);
    await expect(alice.mutation(api.social.composePost, { ...args, at: Date.now() + 3 * HOUR })).rejects.toThrow(/Already scheduled/);
  });

  it("LinkedIn takes MP4 videos only", async () => {
    const { t, alice, aliceId } = await setup();
    const mov = await upload(t, aliceId, "video/quicktime");
    await expect(alice.mutation(api.social.composePost, { caption: "x", platforms: ["linkedin"], storageId: mov, at: Date.now() + 2 * HOUR })).rejects.toThrow(/MP4/);
  });

  it("editing a TikTok video's caption needs the choices (and consent) again", async () => {
    const { t, alice, aliceId } = await setup();
    const video = await upload(t, aliceId, "video/mp4");
    const [first] = await alice.mutation(api.social.composePost, { caption: "Old", platforms: ["tiktok"], storageId: video, at: Date.now() + 2 * HOUR, tiktok: tk });
    await expect(alice.mutation(api.social.editScheduled, { publishId: first.publishId, text: "New" })).rejects.toThrow(/consent again/);
    await alice.mutation(api.social.editScheduled, { publishId: first.publishId, text: "New", tiktok: { ...tk, privacyLevel: "FOLLOWER_OF_CREATOR", consentAt: 2 } });
    const live = (await rows(t, aliceId)).filter((r) => r.status === "scheduled");
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ text: "New", imageId: video, tiktok: { privacyLevel: "FOLLOWER_OF_CREATOR", consentAt: 2 } });
  });
});

describe("an AI assistant (MCP) schedules, edits and deletes a video post", () => {
  it("draft → schedule → edit → delete, exactly like the calendar", async () => {
    const { t, aliceId } = await setup();
    await connect(t, aliceId, "tiktok");
    const k = await writeKey(t, aliceId);
    const video = await upload(t, aliceId, "video/mp4");

    const draft = await t.mutation(api.mcpAgent.draftPost, {
      ...k,
      text: "Made with Claude",
      platforms: ["tiktok", "linkedin"],
      imageId: video,
      tiktok: tk,
    });
    expect(draft).toMatchObject({ status: "draft", image: { kind: "video" }, tiktok: tk });
    expect(draft.perPlatform.find((p) => p.platform === "tiktok")?.delivery).toBe("auto");

    const at = new Date(Date.now() + 3 * HOUR).toISOString();
    await expect(t.mutation(api.mcpAgent.schedulePost, { ...k, postId: draft.postId, atIso: at })).rejects.toThrow(/confirm/i);
    const scheduled = await t.mutation(api.mcpAgent.schedulePost, { ...k, postId: draft.postId, atIso: at, confirm: true });
    expect(scheduled.status).toBe("scheduled");
    expect((await rows(t, aliceId)).filter((r) => r.status === "scheduled")).toHaveLength(2);

    const edited = await t.mutation(api.mcpAgent.updatePost, { ...k, postId: scheduled.postId, text: "Made with Claude, v2", tiktok: { ...tk, consentAt: 5 }, confirm: true });
    expect(edited).toMatchObject({ status: "scheduled", text: "Made with Claude, v2" });

    // A READ-ONLY key or connection sees the calendar and the post, but cannot change or delete it.
    const r = await writeKey(t, aliceId, "read", "8");
    const seen = await t.query(api.mcpAgent.listPosts, { ...r, limit: 20 });
    expect(seen.some((p: { postId: string }) => p.postId === edited.postId)).toBe(true);
    expect((await t.query(api.mcpAgent.getPost, { ...r, postId: edited.postId })).status).toBe("scheduled");
    await expect(t.mutation(api.mcpAgent.updatePost, { ...r, postId: edited.postId, text: "hacked", confirm: true })).rejects.toThrow(/read only/);
    await expect(t.mutation(api.mcpAgent.cancelPost, { ...r, postId: edited.postId, confirm: true })).rejects.toThrow(/read only/);

    const canceled = await t.mutation(api.mcpAgent.cancelPost, { ...k, postId: edited.postId, confirm: true });
    expect(canceled.status).toBe("canceled");
    expect((await rows(t, aliceId)).filter((r) => r.status === "scheduled")).toHaveLength(0);
  });
});

describe("sending (mock TikTok and LinkedIn)", () => {
  it("splits big TikTok files into 64 MB chunks, the last one taking the rest", () => {
    const MB = 1024 * 1024;
    expect(tiktokChunks(10 * MB)).toMatchObject({ chunkSize: 10 * MB, count: 1, ranges: [[0, 10 * MB - 1]] });
    const big = tiktokChunks(150 * MB);
    expect(big.count).toBe(2);
    expect(big.ranges).toEqual([[0, 64 * MB - 1], [64 * MB, 150 * MB - 1]]);
  });

  it("posts the video to TikTok and LinkedIn with the saved choices", { timeout: 30_000 }, async () => {
    const { t, alice, aliceId } = await setup();
    await connect(t, aliceId, "tiktok");
    await connect(t, aliceId, "linkedin");
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
        if (url.includes("/creator_info/query/")) return Response.json({ data: { creator_nickname: "alice", privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"] }, error: { code: "ok" } });
        if (url.includes("/post/publish/video/init/")) return Response.json({ data: { publish_id: "pub1", upload_url: "https://upload.mock-tiktok.test/u1" }, error: { code: "ok" } });
        if (url.startsWith("https://upload.mock-tiktok.test/")) return new Response(null, { status: 201 });
        if (url.includes("/status/fetch/")) return Response.json({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [] }, error: { code: "ok" } });
        if (url.includes("/rest/videos?action=initializeUpload"))
          return Response.json({ value: { video: "urn:li:video:V1", uploadToken: "", uploadInstructions: [{ uploadUrl: "https://upload.mock-linkedin.test/v1", firstByte: 0, lastByte: 2047 }] } });
        if (url.startsWith("https://upload.mock-linkedin.test/")) return new Response(null, { status: 200, headers: { etag: "etag-1" } });
        if (url.includes("/rest/videos?action=finalizeUpload")) return new Response(null, { status: 200 });
        if (url.endsWith("/rest/posts")) return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:77" } });
        return new Response("unexpected request in test", { status: 500 });
      }),
    );
    const video = await upload(t, aliceId, "video/mp4");
    await alice.mutation(api.social.composePost, { caption: "Posted by Necro", platforms: ["tiktok", "linkedin"], storageId: video, tiktok: tk });
    await t.finishAllScheduledFunctions(() => {});

    const done = await rows(t, aliceId);
    expect(done.map((r) => [r.platform, r.status]).sort()).toEqual([["linkedin", "posted"], ["tiktok", "posted"]]);
    expect(done.find((r) => r.platform === "linkedin")?.url).toBe("https://www.linkedin.com/feed/update/urn:li:share:77/");

    const init = JSON.parse(calls.find((c) => c.url.includes("/video/init/"))!.body!);
    expect(init.post_info).toMatchObject({ title: "Posted by Necro", privacy_level: "SELF_ONLY", disable_comment: false, disable_duet: true, disable_stitch: true, is_aigc: true });
    expect(init.source_info).toEqual({ source: "FILE_UPLOAD", video_size: 2048, chunk_size: 2048, total_chunk_count: 1 });
    const post = JSON.parse(calls.find((c) => c.url.endsWith("/rest/posts"))!.body!);
    expect(post.content.media.id).toBe("urn:li:video:V1");
  });
});

describe("styled captions on the calendar", () => {
  it("a long caption in styled letters still loads in Witching Hour (no half letters in the title)", async () => {
    const { t, alice, aliceId } = await setup();
    await connect(t, aliceId, "tiktok");
    const video = await upload(t, aliceId, "video/mp4");
    const caption = "𝗡𝗲𝗰𝗿𝗼 𝘁𝗲𝘀𝘁 𝗽𝗼𝘀𝘁: 𝘀𝗰𝗵𝗲𝗱𝘂𝗹𝗶𝗻𝗴 𝗮 𝗧𝗶𝗸𝗧𝗼𝗸 𝘃𝗶𝗱𝗲𝗼 𝗳𝗿𝗼𝗺 𝗡𝗲𝗰𝗿𝗼.";
    const at = Date.now() + 2 * HOUR;
    await alice.mutation(api.social.composePost, { caption, platforms: ["tiktok"], storageId: video, at, tiktok: { privacyLevel: "SELF_ONLY", allowComments: false, allowDuet: false, allowStitch: false, yourBrand: false, brandedContent: false, aiGenerated: false, consentAt: Date.now() } });
    const [row] = await alice.query(api.social.timeline, { from: at - HOUR, to: at + HOUR });
    expect(row.itemTitle.endsWith("…")).toBe(true);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(row.itemTitle)).toBe(false);
    expect(() => JSON.parse(JSON.stringify(row.itemTitle))).not.toThrow();
  });
});
