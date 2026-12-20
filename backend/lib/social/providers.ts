// OAuth and posting for LinkedIn, X, Instagram (Instagram Login) and TikTok, plus OAuth for YouTube (Google), from each platform's
// official API docs (checked 2026-11-22; see docs/specs/connectors.md). Plain fetch, no SDKs.
// Every function takes the credentials it needs, so this file holds no secrets and is easy to test.

import { withShortsTag, type ConnectPlatform } from "./post";
import { clip } from "../text";

export type Creds = { clientId: string; clientSecret: string };
export type Tokens = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number; // ms epoch
  refreshExpiresAt?: number;
  scope?: string;
  accountId?: string; // some token endpoints return the account id
};
export type Profile = { accountId: string; username?: string; name?: string; avatarUrl?: string };
/** `pending`: the platform accepted the post but has not confirmed it yet; check later with this id (platformStatus). */
export type Published = { postId: string; url?: string; note?: string; pending?: string };

export class SocialError extends Error {
  constructor(public code: "AUTH_EXPIRED" | "NOT_CONFIGURED" | "PLATFORM" | "INVALID_INPUT", message: string) {
    super(message);
    this.name = "SocialError";
  }
}

export const CRED_VARS: Record<ConnectPlatform, [string, string]> = {
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
  x: ["X_CLIENT_ID", "X_CLIENT_SECRET"],
  instagram: ["INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET"],
  tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
  youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"], // a Google Cloud OAuth client (Web application)
};

export function credsFor(p: ConnectPlatform, env: Record<string, string | undefined> = process.env): Creds | null {
  const [id, secret] = CRED_VARS[p];
  const clientId = env[id]?.trim();
  const clientSecret = env[secret]?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/**
 * LinkedIn analytics-only app (Community Management API must be the only product on its app, so it cannot
 * share the posting app). Optional: when unset, LinkedIn analytics stays off and posting is unaffected.
 */
export const LINKEDIN_ANALYTICS_CRED_VARS = ["LINKEDIN_ANALYTICS_CLIENT_ID", "LINKEDIN_ANALYTICS_CLIENT_SECRET"] as const;
export const LINKEDIN_ANALYTICS_ONLY_SCOPES = "r_member_postAnalytics r_member_profileAnalytics";

export function linkedInAnalyticsCreds(env: Record<string, string | undefined> = process.env): Creds | null {
  const clientId = env[LINKEDIN_ANALYTICS_CRED_VARS[0]]?.trim();
  const clientSecret = env[LINKEDIN_ANALYTICS_CRED_VARS[1]]?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export const USES_PKCE: Record<ConnectPlatform, boolean> = { linkedin: false, x: true, instagram: false, tiktok: false, youtube: false };

/** LinkedIn posting stays on Share + OpenID. Analytics extras need Community Management API on the app. */
const LINKEDIN_POSTING_SCOPES = "openid profile w_member_social";
const LINKEDIN_ANALYTICS_SCOPES = "r_member_postAnalytics r_member_profileAnalytics";

/** TikTok posting (sandbox-safe). Analytics extras need video.list / user.info.stats on the TikTok app. */
const TIKTOK_POSTING_SCOPES = "user.info.basic,video.publish";
const TIKTOK_ANALYTICS_SCOPES = "user.info.stats,video.list";

/** Opt-in extras: unset/0 = posting only (connect never fails on unapproved analytics products). Set =1 after LinkedIn Community Management / TikTok sandbox scopes are ready. */
function analyticsScopesEnabled(flag: string | undefined): boolean {
  return flag === "1" || flag === "true";
}

/**
 * Can Necro read this platform's analytics at all with the keys set on this deployment?
 * LinkedIn needs either a separate, LinkedIn-approved analytics app (Community Management API) or the
 * posting app approved for it (LINKEDIN_ANALYTICS_SCOPES=1). Without either, "Allow analytics" can't work.
 */
export function analyticsAvailable(p: ConnectPlatform, env: Record<string, string | undefined> = process.env): boolean {
  if (p === "linkedin") return linkedInAnalyticsCreds(env) !== null || analyticsScopesEnabled(env.LINKEDIN_ANALYTICS_SCOPES);
  return true;
}

/** Scopes requested on connect/reconnect. Posting/scheduling stay available without analytics products. */
function scopesFor(p: ConnectPlatform): string {
  if (p === "linkedin") {
    if (analyticsScopesEnabled(process.env.LINKEDIN_ANALYTICS_SCOPES)) {
      return `${LINKEDIN_POSTING_SCOPES} ${LINKEDIN_ANALYTICS_SCOPES}`;
    }
    return LINKEDIN_POSTING_SCOPES;
  }
  if (p === "tiktok") {
    if (analyticsScopesEnabled(process.env.TIKTOK_ANALYTICS_SCOPES)) {
      return `${TIKTOK_POSTING_SCOPES},${TIKTOK_ANALYTICS_SCOPES}`;
    }
    return TIKTOK_POSTING_SCOPES;
  }
  return SCOPES[p];
}

const SCOPES: Record<ConnectPlatform, string> = {
  linkedin: LINKEDIN_POSTING_SCOPES,
  x: "tweet.read tweet.write users.read offline.access media.write",
  // manage_insights: organic reach / views / profile visits for Dashboard Analytics (Meta Instagram Login).
  instagram: "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights",
  tiktok: TIKTOK_POSTING_SCOPES,
  // readonly + upload for posting; yt-analytics.readonly for Dashboard organic analytics.
  youtube: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/yt-analytics.readonly",
};

const LINKEDIN_VERSION = () => process.env.LINKEDIN_API_VERSION || "202611";
const IG_GRAPH = () => `https://graph.instagram.com${process.env.INSTAGRAM_GRAPH_VERSION ? `/${process.env.INSTAGRAM_GRAPH_VERSION}` : ""}`;

export function authorizeUrl(
  p: ConnectPlatform,
  o: { clientId: string; redirectUri: string; state: string; codeChallenge?: string; scope?: string },
): string {
  const q = new URLSearchParams();
  if (p === "tiktok") q.set("client_key", o.clientId);
  else q.set("client_id", o.clientId);
  q.set("response_type", "code");
  q.set("redirect_uri", o.redirectUri);
  q.set("scope", o.scope ?? scopesFor(p));
  q.set("state", o.state);
  if (p === "youtube") {
    q.set("access_type", "offline"); // a refresh token, so the connection renews like LinkedIn's
    q.set("prompt", "consent select_account"); // Google only re-sends a refresh token on consent; lets you pick the channel's account
    q.set("include_granted_scopes", "true");
  }
  // Reconnect must re-prompt so newly added analytics scopes are granted. Posting scopes stay unchanged.
  if (p === "instagram") q.set("force_reauth", "true");
  if (p === "linkedin") q.set("prompt", "consent");
  if (p === "tiktok") q.set("disable_auto_auth", "1");
  if (USES_PKCE[p] && o.codeChallenge) {
    q.set("code_challenge", o.codeChallenge);
    q.set("code_challenge_method", "S256");
  }
  const base = {
    linkedin: "https://www.linkedin.com/oauth/v2/authorization",
    x: "https://x.com/i/oauth2/authorize",
    instagram: "https://www.instagram.com/oauth/authorize",
    tiktok: "https://www.tiktok.com/v2/auth/authorize/",
    youtube: "https://accounts.google.com/o/oauth2/v2/auth",
  }[p];
  return `${base}?${q}`;
}

/** Scopes Necro requests for connect/reconnect (posting + optional analytics extras). */
export function requestedScopes(p: ConnectPlatform): string {
  return scopesFor(p);
}

// ---------- HTTP helpers ----------

type Json = Record<string, unknown>;

/** Pulls a human message out of any of the four platforms' error shapes. */
function platformMessage(body: unknown, status: number): string {
  const b = (body ?? {}) as Json;
  const err = b.error as Json | string | undefined;
  const pick = [
    typeof err === "object" ? (err.message as string) : undefined,
    typeof err === "object" && err.code && err.code !== "ok" ? String(err.code) : undefined,
    b.error_description as string,
    b.message as string,
    b.detail as string,
    (b.errors as Json[] | undefined)?.[0]?.message as string,
    b.error_message as string,
    typeof err === "string" ? err : undefined,
  ].find((s) => typeof s === "string" && s.length > 0);
  return (pick ?? `HTTP ${status}`).slice(0, 300);
}

async function call(url: string, init: RequestInit & { expect?: number[] } = {}): Promise<{ body: Json; res: Response }> {
  const res = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(20_000) });
  const text = await res.text();
  let body: Json = {};
  try {
    body = text ? (JSON.parse(text) as Json) : {};
  } catch {
    body = { message: text.slice(0, 200) };
  }
  const ok = init.expect ? init.expect.includes(res.status) : res.ok;
  // TikTok answers 200 with error.code != "ok" on failure.
  const tiktokErr = (body.error as Json | undefined)?.code;
  if (!ok || (typeof tiktokErr === "string" && tiktokErr !== "ok")) {
    const msg = platformMessage(body, res.status);
    if (res.status === 401 || /invalid[_ ]token|expired|access_token_invalid|revoked/i.test(msg)) throw new SocialError("AUTH_EXPIRED", msg);
    throw new SocialError("PLATFORM", msg);
  }
  return { body, res };
}

