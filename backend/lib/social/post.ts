// The exact text that leaves Necro for a platform. The preview, the copy button, the counter,
// the share intent and the API call all use this, so the post looks exactly like the preview.

export type DraftPlatform = "linkedin" | "x" | "instagram" | "youtube";
export type SocialPlatform = DraftPlatform | "tiktok";
/** Every account you can connect and post to (Witching Hour composer, MCP posting). */
export const SOCIAL_PLATFORMS: SocialPlatform[] = ["linkedin", "x", "instagram", "tiktok", "youtube"];
/** Platforms an article's text draft can go to. YouTube needs a video, so it has its own draft with a video attached. */
export type ArticlePlatform = Exclude<SocialPlatform, "youtube">;
export const ARTICLE_PLATFORMS: ArticlePlatform[] = ["linkedin", "x", "instagram", "tiktok"];
export const isArticlePlatform = (p: SocialPlatform): p is ArticlePlatform => p !== "youtube";

/** Accounts you can connect in Settings (the same list: kept as a name for the connection code). */
export type ConnectPlatform = SocialPlatform;
export const CONNECT_PLATFORMS: ConnectPlatform[] = SOCIAL_PLATFORMS;

// ---------- media: an image, or a video (YouTube) ----------

export const IMAGE_TYPES = ["image/jpeg", "image/png"] as const;
export const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"] as const;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // Cloudinary Free plan: 100 MB per video
export const isVideoType = (t?: string | null) => !!t && (VIDEO_TYPES as readonly string[]).includes(t.toLowerCase());

// ---------- YouTube video details ----------

export type YouTubePrivacy = "public" | "unlisted" | "private";
export type YouTubeOptions = { title: string; privacy: YouTubePrivacy; madeForKids: boolean; short?: boolean; tags?: string[] };
/** On a draft, who can watch it may still be unasked. */
export type YouTubeDraft = Omit<YouTubeOptions, "privacy"> & { privacy?: YouTubePrivacy };

/**
 * Before a video goes to the user's real accounts, they must have said who can see it. Necro never picks for them.
 * Returns the question to ask, or null when every chosen video platform has an audience.
 */
export function audienceQuestion(platforms: readonly string[], isVideo: boolean, youtube: YouTubeDraft | undefined, tiktok: { privacyLevel?: string } | undefined): string | null {
  const ask: string[] = [];
  if (platforms.includes("youtube") && !youtube?.privacy) ask.push("YouTube: public, unlisted or private? (youtubePrivacy)");
  if (platforms.includes("tiktok") && isVideo && !tiktok?.privacyLevel)
    ask.push("TikTok: who can see it? Offer only the options get_tiktok_creator_info returns, e.g. everyone, friends or only me (tiktokPrivacy, with the other TikTok choices and consent)");
  return ask.length
    ? `Ask the user before posting: should this video be public or private? ${ask.join(" ")}. Then update_post with their answer and try again. Never choose for them.`
    : null;
}

// ---------- TikTok video details (TikTok's Content Sharing Guidelines) ----------

export const TIKTOK_PRIVACY = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;
export type TikTokPrivacy = (typeof TIKTOK_PRIVACY)[number];
/**
 * What TikTok makes the creator choose for every post, saved with the post (so a scheduled post goes out exactly as
 * chosen): who can see it (no default), comments/duet/stitch (off unless turned on), the commercial disclosure,
 * whether the video is AI-generated, and the moment they agreed to TikTok's Music Usage Confirmation.
 */
export type TikTokVideoOptions = {
  privacyLevel: TikTokPrivacy;
  allowComments: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  yourBrand: boolean;
  brandedContent: boolean;
  aiGenerated: boolean;
  consentAt: number;
};

/** Why these TikTok choices cannot be used, or null. */
export function tiktokOptionsError(o: TikTokVideoOptions | undefined): string | null {
  if (!o || !(TIKTOK_PRIVACY as readonly string[]).includes(o.privacyLevel)) return "Choose who can see the TikTok post.";
  if (o.brandedContent && o.privacyLevel === "SELF_ONLY") return "Branded content cannot be private on TikTok: choose another audience.";
  if (!o.consentAt) return "Agree to TikTok's Music Usage Confirmation to post.";
  return null;
}

