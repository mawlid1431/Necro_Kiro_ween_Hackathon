// @vitest-environment node
// Connectors: the post text that leaves Necro, token sealing, signed image links, link cards, OAuth URLs.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { finalPost, postLength, draftFor, isAutoRetryable, retryDelay } from "../../lib/social/post";
import { cloudinaryMp4Url } from "../../lib/media/cloudinary";
import { seal, unseal } from "../../lib/social/crypto";
import { signedImageUrl, verifyImage } from "../../lib/social/imageSig";
import { parseLinkCard } from "../../lib/social/og";
import { authorizeUrl, credsFor, escapeLinkedIn, exchangeCode, fetchProfile, publishInstagramVideo, publishX, refreshTokens, SocialError } from "../../lib/social/providers";

beforeEach(() => {
  process.env.SOCIAL_TOKEN_KEY = randomBytes(32).toString("base64");
  process.env.POST_IMAGE_SECRET = "s".repeat(40);
});
afterEach(() => vi.unstubAllGlobals());

test("finalPost: link added once for LinkedIn and X, never for Instagram/TikTok; hashtags last", () => {
  const link = "https://example.com/a";
  expect(finalPost("linkedin", "Hello", ["#ai"], link)).toBe(`Hello\n\n${link}\n\n#ai`);
  expect(finalPost("x", `Read ${link}`, [], link)).toBe(`Read ${link}`);
  expect(finalPost("instagram", "Caption", ["#a", "#b"], link)).toBe("Caption\n\n#a #b");
  expect(finalPost("tiktok", "Caption", [], link)).toBe("Caption");
  expect(draftFor("tiktok")).toBe("instagram");
});

test("postLength: X counts any link as 23 characters", () => {
  const long = "https://example.com/" + "a".repeat(100);
  expect(postLength("x", `Hi ${long}`)).toBe(3 + 23);
  expect(postLength("linkedin", `Hi ${long}`)).toBe(3 + long.length);
});

test("tokens are sealed (not readable) and round-trip; tampering is rejected", () => {
  const s = seal("secret-token");
  expect(s).not.toContain("secret-token");
  expect(unseal(s)).toBe("secret-token");
  const parts = s.split(".");
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA");
  expect(() => unseal(parts.join("."))).toThrow();
});

test("signed image links verify, and expire or break when changed", () => {
  const now = Date.UTC(2026, 10, 22);
  const url = new URL(signedImageUrl("https://necro.malitos.tech/", "Title", "Source", now));
  const q = url.searchParams;
  expect(url.origin + url.pathname).toBe("https://necro.malitos.tech/api/post-image");
  expect(q.get("format")).toBe("jpg");
  const ok = (title: string, at = now) => verifyImage(title, q.get("source")!, Number(q.get("exp")), q.get("sig")!, at);
  expect(ok("Title")).toBe(true);
  expect(ok("Other title")).toBe(false);
  expect(ok("Title", now + 2 * 3600_000)).toBe(false);
});

test("parseLinkCard reads OG/Twitter tags like the platforms", () => {
  const html = `<head><title>Fallback</title>
    <meta property="og:title" content="Big &amp; bold">
    <meta name="twitter:card" content="summary_large_image">
    <meta property="og:description" content='Desc'>
    <meta property="og:image" content="/img/card.png"></head>`;
  const c = parseLinkCard(html, "https://www.example.com/post");
  expect(c).toMatchObject({ domain: "example.com", title: "Big & bold", description: "Desc", image: "https://www.example.com/img/card.png", card: "summary_large_image" });
  expect(parseLinkCard("<title>Only</title>", "https://a.dev/").card).toBe("summary");
});

test("LinkedIn little-text escaping keeps hashtags, escapes reserved characters", () => {
  expect(escapeLinkedIn("Hi (all) #ai @bob a_b #")).toBe("Hi \\(all\\) #ai \\@bob a\\_b \\#");
});

