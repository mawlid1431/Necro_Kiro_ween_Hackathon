// Cross-tenant isolation: Bob (signed in, or with his own MCP key) tries every kind of Alice's data — articles,
// calendar, drafts, connected accounts, OAuth tokens and state, publishing jobs, media and MCP resources — and
// Alice's rows must be both invisible to him and unchanged afterwards.
import { convexTest } from "convex-test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";

const modules = import.meta.glob("../../convex/**/*.*s");
const SECRET = "s".repeat(40);
const HOUR = 3_600_000;
const NOT_FOUND = /could not be found|not[ _]found/i;

/** A query on someone else's id must either refuse or come back empty: never with their data. */
async function deniedOrEmpty(p: Promise<unknown>) {
  const out = await p.catch((e: Error) => {
    expect(e.message).toMatch(NOT_FOUND);
    return null;
  });
  expect(out === null || (Array.isArray(out) && out.length === 0)).toBe(true);
}

beforeAll(() => {
  process.env.MCP_SERVER_SECRET = SECRET;
});
afterAll(() => {
  delete process.env.MCP_SERVER_SECRET;
});

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "t_alice", tokenIdentifier: "clerk|t_alice" });
  const bob = t.withIdentity({ subject: "t_bob", tokenIdentifier: "clerk|t_bob" });
  const aliceId = await alice.mutation(api.users.store, {});
  const bobId = await bob.mutation(api.users.store, {});
  const future = Date.now() + 30 * 86_400_000;
  const aliceKey = await t.mutation(internal.apiKeys.insert, { userId: aliceId, name: "a", hash: "a".repeat(64), prefix: "necro_sk_aaaaaaaa", scope: "write", expiresAt: future });
  const bobKey = await t.mutation(internal.apiKeys.insert, { userId: bobId, name: "b", hash: "b".repeat(64), prefix: "necro_sk_bbbbbbbb", scope: "write", expiresAt: future });

  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const graveId = await ctx.db.insert("graves", {
      userId: aliceId, feedUrl: "https://alice.example/feed", title: "Alice Blog", status: "alive", nextFetchAt: now + HOUR, failureCount: 0, unreadCount: 1,
    });
    const itemId = await ctx.db.insert("items", {
      userId: aliceId, graveId, guid: "g1", title: "Private notes", link: "https://alice.example/p", publishedAt: now,
      contentHtml: "<p>Secret</p>", excerpt: "Secret", isRead: false, isStarred: false, risenAt: now,
    });
    const draftId = await ctx.db.insert("drafts", { userId: aliceId, itemId, platform: "linkedin", text: "Alice's draft", hashtags: [], status: "draft", model: "test" });
    const connectionId = await ctx.db.insert("connections", {
      userId: aliceId, platform: "linkedin", accountId: "alice-li", accessToken: "sealed-access", refreshToken: "sealed-refresh", status: "active", connectedAt: now,
    });
    const storageId = await ctx.storage.store(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }));
    await ctx.db.insert("uploads", { userId: aliceId, storageId, contentType: "image/jpeg", size: 4, createdAt: now });
    await ctx.db.insert("oauthStates", { userId: aliceId, platform: "youtube", state: "alice-state", verifier: "v", createdAt: now });
    return { graveId, itemId, draftId, connectionId, storageId };
  });

  // A scheduled post on Alice's calendar, made through the app.
  await alice.mutation(api.social.schedule, { draftId: ids.draftId, platform: "linkedin", text: "Alice later", at: Date.now() + HOUR });
  const [publish] = await alice.query(api.social.timeline, { from: Date.now(), to: Date.now() + 2 * HOUR });
  const postId = publish._id; // a scheduled article post is its own group
  const aliceMcp = { secret: SECRET, userId: aliceId, keyId: aliceKey };
  const bobMcp = { secret: SECRET, userId: bobId, keyId: bobKey };
  return { t, alice, bob, aliceId, bobId, aliceMcp, bobMcp, publishId: publish._id, postId, ...ids };
}

