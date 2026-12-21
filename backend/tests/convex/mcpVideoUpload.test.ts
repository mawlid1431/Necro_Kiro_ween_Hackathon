// @vitest-environment node
// Videos from an AI assistant whose sandbox reaches Necro's MCP endpoint but NOT its storage host (*.convex.cloud):
// start_video_upload → upload_video_chunk → finish_video_upload, driven through the real MCP server (tools.ts) by a
// real MCP client, with Convex bridged to convex-test. Also: one chunk through the SDK's real HTTP transport (its body
// limit), every refusal (damaged, wrong type, too big, too small, out of order, another user), the 1-hour expiry,
// upload_post_video with videoUrl (network mocked; private addresses refused before any request) and the old flow.
import { convexTest } from "convex-test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { CHUNK_BASE64_MAX, CHUNK_BYTES, UPLOAD_TTL_MS, chunkCountFor, decodeBase64Chunk, missingChunks, sniffVideo, videoVerdict } from "../../lib/media/videoUpload";
import { MAX_VIDEO_BYTES } from "../../lib/social/post";
import { seal } from "../../lib/social/crypto";
import { CLOUD, cloudFetch, fakeCloudinary } from "./fakeCloudinary";

// The SSRF-safe fetcher's network (undici): a test answers instead, and every URL it was asked for is recorded.
const net = vi.hoisted(() => ({ handler: null as null | ((url: string) => Response), calls: [] as string[] }));
vi.mock("undici", async (importOriginal) => {
  const real = await importOriginal<typeof import("undici")>();
  return {
    ...real,
    fetch: (input: unknown, init: unknown) => {
      net.calls.push(String(input));
      if (!net.handler) return real.fetch(input as never, init as never); // only the opt-in live test
      try {
        return Promise.resolve(net.handler(String(input)));
      } catch (e) {
        return Promise.reject(e);
      }
    },
  };
});

const modules = import.meta.glob("../../convex/**/*.*s");
const SECRET = "s".repeat(40);
const fixture = (name: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))));
const VERTICAL_720 = fixture("vertical720.mp4"); // 720×1280, 30 fps, 4 s, with audio
const TINY = fixture("vertical.mp4"); // 180×320: below the 360 px minimum

// The real Short from the brief: ~5 MB, 1080×1920, 30 fps, 60 s. Made once with ffmpeg; skipped where there is none.
const SHORT_PATH = join(tmpdir(), "necro-short-1080x1920-60s.mp4");
function realShort(): Uint8Array | null {
  if (!existsSync(SHORT_PATH)) {
    try {
      execFileSync("ffmpeg", [
        "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=60", "-f", "lavfi", "-i", "sine=frequency=330:duration=60",
        "-c:v", "libx264", "-preset", "veryfast", "-b:v", "600k", "-maxrate", "600k", "-bufsize", "1200k", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-shortest", "-movflags", "+faststart", SHORT_PATH,
      ], { stdio: "ignore", timeout: 120_000 });
    } catch {
      return null;
    }
  }
  return new Uint8Array(readFileSync(SHORT_PATH));
}
const SHORT = realShort();

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
/** A valid MP4 made `total` bytes long with a trailing 'free' box (players and Necro's reader skip it). */
function padded(video: Uint8Array, total: number): Uint8Array {
  const out = new Uint8Array(total);
  out.set(video);
  new DataView(out.buffer).setUint32(video.length, total - video.length);
  out.set([0x66, 0x72, 0x65, 0x65], video.length + 4);
  return out;
}

beforeEach(() => {
  process.env.MCP_SERVER_SECRET = SECRET;
  net.handler = null;
  net.calls = [];
});
const ENV = ["MCP_SERVER_SECRET", "SOCIAL_TOKEN_KEY", "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", ...Object.keys(CLOUD)];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const k of ENV) delete process.env[k];
});

type Call = (name: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; data: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function connect() {
  const { buildServer } = await import("../../../frontend/app/api/mcp/tools");
  const { Client } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js");
  const { InMemoryTransport } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js");

  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "v_alice", tokenIdentifier: "clerk|v_alice" });
  const userId = await alice.mutation(api.users.store, {});
  await t.mutation(internal.apiKeys.insert, { userId, name: "Agent", hash: "a".repeat(64), prefix: "aaaaaaaa", scope: "write", expiresAt: Date.now() + 30 * 86_400_000 });
  const who = await t.mutation(api.mcp.authenticate, { hash: "a".repeat(64), secret: SECRET });
  if (!who.ok) throw new Error("auth");

  type Run = (ref: unknown, args: unknown) => Promise<unknown>;
  const loose = t as unknown as { query: Run; mutation: Run; action: Run };
  const bridge = { query: loose.query, mutation: loose.mutation, action: loose.action };
  const make = () => buildServer({ convex: bridge as never, secret: SECRET, userId, keyPrefix: who.prefix, keyId: who.keyId, scope: who.scope });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await make().connect(serverSide);
  const client = new Client({ name: "sandboxed-agent", version: "1.0.0" });
  await client.connect(clientSide);
  const call: Call = async (name, args = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
    let data: unknown;
    try {
      data = JSON.parse(r.content[0].text);
    } catch {
      data = r.content[0].text;
    }
    return { isError: !!r.isError, data };
  };
  return { t, alice, userId, keyId: who.keyId, call, make };
}

/** start → every chunk → the uploadId (asserting each step succeeded). */
async function sendAll(call: Call, bytes: Uint8Array, over: Record<string, unknown> = {}) {
  const s = await call("start_video_upload", { fileName: "clip.mp4", mimeType: "video/mp4", totalBytes: bytes.length, sha256: sha(bytes), ...over });
  expect(s.isError, JSON.stringify(s.data)).toBe(false);
  for (let i = 0; i < s.data.chunkCount; i++) {
    const r = await call("upload_video_chunk", { uploadId: s.data.uploadId, index: i, dataBase64: b64(bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)) });
    expect(r.isError, JSON.stringify(r.data)).toBe(false);
  }
  return s.data.uploadId as string;
}

const tiktokChoices = { tiktokPrivacy: "SELF_ONLY", tiktokAllowComments: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokAiGenerated: true, tiktokConsent: true };

