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

/** Platforms a video can be posted to. LinkedIn: MP4 only. Instagram: MP4 or MOV, published as a Reel. */
export const VIDEO_PLATFORMS: SocialPlatform[] = ["youtube", "tiktok", "linkedin", "instagram"];

/** JPEG images, and MP4 or MOV videos, are what Instagram's API will publish on its own. */
export function instagramCanAuto(contentType?: string | null): boolean {
  const t = contentType?.toLowerCase();
  return t === "image/jpeg" || t === "video/mp4" || t === "video/quicktime";
}

/** Why this video cannot go to this platform, or null. */
export function videoPlatformError(platform: SocialPlatform, contentType: string | undefined, name: string): string | null {
  if (!VIDEO_PLATFORMS.includes(platform)) return `Videos post to YouTube, TikTok, Instagram and LinkedIn only. Remove ${name}, or post an image to it separately.`;
  if (platform === "linkedin" && contentType !== "video/mp4") return "LinkedIn takes MP4 videos only. Upload an MP4, or remove LinkedIn.";
  if (platform === "instagram" && contentType !== "video/mp4" && contentType !== "video/quicktime") {
    return "Instagram takes MP4 or MOV videos only (posted as a Reel). Upload an MP4 or MOV, or remove Instagram.";
  }
  return null;
}

/** Instagram Reel limits (Content Publishing API): MP4/MOV, H.264 or HEVC, AAC, 23–60 fps, 3 s to 15 min, width ≤ 1920. */
export function instagramVideoProblems(
  contentType: string | undefined,
  facts?: { width: number; height: number; durationSec: number; fps?: number; videoCodec?: string; audioCodec?: string; hasAudio: boolean },
): string[] {
  const problems: string[] = [];
  if (contentType && contentType !== "video/mp4" && contentType !== "video/quicktime") problems.push("Instagram takes MP4 or MOV videos only.");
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
export function youtubeOptionsError(o: YouTubeOptions | undefined): string | null {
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
