"use node";

// Kicks the Vercel render worker (ffmpeg lives there). Completes a render once Cloudinary has the MP4.
import { createHmac } from "node:crypto";
import { v } from "convex/values";
import { action, internalAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { readBack } from "../lib/media/store";
import { folderFor } from "../lib/media/cloudinary";
import { mcpKeyId } from "./mcpWrite";

const keyed = { secret: v.string(), userId: v.id("users"), keyId: mcpKeyId };

function renderSig(secret: string, renderId: string, exp: number) {
  return createHmac("sha256", secret).update(`${renderId}.${exp}`).digest("base64url");
}

/** Scheduled after create_video_from_script: asks APP_URL/api/render/run to build the MP4. */
export const run = internalAction({
  args: { renderId: v.id("videoRenders") },
  handler: async (ctx, { renderId }) => {
    const row = await ctx.runQuery(internal.mcpVideoRender.get, { renderId });
    if (!row || row.status === "done" || row.status === "failed") return;
    const secret = process.env.MCP_SERVER_SECRET;
    const app = (process.env.APP_URL ?? "").replace(/\/$/, "");
    if (!secret || !app) {
      await ctx.runMutation(internal.mcpVideoRender.mark, {
        renderId,
        status: "failed",
        error: "APP_URL or MCP_SERVER_SECRET is not set on the Convex deployment.",
      });
      return;
    }
    const exp = Date.now() + 15 * 60_000;
    const sig = renderSig(secret, renderId, exp);
    try {
      const res = await fetch(`${app}/api/render/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ renderId, exp, sig }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        await ctx.runMutation(internal.mcpVideoRender.mark, {
          renderId,
          status: "failed",
          error: body.message ?? `Render worker HTTP ${res.status}`,
        });
      }
    } catch (e) {
      await ctx.runMutation(internal.mcpVideoRender.mark, {
        renderId,
        status: "failed",
        error: e instanceof Error ? e.message.slice(0, 400) : "Render worker unreachable",
      });
    }
  },
});

/** Register a Cloudinary MP4 produced by the render worker for this user/render. */
export const storeRendered = action({
  args: {
    ...keyed,
    renderId: v.id("videoRenders"),
    publicId: v.string(),
    url: v.string(),
    provider: v.optional(v.literal("imagekit")), // the render worker fell back to ImageKit
    bytes: v.number(),
    width: v.number(),
    height: v.number(),
    durationSec: v.number(),
  },
  handler: async (ctx, a): Promise<{ videoId: string }> => {
    await ctx.runQuery(api.mcpWrite.assertWriteKey, { secret: a.secret, userId: a.userId, keyId: a.keyId });
    const row = await ctx.runQuery(internal.mcpVideoRender.get, { renderId: a.renderId });
    if (!row || row.userId !== a.userId) throw new Error("Unknown render.");
    if (!a.publicId.startsWith(`${folderFor(a.userId)}/`) || a.publicId.includes("..")) throw new Error("Bad publicId.");
    // ImageKit renders send their path; Necro reads the file back and keeps ImageKit's own id for the delete later.
    let stored = { publicId: a.publicId, url: a.url };
    if (a.provider === "imagekit") {
      const asset = await readBack("imagekit", { publicId: a.publicId, resourceType: "video" });
      if (!asset) throw new Error("The render did not arrive on ImageKit.");
      stored = { publicId: asset.publicId, url: asset.url };
    }
    const mediaId = await ctx.runMutation(internal.media.registerCloud, {
      userId: a.userId,
      contentType: "video/mp4",
      size: a.bytes,
      cloud: { publicId: stored.publicId, url: stored.url, resourceType: "video", ...(a.provider ? { provider: a.provider } : {}) },
      format: "mp4",
      facts: {
        width: a.width,
        height: a.height,
        rotation: 0,
        durationSec: a.durationSec,
        fps: 30,
        hasAudio: false,
        container: "mp4",
      },
      inspected: true,
    });
    await ctx.runMutation(internal.mcpVideoRender.mark, {
      renderId: a.renderId,
      status: "done",
      videoId: mediaId._id,
      durationSec: a.durationSec,
      width: a.width,
      height: a.height,
    });
    await ctx.runMutation(internal.mcpWrite.auditUpload, {
      userId: a.userId,
      keyId: a.keyId,
      keyLabel: "render",
      tool: "create_video_from_script",
    });
    return { videoId: mediaId._id };
  },
});