describe("chunked video upload over MCP only (no request to *.convex.cloud)", () => {
  it.skipIf(!SHORT)(
    "Claude's path: a real ~5 MB 1080×1920 30 fps 60 s MP4 over MCP only → videoId → draft → quality → preview → publish (mock YouTube unlisted + TikTok SELF_ONLY)",
    { timeout: 180_000 },
    async () => {
      const bytes = SHORT!;
      // The sandbox: anything outside the MCP connection is refused, like *.convex.cloud answering 403.
      const outside = vi.fn(async () => new Response("blocked by sandbox network policy", { status: 403 }));
      vi.stubGlobal("fetch", outside);
      const { t, alice, userId, call } = await connect();

      const s = await call("start_video_upload", { fileName: "short.mp4", mimeType: "video/mp4", totalBytes: bytes.length, sha256: sha(bytes) });
      expect(s.data).toMatchObject({ chunkSize: CHUNK_BYTES, chunkCount: chunkCountFor(bytes.length) });
      expect(s.data.chunkCount).toBe(10);
      const part = (i: number) => b64(bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
      let last: any; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (let i = 0; i < s.data.chunkCount; i++) {
        last = (await call("upload_video_chunk", { uploadId: s.data.uploadId, index: i, dataBase64: part(i), sha256: sha(bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)) })).data;
        expect(last).toMatchObject({ index: i, received: i + 1, replaced: false, missingCount: 9 - i });
        if (i === 4) expect((await call("upload_video_chunk", { uploadId: s.data.uploadId, index: 4, dataBase64: part(4) })).data).toMatchObject({ replaced: true, received: 5 }); // a retry
      }
      expect(last).toMatchObject({ received: 10, bytesSoFar: bytes.length, missing: [], next: expect.stringMatching(/finish_video_upload/) });

      const done = await call("finish_video_upload", { uploadId: s.data.uploadId });
      expect(done.isError, JSON.stringify(done.data)).toBe(false);
      expect(done.data).toMatchObject({
        videoId: expect.any(String),
        contentType: "video/mp4",
        bytes: bytes.length,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
        checks: { youtubeShort: { ok: true }, tiktok: { ok: true }, linkedin: { ok: true } },
      });
      expect(done.data.durationSec).toBeCloseTo(60, 0);
      expect((await call("finish_video_upload", { uploadId: s.data.uploadId })).data).toMatchObject({ videoId: done.data.videoId, alreadyFinished: true });
      expect((await call("inspect_media", { mediaId: done.data.videoId })).data.facts).toMatchObject({ width: 1080, height: 1920, resolution: "1080p", shortsEligible: true });
      expect(outside).not.toHaveBeenCalled(); // the upload used nothing but MCP calls
      expect(net.calls).toEqual([]);

      // Connected YouTube and TikTok (mock accounts), then the unchanged posting flow.
      process.env.SOCIAL_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
      Object.assign(process.env, { TIKTOK_CLIENT_KEY: "k", TIKTOK_CLIENT_SECRET: "s", YOUTUBE_CLIENT_ID: "id", YOUTUBE_CLIENT_SECRET: "s" });
      for (const platform of ["youtube", "tiktok"] as const) {
        await t.run((ctx) => ctx.db.insert("connections", { userId, platform, accountId: `${platform}1`, name: "Test", accessToken: seal(`${platform}-token`), status: "active", connectedAt: Date.now(), ...(platform === "tiktok" ? { tiktokAccountPublic: false } : {}) }));
      }
      const draft = await call("draft_post", {
        text: "Sixty seconds on how Necro turns feeds into posts. Made with Claude, uploaded through MCP only.",
        platforms: ["youtube", "tiktok"],
        imageId: done.data.videoId,
        youtubeTitle: "Necro in 60 seconds",
        youtubePrivacy: "unlisted",
        youtubeShort: true,
        ...tiktokChoices,
      });
      expect(draft.isError, JSON.stringify(draft.data)).toBe(false);
      expect(draft.data).toMatchObject({ status: "draft", image: { imageId: done.data.videoId, kind: "video" }, youtube: { short: true, privacy: "unlisted" }, tiktok: { privacyLevel: "SELF_ONLY" } });
      expect(draft.data.perPlatform.map((p: { delivery: string }) => p.delivery)).toEqual(["auto", "auto"]);

      const q = await call("check_post_quality", { postId: draft.data.postId });
      expect(q.isError, JSON.stringify(q.data)).toBe(false);
      expect(q.data.platforms.map((p: { platform: string }) => p.platform).sort()).toEqual(["tiktok", "youtube"]);
      for (const p of q.data.platforms as { platform: string; issues: { severity: string; area: string; message: string }[] }[]) {
        const media = p.issues.filter((i) => i.area === "media");
        expect(media.filter((i) => i.severity === "critical"), p.platform).toEqual([]);
        expect(media.map((i) => i.message).join(" "), p.platform).not.toMatch(/could not be read|Short must|too small|frame rate/);
      }
      // What the post-preview page (get_page_image 'post-preview') draws for this draft: the video itself.
      const preview = await alice.query(api.mcpAgent.previewForPage, { postId: draft.data.postId });
      expect(preview).toMatchObject({ status: "draft", mediaType: "video", imageUrl: expect.any(String), youtube: { short: true }, platforms: ["youtube", "tiktok"] });

      // Nothing is sent without the user's yes.
      expect((await call("publish_post", { postId: draft.data.postId })).data.error).toBe("CONFIRM_REQUIRED");
      const sent: { url: string; method: string; body?: string }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          sent.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
          if (url.includes("/youtube/v3/videos?uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload.mock-youtube.test/s1" } });
          if (url.startsWith("https://upload.mock-youtube.test/")) return Response.json({ id: "yt60s", status: { privacyStatus: "unlisted" } });
          if (url.includes("/creator_info/query/")) return Response.json({ data: { creator_nickname: "alice", privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"], max_video_post_duration_sec: 600 }, error: { code: "ok" } });
          if (url.includes("/post/publish/video/init/")) return Response.json({ data: { publish_id: "tt1", upload_url: "https://upload.mock-tiktok.test/u1" }, error: { code: "ok" } });
          if (url.startsWith("https://upload.mock-tiktok.test/")) return new Response(null, { status: 201 });
          if (url.includes("/status/fetch/")) return Response.json({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["7400000000000000001"] }, error: { code: "ok" } });
          return new Response("unexpected request in test", { status: 500 });
        }),
      );
      expect((await call("publish_post", { postId: draft.data.postId, confirm: true })).isError).toBe(false);
      await t.finishAllScheduledFunctions(() => {});
      const post = await call("get_post", { postId: draft.data.postId });
      expect(post.data.status, JSON.stringify(post.data)).toBe("posted");
      const yt = post.data.perPlatform.find((p: { platform: string }) => p.platform === "youtube");
      expect(yt).toMatchObject({ status: "posted", liveUrl: "https://www.youtube.com/shorts/yt60s" });
      expect(post.data.perPlatform.find((p: { platform: string }) => p.platform === "tiktok")).toMatchObject({ status: "posted" });
      const ytStart = JSON.parse(sent.find((r) => r.url.includes("uploadType=resumable"))!.body!);
      expect(ytStart.status).toMatchObject({ privacyStatus: "unlisted", selfDeclaredMadeForKids: false });
      expect(ytStart.snippet.description).toMatch(/#Shorts$/);
      const ttInit = JSON.parse(sent.find((r) => r.url.includes("/video/init/"))!.body!);
      expect(ttInit.post_info).toMatchObject({ privacy_level: "SELF_ONLY", is_aigc: true });
      expect(ttInit.source_info.video_size).toBe(bytes.length);
    },
  );

  it("with Cloudinary: Claude's video waits on Cloudinary (not in Convex) while a post needs it, posting reads it from there, and it is deleted once posted", async () => {
    Object.assign(process.env, CLOUD, { SOCIAL_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"), TIKTOK_CLIENT_KEY: "k", TIKTOK_CLIENT_SECRET: "s", YOUTUBE_CLIENT_ID: "id", YOUTUBE_CLIENT_SECRET: "s" });
    const cloud = fakeCloudinary();
    const sent: { url: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      cloudFetch(cloud, (url, init) => {
        sent.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
        if (url.includes("/youtube/v3/videos?uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload.mock-youtube.test/s1" } });
        if (url.startsWith("https://upload.mock-youtube.test/")) return Response.json({ id: "ytc1", status: { privacyStatus: "unlisted" } });
        if (url.includes("/creator_info/query/")) return Response.json({ data: { creator_nickname: "alice", privacy_level_options: ["SELF_ONLY"], max_video_post_duration_sec: 600 }, error: { code: "ok" } });
        if (url.includes("/post/publish/video/init/")) return Response.json({ data: { publish_id: "tt1", upload_url: "https://upload.mock-tiktok.test/u1" }, error: { code: "ok" } });
        if (url.startsWith("https://upload.mock-tiktok.test/")) return new Response(null, { status: 201 });
        if (url.includes("/status/fetch/")) return Response.json({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["7400000000000000002"] }, error: { code: "ok" } });
        return new Response("unexpected request in test", { status: 500 });
      }),
    );
    const { t, userId, call } = await connect();
    for (const platform of ["youtube", "tiktok"] as const) {
      await t.run((ctx) => ctx.db.insert("connections", { userId, platform, accountId: `${platform}1`, name: "Test", accessToken: seal(`${platform}-token`), status: "active", connectedAt: Date.now(), ...(platform === "tiktok" ? { tiktokAccountPublic: false } : {}) }));
    }
    const stored = () =>
      t.run(async (ctx) => ({
        uploads: (await ctx.db.query("uploads").collect()).map((u) => ({ cloud: !!u.cloud, status: u.status ?? "ready", url: u.cloud?.url ? "kept" : "none" })),
        chunks: (await ctx.db.query("videoUploadChunks").collect()).length,
        convexFiles: (await ctx.db.system.query("_storage").collect()).length,
      }));

    // 1. Packets over MCP → joined → on Cloudinary; Convex keeps only the link.
    const done = await call("finish_video_upload", { uploadId: await sendAll(call, VERTICAL_720) });
    expect(done.isError, JSON.stringify(done.data)).toBe(false);
    expect(done.data.previewUrl).toMatch(/^https:\/\/res\.cloudinary\.test\/necro-test\/video\/upload\//);
    expect([...cloud.assets.values()].map((a) => a.bytes)).toEqual([VERTICAL_720]);
    await t.finishAllScheduledFunctions(() => {}); // the chunks are purged in background rounds
    expect(await stored()).toEqual({ uploads: [{ cloud: true, status: "ready", url: "kept" }], chunks: 0, convexFiles: 0 });

    // 2. Scheduled for later: it stays on Cloudinary, even through the hourly sweep a day later.
    const draft = await call("draft_post", {
      text: "Necro, uploaded through MCP and kept on Cloudinary until it goes out.",
      platforms: ["youtube", "tiktok"],
      imageId: done.data.videoId,
      youtubeTitle: "Necro via Cloudinary",
      youtubeShort: true,
    });
    expect(draft.isError, JSON.stringify(draft.data)).toBe(false);
    // The user didn't say public or private: the draft carries the question, and scheduling is refused until they answer.
    expect(draft.data.askUser).toMatch(/public or private\?.*YouTube.*TikTok/);
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = new Date(Math.ceil((Date.now() + 2 * 3_600_000) / 60_000) * 60_000).toISOString();
    const refused = await call("schedule_post", { postId: draft.data.postId, scheduleAt: at, confirm: true });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.data)).toMatch(/public or private/);
    expect(await t.run((ctx) => ctx.db.query("publishes").collect())).toEqual([]);
    // They answered ("unlisted on YouTube, only me on TikTok"): only those fields change, the title stays.
    const answered = await call("update_post", { postId: draft.data.postId, youtubePrivacy: "unlisted", ...tiktokChoices });
    expect(answered.isError, JSON.stringify(answered.data)).toBe(false);
    expect(answered.data).toMatchObject({ askUser: null, youtube: { title: "Necro via Cloudinary", privacy: "unlisted", short: true }, tiktok: { privacyLevel: "SELF_ONLY" } });
    const scheduled = await call("schedule_post", { postId: draft.data.postId, scheduleAt: at, confirm: true });
    expect(scheduled.isError, JSON.stringify(scheduled.data)).toBe(false);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    await t.mutation(internal.media.sweep, {});
    expect(cloud.assets.size).toBe(1);

    // 3. Its time comes: both posts read the video from Cloudinary, go out, and the video is deleted everywhere.
    const rows = await t.run((ctx) => ctx.db.query("publishes").collect());
    expect(rows.map((r) => r.status)).toEqual(["scheduled", "scheduled"]);
    for (const r of rows) await t.action(internal.socialNode.runScheduled, { publishId: r._id });
    await t.finishAllScheduledFunctions(() => {});
    const post = await call("get_post", { postId: scheduled.data.postId });
    expect(post.data.perPlatform.map((p: { status: string }) => p.status)).toEqual(["posted", "posted"]);
    expect(cloud.calls.filter((c) => c === "get").length).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(sent.find((r) => r.url.includes("/video/init/"))!.body!).source_info.video_size).toBe(VERTICAL_720.length);
    expect(cloud.assets.size).toBe(0);
    expect(cloud.calls).toContain("destroy video");
    // Only a "deleted" row stays (no link, kept 30 days for the log); the post says its media was removed.
    expect(await stored()).toEqual({ uploads: [{ cloud: true, status: "deleted", url: "none" }], chunks: 0, convexFiles: 0 });
    expect(await t.run(async (ctx) => (await ctx.db.query("publishes").collect()).map((r) => [r.imageId ?? null, !!r.mediaRemovedAt]))).toEqual([
      [null, true],
      [null, true],
    ]);
  });

  it("one full chunk fits through the real MCP HTTP transport (4 MiB body limit); an oversized body gets 413", async () => {
    const { WebStandardStreamableHTTPServerTransport } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/server/webStandardStreamableHttp.js");
    const { DEFAULT_MAX_REQUEST_BODY_SIZE } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/server/requestBody.js");
    const { call, make } = await connect();
    const post = async (body: string) => {
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await make().connect(transport);
      return transport.handleRequest(new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body }));
    };
    const bytes = padded(VERTICAL_720, CHUNK_BYTES + 1000);
    const s = await call("start_video_upload", { fileName: "a.mp4", mimeType: "video/mp4", totalBytes: bytes.length, sha256: sha(bytes) });
    const rpc = (dataBase64: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upload_video_chunk", arguments: { uploadId: s.data.uploadId, index: 0, dataBase64 } } });

    const body = rpc(b64(bytes.subarray(0, CHUNK_BYTES)));
    expect(b64(bytes.subarray(0, CHUNK_BYTES)).length).toBe(CHUNK_BASE64_MAX);
    expect(body.length).toBeLessThan(DEFAULT_MAX_REQUEST_BODY_SIZE / 5); // ~0.7 MB of a 4 MiB limit
    const res = await post(body);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(json.result.isError).toBeFalsy();
    expect(JSON.parse(json.result.content[0].text)).toMatchObject({ received: 1, bytesSoFar: CHUNK_BYTES });

    expect((await post(rpc("A".repeat(DEFAULT_MAX_REQUEST_BODY_SIZE)))).status).toBe(413);
  });

  it("chunks: any order, a retried index replaces it, base64, sizes and per-chunk sha256 are checked; a missing chunk is named; finish is idempotent", async () => {
    const { t, call } = await connect();
    const bytes = padded(VERTICAL_720, 2 * CHUNK_BYTES + 12_345); // 3 chunks
    const s = (await call("start_video_upload", { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: bytes.length, sha256: sha(bytes) })).data;
    expect(s).toMatchObject({ chunkCount: 3, chunkSize: CHUNK_BYTES });
    const raw = (i: number) => bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
    const part = (i: number) => b64(raw(i));
    const send = (index: number, dataBase64 = part(index), extra: Record<string, unknown> = {}) => call("upload_video_chunk", { uploadId: s.uploadId, index, dataBase64, ...extra });

    expect((await send(3, part(0))).data.message).toMatch(/^index must be a whole number from 0 to 2/);
    expect((await send(0, "")).isError).toBe(true); // empty: refused by the tool's input schema
    expect((await send(0, "not base64!!")).data.message).toMatch(/^Chunk 0 is not valid base64/);
    expect((await send(0, b64(bytes.subarray(0, 1000)))).data.message).toMatch(/^Chunk 0 must be exactly 524288 bytes; it decoded to 1000/);
    expect((await send(0, part(0), { sha256: "0".repeat(64) })).data.message).toBe("Chunk 0 arrived damaged: its SHA-256 does not match the sha256 sent with it. Send this chunk again.");
    expect((await send(1)).data).toMatchObject({ received: 1, nextIndex: 0, missing: [0, 2], missingCount: 2, bytesSoFar: CHUNK_BYTES, next: "Send chunk 0 next." }); // out of order is fine
    expect((await send(1, part(1), { chunkSha256: "f".repeat(64) })).data.message).toMatch(/^Chunk 1 arrived damaged/); // chunkSha256 = sha256
    expect((await send(0, b64(new Uint8Array(CHUNK_BYTES)))).data).toMatchObject({ received: 2, replaced: false, missing: [2] }); // wrong bytes, right size…
    expect((await send(0, part(0).replace(/(.{76})/g, "$1\n"), { sha256: sha(raw(0)) })).data).toMatchObject({ received: 2, replaced: true }); // …replaced by a retry (line-wrapped base64 is fine)
    expect((await call("finish_video_upload", { uploadId: s.uploadId })).data).toMatchObject({
      error: "INVALID_INPUT",
      message: "Missing chunks: 2 (Necro has 2 of 3). Send them with upload_video_chunk, then finish again.",
    });
    expect((await send(2, b64(bytes.subarray(2 * CHUNK_BYTES, 2 * CHUNK_BYTES + 10)))).data.message).toMatch(/must be exactly 12345 bytes \(the last chunk is the rest of the file\)/);
    expect((await send(2, part(2), { chunkSha256: sha(raw(2)) })).data).toMatchObject({ received: 3, nextIndex: null, bytesSoFar: bytes.length, missing: [], missingCount: 0 });

    const done = await call("finish_video_upload", { uploadId: s.uploadId });
    expect(done.data).toMatchObject({ contentType: "video/mp4", bytes: bytes.length, width: 720, height: 1280, hasAudio: true });
    expect(done.data.fps).toBeCloseTo(30, 0);
    expect((await call("finish_video_upload", { uploadId: s.uploadId })).data.videoId).toBe(done.data.videoId);
    expect((await send(0)).data.message).toMatch(/finished/);
    await t.finishAllScheduledFunctions(() => {});
    expect(await t.run((ctx) => ctx.db.query("videoUploadChunks").collect())).toEqual([]); // chunks are deleted once joined
    const stored = await t.run(async (ctx) => {
      const row = await ctx.db.get(done.data.videoId as Id<"uploads">);
      return sha(new Uint8Array(await (await ctx.storage.get(row!.storageId!))!.arrayBuffer())); // no Cloudinary keys here: kept in Convex
    });
    expect(stored).toBe(sha(bytes)); // byte for byte
  });
});

