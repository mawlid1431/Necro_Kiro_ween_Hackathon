"use node";

// Browser upload for /u/[code]: signed Cloudinary ticket + register, scoped to the link's user (no Clerk session).
import { v } from "convex/values";
import { ConvexError } from "convex/values";
import { action } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { browserUpload, cloudinaryConfig, destroyAsset, folderFor, getAsset } from "../lib/media/cloudinary";
import { IMAGE_TYPES, isVideoType, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, VIDEO_TYPES } from "../lib/social/post";
import { factsFromCloud } from "./mediaNode";
import { inspectMp4 } from "../lib/media/mp4";
import { rangeReader } from "./media";

const fail = (message: string, code = "INVALID_INPUT") => new ConvexError({ code, message });
const randomName = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const TYPE_OF: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};

export const ticketForCode = action({
  args: { code: v.string(), contentType: v.string(), size: v.number() },
  handler: async (ctx, a): Promise<{ url: string; fields: Record<string, string>; publicId: string; resourceType: "image" | "video" }> => {
    const link = await ctx.runMutation(api.mcpUploadLink.markUploading, { code: a.code });
    const cfg = cloudinaryConfig();
    if (!cfg) throw fail("Uploads are not set up on this Necro.", "NOT_CONFIGURED");
    const type = a.contentType.toLowerCase();
    const video = isVideoType(type);
    const image = (IMAGE_TYPES as readonly string[]).includes(type);
    if (link.kind === "video" && !video) throw fail("This link is for a video (MP4, MOV or WebM).");
    if (link.kind === "image" && !image) throw fail("This link is for a JPG or PNG image.");
    if (!(video || image)) throw fail("Use a JPG or PNG image, or an MP4, MOV or WebM video.");
    if (a.size > (video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) {
      throw fail(video ? `Videos can be up to ${MAX_VIDEO_BYTES / 1_048_576} MB.` : "Images can be up to 8 MB.");
    }
    const resourceType = video ? "video" : "image";
    const publicId = `${folderFor(link.userId)}/${randomName()}`;
    const ticket = await browserUpload(cfg, { resourceType, publicId });
    return { ...ticket, publicId, resourceType };
  },
});

export const registerForCode = action({
  args: { code: v.string(), publicId: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) },
  handler: async (ctx, a): Promise<{ mediaId: string; url: string; contentType: string }> => {
    const link = await ctx.runQuery(api.mcpUploadLink.publicGet, { code: a.code });
    if (!link || link.status === "expired") throw fail("This upload link has expired.");
    if (link.status === "done" && link.mediaId) {
      return { mediaId: link.mediaId, url: "", contentType: a.resourceType === "video" ? "video/mp4" : "image/png" };
    }
    const row = await ctx.runMutation(api.mcpUploadLink.markUploading, { code: a.code });
    const cfg = cloudinaryConfig();
    if (!cfg) throw fail("Uploads are not set up.", "NOT_CONFIGURED");
    if (!a.publicId.startsWith(`${folderFor(row.userId)}/`)) throw fail("That upload is not yours.", "NOT_FOUND");
    const asset = await getAsset(cfg, a);
    if (!asset) throw fail("The upload did not arrive. Try again.", "NOT_FOUND");
    const format = (asset.meta.format ?? "").toLowerCase();
    const contentType = TYPE_OF[format];
    const ok =
      !!contentType &&
      (a.resourceType === "video" ? (VIDEO_TYPES as readonly string[]).includes(contentType) : (IMAGE_TYPES as readonly string[]).includes(contentType));
    if (!ok || asset.bytes > (a.resourceType === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) {
      await destroyAsset(cfg, asset).catch(() => {});
      throw fail(a.resourceType === "video" ? "Use an MP4, MOV or WebM up to 100 MB." : "Use a JPG or PNG up to 8 MB.");
    }
    let facts = undefined;
    if (a.resourceType === "video" && format !== "webm") {
      facts = await inspectMp4(rangeReader(asset.url, asset.bytes)).catch(() => undefined);
      facts ??= factsFromCloud(asset.meta, format);
    }
    const media = await ctx.runMutation(internal.media.registerCloud, {
      userId: row.userId,
      contentType,
      size: asset.bytes,
      cloud: { publicId: asset.publicId, url: asset.url, resourceType: a.resourceType },
      format,
      contentHash: asset.etag,
      facts,
      inspected: a.resourceType === "video",
    });
    await ctx.runMutation(api.mcpUploadLink.complete, { code: a.code, mediaId: media._id });
    return { mediaId: media._id, url: asset.url, contentType };
  },
});