describe("cross-tenant isolation (app, signed in as another user)", () => {
  it("articles and feeds", async () => {
    const { bob, itemId, graveId } = await setup();
    await expect(bob.query(api.items.get, { itemId })).rejects.toThrow(NOT_FOUND);
    await expect(bob.query(api.graves.get, { graveId })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.items.setRead, { itemId, value: true })).rejects.toThrow(NOT_FOUND);
    expect(await bob.query(api.items.search, { query: "Private" })).toHaveLength(0);
    await deniedOrEmpty(bob.query(api.social.publishesForItem, { itemId }));
    await deniedOrEmpty(bob.query(api.social.postStateForItem, { itemId }));
  });

  it("drafts", async () => {
    const { t, bob, draftId } = await setup();
    await expect(bob.mutation(api.drafts.update, { draftId, text: "hijacked", hashtags: [] })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.drafts.setStatus, { draftId, status: "shared" })).rejects.toThrow(NOT_FOUND);
    await deniedOrEmpty(bob.query(api.quality.contextForDraft, { draftId, platform: "linkedin" }));
    expect((await t.run((ctx) => ctx.db.get(draftId)))!.text).toBe("Alice's draft");
  });

  it("calendar and publishing jobs", async () => {
    const { t, bob, draftId, publishId } = await setup();
    expect(await bob.query(api.social.timeline, { from: 0, to: Date.now() + 400 * 86_400_000 })).toEqual([]);
    expect(await bob.query(api.social.dueReminders, {})).toEqual([]);
    await expect(bob.mutation(api.social.cancelScheduled, { publishId })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.social.reschedule, { publishId, at: Date.now() + 2 * HOUR })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.social.editScheduled, { publishId, text: "hijacked" })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.social.publishNow, { publishId })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.social.retryFailed, { publishId })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.social.markShared, { publishId })).rejects.toThrow(NOT_FOUND);
    await deniedOrEmpty(bob.query(api.quality.contextForPublish, { publishId }));
    // Bob cannot publish or schedule from Alice's draft either.
    await expect(bob.mutation(api.social.schedule, { draftId, platform: "linkedin", text: "x", at: Date.now() + HOUR })).rejects.toThrow(NOT_FOUND);
    await expect(bob.mutation(api.social.queueYouTubeDraft, { draftId })).rejects.toThrow(NOT_FOUND);
    await expect(bob.action(api.socialNode.publish, { draftId, platform: "linkedin", text: "x" })).rejects.toThrow(NOT_FOUND);
    const row = (await t.run((ctx) => ctx.db.get(publishId)))!;
    expect(row).toMatchObject({ status: "scheduled", text: "Alice later" });
  });

  it("connected accounts and OAuth tokens", async () => {
    const { t, alice, bob, bobId, connectionId } = await setup();
    const mine = await alice.query(api.social.list, {});
    expect(mine.find((c) => c.platform === "linkedin")?.connected).toBe(true);
    expect(JSON.stringify(mine)).not.toMatch(/sealed-(access|refresh)/); // tokens never leave the server
    expect((await bob.query(api.social.list, {})).every((c) => !c.connected)).toBe(true);
    await bob.mutation(api.social.disconnect, { platform: "linkedin" }); // only ever acts on the caller's own row
    expect(await t.run((ctx) => ctx.db.get(connectionId))).not.toBeNull();
    // Alice's OAuth state cannot finish a connection for Bob (and is spent by the attempt).
    expect(await t.mutation(internal.social.takeState, { userId: bobId, platform: "youtube", state: "alice-state" })).toBeNull();
  });

  it("media", async () => {
    const { t, bob, aliceId, bobId, storageId } = await setup();
    // Bob cannot claim Alice's upload as his own, and ownership checks never hand it to him.
    await expect(bob.mutation(api.social.registerUpload, { storageId })).rejects.toThrow(/Already uploaded/);
    expect(await t.query(internal.social.ownedUpload, { userId: bobId, id: storageId })).toBeNull();
    expect((await t.query(internal.social.ownedUpload, { userId: aliceId, id: storageId }))?.userId).toBe(aliceId);
  });
});

describe("cross-tenant isolation (MCP, with the other user's own valid key)", () => {
  it("cannot see or change Alice's posts, articles or media", async () => {
    const { t, bobMcp, aliceMcp, postId, itemId, storageId, publishId } = await setup();
    // Alice's own key sees her post (proves the ids are right).
    expect((await t.query(api.mcpWrite.post, { ...aliceMcp, postId })).postId).toBe(postId);

    await expect(t.query(api.mcpWrite.post, { ...bobMcp, postId })).rejects.toThrow(NOT_FOUND);
    expect(await t.query(api.mcpWrite.posts, { ...bobMcp, limit: 50 })).toEqual([]);
    await expect(t.mutation(api.mcpWrite.cancel, { ...bobMcp, postId })).rejects.toThrow(NOT_FOUND);
    await expect(t.mutation(api.mcpWrite.publishNow, { ...bobMcp, postId })).rejects.toThrow(NOT_FOUND);
    await expect(t.mutation(api.mcpWrite.update, { ...bobMcp, postId, text: "hijacked" })).rejects.toThrow(NOT_FOUND);
    await expect(t.mutation(api.mcpAgent.schedulePost, { ...bobMcp, postId, atIso: "2030-01-01T09:00:00+08:00", confirm: true })).rejects.toThrow(NOT_FOUND);
    await expect(t.query(api.mcpQuality.resolveTarget, { ...bobMcp, postId })).rejects.toThrow(NOT_FOUND);

    await expect(t.query(api.mcp.getItem, { ...bobMcp, itemId })).rejects.toThrow(NOT_FOUND);
    await expect(t.mutation(api.mcpAgent.setRead, { ...bobMcp, itemId, read: true })).rejects.toThrow(NOT_FOUND);
    await expect(t.query(api.mcpQuality.mediaRow, { ...bobMcp, mediaId: storageId })).rejects.toThrow(NOT_FOUND);
    expect((await t.query(api.mcpWrite.connections, bobMcp)).every((c) => !c.connected)).toBe(true);

    expect((await t.run((ctx) => ctx.db.get(publishId)))!).toMatchObject({ status: "scheduled", text: "Alice later" });
    expect((await t.run((ctx) => ctx.db.get(itemId)))!.isRead).toBe(false);
  });

  it("cannot borrow Alice's identity by sending her user id with Bob's key", async () => {
    const { t, bobMcp, aliceMcp, postId } = await setup();
    const spoofed = { ...bobMcp, userId: aliceMcp.userId };
    await expect(t.query(api.mcpWrite.post, { ...spoofed, postId })).rejects.toThrow(/not valid/);
    await expect(t.query(api.mcp.getDashboard, spoofed)).rejects.toThrow(/not valid/);
    await expect(t.mutation(api.mcpWrite.cancel, { ...spoofed, postId })).rejects.toThrow(/not valid/);
  });
});