const form = (o: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(o).toString(),
});

const basic = (c: Creds) => `Basic ${Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString("base64")}`;
const inMs = (seconds: unknown, now: number) => (typeof seconds === "number" && seconds > 0 ? now + seconds * 1000 : undefined);

/** Normalize OAuth scope / Instagram `permissions` into a comma-separated string. */
function scopeFromTokenBody(b: Json): string | undefined {
  if (typeof b.scope === "string" && b.scope.trim()) return b.scope.trim();
  const perms = b.permissions;
  if (typeof perms === "string" && perms.trim()) return perms.trim();
  if (Array.isArray(perms) && perms.length) {
    return perms.map(String).map((s) => s.trim()).filter(Boolean).join(",");
  }
  return undefined;
}

function toTokens(b: Json, now: number): Tokens {
  const accessToken = b.access_token;
  if (typeof accessToken !== "string" || !accessToken) throw new SocialError("PLATFORM", "The platform did not return an access token.");
  return {
    accessToken,
    refreshToken: typeof b.refresh_token === "string" ? b.refresh_token : undefined,
    expiresAt: inMs(b.expires_in, now),
    refreshExpiresAt: inMs(b.refresh_expires_in ?? b.refresh_token_expires_in, now),
    scope: scopeFromTokenBody(b),
    accountId: b.open_id ? String(b.open_id) : b.user_id ? String(b.user_id) : undefined,
  };
}

// ---------- token exchange and refresh ----------

const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
export const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
/** A YouTube connection made before posting existed has read-only access: it must be reconnected to post. */
export const youtubeCanUpload = (scope?: string) => !scope || scope.split(/[\s,]+/).includes(YOUTUBE_UPLOAD_SCOPE);

function withRequestedScopeFallback(p: ConnectPlatform, tokens: Tokens): Tokens {
  // Never invent scopes that weren't granted when the platform returns a scope string.
  // Only fill when the token body omitted scope entirely (common for Instagram long-lived exchange).
  if (tokens.scope?.trim()) return tokens;
  return { ...tokens, scope: scopesFor(p) };
}

/** Union prior + new OAuth scopes so a refresh never shrinks analytics access. */
export function mergeScopes(prev: string | undefined, next: string | undefined): string | undefined {
  const parts = new Set<string>();
  for (const raw of [prev, next]) {
    if (!raw?.trim()) continue;
    for (const s of raw.split(/[\s,]+/).filter(Boolean)) parts.add(s);
  }
  if (!parts.size) return undefined;
  return [...parts].join(next?.includes(",") || prev?.includes(",") ? "," : " ");
}