describe("clear refusals", () => {
  it("a wrong sha256 is refused at finish and the upload is discarded", async () => {
    const { call } = await connect();
    const id = await sendAll(call, VERTICAL_720, { sha256: "0".repeat(64) });
    const r = await call("finish_video_upload", { uploadId: id });
    expect(r).toMatchObject({ isError: true, data: { error: "INVALID_INPUT", message: expect.stringMatching(/^The video arrived damaged: its SHA-256 is .* Start again with start_video_upload/) } });
    expect((await call("finish_video_upload", { uploadId: id })).data.error).toBe("NOT_FOUND");
  });

  it("wrong or unsupported mime types, a file over 100 MB, a bad sha256 and an empty name are refused at start", async () => {
    const { call } = await connect();
    const ok = { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: 1000, sha256: "a".repeat(64) };
    const msg = async (over: Record<string, unknown>) => (await call("start_video_upload", { ...ok, ...over })).data.message as string;
    expect(await msg({ mimeType: "video/avi" })).toBe("Only MP4, MOV or WebM videos can be posted: mimeType must be video/mp4, video/quicktime or video/webm (got video/avi).");
    expect(await msg({ mimeType: "image/png" })).toMatch(/got image\/png/);
    expect(await msg({ totalBytes: MAX_VIDEO_BYTES + 1 })).toBe("The video is 100 MB (104857601 bytes); the limit is 100 MB (104857600 bytes). Compress or trim it, then start again.");
    expect(await msg({ totalBytes: 250 * 1_048_576 })).toMatch(/^The video is 250 MB \(262144000 bytes\); the limit is 100 MB/);
    expect(await msg({ totalBytes: 0 })).toMatch(/^totalBytes must be/);
    expect(await msg({ sha256: "xyz" })).toMatch(/^sha256 must be the 64-character hex SHA-256/);
    expect(await msg({ fileName: "\u0000" })).toBe("Give the file's name, e.g. video.mp4.");
    expect((await call("start_video_upload", { ...ok, mimeType: "video/quicktime" })).isError).toBe(false);
  });

  it("the file's own bytes decide: declared WebM but an MP4 arrives, or not a video at all, or under 360 px", async () => {
    const { call } = await connect();
    const asWebm = await sendAll(call, VERTICAL_720, { mimeType: "video/webm" });
    expect((await call("finish_video_upload", { uploadId: asWebm })).data.message).toBe("mimeType says video/webm, but the file is video/mp4. Send it with its real type.");

    const text = new TextEncoder().encode("<html>this is a web page, not a video</html>".repeat(50));
    const page = await sendAll(call, text);
    expect((await call("finish_video_upload", { uploadId: page })).data.message).toBe("The file is not an MP4, MOV or WebM video: its first bytes are not a video header.");

    const tiny = await sendAll(call, TINY);
    expect((await call("finish_video_upload", { uploadId: tiny })).data.message).toMatch(/^The video is 180×320: it must be at least 360 px on its shorter side/);

    const cut = VERTICAL_720.subarray(0, 4000); // the start of an MP4 whose moov never arrived
    const broken = await sendAll(call, cut);
    expect((await call("finish_video_upload", { uploadId: broken })).data.message).toMatch(/^Necro could not read this video/);
  });

  it("only the user who started an upload can use it; read-only keys and other users' keys are refused on the server", async () => {
    const { t, call } = await connect();
    const id = await sendAll(call, VERTICAL_720);
    const bobUser = t.withIdentity({ subject: "v_bob", tokenIdentifier: "clerk|v_bob" });
    const bob = await bobUser.mutation(api.users.store, {});
    await t.mutation(internal.apiKeys.insert, { userId: bob, name: "Bob", hash: "b".repeat(64), prefix: "bbbbbbbb", scope: "write", expiresAt: Date.now() + 86_400_000 });
    const bw = await t.mutation(api.mcp.authenticate, { hash: "b".repeat(64), secret: SECRET });
    if (!bw.ok) throw new Error("auth");
    const b = { secret: SECRET, userId: bob, keyId: bw.keyId };
    await expect(t.mutation(api.mcpVideo.chunk, { ...b, uploadId: id, index: 0, dataBase64: b64(VERTICAL_720) })).rejects.toThrow(/No upload with that uploadId/);
    await expect(t.action(api.mcpVideoNode.finishVideoUpload, { ...b, uploadId: id })).rejects.toThrow(/No upload with that uploadId/);

    const alice = await t.run((ctx) => ctx.db.query("videoUploads").first());
    await t.mutation(internal.apiKeys.insert, { userId: alice!.userId, name: "Read", hash: "c".repeat(64), prefix: "cccccccc", scope: "read" });
    const r = await t.mutation(api.mcp.authenticate, { hash: "c".repeat(64), secret: SECRET });
    if (!r.ok) throw new Error("auth");
    const ro = { secret: SECRET, userId: alice!.userId, keyId: r.keyId };
    await expect(t.mutation(api.mcpVideo.start, { ...ro, fileName: "x.mp4", mimeType: "video/mp4", totalBytes: 10, sha256: "a".repeat(64) })).rejects.toThrow(/read only/);
    await expect(t.mutation(api.mcpVideo.chunk, { ...ro, uploadId: id, index: 0, dataBase64: "AAAA" })).rejects.toThrow(/read only/);
    await expect(t.mutation(api.mcpVideo.chunk, { ...ro, secret: "w".repeat(40), uploadId: id, index: 0, dataBase64: "AAAA" })).rejects.toThrow();
    expect((await call("finish_video_upload", { uploadId: id })).isError).toBe(false); // Alice's own upload is untouched
  });

  it("a client that must keep each call small can ask for a smaller chunkSize (16 KiB to 512 KiB)", async () => {
    const { call } = await connect();
    const small = 32 * 1024;
    const s = await call("start_video_upload", { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: VERTICAL_720.length, sha256: sha(VERTICAL_720), chunkSize: small });
    expect(s.data).toMatchObject({ chunkSize: small, chunkCount: Math.ceil(VERTICAL_720.length / small) });
    for (let i = s.data.chunkCount - 1; i >= 0; i--) { // backwards, to show order does not matter
      expect((await call("upload_video_chunk", { uploadId: s.data.uploadId, index: i, dataBase64: b64(VERTICAL_720.subarray(i * small, (i + 1) * small)) })).isError).toBe(false);
    }
    expect((await call("finish_video_upload", { uploadId: s.data.uploadId })).data).toMatchObject({ width: 720, height: 1280, bytes: VERTICAL_720.length });
    const bad = await call("start_video_upload", { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: 1000, sha256: "a".repeat(64), chunkSize: 1000 });
    expect(bad.data.message).toBe("chunkSize must be a whole number of bytes from 16384 to 524288.");
    const many = await call("start_video_upload", { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: MAX_VIDEO_BYTES, sha256: "a".repeat(64), chunkSize: 16_384 });
    expect(many.data.message).toMatch(/^With chunkSize 16384 this file needs more than 2000 chunks/);
    expect(missingChunks(5, [4, 0, 2])).toEqual([1, 3]);
  });

  it("at most 3 unfinished uploads at once", async () => {
    const { call } = await connect();
    const args = { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: 1000, sha256: "a".repeat(64) };
    for (let i = 0; i < 3; i++) expect((await call("start_video_upload", args)).isError).toBe(false);
    expect((await call("start_video_upload", args)).data).toMatchObject({ error: "LIMIT", message: expect.stringMatching(/^You already have 3 unfinished video uploads/) });
  });
});