test("authorize URLs: PKCE only for X, client_key for TikTok, comma scopes for Instagram", () => {
  const base = { clientId: "id", redirectUri: "https://necro.malitos.tech/connectors/callback/x", state: "st", codeChallenge: "ch" };
  const x = new URL(authorizeUrl("x", base));
  expect(x.host).toBe("x.com");
  expect(x.searchParams.get("code_challenge_method")).toBe("S256");
  expect(x.searchParams.get("scope")).toContain("tweet.write");
  delete process.env.LINKEDIN_ANALYTICS_SCOPES;
  delete process.env.TIKTOK_ANALYTICS_SCOPES;
  const li = new URL(authorizeUrl("linkedin", base));
  expect(li.searchParams.get("code_challenge")).toBeNull();
  // Default: posting only so connect works before Community Management is approved.
  expect(li.searchParams.get("scope")).toBe("openid profile w_member_social");
  expect(li.searchParams.get("prompt")).toBe("consent");
  process.env.LINKEDIN_ANALYTICS_SCOPES = "1";
  expect(new URL(authorizeUrl("linkedin", base)).searchParams.get("scope")).toContain("r_member_postAnalytics");
  delete process.env.LINKEDIN_ANALYTICS_SCOPES;
  const tt = new URL(authorizeUrl("tiktok", base));
  expect(tt.searchParams.get("client_key")).toBe("id");
  expect(tt.searchParams.get("scope")).toBe("user.info.basic,video.publish");
  expect(tt.searchParams.get("disable_auto_auth")).toBe("1");
  process.env.TIKTOK_ANALYTICS_SCOPES = "1";
  expect(new URL(authorizeUrl("tiktok", base)).searchParams.get("scope")).toBe(
    "user.info.basic,video.publish,user.info.stats,video.list",
  );
  delete process.env.TIKTOK_ANALYTICS_SCOPES;
  const ig = new URL(authorizeUrl("instagram", base));
  expect(ig.searchParams.get("scope")).toBe(
    "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights",
  );
  expect(ig.searchParams.get("force_reauth")).toBe("true");
});

test("credsFor: missing keys mean not configured", () => {
  expect(credsFor("x", {})).toBeNull();
  expect(credsFor("x", { X_CLIENT_ID: "a", X_CLIENT_SECRET: "b" })).toEqual({ clientId: "a", clientSecret: "b" });
});

