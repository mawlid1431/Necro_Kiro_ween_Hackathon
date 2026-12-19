import { v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fail, getCurrentUser, requireUser } from "./lib/auth";
import { removeCollection } from "./covens";
import { deleteItemCascade } from "./items";
import { removeFollow } from "./circle";
import { dropMedia } from "./media";

async function upsertCaller(ctx: MutationCtx): Promise<Id<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) fail("UNAUTHENTICATED", "Please sign in.");

  const existing = await getCurrentUser(ctx);
  if (existing) {
    if (existing.name !== identity.name || existing.email !== identity.email) {
      await ctx.db.patch(existing._id, { name: identity.name, email: identity.email });
    }
    return existing._id;
  }

  return await ctx.db.insert("users", {
    tokenIdentifier: identity.tokenIdentifier,
    clerkId: identity.subject,
    name: identity.name,
    email: identity.email,
    interests: [],
    createdAt: Date.now(),
  });
}

/** Create or refresh the caller's user record. Called once after sign-in (ConvexClientProvider). */
export const store = mutation({ args: {}, handler: (ctx) => upsertCaller(ctx) });

/** Same as `store`; the name the build prompt uses. */
export const ensure = mutation({ args: {}, handler: (ctx) => upsertCaller(ctx) });

export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      _id: user._id,
      name: user.name,
      email: user.email,
      interests: user.interests,
      summaryLanguage: user.summaryLanguage ?? "English",
      displayName: user.displayName ?? null,
      privateMode: user.privateMode ?? false,
      timezone: user.timezone ?? null, // IANA; the calendar shows times here (the browser's zone when unset)
      onboarded: user.onboardedAt !== undefined,
      // Usage is its own query (usage.today): keeping it out of `me` makes every page open faster
      // and stops every AI call from re-rendering everything that reads the profile.
    };
  },
});

export const ensureSignedIn = query({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    return true;
  },
});

export const setInterests = mutation({
  args: { interests: v.array(v.string()) },
  handler: async (ctx, { interests }) => {
    const user = await requireUser(ctx);
    await setInterestsFor(ctx, user._id, interests);
  },
});

export async function setInterestsFor(ctx: MutationCtx, userId: Id<"users">, interests: string[]) {
  const clean = [...new Set(interests.map((s) => s.trim()).filter(Boolean))];
  if (clean.length < 1 || clean.length > 20 || clean.some((s) => s.length > 40)) {
    fail("INVALID_INPUT", "Add 1 to 20 interests, each up to 40 characters.");
  }
  await ctx.db.patch(userId, { interests: clean });
  return clean;
}

/** Public name shown on collections you publish. Empty resets to "A Necro reader". Never your email. */
export const setDisplayName = mutation({
  args: { displayName: v.string() },
  handler: async (ctx, { displayName }) => {
    const user = await requireUser(ctx);
    await setDisplayNameFor(ctx, user._id, displayName);
  },
});

export async function setDisplayNameFor(ctx: MutationCtx, userId: Id<"users">, displayName: string) {
  const name = displayName.replace(/\s+/g, " ").trim();
  if (name.length > 40) fail("INVALID_INPUT", "Display names can be up to 40 characters.");
  if (/@/.test(name)) fail("INVALID_INPUT", "Use a name, not an email address.");
  await ctx.db.patch(userId, { displayName: name || undefined });
}

/** Settings: summary language (multilingual Séance), timezone and Morning Séance hour. */
/** Private mode: every AI task skips providers that may train on prompts (Ghost mode if none is left). */
export const setPrivateMode = mutation({
  args: { value: v.boolean() },
  handler: async (ctx, { value }) => {
    const user = await requireUser(ctx);
    await ctx.db.patch(user._id, { privateMode: value });
  },
});

export const privateModeOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => (await ctx.db.get(userId))?.privateMode ?? false,
});

export const setPreferences = mutation({
  args: {
    summaryLanguage: v.optional(v.string()),
    timezone: v.optional(v.string()),
    briefingHour: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx);
    await setPreferencesFor(ctx, user._id, a);
  },
});

/** Summary language, timezone and Morning Séance hour (shared with the MCP update_settings tool). */
export async function setPreferencesFor(ctx: MutationCtx, userId: Id<"users">, a: { summaryLanguage?: string; timezone?: string; briefingHour?: number }) {
    const patch: { summaryLanguage?: string; timezone?: string; briefingHour?: number } = {};
    if (a.summaryLanguage !== undefined) {
      const lang = a.summaryLanguage.trim();
      if (!/^[\p{L} -]{2,30}$/u.test(lang)) fail("INVALID_INPUT", "Pick a language name, like English or Malay.");
      patch.summaryLanguage = lang;
    }
    if (a.timezone !== undefined) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: a.timezone });
      } catch {
        fail("INVALID_INPUT", "That timezone is not recognised.");
      }
      patch.timezone = a.timezone;
    }
    if (a.briefingHour !== undefined) {
      if (!Number.isInteger(a.briefingHour) || a.briefingHour < 0 || a.briefingHour > 23) fail("INVALID_INPUT", "Pick an hour from 0 to 23.");
      patch.briefingHour = a.briefingHour;
    }
    await ctx.db.patch(userId, patch);
}