describe("unfinished uploads are deleted after 1 hour", () => {
  it("the scheduled expiry deletes the upload and its chunks; a late chunk is told to start again", async () => {
    vi.useFakeTimers();
    const { t, call } = await connect();
    const bytes = padded(VERTICAL_720, CHUNK_BYTES + 5000);
    const s = (await call("start_video_upload", { fileName: "v.mp4", mimeType: "video/mp4", totalBytes: bytes.length, sha256: sha(bytes) })).data;
    expect((await call("upload_video_chunk", { uploadId: s.uploadId, index: 0, dataBase64: b64(bytes.subarray(0, CHUNK_BYTES)) })).data.received).toBe(1);
    const count = () => t.run(async (ctx) => [(await ctx.db.query("videoUploads").collect()).length, (await ctx.db.query("videoUploadChunks").collect()).length]);
    expect(await count()).toEqual([1, 1]);

    vi.advanceTimersByTime(UPLOAD_TTL_MS - 60_000);
    await t.finishInProgressScheduledFunctions();
    expect(await count()).toEqual([1, 1]); // not yet
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await count()).toEqual([0, 0]);
    const late = await call("upload_video_chunk", { uploadId: s.uploadId, index: 1, dataBase64: b64(bytes.subarray(CHUNK_BYTES)) });
    expect(late.data).toMatchObject({ error: "NOT_FOUND", message: "No upload with that uploadId. Unfinished uploads are deleted 1 hour after start_video_upload: start again." });
  });

  it("the cron sweep catches an expired upload whose own expiry did not run", async () => {
    const { t, userId, keyId } = await connect();
    await t.run(async (ctx) => {
      const uploadId = await ctx.db.insert("videoUploads", {
        userId, keyId, fileName: "old.mp4", mimeType: "video/mp4", totalBytes: 10, sha256: "a".repeat(64), chunkSize: CHUNK_BYTES, chunkCount: 1, got: [0],
        status: "open", createdAt: Date.now() - 2 * UPLOAD_TTL_MS, expiresAt: Date.now() - UPLOAD_TTL_MS,
      });
      await ctx.db.insert("videoUploadChunks", { uploadId, index: 0, size: 10, data: new ArrayBuffer(10) });
    });
    await t.mutation(internal.mcpVideo.sweepExpired, {});
    await t.finishAllScheduledFunctions(() => {}); // the chunks are purged in background rounds
    expect(await t.run(async (ctx) => [(await ctx.db.query("videoUploads").collect()).length, (await ctx.db.query("videoUploadChunks").collect()).length])).toEqual([0, 0]);
  });
});

