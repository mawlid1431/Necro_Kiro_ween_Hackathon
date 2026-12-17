import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { seal } from "../../lib/social/crypto";

const modules = import.meta.glob("../../convex/**/*.*s");

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.YOUTUBE_CLIENT_ID;
  delete process.env.YOUTUBE_CLIENT_SECRET;
});

async function setup() {
  process.env.SOCIAL_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "a_alice", tokenIdentifier: "clerk|a_alice" });
  const bob = t.withIdentity({ subject: "a_bob", tokenIdentifier: "clerk|a_bob" });
  const aliceId = await alice.mutation(api.users.store, {});
  const bobId = await bob.mutation(api.users.store, {});
  return { t, alice, bob, aliceId, bobId };
}

describe("analytics queries", () => {
  it("overview is empty when the user has no connections and no snapshots", async () => {
    const { alice } = await setup();
    const o = await alice.query(api.analytics.overview, { range: "30d" });
    expect(o.empty).toBe(true);
    expect(o.platforms).toEqual([]);
    expect(o.totals).toEqual({});
  });

  it("user B cannot read user A's daily snapshots", async () => {
    const { t, alice, bob, aliceId } = await setup();
    const connectionId = await t.run(async (ctx) => {
      return await ctx.db.insert("connections", {
        userId: aliceId,
        platform: "youtube",
        accountId: "UC_a",
        name: "Alice YT",
        accessToken: seal("tok"),
        scope: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly",
        status: "active",
        connectedAt: Date.now(),
      });
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("analyticsDaily", {
        userId: aliceId,
        connectionId: connectionId as Id<"connections">,
        platform: "youtube",
        day: "2026-12-16",
        views: 1000,
        likes: 40,
        updatedAt: Date.now(),
      });
    });
    const aliceOverview = await alice.query(api.analytics.overview, { range: "30d" });
    expect(aliceOverview.empty).toBe(false);
    expect(aliceOverview.totals.views).toBe(1000);

    const bobOverview = await bob.query(api.analytics.overview, { range: "30d" });
    expect(bobOverview.empty).toBe(true);
    expect(bobOverview.totals.views).toBeUndefined();
  });

  it("youtube sync writes daily snapshots from the Analytics API", async () => {
    process.env.YOUTUBE_CLIENT_ID = "yt-id";
    process.env.YOUTUBE_CLIENT_SECRET = "yt-secret";
    const { t, alice, aliceId } = await setup();
    const connectionId = await t.run(async (ctx) => {
      return await ctx.db.insert("connections", {
        userId: aliceId,
        platform: "youtube",
        accountId: "UC_a",
        name: "Alice YT",
        accessToken: seal("yt-token"),
        scope:
          "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly",
        status: "active",
        connectedAt: Date.now(),
      });
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("youtubeanalytics.googleapis.com")) {
          return Response.json({
            columnHeaders: [
              { name: "day" },
              { name: "views" },
              { name: "likes" },
              { name: "comments" },
              { name: "shares" },
              { name: "estimatedMinutesWatched" },
              { name: "subscribersGained" },
              { name: "subscribersLost" },
            ],
            rows: [["2026-12-16", 42, 2, 1, 0, 5, 1, 0]],
          });
        }
        if (url.includes("/youtube/v3/search")) return Response.json({ items: [] });
        return new Response(`unexpected ${url}`, { status: 500 });
      }),
    );
    await t.action(internal.analyticsNode.syncConnection, { connectionId });
    const o = await alice.query(api.analytics.overview, { range: "30d" });
    expect(o.totals.views).toBe(42);
    expect(o.totals.likes).toBe(2);
    const sync = await alice.query(api.analytics.syncStatus, {});
    expect(sync[0]?.status).toBe("ok");
  });
});