export async function exchangeCode(p: ConnectPlatform, c: Creds, o: { code: string; redirectUri: string; codeVerifier?: string }, now = Date.now()): Promise<Tokens> {
  if (p === "youtube") {
    const { body } = await call(GOOGLE_TOKEN, form({ grant_type: "authorization_code", code: o.code, redirect_uri: o.redirectUri, client_id: c.clientId, client_secret: c.clientSecret }));
    return withRequestedScopeFallback(p, toTokens(body, now));
  }
  if (p === "linkedin") {
    const { body } = await call("https://www.linkedin.com/oauth/v2/accessToken", form({ grant_type: "authorization_code", code: o.code, redirect_uri: o.redirectUri, client_id: c.clientId, client_secret: c.clientSecret }));
    return withRequestedScopeFallback(p, toTokens(body, now));
  }
  if (p === "x") {
    const { body } = await call("https://api.x.com/2/oauth2/token", {
      ...form({ grant_type: "authorization_code", code: o.code, redirect_uri: o.redirectUri, code_verifier: o.codeVerifier ?? "" }),
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(c) },
    });
    return withRequestedScopeFallback(p, toTokens(body, now));
  }
  if (p === "instagram") {
    const { body } = await call("https://api.instagram.com/oauth/access_token", form({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: "authorization_code", redirect_uri: o.redirectUri, code: o.code }));
    const short = ((body.data as Json[] | undefined)?.[0] ?? body) as Json; // older responses wrap it in data[]
    const shortTok = toTokens(short, now);
    // Swap the 1-hour token for a 60-day one (server side only).
    const q = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: c.clientSecret, access_token: shortTok.accessToken });
    const long = await call(`https://graph.instagram.com/access_token?${q}`);
    const longTok = toTokens(long.body, now);
    // Instagram often omits scope on the long-lived exchange; keep short-token permissions, else the scopes we requested.
    return withRequestedScopeFallback(p, {
      ...longTok,
      accountId: shortTok.accountId ?? longTok.accountId,
      scope: longTok.scope || shortTok.scope,
    });
  }
  const { body } = await call("https://open.tiktokapis.com/v2/oauth/token/", form({ client_key: c.clientId, client_secret: c.clientSecret, code: o.code, grant_type: "authorization_code", redirect_uri: o.redirectUri }));
  return withRequestedScopeFallback(p, toTokens(body, now));
}

/** New tokens, or null when the platform gives this app no way to refresh (LinkedIn: reconnect). */
export async function refreshTokens(p: ConnectPlatform, c: Creds, t: Tokens, now = Date.now()): Promise<Tokens | null> {
  if (p === "youtube") {
    if (!t.refreshToken) return null;
    const { body } = await call(GOOGLE_TOKEN, form({ grant_type: "refresh_token", refresh_token: t.refreshToken, client_id: c.clientId, client_secret: c.clientSecret }));
    const n = toTokens(body, now);
    return { ...n, refreshToken: n.refreshToken ?? t.refreshToken, scope: mergeScopes(t.scope, n.scope) };
  }
  if (p === "linkedin") {
    if (!t.refreshToken) return null;
    const { body } = await call("https://www.linkedin.com/oauth/v2/accessToken", form({ grant_type: "refresh_token", refresh_token: t.refreshToken, client_id: c.clientId, client_secret: c.clientSecret }));
    const n = toTokens(body, now);
    return { ...n, scope: mergeScopes(t.scope, n.scope) };
  }
  if (p === "x") {
    if (!t.refreshToken) return null;
    const { body } = await call("https://api.x.com/2/oauth2/token", {
      ...form({ grant_type: "refresh_token", refresh_token: t.refreshToken }),
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(c) },
    });
    const n = toTokens(body, now);
    return { ...n, refreshToken: n.refreshToken ?? t.refreshToken, scope: mergeScopes(t.scope, n.scope) };
  }
  if (p === "instagram") {
    const q = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: t.accessToken });
    const { body } = await call(`https://graph.instagram.com/refresh_access_token?${q}`);
    const n = toTokens(body, now);
    return withRequestedScopeFallback(p, { ...n, scope: mergeScopes(t.scope, n.scope) });
  }
  if (!t.refreshToken) return null;
  // TikTok rotates refresh tokens: the old one stops working, so the new one must be stored.
  const { body } = await call("https://open.tiktokapis.com/v2/oauth/token/", form({ client_key: c.clientId, client_secret: c.clientSecret, grant_type: "refresh_token", refresh_token: t.refreshToken }));
  const n = toTokens(body, now);
  return { ...n, scope: mergeScopes(t.scope, n.scope) };
}

// ---------- profile ----------