describe("upload_post_video with videoUrl", () => {
  const serve = (body: Uint8Array, headers: Record<string, string> = { "content-type": "video/mp4" }, status = 200) => () =>
    new Response(status === 200 ? (body as BodyInit) : null, { status, headers });

  it("downloads a public https MP4 and returns a checked videoId", async () => {
    const { call } = await connect();
    net.handler = serve(VERTICAL_720);
    const r = await call("upload_post_video", { videoUrl: "https://cdn.example.com/media/launch.mp4" });
    expect(r.isError, JSON.stringify(r.data)).toBe(false);
    expect(r.data).toMatchObject({ videoId: expect.any(String), contentType: "video/mp4", bytes: VERTICAL_720.length, media: { width: 720, height: 1280 } });
    expect(net.calls).toEqual(["https://cdn.example.com/media/launch.mp4"]);
    net.handler = serve(VERTICAL_720, { "content-type": "application/octet-stream" }); // a bucket that does not label files
    expect((await call("upload_post_video", { videoUrl: "https://bucket.example.com/v" })).data.contentType).toBe("video/mp4");
  });

  it("refuses http://, localhost, 10.x, 169.254.x and other private addresses before any request", async () => {
    const { call } = await connect();
    net.handler = serve(VERTICAL_720);
    const urls = [
      "http://localhost/v.mp4", "http://example.com/v.mp4", "https://localhost/v.mp4", "https://app.localhost/v.mp4", "https://127.0.0.1/v.mp4",
      "https://10.0.0.5/v.mp4", "https://169.254.169.254/latest/meta-data", "https://192.168.1.10/v.mp4", "https://172.16.0.1/v.mp4",
      "https://100.64.0.1/v.mp4", "https://0.0.0.0/v.mp4", "https://[::1]/v.mp4", "https://[fe80::1]/v.mp4", "https://[::ffff:10.0.0.1]/v.mp4",
      "https://metadata.internal/v.mp4", "https://printer.local/v.mp4",
    ];
    for (const videoUrl of urls) {
      const r = await call("upload_post_video", { videoUrl });
      expect(r.data.error, videoUrl).toBe("BLOCKED");
    }
    expect(net.calls).toEqual([]);
  });

  it("refuses redirects to private or http addresses, web pages, files over 100 MB, and says when the download timed out", async () => {
    const { call } = await connect();
    net.handler = serve(new Uint8Array(), { location: "https://169.254.169.254/latest" }, 302);
    expect((await call("upload_post_video", { videoUrl: "https://short.example.com/a" })).data).toMatchObject({ error: "BLOCKED" });
    net.handler = serve(new Uint8Array(), { location: "http://cdn.example.com/v.mp4" }, 301);
    expect((await call("upload_post_video", { videoUrl: "https://short.example.com/b" })).data).toMatchObject({ error: "BLOCKED", message: expect.stringMatching(/^Only https links are allowed/) });
    net.handler = serve(new TextEncoder().encode("<html></html>"), { "content-type": "text/html; charset=utf-8" });
    expect((await call("upload_post_video", { videoUrl: "https://example.com/watch" })).data.message).toMatch(/^videoUrl answered with Content-Type text\/html, not a video/);
    net.handler = serve(new Uint8Array(16), { "content-type": "video/mp4", "content-length": String(MAX_VIDEO_BYTES + 1) });
    expect((await call("upload_post_video", { videoUrl: "https://example.com/huge.mp4" })).data.message).toBe("The video at videoUrl is over 100 MB.");
    net.handler = () => {
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    };
    expect((await call("upload_post_video", { videoUrl: "https://slow.example.com/v.mp4" })).data.message).toMatch(/^The download took longer than 120 seconds/);
    net.handler = serve(TINY);
    expect((await call("upload_post_video", { videoUrl: "https://example.com/tiny.mp4" })).data.message).toMatch(/at least 360 px/);
    expect((await call("upload_post_video", { videoUrl: "https://example.com/a.mp4", storageId: "abc" })).data.message).toBe(
      "Give only one of fileBase64, videoUrl, storageId or cloudPublicId.",
    );
  });

  it.skipIf(!process.env.NECRO_LIVE_VIDEO_URL)("live: a real public https MP4 (NECRO_LIVE_VIDEO_URL)", { timeout: 60_000 }, async () => {
    const { call } = await connect();
    const r = await call("upload_post_video", { videoUrl: process.env.NECRO_LIVE_VIDEO_URL });
    console.log(JSON.stringify(r.data));
    expect(r.isError, JSON.stringify(r.data)).toBe(false);
    expect(r.data.videoId).toBeTruthy();
  });
});

