import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { manualKey } from "../lib/social/dedupe";
import type { SocialPlatform, TikTokVideoOptions, YouTubeOptions } from "../lib/social/post";
import { SAMPLE_VIDEO_SHA256, SAMPLE_VIDEO_TYPE } from "../lib/seed/sampleVideo";
import { afterUpload } from "./media";

// Database side of the seed (seedNode.ts runs the fetching). Internal only: run from the CLI.

const DEMO_CLERK_ID = "seed_demo_user";
const DEMO_INTERESTS = ["ai", "security", "open source", "web development", "science"];

/** The user to seed: by email (must have signed in once), or the built-in demo user. */
export const resolveUser = internalMutation({
  args: { email: v.optional(v.string()), userId: v.optional(v.id("users")) },
  handler: async (ctx, { email, userId: forUser }): Promise<{ userId: Id<"users">; label: string; created: boolean }> => {
    if (forUser) {
      const user = await ctx.db.get(forUser);
      if (!user) throw new Error(`No user ${forUser}. Sign in to the app once, then run the seed again.`);
      return { userId: forUser, label: user.name ?? `user ${forUser}`, created: false };
    }
    if (email) {
      const user = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email.trim())).first();
      if (!user) throw new Error(`No user with email ${email}. Sign in to the app once with that account, then run the seed again.`);
      return { userId: user._id, label: email, created: false };
    }
    const existing = await ctx.db.query("users").withIndex("by_clerk", (q) => q.eq("clerkId", DEMO_CLERK_ID)).first();
    if (existing) return { userId: existing._id, label: "demo user", created: false };
    // Not linked to a Clerk login: reachable through MCP keys and the dashboard only.
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: `seed|${DEMO_CLERK_ID}`,
      clerkId: DEMO_CLERK_ID,
      name: "Necro Demo",
      email: "demo@necro.local",
      interests: DEMO_INTERESTS,
      onboardedAt: Date.now(),
      createdAt: Date.now(),
      isDemo: true,
    });
    return { userId, label: "demo user", created: true };
  },
});

/** Interests and a voice profile, only where the user has none yet (never overwrites). */
export const ensureProfile = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) throw new Error("User vanished");
    if (!user.interests.length) await ctx.db.patch(userId, { interests: DEMO_INTERESTS });
    const voice = await ctx.db.query("voice").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (!voice) {
      await ctx.db.insert("voice", {
        userId,
        tone: "curious, clear, a little playful",
        audience: "developers and builders",
        wordsToUse: ["builders", "open web"],
        wordsToAvoid: ["game-changer", "revolutionary", "synergy"],
        samplePosts: ["Read something good today: a clear take on why small, boring tools win. Worth ten minutes."],
      });
    }
  },
});

/** Summary of what a user has, for the seed report. */
export const report = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const graves = await ctx.db.query("graves").withIndex("by_user", (q) => q.eq("userId", userId)).take(300);
    return graves.map((g) => ({ title: g.customTitle ?? g.title, status: g.status, format: g.format ?? "pending", unread: g.unreadCount, error: g.lastErrorCode ?? null }));
  },
});

// ---------- Witching Hour: sample posts (so the calendar, Edit and the MCP post tools have something to show) ----------

const HOUR = 3_600_000;
type SeedPost = {
  key: string;
  platforms: SocialPlatform[];
  text: string;
  hoursFromNow: number;
  status: "posted" | "scheduled";
  video?: true; // uses the seed's sample video (seedNode stores it first)
  youtube?: YouTubeOptions;
  tiktok?: Omit<TikTokVideoOptions, "consentAt">;
};

/**
 * Every seeded post is a REMINDER (mode "reminder"): even on an account with LinkedIn connected, the scheduler only
 * marks it "Time to post" and never sends it. Captions say they are samples. Rows carry idemKey "seed:<key>", so a
 * second run adds nothing.
 */