export async function fetchProfile(p: ConnectPlatform, accessToken: string, hintId?: string): Promise<Profile> {
  const bearer = { authorization: `Bearer ${accessToken}` };
  if (p === "youtube") {
    const { body } = await call("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: bearer });
    const ch = (body.items as Json[] | undefined)?.[0];
    if (!ch) throw new SocialError("INVALID_INPUT", "This Google account has no YouTube channel. Create one on YouTube, or pick the account that has it.");
    const sn = (ch.snippet ?? {}) as Json;
    const thumbs = (sn.thumbnails ?? {}) as Record<string, Json | undefined>;
    const handle = typeof sn.customUrl === "string" ? sn.customUrl.replace(/^@/, "") : undefined;
    return {
      accountId: String(ch.id),
      username: handle,
      name: sn.title as string | undefined,
      avatarUrl: (thumbs.medium?.url ?? thumbs.default?.url) as string | undefined,
    };
  }
  if (p === "linkedin") {
    const { body } = await call("https://api.linkedin.com/v2/userinfo", { headers: bearer });
    return { accountId: String(body.sub), name: body.name as string | undefined, avatarUrl: body.picture as string | undefined };
  }
  if (p === "x") {
    const { body } = await call("https://api.x.com/2/users/me?user.fields=profile_image_url", { headers: bearer });
    const d = body.data as Json;
    return { accountId: String(d.id), username: d.username as string, name: d.name as string, avatarUrl: d.profile_image_url as string | undefined };
  }
  if (p === "instagram") {
    const q = new URLSearchParams({ fields: "user_id,username,name,profile_picture_url", access_token: accessToken });
    const { body } = await call(`${IG_GRAPH()}/me?${q}`);
    return {
      accountId: String(body.user_id ?? body.id ?? hintId),
      username: body.username as string | undefined,
      name: (body.name as string | undefined) || (body.username as string | undefined),
      avatarUrl: body.profile_picture_url as string | undefined,
    };
  }
  const { body } = await call("https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name", { headers: bearer });
  const u = ((body.data as Json)?.user ?? {}) as Json;
  return { accountId: String(u.open_id ?? hintId), name: u.display_name as string | undefined, avatarUrl: u.avatar_url as string | undefined };
}

// ---------- publishing ----------

/** LinkedIn "little text" format: reserved characters must be escaped, hashtags stay hashtags. */
export function escapeLinkedIn(text: string): string {
  return text.replace(/[\\|{}@[\]()<>*_~#]/g, (ch, i: number, s: string) => {
    if (ch === "#" && /[\p{L}\p{N}]/u.test(s[i + 1] ?? "") && (i === 0 || /\s/.test(s[i - 1]))) return ch;
    return `\\${ch}`;
  });
}

export type LinkedInArticle = { url: string; title: string; description?: string; image?: { bytes: Uint8Array; type: string } };
export type ImageBytes = { bytes: Uint8Array; type: string };

const linkedInHeaders = (accessToken: string) => ({
  authorization: `Bearer ${accessToken}`,
  "linkedin-version": LINKEDIN_VERSION(),
  "x-restli-protocol-version": "2.0.0",
  "content-type": "application/json",
});

/** Uploads an image to LinkedIn and returns its urn:li:image. */
async function uploadLinkedInImage(accessToken: string, author: string, image: ImageBytes): Promise<string> {
  const { body } = await call("https://api.linkedin.com/rest/images?action=initializeUpload", {
    method: "POST",
    headers: linkedInHeaders(accessToken),
    body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
  });
  const v = body.value as Json;
  const up = await fetch(String(v.uploadUrl), {
    method: "PUT",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": image.type },
    body: Buffer.from(image.bytes),
    signal: AbortSignal.timeout(30_000),
  });
  if (!up.ok) throw new SocialError("PLATFORM", `LinkedIn did not accept the image (HTTP ${up.status}).`);
  return String(v.image);
}

/** A LinkedIn post with your own photo (Witching Hour composer). */
export async function publishLinkedInImagePost(accessToken: string, personId: string, text: string, image: ImageBytes, altText: string): Promise<Published> {
  const author = `urn:li:person:${personId}`;
  const imageUrn = await uploadLinkedInImage(accessToken, author, image);
  const { res } = await call("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers: linkedInHeaders(accessToken),
    body: JSON.stringify({
      author,
      commentary: escapeLinkedIn(text),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: imageUrn, altText: clip(altText, 300) } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
    expect: [201],
  });
  const urn = res.headers.get("x-restli-id") ?? "";
  return { postId: urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : undefined };
}

/**
 * A video post on LinkedIn (Videos API): initializeUpload gives one upload URL per part, each PUT answers an ETag,
 * finalizeUpload joins them, then the post points at the video URN. LinkedIn takes MP4 only (75 KB to 500 MB, 3 s to 30 min).
 */
export async function publishLinkedInVideoPost(accessToken: string, personId: string, text: string, video: VideoFile, title: string): Promise<Published> {
  if (video.type !== "video/mp4") throw new SocialError("INVALID_INPUT", "LinkedIn takes MP4 videos only.");
  const author = `urn:li:person:${personId}`;
  const headers = linkedInHeaders(accessToken);
  const size = video.blob.size;
  const { body } = await call("https://api.linkedin.com/rest/videos?action=initializeUpload", {
    method: "POST",
    headers,
    body: JSON.stringify({ initializeUploadRequest: { owner: author, fileSizeBytes: size, uploadCaptions: false, uploadThumbnail: false } }),
  });
  const v = (body.value ?? {}) as Json;
  const videoUrn = String(v.video ?? "");
  const parts = (v.uploadInstructions as { uploadUrl: string; firstByte: number; lastByte: number }[] | undefined) ?? [];
  if (!videoUrn || !parts.length) throw new SocialError("PLATFORM", "LinkedIn did not open a video upload.");
  const etags: string[] = [];
  for (const part of parts) {
    const res = await fetch(part.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: video.blob.slice(part.firstByte, part.lastByte + 1),
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!res.ok) throw new SocialError("PLATFORM", `LinkedIn refused the video upload (${res.status}).`);
    etags.push(res.headers.get("etag") ?? "");
  }
  await call("https://api.linkedin.com/rest/videos?action=finalizeUpload", {
    method: "POST",
    headers,
    body: JSON.stringify({ finalizeUploadRequest: { video: videoUrn, uploadToken: String(v.uploadToken ?? ""), uploadedPartIds: etags } }),
    expect: [200, 201],
  });
  const { res } = await call("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers,
    body: JSON.stringify({
      author,
      commentary: escapeLinkedIn(text),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: videoUrn, title: clip(title, 200) } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
    expect: [201],
  });
  const urn = res.headers.get("x-restli-id") ?? "";
  return { postId: urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : undefined };
}

export async function publishLinkedIn(accessToken: string, personId: string, text: string, article?: LinkedInArticle): Promise<Published> {
  const author = `urn:li:person:${personId}`;
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "linkedin-version": LINKEDIN_VERSION(),
    "x-restli-protocol-version": "2.0.0",
    "content-type": "application/json",
  };
  let thumbnail: string | undefined;
  if (article?.image) {
    try {
      const { body } = await call("https://api.linkedin.com/rest/images?action=initializeUpload", {
        method: "POST",
        headers,
        body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
      });
      const v = body.value as Json;
      const up = await fetch(String(v.uploadUrl), {
        method: "PUT",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": article.image.type },
        body: Buffer.from(article.image.bytes),
        signal: AbortSignal.timeout(30_000),
      });
      if (up.ok) thumbnail = String(v.image);
    } catch {
      thumbnail = undefined; // the post still goes out, with a card without a picture
    }
  }
  const payload: Json = {
    author,
    commentary: escapeLinkedIn(text),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  if (article) {
    payload.content = {
      article: {
        source: article.url,
        title: clip(article.title, 400),
        ...(article.description ? { description: clip(article.description, 4000) } : {}),
        ...(thumbnail ? { thumbnail } : {}),
      },
    };
  }
  const { res } = await call("https://api.linkedin.com/rest/posts", { method: "POST", headers, body: JSON.stringify(payload), expect: [201] });
  const urn = res.headers.get("x-restli-id") ?? "";
  return { postId: urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : undefined };
}

export async function publishX(accessToken: string, username: string | undefined, text: string, image?: ImageBytes): Promise<Published> {
  let mediaIds: string[] | undefined;
  if (image) {
    const form = new FormData();
    form.append("media", new Blob([Buffer.from(image.bytes)], { type: image.type }), image.type === "image/png" ? "image.png" : "image.jpg");
    form.append("media_category", "tweet_image");
    const up = await call("https://api.x.com/2/media/upload", { method: "POST", headers: { authorization: `Bearer ${accessToken}` }, body: form, expect: [200, 201] });
    mediaIds = [String(((up.body.data ?? {}) as Json).id ?? up.body.media_id_string)];
  }
  const { body } = await call("https://api.x.com/2/tweets", {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify(mediaIds ? { text, media: { media_ids: mediaIds } } : { text }),
    expect: [200, 201],
  });
  const id = String((body.data as Json).id);
  return { postId: id, url: `https://x.com/${username || "i/web"}/status/${id}` };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function publishInstagram(accessToken: string, igUserId: string, caption: string, imageUrl: string): Promise<Published> {
  const g = IG_GRAPH();
  const container = await call(`${g}/${igUserId}/media`, form({ image_url: imageUrl, caption, access_token: accessToken }));
  const creationId = String(container.body.id);
  // Wait until Instagram has fetched and processed the image.
  for (let i = 0; i < 20; i++) {
    const status = await instagramContainerStatus(accessToken, creationId);
    if (status.state === "ready" || status.state === "published") break;
    if (status.state === "failed") throw new SocialError("PLATFORM", `Instagram could not process the image (${status.reason}).`);
    await sleep(1500);
  }
  return await publishInstagramContainer(accessToken, igUserId, creationId);
}

export type IgContainerStatus = { state: "ready" } | { state: "published" } | { state: "failed"; reason: string } | { state: "processing" };

/** Where an Instagram media container is: ready to publish, already published, failed, or still processing. */
export async function instagramContainerStatus(accessToken: string, creationId: string): Promise<IgContainerStatus> {
  const g = IG_GRAPH();
  const { body } = await call(`${g}/${creationId}?${new URLSearchParams({ fields: "status_code,status", access_token: accessToken })}`);
  if (body.status_code === "FINISHED") return { state: "ready" };
  if (body.status_code === "PUBLISHED") return { state: "published" };
  if (body.status_code === "ERROR" || body.status_code === "EXPIRED") return { state: "failed", reason: String(body.status ?? body.status_code) };
  return { state: "processing" };
}

async function igPermalink(accessToken: string, mediaId: string): Promise<string | undefined> {
  try {
    const g = IG_GRAPH();
    const { body } = await call(`${g}/${mediaId}?${new URLSearchParams({ fields: "permalink", access_token: accessToken })}`);
    return typeof body.permalink === "string" ? body.permalink : undefined;
  } catch {
    return undefined;
  }
}

/** Publishes a container Instagram has finished processing, and returns the live permalink when Instagram gives one. */
export async function publishInstagramContainer(accessToken: string, igUserId: string, creationId: string): Promise<Published> {
  const g = IG_GRAPH();
  const pub = await call(`${g}/${igUserId}/media_publish`, form({ creation_id: creationId, access_token: accessToken }));
  const mediaId = String(pub.body.id);
  return { postId: mediaId, url: await igPermalink(accessToken, mediaId) };
}

/**
 * Publishes a video as an Instagram Reel that also appears on the feed (`share_to_feed`).
 * The bytes are uploaded with Instagram's resumable upload (the same idea as YouTube and LinkedIn): Instagram's
 * servers often cannot fetch a private or short-lived media URL. Processing can take minutes, so a container that
 * is not finished yet is returned as `pending` and published later by confirmPublish.
 */
export async function publishInstagramVideo(accessToken: string, igUserId: string, caption: string, video: VideoFile): Promise<Published> {
  if (video.type !== "video/mp4" && video.type !== "video/quicktime") throw new SocialError("INVALID_INPUT", "Instagram takes MP4 or MOV videos only.");
  const size = video.blob.size;
  if (size < 1024) throw new SocialError("INVALID_INPUT", "That video is too small for Instagram. Export an MP4 or MOV of at least a few seconds.");
  const g = IG_GRAPH();
  // Instagram API with Instagram Login (graph.instagram.com) creates Reels from a public video_url; it answers
  // "The parameter video_url is required" to a resumable upload. Necro's stored file has such a link.
  if (video.url?.startsWith("https://")) {
    const made = await call(`${g}/${igUserId}/media`, form({ media_type: "REELS", video_url: video.url, caption, share_to_feed: "true", access_token: accessToken }));
    const id = String(made.body.id ?? "");
    if (!id) throw new SocialError("PLATFORM", "Instagram did not accept the video.");
    return await finishReel(accessToken, igUserId, id);
  }
  const container = await call(
    `${g}/${igUserId}/media`,
    form({ media_type: "REELS", upload_type: "resumable", caption, share_to_feed: "true", access_token: accessToken }),
  );
  const creationId = String(container.body.id ?? "");
  if (!creationId) throw new SocialError("PLATFORM", "Instagram did not open a video upload.");
  const version = (process.env.INSTAGRAM_GRAPH_VERSION || "v21.0").replace(/^\/+|\/+$/g, "");
  const uri = typeof container.body.uri === "string" && container.body.uri.startsWith("https://")
    ? container.body.uri
    : `https://rupload.facebook.com/ig-api-upload/${version}/${creationId}`;
  const up = await fetch(uri, {
    method: "POST",
    headers: { Authorization: `OAuth ${accessToken}`, offset: "0", file_size: String(size), "Content-Type": "application/octet-stream" },
    body: video.blob,
    signal: AbortSignal.timeout(9 * 60_000),
  });
  const upText = await up.text();
  let upBody: Json = {};
  try {
    upBody = upText ? (JSON.parse(upText) as Json) : {};
  } catch {
    upBody = { message: upText.slice(0, 200) };
  }
  if (!up.ok || upBody.success === false) {
    const err = upBody.error as Json | undefined;
    const msg = (typeof err?.message === "string" && err.message) || (typeof upBody.message === "string" && upBody.message) || `Instagram refused the video upload (HTTP ${up.status}).`;
    throw new SocialError(up.status === 401 ? "AUTH_EXPIRED" : "PLATFORM", msg.slice(0, 300));
  }
  return await finishReel(accessToken, igUserId, creationId);
}

/** Publishes the Reel container if Instagram is done with it; otherwise hands it to confirmPublish as `pending`. */
async function finishReel(accessToken: string, igUserId: string, creationId: string): Promise<Published> {
  const done = await completeInstagramContainer(accessToken, igUserId, creationId);
  if (done.state === "done") return done.published;
  if (done.state === "failed") {
    throw new SocialError("PLATFORM", `Instagram could not process the video (${done.reason}). Export an H.264 or HEVC MP4 or MOV, with AAC audio, 23–60 fps, 3 seconds to 15 minutes, and at most 1920 px wide.`);
  }
  return { postId: creationId, pending: creationId, note: "Instagram is still processing the video. It will be published when Instagram finishes." };
}

/** Publishes an Instagram container once it is FINISHED. `pending` means Instagram is still processing it. */
export async function completeInstagramContainer(
  accessToken: string,
  igUserId: string,
  creationId: string,
): Promise<{ state: "pending" } | { state: "failed"; reason: string } | { state: "done"; published: Published }> {
  const status = await instagramContainerStatus(accessToken, creationId);
  if (status.state === "processing") return { state: "pending" };
  if (status.state === "failed") return { state: "failed", reason: status.reason };
  if (status.state === "published") return { state: "done", published: { postId: creationId, url: await igPermalink(accessToken, creationId) } };
  try {
    return { state: "done", published: await publishInstagramContainer(accessToken, igUserId, creationId) };
  } catch (e) {
    if (e instanceof SocialError && /already published/i.test(e.message)) {
      return { state: "done", published: { postId: creationId, url: await igPermalink(accessToken, creationId) } };
    }
    throw e;
  }
}

export type TikTokCreator = {
  nickname?: string;
  username?: string;
  avatarUrl?: string;
  privacyOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoDuration?: number;
};

export async function tiktokCreatorInfo(accessToken: string): Promise<TikTokCreator> {
  const { body } = await call("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" },
  });
  const d = (body.data ?? {}) as Json;
  return {
    nickname: d.creator_nickname as string | undefined,
    username: d.creator_username as string | undefined,
    avatarUrl: d.creator_avatar_url as string | undefined,
    privacyOptions: (d.privacy_level_options as string[] | undefined) ?? [],
    commentDisabled: Boolean(d.comment_disabled),
    duetDisabled: Boolean(d.duet_disabled),
    stitchDisabled: Boolean(d.stitch_disabled),
    maxVideoDuration: typeof d.max_video_post_duration_sec === "number" ? d.max_video_post_duration_sec : undefined,
  };
}