describe("legacy storageId / cloudPublicId still register", () => {
  it("upload_post_video {} returns a user upload link; { storageId } still registers", async () => {
    const { t, call } = await connect();
    const first = await call("upload_post_video", {});
    expect(first.data).toMatchObject({ code: expect.any(String), url: expect.stringMatching(/\/u\//), status: "waiting" });
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([VERTICAL_720 as BlobPart], { type: "video/mp4" })));
    const r = await call("upload_post_video", { storageId });
    expect(r.data).toMatchObject({ contentType: "video/mp4", bytes: VERTICAL_720.length });
    expect(r.data.imageId).toBe(r.data.videoId);
    expect((await t.run((ctx) => ctx.db.get(r.data.videoId as Id<"uploads">)))?.storageId).toBe(storageId);
    expect((await call("upload_post_video", { storageId })).data.videoId).toBe(r.data.videoId);
  });

  it("upload_post_video { cloudPublicId } still registers a Cloudinary asset", async () => {
    Object.assign(process.env, CLOUD);
    const cloud = fakeCloudinary();
    vi.stubGlobal("fetch", cloudFetch(cloud));
    const { t, call, userId, keyId } = await connect();
    const ticket = await t.action(api.mcpVideoNode.videoUploadTicket, { secret: SECRET, userId, keyId });
    expect(ticket).toMatchObject({ host: "api.cloudinary.com", publicId: expect.stringMatching(new RegExp(`^necro/posts/${userId}/`)) });
    const form = new FormData();
    for (const [name, value] of Object.entries(ticket!.fields)) form.append(name, value);
    form.append("file", new File([VERTICAL_720 as BlobPart], "clip.mp4", { type: "video/mp4" }));
    expect((await cloud.handle(ticket!.url, { method: "POST", body: form }))!.ok).toBe(true);
    const r = await call("upload_post_video", { cloudPublicId: ticket!.publicId });
    expect(r.isError, JSON.stringify(r.data)).toBe(false);
    expect(r.data).toMatchObject({ videoId: expect.any(String), contentType: "video/mp4", bytes: VERTICAL_720.length });
    expect(cloud.assets.has(ticket!.publicId)).toBe(true);
  });

  it("the server instructions prefer create_video_from_script and request_upload_link over sandbox curl", async () => {
    const { buildServer } = await import("../../../frontend/app/api/mcp/tools");
    const { Client } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js");
    const { InMemoryTransport } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer({ convex: {} as never, secret: SECRET, userId: "u" as never, keyPrefix: "x", keyId: "k" as never, scope: "write" }).connect(b);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(a);
    const instructions = client.getInstructions()!;
    expect(instructions).toMatch(/create_video_from_script/);
    expect(instructions).toMatch(/request_upload_link/);
    expect(instructions).toMatch(/sandbox CANNOT reach/i);
    expect(instructions).not.toMatch(/curl binary chunks/);
    const tools = (await client.listTools()).tools;
    for (const n of ["create_video_from_script", "get_render_status", "request_upload_link", "get_upload_status"]) {
      expect(tools.find((x) => x.name === n), n).toBeDefined();
    }
    const video = tools.find((x) => x.name === "upload_post_video")!.description!;
    expect(video).toMatch(/request_upload_link/);
    // Order agents should try: the file in one call, then a Drive/Dropbox link, then the user's upload link.
    expect(video.indexOf("A. fileBase64")).toBeLessThan(video.indexOf("B. videoUrl"));
    expect(video.indexOf("B. videoUrl")).toBeLessThan(video.indexOf("C. Call with no args"));
    expect(video).toMatch(/Google Drive.*Anyone with the link/);
    expect(video).not.toMatch(/\/api\/mcp\/media/);
    const chunk = tools.find((x) => x.name === "upload_video_chunk")!;
    expect(Object.keys((chunk.inputSchema as { properties: object }).properties)).toEqual(expect.arrayContaining(["uploadId", "index", "dataBase64", "chunkSha256"]));
    for (const n of ["start_video_upload", "upload_video_chunk", "finish_video_upload"]) expect(tools.find((x) => x.name === n), n).toBeDefined();
  });

  it("upload_post_video {} with origin returns a user upload link (not a sandbox curl URL)", async () => {
    const { buildServer } = await import("../../../frontend/app/api/mcp/tools");
    const { Client } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js");
    const { InMemoryTransport } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js");
    const { t, userId, keyId } = await connect();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer({
      convex: t as never,
      secret: SECRET,
      userId,
      keyPrefix: "aaaaaaaa",
      keyId,
      scope: "write",
      origin: "https://necro.malitos.tech",
    }).connect(b);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(a);
    const r = (await client.callTool({ name: "upload_post_video", arguments: {} })) as { isError?: boolean; content: { type: string; text: string }[] };
    const data = JSON.parse(r.content[0].text);
    expect(r.isError).toBeFalsy();
    expect(data).toMatchObject({
      code: expect.stringMatching(/^[a-z0-9]+$/),
      url: expect.stringMatching(/^https:\/\/necro\.malitos\.tech\/u\//),
      status: "waiting",
      next: expect.stringMatching(/Send the user this link|get_upload_status/),
    });
    expect(data.uploadUrl).toBeUndefined();
    expect(data.ticket).toBeUndefined();
  });
});

describe("video checks (pure)", () => {
  it("sniffs MP4, MOV and WebM from their bytes, and decodes base64 strictly", () => {
    expect(sniffVideo(VERTICAL_720.subarray(0, 64))).toBe("video/mp4");
    expect(sniffVideo(new Uint8Array([0, 0, 0, 20, ...new TextEncoder().encode("ftypqt  "), 0, 0, 0, 0]))).toBe("video/quicktime");
    expect(sniffVideo(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new TextEncoder().encode("....B\x82\x84webm")]))).toBe("video/webm");
    expect(sniffVideo(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new TextEncoder().encode("matroska")]))).toBeNull();
    expect(sniffVideo(new TextEncoder().encode("GIF89a........"))).toBeNull();
    expect(decodeBase64Chunk("AQID")).toEqual(new Uint8Array([1, 2, 3]));
    for (const s of ["", "AQI", "AQ-D", "AQID===", "A=QD"]) expect(decodeBase64Chunk(s), s).toBeNull();
  });

  it("per-platform checks: Shorts vertical or square up to 3 min, TikTok 23-60 fps, LinkedIn MP4 3 s to 10 min", () => {
    const f = { container: "mp4" as const, rotation: 0 as const, hasAudio: true };
    const wide = videoVerdict("video/mp4", { ...f, width: 1920, height: 1080, durationSec: 200, fps: 15 });
    expect(wide.errors).toEqual([]);
    expect(wide.checks!.youtube.ok).toBe(true);
    expect(wide.checks!.youtubeShort.problems).toEqual(["A Short must be vertical or square; this video is 16:9 horizontal.", "A Short can be up to 3 minutes; this video is 200 s."]);
    expect(wide.checks!.tiktok.problems).toEqual(["TikTok takes 23 to 60 fps; this video is 15 fps."]);
    const mov = videoVerdict("video/quicktime", { ...f, width: 1080, height: 1080, durationSec: 2, fps: 30 });
    expect(mov.checks!.youtubeShort.ok).toBe(true);
    expect(mov.checks!.linkedin.problems).toEqual(["LinkedIn takes MP4 videos only.", "LinkedIn videos must be 3 seconds to 10 minutes."]);
    expect(mov.checks!.instagram.problems).toEqual(["Instagram Reels must be 3 seconds to 15 minutes."]);
    expect(wide.checks!.instagram.problems).toEqual(["Instagram takes 23 to 60 fps; this video is 15 fps."]);
    expect(videoVerdict("video/mp4", { ...f, width: 640, height: 300, durationSec: 0.5 }).errors).toHaveLength(2);
    expect(videoVerdict("video/webm", undefined)).toMatchObject({ errors: [], checks: null, note: expect.stringMatching(/WebM/) });
  });
});