const SEED_POSTS: SeedPost[] = [
  {
    key: "posted-linkedin",
    platforms: ["linkedin"],
    text: "Sample post from the Necro seed: three feeds I read every morning, and why RSS still beats the algorithm. #rss #openweb",
    hoursFromNow: -26,
    status: "posted",
  },
  {
    key: "scheduled-linkedin-x",
    platforms: ["linkedin", "x"],
    text: "Sample scheduled post from the Necro seed: open Witching Hour and press Edit to change this caption or its time. #necro",
    hoursFromNow: 48,
    status: "scheduled",
  },
  {
    key: "scheduled-linkedin-later",
    platforms: ["linkedin"],
    text: "Sample reminder from the Necro seed: small, boring tools win. Move it, edit it, or cancel it. #buildinpublic",
    hoursFromNow: 24 * 5,
    status: "scheduled",
  },
  {
    key: "scheduled-video",
    platforms: ["youtube", "tiktok", "linkedin"],
    text: "Sample video post from the Necro seed: one video, three accounts. Edit the caption, the YouTube or TikTok details, or the time. #necro",
    hoursFromNow: 72,
    status: "scheduled",
    video: true,
    youtube: { title: "Necro sample Short", privacy: "private", madeForKids: false, short: true },
    tiktok: { privacyLevel: "SELF_ONLY", allowComments: false, allowDuet: false, allowStitch: false, yourBrand: false, brandedContent: false, aiGenerated: true },
  },
];

/** The sample video's storage id for this user, if seedNode stored it already. */
export const sampleVideoFor = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const ups = await ctx.db.query("uploads").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    return ups.find((u) => u.contentHash === SAMPLE_VIDEO_SHA256 && u.status !== "deleted")?._id ?? null;
  },
});

/** Records the stored sample video as the user's upload (like registerUpload after a real upload). */
export const registerSampleVideo = internalMutation({
  args: { userId: v.id("users"), storageId: v.id("_storage"), size: v.number() },
  handler: async (ctx, { userId, storageId, size }): Promise<Id<"uploads">> => {
    const id = await ctx.db.insert("uploads", { userId, storageId, contentType: SAMPLE_VIDEO_TYPE, size, createdAt: Date.now(), contentHash: SAMPLE_VIDEO_SHA256 });
    await afterUpload(ctx, id, SAMPLE_VIDEO_TYPE);
    return id;
  },
});

export const seedPosts = internalMutation({
  args: { userId: v.id("users"), videoId: v.optional(v.id("uploads")) },
  handler: async (ctx, { userId, videoId }) => {
    const now = Date.now();
    let created = 0;
    for (const p of SEED_POSTS) {
      const idemKey = `seed:${p.key}`;
      const existing = await ctx.db.query("publishes").withIndex("by_user_idem", (q) => q.eq("userId", userId).eq("idemKey", idemKey)).first();
      if (existing) continue;
      if (p.video && !videoId) continue; // the sample video post needs the stored video
      const at = now + p.hoursFromNow * HOUR;
      let groupId: string | undefined;
      for (const platform of p.platforms) {
        const publishId = await ctx.db.insert("publishes", {
          userId,
          kind: "manual",
          platform,
          status: p.status,
          mode: "reminder",
          createdAt: now,
          at,
          text: p.text,
          contentKey: manualKey(platform, p.text, p.video ? SAMPLE_VIDEO_SHA256 : undefined),
          ...(p.video && videoId ? { imageId: videoId } : {}),
          ...(platform === "youtube" && p.youtube ? { youtube: p.youtube } : {}),
          ...(platform === "tiktok" && p.tiktok ? { tiktok: { ...p.tiktok, consentAt: now } } : {}),
          idemKey,
          via: "seed",
          ...(p.status === "posted" ? { finishedAt: at, note: "shared" } : {}),
        });
        groupId ??= publishId;
        const jobId = p.status === "scheduled" ? await ctx.scheduler.runAt(at, internal.socialNode.runScheduled, { publishId }) : undefined;
        await ctx.db.patch(publishId, { groupId, ...(jobId ? { jobId } : {}) });
      }
      created++;
    }
    return { created, total: SEED_POSTS.length };
  },
});