export type TikTokOptions = { privacyLevel: string; allowComments: boolean; yourBrand: boolean; brandedContent: boolean };

export async function publishTikTok(accessToken: string, title: string, description: string, imageUrl: string, o: TikTokOptions): Promise<Published> {
  const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" };
  const { body } = await call("https://open.tiktokapis.com/v2/post/publish/content/init/", {
    method: "POST",
    headers,
    body: JSON.stringify({
      media_type: "PHOTO",
      post_mode: "DIRECT_POST",
      post_info: {
        title: [...title].slice(0, 90).join(""),
        description: clip(description, 4000),
        privacy_level: o.privacyLevel,
        disable_comment: !o.allowComments,
        auto_add_music: true,
        brand_content_toggle: o.brandedContent,
        brand_organic_toggle: o.yourBrand,
      },
      source_info: { source: "PULL_FROM_URL", photo_cover_index: 0, photo_images: [imageUrl] },
    }),
  });
  const publishId = String((body.data as Json).publish_id);
  for (let i = 0; i < 12; i++) {
    await sleep(2500);
    const s = await tiktokPublishStatus(accessToken, publishId);
    if (s.state === "done") return { postId: s.postId };
    if (s.state === "failed") throw new SocialError("PLATFORM", `TikTok could not post it (${s.reason}).`);
  }
  // Still processing: TikTok finishes on its side (it can take a few minutes); checked again later.
  return { postId: publishId, pending: publishId, note: "TikTok is still processing the post." };
}