export const completeOnboarding = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    if (user.onboardedAt === undefined) await ctx.db.patch(user._id, { onboardedAt: Date.now() });
  },
});

/** Internal: resolves the signed-in caller for actions (actions cannot read the db). */
export const currentId = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"users">> => (await requireUser(ctx))._id,
});

export const getInternal = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => ctx.db.get(userId),
});

/** Settings danger zone: deletes every row the caller owns, in scheduled batches. */
export const deleteAllData = action({
  args: { confirm: v.literal("DELETE") },
  handler: async (ctx): Promise<null> => {
    const userId = await ctx.runQuery(internal.users.currentId, {});
    await ctx.runMutation(internal.users.deleteBatch, { userId });
    return null;
  },
});

const BATCH = 200;

/** Deletes one batch of the user's rows and reschedules itself until nothing is left. */
export const deleteBatch = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    // Graves first: each one schedules the deletion of its own items, Séances and drafts.
    const graves = await ctx.db.query("graves").withIndex("by_user", (q) => q.eq("userId", userId)).take(50);
    for (const g of graves) {
      await ctx.db.delete(g._id);
      await ctx.scheduler.runAfter(0, internal.graves.deleteGraveData, { graveId: g._id });
    }
    if (graves.length) {
      await ctx.scheduler.runAfter(0, internal.users.deleteBatch, { userId });
      return;
    }

    // Published collections go too (with their follows), so nothing public outlives the account.
    const collections = await ctx.db.query("collections").withIndex("by_user", (q) => q.eq("userId", userId)).take(20);
    for (const c of collections) await removeCollection(ctx, c._id);
    if (collections.length) {
      await ctx.scheduler.runAfter(0, internal.users.deleteBatch, { userId });
      return;
    }

    // The Circle: follow rows in both directions (keeping the other person's counters right) and shared posts.
    const follows = [
      ...(await ctx.db.query("follows").withIndex("by_follower", (q) => q.eq("followerId", userId)).take(BATCH)),
      ...(await ctx.db.query("follows").withIndex("by_followee", (q) => q.eq("followeeId", userId)).take(BATCH)),
    ];
    for (const f of follows) if (await ctx.db.get(f._id)) await removeFollow(ctx, f);
    if (follows.length) {
      await ctx.scheduler.runAfter(0, internal.users.deleteBatch, { userId });
      return;
    }

    const small = [
      await ctx.db.query("sharedPosts").withIndex("by_user_posted", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("voice").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("apiKeys").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("mcpUsage").withIndex("by_user_day", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("mcpAudit").withIndex("by_user_at", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("postDrafts").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("readDays").withIndex("by_user_day", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("mcpGrants").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("mcpCodes").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("aiUsage").withIndex("by_user_day_task", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("voiceSessions").withIndex("by_user_day", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("seances").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("drafts").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("collectionFollows").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("collectionReports").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("kindredIndex").withIndex("by_user_published", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("omenMatches").withIndex("by_user_created", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("omens").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("opinions").withIndex("by_user_kindred", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("grimoires").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("briefings").withIndex("by_user_day", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("connections").withIndex("by_user_platform", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("oauthStates").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("publishes").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("analyticsDaily").withIndex("by_user_day", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("analyticsContent").withIndex("by_user_updated", (q) => q.eq("userId", userId)).take(BATCH),
      await ctx.db.query("analyticsSync").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH),
    ].flat();
    const uploads = await ctx.db.query("uploads").withIndex("by_user", (q) => q.eq("userId", userId)).take(BATCH);
    for (const u of uploads) {
      await dropMedia(ctx, u, "account deleted"); // the files go (Cloudinary deletes are retried on their own)
      await ctx.db.delete(u._id);
    }
    if (uploads.length) {
      await ctx.scheduler.runAfter(0, internal.users.deleteBatch, { userId });
      return;
    }
    for (const row of small) await ctx.db.delete(row._id);
    if (small.length) {
      await ctx.scheduler.runAfter(0, internal.users.deleteBatch, { userId });
      return;
    }

    // Items are deleted by deleteGraveData; wait until none are left before removing the user.
    // Items normally go with their grave (deleteGraveData). Delete any left behind directly,
    // so a failed grave cleanup can never keep this loop running forever.
    const leftover = await ctx.db.query("items").withIndex("by_user_published", (q) => q.eq("userId", userId)).take(50);
    if (leftover.length) {
      for (const item of leftover) await deleteItemCascade(ctx, item);
      await ctx.scheduler.runAfter(1_000, internal.users.deleteBatch, { userId });
      return;
    }
    const user = await ctx.db.get(userId);
    if (user) await ctx.db.delete(userId);
  },
});

