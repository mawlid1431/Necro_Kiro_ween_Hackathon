import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Data model: build prompt "Data model", merged with the original scaffold.
// Kept from the scaffold because the UI or the Clerk sync already uses them:
//   users.tokenIdentifier (+ by_token), users.createdAt, graves.status "dormant" (the UI's name for sleeping).
// Every table except `users` carries `userId` and an index that starts with it,
// so every query can be scoped to the caller (see convex/lib/auth.ts).

export const graveStatus = v.union(v.literal("alive"), v.literal("dormant"), v.literal("broken"));
// Article draft platforms (Resurrect). TikTok reuses the Instagram draft; YouTube has its own (title, description, tags).
export const platform = v.union(v.literal("linkedin"), v.literal("x"), v.literal("instagram"), v.literal("youtube"));
export const aiTask = v.union(v.literal("seance"), v.literal("resurrect"), v.literal("doctor"), v.literal("ask"), v.literal("briefing"), v.literal("voice"), v.literal("omen"), v.literal("opinion"), v.literal("grimoire"), v.literal("caption"), v.literal("quality"));
export const COLLECTION_TOPICS = ["ai", "security", "dev", "tech", "design", "science", "business", "news", "creators", "other"] as const;
export const collectionTopic = v.union(
  v.literal("ai"), v.literal("security"), v.literal("dev"), v.literal("tech"), v.literal("design"), v.literal("science"),
  v.literal("business"), v.literal("news"), v.literal("creators"), v.literal("other"),
);
export const socialPlatform = v.union(v.literal("linkedin"), v.literal("x"), v.literal("instagram"), v.literal("tiktok"), v.literal("youtube"));
// Accounts that can be connected (Settings → Connected accounts): the same list as the posting platforms.
export const connectPlatform = socialPlatform;
// A post's image or video: an `uploads` row (all media since Cloudinary), or the Convex storage id older posts kept.
export const mediaId = v.union(v.id("uploads"), v.id("_storage"));
// YouTube video details for a post that goes to YouTube (title; the caption is the description).
export const youtubeOptions = v.object({
  title: v.string(),
  privacy: v.union(v.literal("public"), v.literal("unlisted"), v.literal("private")),
  madeForKids: v.boolean(),
  short: v.optional(v.boolean()), // post as a YouTube Short (vertical or square video, up to 3 minutes)
  tags: v.optional(v.array(v.string())), // snippet.tags: up to 500 characters in total
});
// A draft's YouTube details: who can watch it stays unset until the user says (Necro never guesses an audience).
export const youtubeDraftOptions = v.object({
  title: v.string(),
  privacy: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))),
  madeForKids: v.boolean(),
  short: v.optional(v.boolean()),
  tags: v.optional(v.array(v.string())),
});
// TikTok video choices, made by the creator for each post (TikTok's Content Sharing Guidelines). Saved with the post.
export const tiktokVideoOptions = v.object({
  privacyLevel: v.union(v.literal("PUBLIC_TO_EVERYONE"), v.literal("MUTUAL_FOLLOW_FRIENDS"), v.literal("FOLLOWER_OF_CREATOR"), v.literal("SELF_ONLY")),
  allowComments: v.boolean(),
  allowDuet: v.boolean(),
  allowStitch: v.boolean(),
  yourBrand: v.boolean(),
  brandedContent: v.boolean(),
  aiGenerated: v.boolean(),
  consentAt: v.number(), // when the creator agreed to TikTok's Music Usage Confirmation (and Branded Content Policy)
});
export const draftStatus =v.union(v.literal("draft"), v.literal("copied"), v.literal("shared"));