export type PlatformStatus = { state: "done"; postId: string } | { state: "failed"; reason: string } | { state: "processing" };

/** Where a TikTok Direct Post is (publish/status/fetch): published, failed, or still processing. */
export async function tiktokPublishStatus(accessToken: string, publishId: string): Promise<PlatformStatus> {
  const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" };
  const s = await call("https://open.tiktokapis.com/v2/post/publish/status/fetch/", { method: "POST", headers, body: JSON.stringify({ publish_id: publishId }) });
  const d = (s.body.data ?? {}) as Json;
  if (d.status === "PUBLISH_COMPLETE") {
    const ids = d.publicaly_available_post_id as unknown[] | undefined;
    return { state: "done", postId: ids?.length ? String(ids[0]) : publishId };
  }
  if (d.status === "FAILED") return { state: "failed", reason: String(d.fail_reason ?? "failed") };
  return { state: "processing" };
}

/**
 * TikTok FILE_UPLOAD chunks (Media Transfer Guide): a file up to 64 MB goes in one piece; bigger files go in 64 MB
 * chunks, the last one taking the remainder (it may be up to 128 MB). total_chunk_count = floor(size / chunk_size).
 */
export function tiktokChunks(size: number): { chunkSize: number; count: number; ranges: [number, number][] } {
  const MB = 1024 * 1024;
  const chunkSize = size <= 64 * MB ? size : 64 * MB;
  const count = Math.max(1, Math.floor(size / chunkSize));
  const ranges: [number, number][] = [];
  for (let i = 0; i < count; i++) ranges.push([i * chunkSize, i === count - 1 ? size - 1 : (i + 1) * chunkSize - 1]);
  return { chunkSize, count, ranges };
}