/** The consent line TikTok requires above the post button. */
export const tiktokConsentText = (brandedContent: boolean) =>
  brandedContent
    ? "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."
    : "By posting, you agree to TikTok's Music Usage Confirmation.";

/** Platforms a video can be posted to. LinkedIn: MP4, or WebM converted to MP4. Instagram: MP4, MOV or WebM, published as a Reel. */
export const VIDEO_PLATFORMS: SocialPlatform[] = ["youtube", "tiktok", "linkedin", "instagram"];

/** JPEG images, and MP4, MOV or WebM videos, are what Instagram publishes on its own. WebM is converted to MP4 first. */
export function instagramCanAuto(contentType?: string | null): boolean {
  const t = contentType?.toLowerCase();
  return t === "image/jpeg" || t === "video/mp4" || t === "video/quicktime" || t === "video/webm";
}

/** Instagram and LinkedIn receive MP4. A WebM is converted before it is sent; YouTube receives the original. */
export function needsMp4(platform: SocialPlatform, contentType?: string | null): boolean {
  return (platform === "instagram" || platform === "linkedin") && contentType?.toLowerCase() === "video/webm";
}

/** Why this video cannot go to this platform, or null. */
export function videoPlatformError(platform: SocialPlatform, contentType: string | undefined, name: string): string | null {
  if (!VIDEO_PLATFORMS.includes(platform)) return `Videos post to YouTube, TikTok, Instagram and LinkedIn only. Remove ${name}, or post an image to it separately.`;
  if (platform === "linkedin" && contentType !== "video/mp4" && contentType !== "video/webm") return "LinkedIn takes MP4 videos. WebM is converted to MP4. Upload an MP4 or WebM, or remove LinkedIn.";
  if (platform === "instagram" && contentType !== "video/mp4" && contentType !== "video/quicktime" && contentType !== "video/webm") {
    return "Instagram takes MP4, MOV or WebM (WebM is converted to MP4 and posted as a Reel). Upload one of those, or remove Instagram.";
  }
  return null;
}

/** Failures that happened before the network accepted the post. Not used when the post may already be live. */
export const AUTO_RETRY_MAX = 3;
const AUTO_RETRY_DELAYS = [60_000, 5 * 60_000, 15 * 60_000];

/** Delay before the next automatic try, or null when this failure should stay failed. `attempt` is 1 on the first failure. */
export function retryDelay(attempt: number): number | null {
  if (attempt < 1 || attempt >= AUTO_RETRY_MAX) return null;
  return AUTO_RETRY_DELAYS[attempt - 1] ?? null;
}

export function isAutoRetryable(error: string): boolean {
  const e = error.toLowerCase();
  if (/quality check|reconnect|did not confirm|could not confirm|already posted|already published|not connected|no longer exists|could not read|not set up|upload an mp4/.test(e)) return false;
  return /http 5\d\d|http 429|rate limit|timeout|timed out|temporarily|try again|something went wrong while posting|network|econnreset/.test(e);
}

/** Instagram Reel limits (Content Publishing API): MP4/MOV, H.264 or HEVC, AAC, 23–60 fps, 3 s to 15 min, width ≤ 1920. */
export function instagramVideoProblems(
  contentType: string | undefined,
  facts?: { width: number; height: number; durationSec: number; fps?: number; videoCodec?: string; audioCodec?: string; hasAudio: boolean },
): string[] {
  const problems: string[] = [];
  if (contentType && contentType !== "video/mp4" && contentType !== "video/quicktime" && contentType !== "video/webm") problems.push("Instagram takes MP4, MOV or WebM videos only.");
  if (!facts) return problems;
  if (facts.durationSec < 3 || facts.durationSec > 15 * 60) problems.push("Instagram Reels must be 3 seconds to 15 minutes.");
  if (facts.width > 1920) problems.push("Instagram Reels can be at most 1920 px wide.");
  if (facts.fps && (facts.fps < 23 || facts.fps > 60)) problems.push(`Instagram takes 23 to 60 fps; this video is ${Math.round(facts.fps)} fps.`);
  const ratio = facts.height > 0 ? facts.width / facts.height : 0;
  if (ratio < 0.01 || ratio > 10) problems.push("Instagram cannot use this aspect ratio.");
  const codec = facts.videoCodec?.toLowerCase();
  if (codec && !["avc1", "avc3", "hvc1", "hev1"].includes(codec)) problems.push("Instagram needs H.264 or HEVC video.");
  if (facts.hasAudio && facts.audioCodec && facts.audioCodec !== "mp4a") problems.push("Instagram needs AAC audio.");
  return problems;
}