// ---------- one-call posting: a whole file in one argument, Drive links, schedule_video, TikTok refused up front ----------
describe("one-call video posting from a sandbox with no network to Necro", () => {
  const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
  const sha = (u: Uint8Array) => createHash("sha256").update(u).digest("hex");
  const connectAccounts = async (t: Awaited<ReturnType<typeof connect>>["t"], userId: Id<"users">, platforms: ("youtube" | "instagram" | "tiktok")[], extra: Record<string, unknown> = {}) => {
    process.env.SOCIAL_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
    for (const platform of platforms) {
      await t.run((ctx) => ctx.db.insert("connections", { userId, platform, accountId: `${platform}1`, name: "Test", accessToken: seal(`${platform}-token`), status: "active", connectedAt: Date.now(), ...(platform === "tiktok" ? extra : {}) }));
    }
  };

  it("fileBase64: the whole video in one call, SHA-256 checked, and a file reference the app didn't fill is explained", async () => {
    const { call } = await connect();
    const ok = await call("upload_post_video", { fileBase64: b64(VERTICAL_720), sha256: sha(VERTICAL_720) });
    expect(ok.isError, JSON.stringify(ok.data)).toBe(false);
    expect(ok.data).toMatchObject({ videoId: expect.any(String), sha256: sha(VERTICAL_720), media: { width: 720, height: 1280 } });
    // A reference whose content the app filled in after its own "sha256:<hex>:" prefix: the hash in it is checked too.
    expect((await call("upload_post_video", { fileBase64: `sha256:${sha(VERTICAL_720)}:${b64(VERTICAL_720)}` })).data.videoId).toBe(ok.data.videoId);
    expect((await call("upload_post_video", { fileBase64: b64(VERTICAL_720), sha256: "0".repeat(64) })).data.message).toMatch(/arrived damaged/);
    expect((await call("upload_post_video", { fileBase64: `sha256:${"a".repeat(64)}:/home/agent/out/video.mp4` })).data.message).toMatch(/didn't attach the file.*Google Drive/);
    expect(net.calls).toEqual([]); // no download, no other host
  });

  it("Google Drive share links download from Drive's direct host; a private file gets a plain 'share it' message", async () => {
    const { call } = await connect();
    net.handler = (url) =>
      url.startsWith("https://drive.usercontent.google.com/download?id=PUBLIC")
        ? new Response(VERTICAL_720 as BodyInit, { headers: { "content-type": "application/octet-stream" } })
        : new Response("<html>Sign in</html>", { headers: { "content-type": "text/html; charset=utf-8" } });
    const r = await call("upload_post_video", { videoUrl: "https://drive.google.com/file/d/PUBLIC/view?usp=sharing" });
    expect(r.isError, JSON.stringify(r.data)).toBe(false);
    expect(net.calls[0]).toBe("https://drive.usercontent.google.com/download?id=PUBLIC&export=download&confirm=t");
    expect(r.data.cleanup).toMatch(/doesn't need the Google Drive link/);
    const denied = await call("upload_post_video", { videoUrl: "https://drive.google.com/file/d/PRIVATE/view" });
    expect(denied.data.message).toMatch(/Google Drive showed a web page.*Anyone with the link/);
  });

  it("schedule_video: plan without confirm, a question when public/private is missing, then ONE call uploads, drafts, checks and schedules in the user's own time zone", async () => {
    const { t, userId, call } = await connect();
    await t.run(async (ctx) => ctx.db.patch(userId, { timezone: "Asia/Kuala_Lumpur" }));
    Object.assign(process.env, { TIKTOK_CLIENT_KEY: "k", TIKTOK_CLIENT_SECRET: "s", YOUTUBE_CLIENT_ID: "id", YOUTUBE_CLIENT_SECRET: "s" });
    await connectAccounts(t, userId, ["youtube", "instagram", "tiktok"]); // TikTok: Necro doesn't know yet if the account is private
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in this test"); }));
    const setup = await call("get_posting_setup");
    expect(setup.data).toMatchObject({ necro: "connected", timeZone: "Asia/Kuala_Lumpur", approval: { tiktok: expect.stringMatching(/not approved/) } });
    expect(setup.data.accounts.filter((a: { connected: boolean }) => a.connected).map((a: { platform: string }) => a.platform).sort()).toEqual(["instagram", "tiktok", "youtube"]);

    const base = {
      fileBase64: b64(VERTICAL_720),
      platforms: ["youtube", "instagram", "tiktok"],
      text: "How Necro turns saved articles into posts, in four seconds. #necro #rss",
      youtubeTitle: "Necro in four seconds",
      youtubeShort: true,
      scheduleAt: "2027-01-05T21:00",
    };
    expect((await call("schedule_video", base)).data).toMatchObject({ needsAnswer: expect.stringMatching(/public or private\? YouTube.*TikTok/), nothingDone: true });
    const choices = { youtubePrivacy: "public", tiktokPrivacy: "SELF_ONLY", tiktokAiGenerated: true, tiktokConsent: true };
    const plan = await call("schedule_video", { ...base, ...choices });
    expect(plan.data).toMatchObject({ plan: [{ platforms: ["youtube", "instagram"] }], timeZone: "Asia/Kuala_Lumpur", skipped: [{ platform: "tiktok", reason: expect.stringMatching(/TikTok hasn't approved Necro/) }] });
    expect(await t.run((ctx) => ctx.db.query("uploads").collect())).toEqual([]); // nothing uploaded without the yes

    const done = await call("schedule_video", { ...base, ...choices, confirm: true });
    expect(done.isError, JSON.stringify(done.data)).toBe(false);
    expect(done.data).toMatchObject({ videoId: expect.any(String), timeZone: "Asia/Kuala_Lumpur", posts: [{ platforms: ["youtube", "instagram"], status: "scheduled" }] });
    expect(done.data.posts[0].at).toMatch(/5 Jan.*21:00/);
    expect(done.data.posts[0].warnings.join(" ")).toMatch(/youtube: YouTube hasn't approved Necro's uploads yet/);
    const rows = await t.run((ctx) => ctx.db.query("publishes").collect());
    expect(rows.map((r) => [r.platform, r.status, new Date(r.at!).toISOString()]).sort()).toEqual([
      ["instagram", "scheduled", "2027-01-05T13:00:00.000Z"], // 21:00 in Kuala Lumpur (UTC+8)
      ["youtube", "scheduled", "2027-01-05T13:00:00.000Z"],
    ]);
    expect(rows.find((r) => r.platform === "youtube")?.youtube).toMatchObject({ privacy: "public", short: true });
  });

  it("TikTok is refused before anything is created while Necro is unapproved: wrong audience, public account, or a video that already failed for it", async () => {
    const { t, userId, call } = await connect();
    Object.assign(process.env, { TIKTOK_CLIENT_KEY: "k", TIKTOK_CLIENT_SECRET: "s" });
    await connectAccounts(t, userId, ["tiktok"], { tiktokAccountPublic: true });
    const v = (await call("upload_post_video", { fileBase64: b64(VERTICAL_720) })).data.videoId;
    const tk = { tiktokAllowComments: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokConsent: true };
    const at = new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 16) + "Z";
    for (const [privacy, why] of [["PUBLIC_TO_EVERYONE", /only accepts "Only me"/], ["SELF_ONLY", /account is public/]] as const) {
      const d = await call("draft_post", { text: "A short clip about RSS.", platforms: ["tiktok"], imageId: v, tiktokPrivacy: privacy, ...tk });
      const r = await call("schedule_post", { postId: d.data.postId, scheduleAt: at, confirm: true });
      expect(r.data).toMatchObject({ error: "FORBIDDEN", message: expect.stringMatching(why) });
    }
    expect(await t.run((ctx) => ctx.db.query("publishes").collect())).toEqual([]); // no failed posts left behind
    // Once TikTok approves Necro (TIKTOK_APP_AUDITED=1) the same post is accepted.
    process.env.TIKTOK_APP_AUDITED = "1";
    const d = await call("draft_post", { text: "A short clip about RSS, again.", platforms: ["tiktok"], imageId: v, tiktokPrivacy: "PUBLIC_TO_EVERYONE", ...tk });
    expect((await call("schedule_post", { postId: d.data.postId, scheduleAt: at, confirm: true })).isError).toBe(false);
    delete process.env.TIKTOK_APP_AUDITED;
  });
});

// Claude's app fills file references only into arguments named like "content" (up to 64 KB a call), never "dataBase64".
describe("chunks sent as 'content' file references (Claude's app)", () => {
  it("46,080-byte chunks as filled 'content' references become a video; a damaged or unfilled one is explained", async () => {
    const { call } = await connect();
    const size = 46080;
    const start = await call("start_video_upload", { fileName: "algo.mp4", mimeType: "video/mp4", totalBytes: VERTICAL_720.length, sha256: sha(VERTICAL_720), chunkSize: size });
    expect(start.isError, JSON.stringify(start.data)).toBe(false);
    const asRef = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}:${text}`; // as the app fills it
    for (let i = 0; i < start.data.chunkCount; i++) {
      const text = b64(VERTICAL_720.subarray(i * size, (i + 1) * size));
      expect(text.length).toBeLessThanOrEqual(64 * 1024);
      const r = await call("upload_video_chunk", { uploadId: start.data.uploadId, index: i, content: i % 2 ? asRef(text) : `${asRef(text)}\n` });
      expect(r.isError, JSON.stringify(r.data)).toBe(false);
    }
    const done = await call("finish_video_upload", { uploadId: start.data.uploadId });
    expect(done.isError, JSON.stringify(done.data)).toBe(false);
    expect(done.data.videoId).toEqual(expect.any(String));

    const s2 = await call("start_video_upload", { fileName: "b.mp4", mimeType: "video/mp4", totalBytes: VERTICAL_720.length, sha256: sha(VERTICAL_720), chunkSize: size });
    const bad = await call("upload_video_chunk", { uploadId: s2.data.uploadId, index: 0, content: `sha256:${"0".repeat(64)}:${b64(VERTICAL_720.subarray(0, size))}` });
    expect(bad.data.message).toMatch(/arrived damaged/);
    const unfilled = await call("upload_video_chunk", { uploadId: s2.data.uploadId, index: 0, content: `sha256:${"a".repeat(64)}:/mnt/user-data/outputs/part_00.b64` });
    expect(unfilled.data.message).toMatch(/didn't attach the file/);
    const both = await call("upload_video_chunk", { uploadId: s2.data.uploadId, index: 0, content: "AAAA", dataBase64: "AAAA" });
    expect(both.data.message).toMatch(/exactly one of dataBase64 or content/);
  });
});

// The user's rule: their agent makes the video and sends it to Necro itself. Necro never steers it to "ask the user to upload".
describe("the agent sends its own video (never asks the user to upload)", () => {
  it("instructions, get_posting_setup and every upload tool say so, and the upload link is only for a file the agent doesn't have", async () => {
    const { call, make } = await connect();
    const { Client } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js");
    const { InMemoryTransport } = await import("../../../frontend/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await make().connect(b);
    const client = new Client({ name: "agent", version: "1" });
    await client.connect(a);
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toMatch(/send it YOURSELF.*NEVER ask the user to upload it/);
    expect(instructions.indexOf("upload_video_chunk with index and content")).toBeLessThan(instructions.indexOf("request_upload_link (they open"));

    const tools = (await client.listTools()).tools;
    const desc = (n: string) => tools.find((t) => t.name === n)!;
    expect(desc("request_upload_link").title).toMatch(/only for a file you don't have/);
    expect(desc("request_upload_link").description).toMatch(/^ONLY when the file is on the user's device and NOT on yours/);
    expect(desc("request_upload_link").description).not.toMatch(/PREFERRED/i);
    expect(desc("upload_post_video").description).toMatch(/never ask the user to upload it/);
    expect(Object.keys((desc("upload_video_chunk").inputSchema as { properties: object }).properties)).toContain("content");

    const setup = (await call("get_posting_setup")).data;
    expect(setup.videoUpload).toMatch(/^If the video file is on your disk, send it YOURSELF and never ask the user to upload it/);
    expect(setup.videoUpload.indexOf("upload_video_chunk with content")).toBeLessThan(setup.videoUpload.indexOf("request_upload_link"));
  });
});

// Agents whose shell can reach Necro (Cursor, Claude Code, Gemini CLI…) send the file over HTTPS: no bytes through the model.
const direct = vi.hoisted(() => ({ bridge: null as unknown }));
vi.mock("@/lib/server/convex", () => ({
  convexServer: () => direct.bridge,
  serverSecret: (name: string) => process.env[name] ?? "",
}));
vi.mock("@/lib/server/mcpOAuth", () => ({
  CORS: {},
  originOf: () => "https://necro.example",
  preflight: () => new Response(null, { status: 204 }),
}));

describe("get_direct_upload: a ticket + curl over HTTPS for agents with network access", () => {
  it("start → raw PUT chunks → finish gives a videoId for this user only; a bad ticket is refused", async () => {
    const { t, call } = await connect();
    type Run = (ref: unknown, args: unknown) => Promise<unknown>;
    const loose = t as unknown as { query: Run; mutation: Run; action: Run };
    direct.bridge = { query: loose.query, mutation: loose.mutation, action: loose.action };
    const route = await import("../../../frontend/app/api/mcp/media/route");

    const got = await call("get_direct_upload");
    expect(got.isError, JSON.stringify(got.data)).toBe(false);
    expect(got.data.url).toMatch(/\/api\/mcp\/media\?ticket=/);
    expect(got.data.steps.join("\n")).toMatch(/curl -sS -X PUT/);
    // The start command must be valid shell + JSON as printed (no backslashes lost in the template).
    expect(got.data.steps[1]).toContain(`-d '{"phase":"start","fileName":"'"$(basename "$F")"'"`);
    expect(got.data.steps[1]).not.toMatch(/-d "\{"phase/);
    const url = got.data.url.replace(/^https?:\/\/[^/]+/, "https://necro.example");

    const size = 16384;
    const start = await route.POST(new Request(url, { method: "POST", body: JSON.stringify({ phase: "start", fileName: "v.mp4", mimeType: "video/mp4", totalBytes: VERTICAL_720.length, sha256: sha(VERTICAL_720), chunkSize: size }) }));
    const s = await start.json();
    expect(start.status, JSON.stringify(s)).toBe(200);
    for (let i = 0; i < s.chunkCount; i++) {
      const put = await route.PUT(new Request(`${url}&uploadId=${s.uploadId}&index=${i}`, { method: "PUT", body: VERTICAL_720.slice(i * size, (i + 1) * size) }));
      expect(put.status, await put.clone().text()).toBe(200);
    }
    const fin = await route.POST(new Request(url, { method: "POST", body: JSON.stringify({ phase: "finish", uploadId: s.uploadId }) }));
    const f = await fin.json();
    expect(fin.status, JSON.stringify(f)).toBe(200);
    expect(f.videoId).toEqual(expect.any(String));

    const bad = await route.POST(new Request("https://necro.example/api/mcp/media?ticket=forged.sig", { method: "POST", body: "{}" }));
    expect(bad.status).toBe(401);
  });
});