export type TikTokVideoPost = {
  caption: string;
  privacyLevel: string;
  allowComments: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  yourBrand: boolean;
  brandedContent: boolean;
  aiGenerated: boolean;
};

/**
 * Direct Post of a video (video.publish): init with the creator's choices, PUT the bytes in chunks, then poll the status.
 * Until the app passes TikTok's audit, TikTok only allows SELF_ONLY posts from private accounts.
 */
/** TikTok's refusal for an app that hasn't passed its audit (code unaudited_client_can_only_post_to_private_accounts). */
export const TIKTOK_UNAUDITED =
  "TikTok hasn't approved Necro's app yet, so it only accepts posts set to \"Only me\" from a private TikTok account. " +
  "Make your TikTok account private and choose \"Only me\" for this post, then retry, or wait until TikTok approves the app.";
/** TikTok approved Necro's app (set TIKTOK_APP_AUDITED=1 then). Before that, only "Only me" posts can go out. */
export const tiktokAudited = (env: Record<string, string | undefined> = process.env) => /^(1|true|yes)$/i.test(env.TIKTOK_APP_AUDITED ?? "");
/** Refuses, before scheduling, an audience TikTok will reject while the app is unaudited. */
export function tiktokAudienceError(privacyLevel: string, env: Record<string, string | undefined> = process.env): string | null {
  if (tiktokAudited(env)) return null;
  return privacyLevel !== "SELF_ONLY" ? TIKTOK_UNAUDITED : TIKTOK_PRIVATE_ACCOUNT;
}
/** "Only me" still fails from a public account until TikTok approves the app. */
export const TIKTOK_PRIVATE_ACCOUNT =
  "TikTok hasn't approved Necro's app yet, so this \"Only me\" post only goes through if your TikTok account is private. " +
  "Set your account to private in TikTok before it posts, or post it from the TikTok app yourself.";
/** Google approved Necro's YouTube uploads (set YOUTUBE_APP_AUDITED=1 then). Before that YouTube keeps API uploads private. */
export const youtubeAudited = (env: Record<string, string | undefined> = process.env) => /^(1|true|yes)$/i.test(env.YOUTUBE_APP_AUDITED ?? "");
export const YOUTUBE_PRIVATE_UNTIL_AUDIT =
  "YouTube hasn't approved Necro's uploads yet, so this video will upload as private, whatever you chose. Make it public in YouTube Studio after it posts.";
/** Each platform's app approval, for assistants and the app: flip the env flags when the audits pass. */
export const platformApproval = (env: Record<string, string | undefined> = process.env) => ({
  tiktok: tiktokAudited(env)
    ? "approved: posts go out with the audience the user picks"
    : "not approved yet: only 'Only me' posts from a PRIVATE TikTok account go through. Otherwise post from the TikTok app.",
  youtube: youtubeAudited(env) ? "approved: videos go out with the privacy the user picks" : "not approved yet: videos upload as private; the user makes them public in YouTube Studio",
});

export const TIKTOK_NOT_APPROVED =
  "TikTok hasn't approved Necro yet, so this TikTok post would fail. Post it from the TikTok app, or make the TikTok account private and choose \"Only me\".";

/**
 * MCP posts are refused up front (no failed post left behind) while TikTok hasn't approved Necro, unless they can
 * really go out: "Only me" from an account TikTok reported as private. accountPublic undefined = not checked yet.
 */
export function tiktokPostBlock(o: { audited: boolean; privacyLevel?: string; accountPublic?: boolean; failedForAuditBefore?: boolean }): string | null {
  if (o.audited) return null;
  if (o.failedForAuditBefore) return `This video already failed on TikTok because TikTok hasn't approved Necro, and sending it again would fail the same way. ${TIKTOK_NOT_APPROVED}`;
  if (o.privacyLevel && o.privacyLevel !== "SELF_ONLY") return `${TIKTOK_NOT_APPROVED} (Until then TikTok only accepts "Only me".)`;
  if (o.accountPublic === undefined) return `${TIKTOK_NOT_APPROVED} Call get_tiktok_creator_info first so Necro can see whether the account is private.`;
  if (o.accountPublic) return `${TIKTOK_NOT_APPROVED} (The TikTok account is public right now.)`;
  return null;
}