export default defineSchema({
  users: defineTable({
    tokenIdentifier: v.string(), // Clerk identity as Convex sees it (issuer|subject)
    clerkId: v.string(),
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    interests: v.array(v.string()),
    onboardedAt: v.optional(v.number()),
    createdAt: v.number(),
    timezone: v.optional(v.string()), // IANA, e.g. "Asia/Kuala_Lumpur"
    briefingHour: v.optional(v.number()), // 0-23, default 7
    summaryLanguage: v.optional(v.string()), // default "English"
    publicSlug: v.optional(v.string()), // random; set only when publishing is on
    isDemo: v.optional(v.boolean()), // demo account: AI reads from demoCache
    displayName: v.optional(v.string()), // public name on shared collections (never the email)
    privateMode: v.optional(v.boolean()), // every AI task skips providers that may train on prompts
    // The Circle (follow people). Off by default; nothing about a user is visible to others until they turn it on.
    profilePublic: v.optional(v.boolean()),
    bio: v.optional(v.string()), // up to 160 chars, shown on the public profile
    followerCount: v.optional(v.number()), // kept in step by circle.follow / unfollow
    followingCount: v.optional(v.number()),
    sharedCount: v.optional(v.number()), // published posts recorded in sharedPosts
    lastSharedAt: v.optional(v.number()),
    // Learning memory (convex/learning.ts): a profile learned from the user's own actions, sent to the AI as context.
    learned: v.optional(v.object({
      topics: v.array(v.object({ topic: collectionTopic, share: v.number() })),
      terms: v.array(v.string()),
      feeds: v.array(v.string()),
      signals: v.number(),
      updatedAt: v.number(),
    })),
    learningOff: v.optional(v.boolean()),
    learnedResetAt: v.optional(v.number()), // actions before this are ignored
    learnQueuedAt: v.optional(v.number()), // debounce for scheduleLearn
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_clerk", ["clerkId"])
    .index("by_email", ["email"])
    .index("by_publicSlug", ["publicSlug"])
    .index("by_profilePublic", ["profilePublic", "lastSharedAt"]),

  // The Circle: who follows whom. One row per pair; both directions are indexed.
  follows: defineTable({
    followerId: v.id("users"),
    followeeId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_follower", ["followerId", "createdAt"])
    .index("by_followee", ["followeeId", "createdAt"])
    .index("by_pair", ["followerId", "followeeId"]),

  // The Circle: posts a user already published to a social network through Necro (status "posted").
  // Written once, in the same mutation that marks the publish as posted. Shown to others only while the
  // author's profilePublic is on (checked at read time). Never holds drafts, reading history or the email.
  sharedPosts: defineTable({
    userId: v.id("users"),
    publishId: v.id("publishes"),
    platform: socialPlatform,
    text: v.string(), // the post body, max 600 chars
    url: v.optional(v.string()), // the live post on the network, when the network returned one
    itemTitle: v.optional(v.string()),
    itemLink: v.optional(v.string()), // the article
    imageUrl: v.optional(v.string()), // the article's lead image
    feedTitle: v.optional(v.string()),
    feedUrl: v.optional(v.string()), // the article's RSS feed (only plain public URLs, never ones with tokens)
    topic: collectionTopic,
    postedAt: v.number(),
  })
    .index("by_user_posted", ["userId", "postedAt"])
    .index("by_topic_posted", ["topic", "postedAt"])
    .index("by_publish", ["publishId"]),

  graves: defineTable({
    userId: v.id("users"),
    feedUrl: v.string(), // normalised: lowercase host, no fragment
    siteUrl: v.optional(v.string()),
    title: v.string(),
    customTitle: v.optional(v.string()),
    iconUrl: v.optional(v.string()),
    folder: v.optional(v.string()),
    format: v.optional(v.string()), // rss090 | rss091 | rss092 | rss1 | rss2 | atom
    status: graveStatus,
    etag: v.optional(v.string()),
    lastModified: v.optional(v.string()),
    lastFetchedAt: v.optional(v.number()),
    lastNewItemAt: v.optional(v.number()),
    nextFetchAt: v.number(),
    failureCount: v.number(),
    lastErrorCode: v.optional(v.string()), // DNS | HTTP_404 | NOT_A_FEED | TIMEOUT | TOO_LARGE | BLOCKED | PARSE ...
    lastErrorDetail: v.optional(v.string()),
    doctorNote: v.optional(v.string()), // cached AI explanation of lastErrorCode
    doctorNoteFor: v.optional(v.string()), // the error code the note was written for
    unreadCount: v.number(),
    hubUrl: v.optional(v.string()), // WebSub hub declared by the feed
    selfUrl: v.optional(v.string()), // WebSub topic (rel="self")
    websubSecret: v.optional(v.string()), // per-subscription HMAC secret
    websubLeaseUntil: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_user_feedUrl", ["userId", "feedUrl"])
    .index("by_user_status", ["userId", "status"])
    .index("by_user_folder", ["userId", "folder"])
    .index("by_nextFetch", ["nextFetchAt"]),

  items: defineTable({
    userId: v.id("users"),
    graveId: v.id("graves"),
    guid: v.string(),
    title: v.string(),
    link: v.optional(v.string()),
    author: v.optional(v.string()),
    publishedAt: v.number(),
    contentHtml: v.string(), // already sanitised
    excerpt: v.string(), // plain text, max 300 chars
    isRead: v.boolean(),
    isStarred: v.boolean(),
    score: v.optional(v.number()), // copied from the Séance for sorting
    risenAt: v.number(), // when Necro first saw it
    fullHtml: v.optional(v.string()), // Exhume result, sanitised, max 200 KB
    exhumedAt: v.optional(v.number()),
    kindredId: v.optional(v.string()), // same story reported by several feeds
    embedding: v.optional(v.array(v.float64())),
    imageUrl: v.optional(v.string()), // lead image from the feed, https only (lib/feeds/image.ts)
    topic: v.optional(collectionTopic), // lib/topics.ts at ingest; a real model's Séance may refine it
    topicBy: v.optional(v.union(v.literal("keywords"), v.literal("ai"))),
  })
    .index("by_grave_guid", ["graveId", "guid"])
    .index("by_grave_published", ["graveId", "publishedAt"])
    .index("by_grave_read", ["graveId", "isRead", "publishedAt"])
    .index("by_grave_starred", ["graveId", "isStarred", "publishedAt"])
    .index("by_user_published", ["userId", "publishedAt"])
    .index("by_user_read", ["userId", "isRead", "publishedAt"])
    .index("by_user_starred", ["userId", "isStarred", "publishedAt"])
    .index("by_user_score", ["userId", "score"])
    .index("by_grave_score", ["graveId", "score"])
    .index("by_user_read_score", ["userId", "isRead", "score"])
    .index("by_user_starred_score", ["userId", "isStarred", "score"])
    .index("by_user_risen", ["userId", "risenAt"])
    .index("by_user_topic", ["userId", "topic", "publishedAt"])
    .index("by_kindred", ["kindredId"])
    .searchIndex("search_text", { searchField: "title", filterFields: ["userId", "graveId"] })
    // 768 = Gemini embedding with a reduced output size; change with AI_EMBED_MODEL if needed.
    .vectorIndex("by_embedding", { vectorField: "embedding", dimensions: 768, filterFields: ["userId"] }),

  // Light per-item rows (titles only) so Kindred clustering never reads article HTML.
  // Only the last 48 h matter; rows are trimmed after a week and deleted with their item.
  kindredIndex: defineTable({
    userId: v.id("users"),
    itemId: v.id("items"),
    graveId: v.id("graves"),
    title: v.string(),
    publishedAt: v.number(),
    kindredId: v.optional(v.string()),
  })
    .index("by_user_published", ["userId", "publishedAt"])
    .index("by_item", ["itemId"]),

  omens: defineTable({
    userId: v.id("users"),
    topic: v.string(), // 3-60 chars, what the reader watches
    keywords: v.array(v.string()), // pre-filter words derived from the topic
    strict: v.boolean(), // strict: only AI-confirmed matches, never keyword-only ones
    muted: v.boolean(),
    matchCount: v.number(),
    lastMatchAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  omenMatches: defineTable({
    userId: v.id("users"),
    omenId: v.id("omens"),
    itemId: v.id("items"),
    reason: v.string(),
    via: v.union(v.literal("ai"), v.literal("keyword")),
    seen: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_user_seen", ["userId", "seen", "createdAt"])
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_omen", ["omenId", "createdAt"])
    .index("by_omen_item", ["omenId", "itemId"])
    .index("by_item", ["itemId"]),

  // Second Opinion: one comparison per Kindred group per user. Sources are labelled S1..S4.
  opinions: defineTable({
    userId: v.id("users"),
    kindredId: v.string(),
    itemIds: v.array(v.id("items")), // the sources compared, sorted: a changed group gets a fresh comparison
    sources: v.array(v.object({ label: v.string(), itemId: v.id("items"), feed: v.string(), title: v.string(), key: v.array(v.string()) })),
    agree: v.array(v.object({ point: v.string(), sources: v.array(v.string()) })),
    differ: v.array(v.object({ point: v.string(), views: v.array(v.object({ source: v.string(), says: v.string() })) })),
    onlyOne: v.array(v.object({ claim: v.string(), source: v.string() })),
    model: v.string(), // "ghost:side-by-side" when no AI answered
  }).index("by_user_kindred", ["userId", "kindredId"]),

  // Grimoire: weekly newsletter drafts, kept as history. Markdown is rendered on the server.
  grimoires: defineTable({
    userId: v.id("users"),
    weekOf: v.string(), // UTC date the draft was composed, e.g. "2026-11-09"
    title: v.string(),
    markdown: v.string(),
    itemIds: v.array(v.id("items")),
    model: v.string(), // "ghost:template" when no AI answered
    updatedAt: v.number(),
  }).index("by_user", ["userId", "updatedAt"]),

  seances: defineTable({
    userId: v.id("users"),
    itemId: v.id("items"),
    summary: v.array(v.string()),
    score: v.number(),
    reason: v.string(),
    model: v.string(), // "ghost:extractive" when no model answered
  })
    .index("by_item", ["itemId"])
    .index("by_user", ["userId"]),

  drafts: defineTable({
    userId: v.id("users"),
    itemId: v.id("items"),
    platform,
    text: v.string(),
    hashtags: v.array(v.string()),
    status: draftStatus,
    model: v.string(),
    // YouTube drafts only: `text` is the description. An article is not a video, so the video is attached by the user.
    youtube: v.optional(v.object({
      title: v.string(),
      tags: v.array(v.string()),
      thumbnailIdea: v.optional(v.string()),
      videoId: v.optional(mediaId),
      privacy: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))),
      madeForKids: v.optional(v.boolean()),
      short: v.optional(v.boolean()),
    })),
  })
    .index("by_item", ["itemId"])
    .index("by_user", ["userId"])
    .index("by_video", ["youtube.videoId"]),

  voice: defineTable({
    userId: v.id("users"),
    tone: v.string(),
    audience: v.string(),
    wordsToUse: v.array(v.string()),
    wordsToAvoid: v.array(v.string()),
    samplePosts: v.array(v.string()), // max 3, each max 2000 chars
  }).index("by_user", ["userId"]),

  apiKeys: defineTable({
    userId: v.id("users"),
    name: v.string(),
    hash: v.string(), // sha256 of the raw key; the raw key is never stored
    prefix: v.string(), // first 8 chars after "necro_sk_", shown in Settings
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    // "read" (default, also every key made before scopes existed) or "write": write keys can post and schedule
    // to the user's connected accounts through MCP. Write keys expire (expiresAt) so a forgotten key stops working.
    scope: v.optional(v.union(v.literal("read"), v.literal("write"))),
    expiresAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_user_revoked", ["userId", "revokedAt"])
    .index("by_hash", ["hash"]),

  // ---------- OAuth 2.1 for the MCP server (ChatGPT and claude.ai connectors): see convex/mcpOAuth.ts ----------
  // Apps that may ask for access. "dcr": registered at /oauth/register (client id made here).
  // "cimd": the client id is an https URL to the app's own metadata document, fetched and cached.
  mcpClients: defineTable({
    clientId: v.string(),
    kind: v.union(v.literal("dcr"), v.literal("cimd")),
    name: v.string(),
    redirectUris: v.array(v.string()),
    createdAt: v.number(),
    fetchedAt: v.optional(v.number()), // cimd: when the document was last fetched
    // dcr: hash of name + redirect URIs. Identical registrations (every claude.ai user registers the same app) reuse
    // one client id instead of adding a row per connection.
    fingerprint: v.optional(v.string()),
  })
    .index("by_client_id", ["clientId"])
    .index("by_fingerprint", ["fingerprint"])
    .index("by_kind_created", ["kind", "createdAt"]),

  // Authorization codes: single-use, 10 minutes, PKCE S256. Only the SHA-256 of the code is stored.
  mcpCodes: defineTable({
    userId: v.id("users"),
    hash: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    challenge: v.string(),
    scope: v.union(v.literal("read"), v.literal("write")),
    resource: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    grantId: v.optional(v.id("mcpGrants")), // set when exchanged; a replayed code revokes this grant
  })
    .index("by_hash", ["hash"])
    .index("by_user", ["userId"])
    .index("by_expires", ["expiresAt"]),

  // A connection the user approved: same meaning as an API key (scope read/write, expiry, revocation).
  // Holds the hashes of the current access token and refresh token (rotated on every refresh).
  mcpGrants: defineTable({
    userId: v.id("users"),
    clientId: v.string(),
    clientName: v.string(),
    scope: v.union(v.literal("read"), v.literal("write")),
    resource: v.string(), // the audience: tokens work only for this MCP server URL
    createdAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    lastUsedAt: v.optional(v.number()),
    accessHash: v.string(),
    accessExpiresAt: v.number(),
    refreshHash: v.string(),
    prevRefreshHash: v.optional(v.string()),
    prevRefreshUntil: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_user_client", ["userId", "clientId"])
    .index("by_client", ["clientId"])
    .index("by_expires", ["expiresAt"])
    .index("by_revoked", ["revokedAt"])
    .index("by_access", ["accessHash"])
    .index("by_refresh", ["refreshHash"])
    .index("by_prev_refresh", ["prevRefreshHash"]),

  aiUsage: defineTable({
    userId: v.id("users"),
    task: aiTask,
    model: v.string(), // "pending" until the call finishes
    inputTokens: v.number(),
    outputTokens: v.number(),
    day: v.string(), // UTC date, e.g. "2026-11-08"
  }).index("by_user_day_task", ["userId", "day", "task"]),

  // MCP calls per key per UTC day, for the overview chart. One row per key a day, so it stays small.
  mcpUsage: defineTable({
    userId: v.id("users"),
    keyId: v.id("apiKeys"),
    day: v.string(), // "YYYY-MM-DD" UTC
    calls: v.number(),
  })
    .index("by_user_day", ["userId", "day"])
    .index("by_key_day", ["keyId", "day"]),

  // Every MCP write call: which key, which tool, which post, when, and whether it went through. Never arguments
  // or post text (that stays in publishes), never tokens.
  mcpAudit: defineTable({
    userId: v.id("users"),
    keyId: v.union(v.id("apiKeys"), v.id("mcpGrants")),
    keyLabel: v.string(), // the key prefix or the OAuth app label, as shown in Settings
    tool: v.string(),
    postId: v.optional(v.string()),
    status: v.union(v.literal("ok"), v.literal("refused")),
    message: v.optional(v.string()), // the short, safe reason when refused
    at: v.number(),
  })
    .index("by_user_at", ["userId", "at"])
    .index("by_key_at", ["keyId", "at"]),

  // MCP draft → confirm → schedule/publish: a post an AI assistant prepared, NOT yet in the queue. Nothing here is
  // ever sent. schedule_post / publish_post turn it into publishes rows (social.composeFor, idemKey "draft:<id>") and
  // delete the draft, so a post's text lives in one place only.
  postDrafts: defineTable({
    userId: v.id("users"),
    keyId: v.union(v.id("apiKeys"), v.id("mcpGrants")),
    text: v.string(),
    platforms: v.array(socialPlatform),
    imageId: v.optional(mediaId), // an image, or a video for YouTube
    youtube: v.optional(youtubeDraftOptions),
    tiktok: v.optional(tiktokVideoOptions),
    itemId: v.optional(v.id("items")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_image", ["imageId"]),

  // Articles read per day, in the user's own time zone (for get_analytics). One small row per user a day.
  readDays: defineTable({ userId: v.id("users"), day: v.string(), count: v.number() }).index("by_user_day", ["userId", "day"]),

  rateLimits: defineTable({
    key: v.string(), // e.g. "mcp:<apiKeyId>" or "summon:<userId>"
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_windowStart", ["windowStart"]),

  voiceSessions: defineTable({
    userId: v.id("users"),
    seconds: v.number(),
    day: v.string(), // UTC date
  }).index("by_user_day", ["userId", "day"]),

  briefings: defineTable({
    userId: v.id("users"),
    day: v.string(), // the user's local date
    headline: v.string(),
    body: v.string(),
    picks: v.array(v.id("items")),
    model: v.string(),
  }).index("by_user_day", ["userId", "day"]),

  // Circuit breaker per AI provider (not per user).
  providerHealth: defineTable({
    provider: v.string(),
    state: v.union(v.literal("closed"), v.literal("open"), v.literal("half_open")),
    failures: v.number(),
    windowStart: v.number(),
    openedUntil: v.number(),
    cooldownMs: v.number(),
    lastStatus: v.optional(v.number()),
  }).index("by_provider", ["provider"]),

  // Pre-computed AI answers for the demo account (instant, identical video takes).
  demoCache: defineTable({ key: v.string(), value: v.string() }).index("by_key", ["key"]),

  // ---------- Covens: shared feed collections (spec: .kiro/specs/covens) ----------
  // A collection stores a SNAPSHOT of feed URLs, never grave ids, so followers never touch the
  // curator's private rows. Public-by-design fields only: no read state, stars, drafts or email.
  collections: defineTable({
    userId: v.id("users"),
    slug: v.string(), // 10 random chars, used in links
    title: v.string(),
    description: v.string(),
    topic: collectionTopic,
    visibility: v.union(v.literal("public"), v.literal("unlisted")),
    feeds: v.array(v.object({ feedUrl: v.string(), title: v.string(), siteUrl: v.optional(v.string()) })),
    starredFeed: v.boolean(), // curator opted in to an RSS feed of their starred posts
    followerCount: v.number(),
    subscribeCount: v.number(),
    reportCount: v.number(),
    hidden: v.boolean(), // hidden from Discover after 3 reports
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_public_new", ["visibility", "hidden"]) // newest first via _creationTime
    .index("by_public_topic_new", ["visibility", "hidden", "topic"])
    .index("by_public_followers", ["visibility", "hidden", "followerCount"])
    .index("by_public_topic", ["visibility", "hidden", "topic", "followerCount"])
    .searchIndex("search_title", { searchField: "title", filterFields: ["visibility", "hidden", "topic"] }),

  collectionFollows: defineTable({ userId: v.id("users"), collectionId: v.id("collections") })
    .index("by_user", ["userId"])
    .index("by_collection", ["collectionId"])
    .index("by_user_collection", ["userId", "collectionId"]),

  // ---------- Connectors: the user's own social accounts (spec: docs/specs/connectors.md) ----------
  // Tokens are sealed with AES-256-GCM (SOCIAL_TOKEN_KEY) and never leave Convex actions.
  connections: defineTable({
    userId: v.id("users"),
    platform: connectPlatform,
    accountId: v.string(),
    username: v.optional(v.string()),
    name: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    accessToken: v.string(), // sealed
    refreshToken: v.optional(v.string()), // sealed
    expiresAt: v.optional(v.number()),
    refreshExpiresAt: v.optional(v.number()),
    scope: v.optional(v.string()),
    // LinkedIn only: a second token from a separate analytics-only app (Community Management API must be
    // the only product on its app, so it cannot share the posting app). Sealed like accessToken.
    analyticsAccessToken: v.optional(v.string()),
    analyticsRefreshToken: v.optional(v.string()),
    analyticsExpiresAt: v.optional(v.number()),
    analyticsScope: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("expired")),
    connectedAt: v.number(),
    refreshedAt: v.optional(v.number()),
    // TikTok only: whether the account was public when TikTok last told us (its audience options include "everyone").
    tiktokAccountPublic: v.optional(v.boolean()),
    tiktokCheckedAt: v.optional(v.number()),
  })
    .index("by_user_platform", ["userId", "platform"])
    .index("by_platform", ["platform"]),

  // Organic analytics snapshots for Dashboard (YouTube / TikTok / LinkedIn / Instagram).
  // Tokens stay on `connections`; these tables store numbers only for charts + live refresh.
  analyticsSync: defineTable({
    userId: v.id("users"),
    connectionId: v.id("connections"),
    platform: connectPlatform,
    status: v.union(
      v.literal("idle"),
      v.literal("syncing"),
      v.literal("ok"),
      v.literal("error"),
      v.literal("needs_reconnect"),
    ),
    lastSuccessAt: v.optional(v.number()),
    lastAttemptAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    // UTC day bounds of the last successful API pull (not the sync clock time).
    reportingStartDay: v.optional(v.string()),
    reportingEndDay: v.optional(v.string()),
  })
    .index("by_user", ["userId"])
    .index("by_connection", ["connectionId"])
    .index("by_user_status", ["userId", "status"]),

  // One account-level snapshot per connection + UTC day (reach, views, growth, …).
  analyticsDaily: defineTable({
    userId: v.id("users"),
    connectionId: v.id("connections"),
    platform: connectPlatform,
    day: v.string(), // YYYY-MM-DD UTC
    views: v.optional(v.number()),
    impressions: v.optional(v.number()),
    reach: v.optional(v.number()),
    likes: v.optional(v.number()),
    comments: v.optional(v.number()),
    shares: v.optional(v.number()),
    saves: v.optional(v.number()),
    clicks: v.optional(v.number()),
    followers: v.optional(v.number()),
    followersDelta: v.optional(v.number()),
    profileViews: v.optional(v.number()),
    watchTimeSec: v.optional(v.number()),
    // YouTube's live running counters (channel views, likes on its videos) at the day's last sync. The day's views
    // and likes come from YouTube Analytics 2–3 days late; until then they are counter(day) − counter(day before).
    lifetimeViews: v.optional(v.number()),
    lifetimeLikes: v.optional(v.number()),
    firstLifetimeViews: v.optional(v.number()), // the counters at the day's first sync: "today so far" before a day-before counter exists
    firstLifetimeLikes: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_user_day", ["userId", "day"])
    .index("by_user_platform_day", ["userId", "platform", "day"])
    .index("by_connection_day", ["connectionId", "day"]),

  // Per post / Reel / video metrics (lifetime-style from platform APIs).
  analyticsContent: defineTable({
    userId: v.id("users"),
    connectionId: v.id("connections"),
    platform: connectPlatform,
    publishId: v.optional(v.id("publishes")),
    platformContentId: v.string(),
    mediaProductType: v.optional(v.string()), // FEED | REELS | STORY | VIDEO | …
    url: v.optional(v.string()),
    title: v.optional(v.string()),
    caption: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    publishedAt: v.optional(v.number()),
    views: v.optional(v.number()),
    impressions: v.optional(v.number()),
    reach: v.optional(v.number()),
    likes: v.optional(v.number()),
    comments: v.optional(v.number()),
    shares: v.optional(v.number()),
    saves: v.optional(v.number()),
    clicks: v.optional(v.number()),
    engagementRate: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_user_platform", ["userId", "platform"])
    .index("by_connection", ["connectionId"])
    .index("by_user_platform_content", ["userId", "platform", "platformContentId"])
    .index("by_user_updated", ["userId", "updatedAt"]),

  // Post media (images and videos) from the Witching Hour composer or MCP: the row id is the media id posts and drafts
  // use. The file lives on Cloudinary (`cloud`); `storageId` only while a file passes through Convex storage (the
  // upload-link flows, or no Cloudinary keys). Deleted once no post needs it (convex/media.ts): "cleanup" while the
  // Cloudinary delete is pending (not usable, retried until Cloudinary confirms the asset is gone), then "deleted"
  // (a log line, no link), purged later. `kept` media (the user's library) is never deleted automatically.
  uploads: defineTable({
    userId: v.id("users"),
    storageId: v.optional(v.id("_storage")),
    status: v.optional(v.union(v.literal("ready"), v.literal("cleanup"), v.literal("deleted"))), // absent = ready
    deletedAt: v.optional(v.number()), // when it stopped being usable (cleanup started)
    kept: v.optional(v.boolean()),
    cleanupError: v.optional(v.string()),
    format: v.optional(v.string()), // e.g. "mp4", "webm", "png" (Cloudinary's answer)
    contentType: v.string(),
    size: v.number(),
    createdAt: v.number(),
    // SHA-256 of the file (from Convex storage): "one post, once" compares the picture itself, so the same image
    // uploaded twice (an AI assistant sends it on every call) is still recognised as the same post.
    contentHash: v.optional(v.string()),
    // What the video really is, read from the file itself (lib/media/mp4.ts) after upload. Absent until inspected;
    // `unreadable` when it is not an MP4/MOV Necro can read (e.g. WebM).
    media: v.optional(
      v.object({
        width: v.number(),
        height: v.number(),
        rotation: v.number(),
        durationSec: v.number(),
        fps: v.optional(v.number()),
        videoCodec: v.optional(v.string()),
        audioCodec: v.optional(v.string()),
        hasAudio: v.boolean(),
        bitrateKbps: v.optional(v.number()),
        container: v.string(),
      }),
    ),
    inspectedAt: v.optional(v.number()),
    unreadable: v.optional(v.boolean()),
    // Where the file waits until it is posted. Absent only for a file still in Convex storage.
    cloud: v.optional(v.object({
      publicId: v.string(),
      url: v.string(), // emptied once deleted
      resourceType: v.union(v.literal("image"), v.literal("video")),
      provider: v.optional(v.literal("imagekit")), // absent = Cloudinary; ImageKit when Cloudinary couldn't take it
    })),
    destroyTries: v.optional(v.number()),
    offloadTries: v.optional(v.number()),
    offloadError: v.optional(v.string()),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_storage", ["storageId"])
    .index("by_created", ["createdAt"])
    .index("by_user_hash", ["userId", "contentHash"])
    .index("by_status", ["status", "deletedAt"]),

  // A video an AI assistant sends in chunks over MCP (convex/mcpVideo.ts), for sandboxes that cannot reach the storage
  // upload URL. Chunks arrive in any order; finish_video_upload joins them into one stored file (an `uploads` row) and
  // the chunks are deleted. Unfinished uploads are deleted UPLOAD_TTL_MS (1 hour) after they start.
  videoUploads: defineTable({
    userId: v.id("users"),
    keyId: v.union(v.id("apiKeys"), v.id("mcpGrants")),
    fileName: v.string(),
    mimeType: v.string(),
    totalBytes: v.number(),
    sha256: v.string(), // hex, as the assistant computed it from its file
    chunkSize: v.number(),
    chunkCount: v.number(),
    got: v.array(v.number()), // the chunk indexes received so far (any order; at most 200 for 100 MB)
    status: v.union(v.literal("open"), v.literal("assembling"), v.literal("done")),
    claimedAt: v.optional(v.number()), // when finish_video_upload started joining it
    videoId: v.optional(mediaId),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_user_status", ["userId", "status"])
    .index("by_expires", ["expiresAt"]),

  videoUploadChunks: defineTable({
    uploadId: v.id("videoUploads"),
    index: v.number(),
    size: v.number(),
    data: v.bytes(), // up to CHUNK_BYTES (512 KiB): well under the 1 MiB document limit
  }).index("by_upload_index", ["uploadId", "index"]),

  // One-time OAuth `state` (+ PKCE verifier), deleted on use, valid 15 minutes.
  oauthStates: defineTable({
    userId: v.id("users"),
    platform: connectPlatform,
    state: v.string(),
    verifier: v.optional(v.string()),
    // "analytics" = the separate LinkedIn analytics sign-in; absent = the normal connect.
    purpose: v.optional(v.literal("analytics")),
    createdAt: v.number(),
  })
    .index("by_state", ["state"])
    .index("by_user", ["userId"]),

  // Each "Post now". The Resurrect dialog watches these live.
  publishes: defineTable({
    userId: v.id("users"),
    itemId: v.optional(v.id("items")), // absent for a manual post from the Witching Hour composer
    draftId: v.optional(v.id("drafts")),
    kind: v.optional(v.union(v.literal("article"), v.literal("manual"))),
    imageId: v.optional(mediaId), // manual post media: an image, or a video for YouTube (see uploads.contentType)
    mediaRemovedAt: v.optional(v.number()), // the media was deleted after the post was finished (convex/media.ts)
    youtube: v.optional(youtubeOptions), // YouTube rows: title, privacy, made for kids
    tiktok: v.optional(tiktokVideoOptions), // TikTok video rows: the creator's choices for this post
    platform: socialPlatform,
    // posting/posted/failed: Post now. scheduled -> (auto) posting -> posted/failed, or (reminder) due -> posted.
    status: v.union(
      v.literal("posting"), v.literal("posted"), v.literal("failed"),
      v.literal("scheduled"), v.literal("due"), v.literal("canceled"),
    ),
    url: v.optional(v.string()),
    note: v.optional(v.string()),
    error: v.optional(v.string()),
    attempts: v.optional(v.number()), // automatic retries after a failure that never reached the network
    createdAt: v.number(),
    finishedAt: v.optional(v.number()),
    // Witching Hour (calendar): when it happens, how, and what.
    at: v.optional(v.number()), // the scheduled time, or when Post now was pressed
    mode: v.optional(v.union(v.literal("auto"), v.literal("reminder"))),
    text: v.optional(v.string()), // the post body as written when scheduled (hashtags and link are added at send time)
    jobId: v.optional(v.id("_scheduled_functions")),
    contentKey: v.optional(v.string()), // one post, once: see lib/social/dedupe.ts
    via: v.optional(v.string()), // who created it: absent = the app; "mcp:<key prefix>" = an AI assistant with a write key
    postingSince: v.optional(v.number()), // when sending started, or the last confirmation check (stuck-post sweep)
    // The platform accepted the post but is still processing it (TikTok): it stays "posting", and its media is kept,
    // until socialNode.confirmPublish sees the platform's final answer.
    confirm: v.optional(v.object({ platformId: v.string(), since: v.number(), checks: v.number() })),
    // MCP posting: the rows of one create_post call share groupId (the first row's id) = the "postId" tools use;
    // idemKey is the caller's idempotency key, so a retried call returns the same post instead of a new one.
    groupId: v.optional(v.string()),
    idemKey: v.optional(v.string()),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_user_group", ["userId", "groupId"])
    .index("by_user_idem", ["userId", "idemKey"])
    .index("by_user_key", ["userId", "contentKey"])
    .index("by_status_since", ["status", "postingSince"])
    .index("by_item", ["itemId", "platform"])
    .index("by_user_at", ["userId", "at"])
    .index("by_user_status", ["userId", "status"])
    .index("by_image", ["imageId"]),

  collectionReports: defineTable({ userId: v.id("users"), collectionId: v.id("collections"), reason: v.string() })
    .index("by_user", ["userId"])
    .index("by_collection", ["collectionId"])
    .index("by_user_collection", ["userId", "collectionId"]),

  // One-tap upload for MCP: agent gets a short link; the user opens it in their own browser (sandbox cannot curl Necro).
  uploadLinks: defineTable({
    code: v.string(),
    userId: v.id("users"),
    keyId: v.union(v.id("apiKeys"), v.id("mcpGrants")),
    draftId: v.optional(v.id("postDrafts")),
    status: v.union(v.literal("waiting"), v.literal("uploading"), v.literal("done"), v.literal("expired")),
    mediaId: v.optional(mediaId),
    kind: v.optional(v.union(v.literal("video"), v.literal("image"), v.literal("any"))),
    createdAt: v.number(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_code", ["code"])
    .index("by_user", ["userId", "createdAt"])
    .index("by_expires", ["expiresAt"]),

  // Agent sends only a JSON recipe over MCP; Necro renders the MP4 (mcpVideoRender*).
  videoRenders: defineTable({
    userId: v.id("users"),
    keyId: v.union(v.id("apiKeys"), v.id("mcpGrants")),
    status: v.union(v.literal("queued"), v.literal("rendering"), v.literal("done"), v.literal("failed")),
    recipe: v.string(), // JSON string of the validated recipe
    videoId: v.optional(mediaId),
    error: v.optional(v.string()),
    durationSec: v.optional(v.number()),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(), // unused/failed rows purged
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_status", ["status", "createdAt"])
    .index("by_expires", ["expiresAt"]),
});
