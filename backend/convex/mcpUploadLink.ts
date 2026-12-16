// One-tap upload links for MCP: the agent cannot curl Necro from its sandbox, so the user opens a short link
// in their own browser and picks the file. Status is polled via get_upload_status.
import { v } from "convex/values";
import type { MutationCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { fail } from "./lib/auth";
import { audit, liveKey, mcpKeyId, writeKey } from "./mcpWrite";
import { mediaUrl } from "./media";

const keyed = { secret: v.string(), userId: v.id("users"), keyId: mcpKeyId };
export const UPLOAD_LINK_TTL_MS = 3_600_000;
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no ambiguous 0/O/1/l

function randomCode(len = 10): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

async function uniqueCode(ctx: MutationCtx, tries = 8): Promise<string> {
  for (let i = 0; i < tries; i++) {
    const code = randomCode();
    const hit = await ctx.db.query("uploadLinks").withIndex("by_code", (q) => q.eq("code", code)).unique();
    if (!hit) return code;
  }
  fail("LIMIT", "Could not mint an upload link. Try again.");
}

/** MCP: mint a one-hour link the user opens on their phone or laptop. */
export const request = mutation({
  args: {
    ...keyed,
    draftId: v.optional(v.id("postDrafts")),
    kind: v.optional(v.union(v.literal("video"), v.literal("image"), v.literal("any"))),
    appOrigin: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const key = await writeKey(ctx, a.secret, a.userId, a.keyId);
    if (a.draftId) {
      const d = await ctx.db.get(a.draftId);
      if (!d || d.userId !== a.userId) fail("NOT_FOUND", "That draft does not exist.");
    }
    const now = Date.now();
    const code = await uniqueCode(ctx);
    await ctx.db.insert("uploadLinks", {
      code,
      userId: a.userId,
      keyId: a.keyId,
      draftId: a.draftId,
      status: "waiting",
      kind: a.kind ?? "video",
      createdAt: now,
      expiresAt: now + UPLOAD_LINK_TTL_MS,
    });
    await audit(ctx, { userId: a.userId, keyId: a.keyId, keyLabel: key.prefix, tool: "request_upload_link", status: "ok", message: code });
    const origin = (a.appOrigin ?? "").replace(/\/$/, "") || "https://necro.malitos.tech";
    const url = `${origin}/u/${code}`;
    return {
      code,
      url,
      expiresAt: new Date(now + UPLOAD_LINK_TTL_MS).toISOString(),
      status: "waiting" as const,
      next:
        `Send the user this link and ask them to open it and pick their video (or image): ${url}. ` +
        "Then poll get_upload_status with this code until status is done (videoId) or expired. Do not ask them to change Claude network settings.",
    };
  },
});

export const status = query({
  args: { ...keyed, code: v.string() },
  handler: async (ctx, a) => {
    await liveKey(ctx, a.secret, a.userId, a.keyId, false);
    const row = await ctx.db.query("uploadLinks").withIndex("by_code", (q) => q.eq("code", a.code.trim().toLowerCase())).unique();
    if (!row || row.userId !== a.userId) fail("NOT_FOUND", "Unknown upload link.");
    const expired = row.status !== "done" && row.expiresAt <= Date.now();
    const status = expired ? "expired" : row.status;
    return {
      code: row.code,
      status,
      videoId: row.mediaId ?? null,
      imageId: row.mediaId ?? null,
      previewUrl: row.mediaId ? await mediaUrl(ctx, row.mediaId) : null,
      expiresAt: new Date(row.expiresAt).toISOString(),
      ...(status === "waiting" ? { next: "Waiting for the user to open the link and pick a file." } : {}),
      ...(status === "done" ? { next: "Pass videoId as imageId to draft_post / update_post." } : {}),
      ...(status === "expired" ? { next: "Call request_upload_link again for a fresh link." } : {}),
    };
  },
});

/** Public page: look up a link by code (no login; the code is the secret). */
export const publicGet = query({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const row = await ctx.db.query("uploadLinks").withIndex("by_code", (q) => q.eq("code", code.trim().toLowerCase())).unique();
    if (!row) return null;
    const expired = row.status !== "done" && row.expiresAt <= Date.now();
    return {
      code: row.code,
      status: expired ? ("expired" as const) : row.status,
      kind: row.kind ?? "video",
      expiresAt: row.expiresAt,
      mediaId: row.mediaId ?? null,
    };
  },
});

export const markUploading = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const row = await ctx.db.query("uploadLinks").withIndex("by_code", (q) => q.eq("code", code.trim().toLowerCase())).unique();
    if (!row) fail("NOT_FOUND", "This upload link is not valid.");
    if (row.expiresAt <= Date.now() && row.status !== "done") {
      await ctx.db.patch(row._id, { status: "expired" });
      fail("INVALID_INPUT", "This upload link has expired. Ask the assistant for a new one.");
    }
    if (row.status === "done") fail("INVALID_INPUT", "This link was already used.");
    if (row.status === "expired") fail("INVALID_INPUT", "This upload link has expired.");
    await ctx.db.patch(row._id, { status: "uploading" });
    return { userId: row.userId, kind: row.kind ?? "video" };
  },
});

export const complete = mutation({
  args: { code: v.string(), mediaId: v.id("uploads") },
  handler: async (ctx, { code, mediaId }) => {
    const row = await ctx.db.query("uploadLinks").withIndex("by_code", (q) => q.eq("code", code.trim().toLowerCase())).unique();
    if (!row) fail("NOT_FOUND", "This upload link is not valid.");
    if (row.status === "done" && row.mediaId === mediaId) return { mediaId, alreadyDone: true };
    if (row.expiresAt <= Date.now() && row.status !== "done") {
      await ctx.db.patch(row._id, { status: "expired" });
      fail("INVALID_INPUT", "This upload link has expired.");
    }
    const media = await ctx.db.get(mediaId);
    if (!media || media.userId !== row.userId) fail("NOT_FOUND", "That file is not yours.");
    await ctx.db.patch(row._id, { status: "done", mediaId, usedAt: Date.now() });
    if (row.draftId) {
      const d = await ctx.db.get(row.draftId);
      if (d && d.userId === row.userId) await ctx.db.patch(row.draftId, { imageId: mediaId, updatedAt: Date.now() });
    }
    return { mediaId, alreadyDone: false };
  },
});

export const sweepExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("uploadLinks").withIndex("by_expires", (q) => q.lte("expiresAt", now)).take(100);
    let n = 0;
    for (const r of rows) {
      if (r.status === "done") continue;
      if (r.status !== "expired") await ctx.db.patch(r._id, { status: "expired" });
      n++;
    }
    return n;
  },
});