export const isTikTokUnaudited = (message: string) => /unaudited_client|integration guidelines|content-sharing-guidelines/i.test(message);

export async function publishTikTokVideo(accessToken: string, video: VideoFile, p: TikTokVideoPost): Promise<Published> {
  try {
    return await publishTikTokVideoOnce(accessToken, video, p);
  } catch (e) {
    if (e instanceof SocialError && isTikTokUnaudited(e.message)) throw new SocialError("INVALID_INPUT", TIKTOK_UNAUDITED);
    throw e;
  }
}

async function publishTikTokVideoOnce(accessToken: string, video: VideoFile, p: TikTokVideoPost): Promise<Published> {
  const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" };
  const size = video.blob.size;
  const { chunkSize, count, ranges } = tiktokChunks(size);
  const { body } = await call("https://open.tiktokapis.com/v2/post/publish/video/init/", {
    method: "POST",
    headers,
    body: JSON.stringify({
      post_info: {
        title: clip(p.caption, 2200),
        privacy_level: p.privacyLevel,
        disable_comment: !p.allowComments,
        disable_duet: !p.allowDuet,
        disable_stitch: !p.allowStitch,
        brand_content_toggle: p.brandedContent,
        brand_organic_toggle: p.yourBrand,
        is_aigc: p.aiGenerated,
      },
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: count },
    }),
  });
  const data = (body.data ?? {}) as Json;
  const publishId = String(data.publish_id ?? "");
  const uploadUrl = String(data.upload_url ?? "");
  if (!publishId || !uploadUrl) throw new SocialError("PLATFORM", "TikTok did not open an upload.");
  for (const [first, last] of ranges) {
    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "content-type": video.type, "content-length": String(last - first + 1), "content-range": `bytes ${first}-${last}/${size}` },
      body: video.blob.slice(first, last + 1),
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (res.status !== 201 && res.status !== 206 && !res.ok) throw new SocialError("PLATFORM", `TikTok refused the video upload (${res.status}).`);
  }
  for (let i = 0; i < 24; i++) {
    await sleep(5000);
    const s = await tiktokPublishStatus(accessToken, publishId);
    if (s.state === "done") {
      const lockedPrivate = p.privacyLevel === "SELF_ONLY" ? undefined : "TikTok posted it. If the app is not audited yet, TikTok keeps it visible to you only.";
      return { postId: s.postId, note: s.postId !== publishId ? undefined : lockedPrivate };
    }
    if (s.state === "failed") throw new SocialError("PLATFORM", `TikTok could not post it (${s.reason}).`);
  }
  return { postId: publishId, pending: publishId, note: "TikTok is still processing the video. It appears on your profile when TikTok finishes." };
}

// ---------- YouTube ----------

/** A video to post. `url`: a public https link to the same bytes (Instagram Login fetches Reels from it). */
export type VideoFile = { blob: Blob; type: string; url?: string };
export type YouTubeVideo = { title: string; description: string; privacy: "public" | "unlisted" | "private"; madeForKids: boolean; short?: boolean; tags?: string[] };

/**
 * Uploads a video with YouTube's resumable protocol (videos.insert): 1) start a session with the metadata,
 * 2) PUT the bytes to the session URL. Costs 1,600 of the project's 10,000 daily quota units.
 * Note: until the Google Cloud project passes YouTube's API audit, YouTube keeps API uploads private.
 */
export async function publishYouTube(accessToken: string, video: VideoFile, meta: YouTubeVideo): Promise<Published> {
  const size = video.blob.size;
  const start = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-type": video.type,
      "x-upload-content-length": String(size),
    },
    body: JSON.stringify({
      snippet: {
        title: clip(meta.title.trim(), 100),
        description: clip(withShortsTag(meta.description, meta.short), 5000),
        categoryId: "22",
        ...(meta.tags?.length ? { tags: meta.tags } : {}),
      },
      status: { privacyStatus: meta.privacy, selfDeclaredMadeForKids: meta.madeForKids, embeddable: true },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!start.ok) {
    let body: unknown = {};
    try {
      body = await start.json();
    } catch {
      body = {};
    }
    const msg = platformMessage(body, start.status);
    if (start.status === 401) throw new SocialError("AUTH_EXPIRED", msg);
    if (/quota/i.test(msg)) throw new SocialError("PLATFORM", "YouTube's daily upload quota for this app is used up. Try again tomorrow.");
    throw new SocialError("PLATFORM", msg);
  }
  const session = start.headers.get("location");
  if (!session) throw new SocialError("PLATFORM", "YouTube did not open an upload session.");
  const { body } = await call(session, {
    method: "PUT",
    headers: { "content-type": video.type, "content-length": String(size) },
    body: video.blob,
    signal: AbortSignal.timeout(9 * 60_000),
    expect: [200, 201],
  });
  const id = String(body.id ?? "");
  if (!id) throw new SocialError("PLATFORM", "YouTube did not return the new video's id.");
  const status = (body.status ?? {}) as Json;
  if (status.uploadStatus === "rejected" || status.uploadStatus === "failed") {
    const why = String(status.rejectionReason ?? status.failureReason ?? status.uploadStatus);
    throw new SocialError("PLATFORM", `YouTube did not accept the video (${why}).`);
  }
  const lockedPrivate = meta.privacy !== "private" && status.privacyStatus === "private";
  return {
    postId: id,
    url: meta.short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
    note: lockedPrivate ? "YouTube kept the video private: apps that have not passed YouTube's API audit can only upload private videos." : undefined,
  };
}