/** A Short: YouTube makes any vertical or square video up to 3 minutes a Short; #Shorts in the description helps it. */
export function withShortsTag(description: string, short?: boolean): string {
  if (!short || /(^|\s)#shorts\b/i.test(description)) return description;
  return description.trim() ? `${description.trimEnd()}\n\n#Shorts` : "#Shorts";
}
export const YOUTUBE_TITLE_MAX = 100;
export const YOUTUBE_TAGS_MAX_CHARS = 500;

/** Tags as YouTube counts them: a tag with a space is wrapped in quotes, and tags are joined by commas. */
export function youtubeTagsLength(tags: string[]): number {
  return tags.reduce((n, t, i) => n + [...t].length + (/\s/.test(t) ? 2 : 0) + (i ? 1 : 0), 0);
}

/** Tags typed as "a, b, #c" become ["a", "b", "c"]: trimmed, no '#', no duplicates. */
export function cleanYouTubeTags(raw: string[] | string): string[] {
  const list = (Array.isArray(raw) ? raw : raw.split(",")).map((t) => t.replace(/^#+/, "").replace(/[<>,]/g, "").trim()).filter(Boolean);
  const seen = new Set<string>();
  return list.filter((t) => !seen.has(t.toLowerCase()) && !!seen.add(t.toLowerCase()));
}

/** Why these YouTube details cannot be used, or null. YouTube refuses titles over 100 characters or with < >. */
export function youtubeOptionsError(o: YouTubeDraft | undefined): string | null {
  if (!o) return "YouTube needs a video title.";
  const t = o.title.trim();
  if (!t) return "YouTube needs a video title.";
  if ([...t].length > YOUTUBE_TITLE_MAX) return `The YouTube title can be up to ${YOUTUBE_TITLE_MAX} characters.`;
  if (/[<>]/.test(t)) return "YouTube titles cannot contain < or >.";
  if (o.tags?.length) {
    if (o.tags.some((x) => /[<>]/.test(x))) return "YouTube tags cannot contain < or >.";
    if (youtubeTagsLength(o.tags) > YOUTUBE_TAGS_MAX_CHARS) return `YouTube tags can be up to ${YOUTUBE_TAGS_MAX_CHARS} characters in total.`;
  }
  return null;
}

/** TikTok has no draft of its own: it posts the Instagram caption with the same image. */
export const draftFor = (p: ArticlePlatform): Exclude<DraftPlatform, "youtube"> => (p === "tiktok" ? "instagram" : p);

/** Characters each platform accepts in the post body. */
export const POST_LIMITS: Record<SocialPlatform, number> = { linkedin: 3000, x: 280, instagram: 2200, tiktok: 2200, youtube: 5000 }; // YouTube: the description; TikTok: the video caption

export const URL_RE = /https?:\/\/[^\s]+/g;

/**
 * - LinkedIn and X: the article link is in the text (what makes the platform draw a link card).
 * - YouTube: the article is credited with its link in the description.
 * - Instagram and TikTok: captions do not make links clickable, so the link is left out.
 * - Hashtags last, after a blank line.
 */
export function finalPost(platform: SocialPlatform, text: string, hashtags: string[], link?: string): string {
  let body = text.trim();
  if (link && (platform === "linkedin" || platform === "x") && !body.includes(link)) body = `${body}\n\n${link}`;
  if (link && platform === "youtube" && !body.includes(link)) body = `${body}\n\nSource: ${link}`;
  return hashtags.length ? `${body}\n\n${hashtags.join(" ")}` : body;
}

/** Length as the platform counts it: X counts every link as 23 characters. */
export function postLength(platform: SocialPlatform, post: string): number {
  return platform === "x" ? post.replace(URL_RE, "x".repeat(23)).length : post.length;
}
