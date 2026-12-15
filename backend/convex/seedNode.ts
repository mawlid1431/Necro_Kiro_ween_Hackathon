"use node";
// Seed: 8 feeds covering every format Necro supports (plus a broken one for Feed Doctor), a voice profile, and
// sample Witching Hour posts (one shared, three scheduled reminders, one of them a video to YouTube, TikTok and LinkedIn). Idempotent: re-running adds nothing twice.
//
//   bun run seed                                  -> built-in demo user
//   bun run seed -- '{"email":"you@example.com"}' -> your account (sign in once first)
//   bun run seed -- '{"apiKey":true}'             -> also prints an MCP key for that user, once
//   bun run seed -- '{"userId":"<id>"}'          -> a signed-in account by id (when the sign-in token carries no email)
import { createHash, randomInt } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { SAMPLE_VIDEO_BASE64, SAMPLE_VIDEO_TYPE } from "../lib/seed/sampleVideo";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { summonFor } from "./feedsNode";

const FEEDS: { url: string; kind: string }[] = [
  { url: "https://hnrss.org/frontpage", kind: "RSS 2.0" },
  { url: "https://www.theverge.com/rss/index.xml", kind: "Atom" },
  { url: "https://rss.slashdot.org/Slashdot/slashdotMain", kind: "RSS 1.0 (RDF)" },
  { url: "https://www.jsonfeed.org/feed.json", kind: "JSON Feed" },
  { url: "https://medium.com/feed/netflix-techblog", kind: "WebSub hub declared" },
  { url: "https://simonwillison.net/", kind: "website (discovery)" },
  { url: "https://feeds.bbci.co.uk/news/technology/rss.xml", kind: "excerpt-only (Exhume)" },
  { url: "https://www.google.com/necro-no-such-feed.xml", kind: "broken (Feed Doctor)" },
];

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

interface SeedReport {
  user: string;
  userCreated: boolean;
  feeds: { kind: string; url: string; result: string }[];
  graves: { title: string; status: string; format: string; unread: number; error: string | null }[];
  posts: { created: number; total: number };
  mcpKey?: string;
  note?: string;
}

export const run = internalAction({
  args: { email: v.optional(v.string()), userId: v.optional(v.id("users")), apiKey: v.optional(v.boolean()) },
  handler: async (ctx, { email, userId, apiKey }): Promise<SeedReport> => {
    const who: { userId: Id<"users">; label: string; created: boolean } = await ctx.runMutation(internal.seed.resolveUser, { email, userId });
    await ctx.runMutation(internal.seed.ensureProfile, { userId: who.userId });

    const feeds: { kind: string; url: string; result: string }[] = [];
    for (const f of FEEDS) {
      try {
        const r = await summonFor(ctx, who.userId, f.url);
        feeds.push({ kind: f.kind, url: f.url, result: r.status === "summoned" ? `summoned "${r.title}" (${r.itemCount} items)` : "already there" });
      } catch (e) {
        const data = e instanceof ConvexError ? (e.data as { code?: string; message?: string }) : null;
        // Keep failing feeds as graves anyway, so Feed Doctor has something to diagnose.
        const made = await ctx.runMutation(internal.graves.createMany, {
          userId: who.userId,
          feeds: [{ title: `${f.kind} (failed to summon)`, feedUrl: f.url }],
        });
        if (made.created) await ctx.runMutation(internal.graves.pollDue, {}); // fetch now so it is marked with its error
        feeds.push({ kind: f.kind, url: f.url, result: `failed: ${data?.code ?? "ERROR"} ${data?.message ?? ""}`.trim() });
      }
    }

    // The sample video for the video post: stored once per user, then reused.
    let videoId = await ctx.runQuery(internal.seed.sampleVideoFor, { userId: who.userId });
    if (!videoId) {
      const bytes = Buffer.from(SAMPLE_VIDEO_BASE64, "base64");
      const storageId = await ctx.storage.store(new Blob([bytes], { type: SAMPLE_VIDEO_TYPE }));
      videoId = await ctx.runMutation(internal.seed.registerSampleVideo, { userId: who.userId, storageId, size: bytes.length });
    }
    const posts = await ctx.runMutation(internal.seed.seedPosts, { userId: who.userId, videoId });

    let key: string | undefined;
    if (apiKey) {
      key = "necro_sk_" + Array.from({ length: 43 }, () => BASE62[randomInt(62)]).join("");
      await ctx.runMutation(internal.apiKeys.insert, {
        userId: who.userId,
        name: "Seed key",
        hash: createHash("sha256").update(key).digest("hex"),
        prefix: key.slice(0, 17),
      });
    }

    return {
      user: who.label,
      userCreated: who.created,
      feeds,
      graves: await ctx.runQuery(internal.seed.report, { userId: who.userId }),
      posts,
      ...(key ? { mcpKey: key, note: "Shown once. Store it in your MCP client; only its hash is saved." } : {}),
    };
  },
});