test("X token exchange uses Basic auth and the PKCE verifier", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 7200 }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const t = await exchangeCode("x", { clientId: "cid", clientSecret: "sec" }, { code: "c", redirectUri: "https://r", codeVerifier: "ver" }, 0);
  expect(t).toMatchObject({ accessToken: "at", refreshToken: "rt", expiresAt: 7_200_000 });
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("cid:sec").toString("base64")}`);
  expect(String(init.body)).toContain("code_verifier=ver");
});

test("platform errors become readable SocialErrors; 401 means reconnect", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Unauthorized" }), { status: 401 })));
  await expect(publishX("t", "me", "hi")).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ errors: [{ message: "duplicate content" }] }), { status: 403 })));
  const e = await publishX("t", "me", "hi").catch((x) => x);
  expect(e).toBeInstanceOf(SocialError);
  expect(e.message).toBe("duplicate content");
});

// ---------- YouTube (Google OAuth, same flow as LinkedIn) ----------

test("authorizeUrl youtube: Google endpoint, upload + analytics scopes, offline access with consent, no PKCE", () => {
  const u = new URL(authorizeUrl("youtube", { clientId: "cid", redirectUri: "https://app.test/connectors/callback/youtube", state: "st" }));
  expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(u.searchParams.get("scope")).toBe(
    "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/yt-analytics.readonly",
  );
  expect(u.searchParams.get("access_type")).toBe("offline");
  expect(u.searchParams.get("prompt")).toContain("consent");
  expect(u.searchParams.get("client_id")).toBe("cid");
  expect(u.searchParams.get("code_challenge")).toBeNull();
});

test("credsFor youtube reads YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET", () => {
  expect(credsFor("youtube", {})).toBeNull();
  expect(credsFor("youtube", { YOUTUBE_CLIENT_ID: " id ", YOUTUBE_CLIENT_SECRET: "sec" })).toEqual({ clientId: "id", clientSecret: "sec" });
});

test("youtube: code exchange posts to Google's token endpoint; refresh keeps the refresh token", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3599 }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const t = await exchangeCode("youtube", { clientId: "c", clientSecret: "s" }, { code: "code", redirectUri: "https://app.test/cb" }, 1000);
  expect(t).toMatchObject({ accessToken: "at", refreshToken: "rt", expiresAt: 1000 + 3599_000 });
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://oauth2.googleapis.com/token");
  expect(String(init.body)).toContain("grant_type=authorization_code");

  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ access_token: "at2", expires_in: 3599 }), { status: 200 })));
  const n = await refreshTokens("youtube", { clientId: "c", clientSecret: "s" }, { accessToken: "at", refreshToken: "rt" });
  expect(n).toMatchObject({ accessToken: "at2", refreshToken: "rt" });
  expect(await refreshTokens("youtube", { clientId: "c", clientSecret: "s" }, { accessToken: "at" })).toBeNull();
});

test("instagram video uploads as a Reel and publishes when Instagram has finished it", async () => {
  const calls: { url: string; method: string; authorization: string | null; fileSize: string | null; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? "GET", authorization: headers.get("authorization"), fileSize: headers.get("file_size"), body: typeof init?.body === "string" ? init.body : undefined });
      if (url.endsWith("/1789/media")) return Response.json({ id: "igc1", uri: "https://rupload.facebook.com/ig-api-upload/v21.0/igc1" });
      if (url.startsWith("https://rupload.facebook.com/")) return Response.json({ success: true, message: "Upload successful." });
      if (url.includes("/igc1?")) return Response.json({ status_code: "FINISHED" });
      if (url.includes("/media_publish")) return Response.json({ id: "igmedia1" });
      if (url.includes("/igmedia1")) return Response.json({ permalink: "https://www.instagram.com/reel/igmedia1/" });
      return new Response(`unexpected ${url}`, { status: 500 });
    }),
  );
  const out = await publishInstagramVideo("token", "1789", "A reel caption", { blob: new Blob([new Uint8Array(2048)]), type: "video/mp4" });
  expect(out).toEqual({ postId: "igmedia1", url: "https://www.instagram.com/reel/igmedia1/" });
  const create = calls.find((c) => c.url.endsWith("/1789/media"));
  expect(create?.body).toContain("media_type=REELS");
  expect(create?.body).toContain("upload_type=resumable");
  expect(create?.body).toContain("share_to_feed=true");
  const upload = calls.find((c) => c.url.startsWith("https://rupload.facebook.com/"));
  expect(upload).toMatchObject({ method: "POST", authorization: "OAuth token", fileSize: "2048" });
  await expect(publishInstagramVideo("token", "1789", "x", { blob: new Blob([new Uint8Array(2048)]), type: "video/webm" })).rejects.toThrow(/MP4 or MOV/);
});

test("instagram video that is still processing is left pending instead of published early", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/1789/media")) return Response.json({ id: "igc1", uri: "https://rupload.facebook.com/ig-api-upload/v21.0/igc1" });
      if (url.startsWith("https://rupload.facebook.com/")) return Response.json({ success: true });
      if (url.includes("/igc1?")) return Response.json({ status_code: "IN_PROGRESS" });
      return new Response(`should not publish yet ${url}`, { status: 500 });
    }),
  );
  const out = await publishInstagramVideo("token", "1789", "Later", { blob: new Blob([new Uint8Array(2048)]), type: "video/mp4" });
  expect(out).toMatchObject({ pending: "igc1", note: expect.stringMatching(/processing/) });
});

test("youtube profile: channel id, title, @handle and picture; a Google account without a channel is refused", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify({ items: [{ id: "UC123", snippet: { title: "Necro Lab", customUrl: "@necrolab", thumbnails: { default: { url: "https://yt/d.jpg" }, medium: { url: "https://yt/m.jpg" } } } }] }), { status: 200 }),
    ),
  );
  expect(await fetchProfile("youtube", "at")).toEqual({ accountId: "UC123", name: "Necro Lab", username: "necrolab", avatarUrl: "https://yt/m.jpg" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 })));
  await expect(fetchProfile("youtube", "at")).rejects.toThrow(/no YouTube channel/);
});

test("a Cloudinary video URL becomes an H.264 MP4 rendition", () => {
  expect(cloudinaryMp4Url("https://res.cloudinary.com/demo/video/upload/v1/necro/a.webm")).toBe(
    "https://res.cloudinary.com/demo/video/upload/f_mp4,vc_h264,ac_aac/v1/necro/a.mp4",
  );
  expect(cloudinaryMp4Url("https://example.com/a.webm")).toBeNull();
});

test("automatic retry waits, then stops, and skips a post the network may already have", () => {
  expect(retryDelay(1)).toBe(60_000);
  expect(retryDelay(2)).toBe(5 * 60_000);
  expect(retryDelay(3)).toBeNull();
  expect(isAutoRetryable("Instagram refused the video upload (HTTP 503).")).toBe(true);
  expect(isAutoRetryable("Something went wrong while posting.")).toBe(true);
  expect(isAutoRetryable("Instagram did not confirm the video in time. It was not marked as posted, in case Instagram already has it. Check the account before retrying.")).toBe(false);
  expect(isAutoRetryable("Quality check before posting: Instagram Reels must be 3 seconds to 15 minutes.")).toBe(false);
  expect(isAutoRetryable("Necro could not read this video, so it was not sent to Instagram.")).toBe(false);
});
