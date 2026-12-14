// The exact text that leaves Necro for a platform. The preview, the copy button, the counter,
// the share intent and the API call all use this, so the post looks exactly like the preview.

export type DraftPlatform = "linkedin" | "x" | "instagram";
export type SocialPlatform = DraftPlatform | "tiktok" | "youtube";
/** Every account you can connect and post to (Witching Hour composer, MCP posting). */
export const SOCIAL_PLATFORMS: SocialPlatform[] = ["linkedin", "x", "instagram", "tiktok", "youtube"];
/** Platforms an article (Resurrect) can go to. YouTube needs a video, so it is posted from the composer or MCP. */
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
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
export const isVideoType = (t?: string | null) => !!t && (VIDEO_TYPES as readonly string[]).includes(t.toLowerCase());

// ---------- YouTube video details ----------

export type YouTubePrivacy = "public" | "unlisted" | "private";
export type YouTubeOptions = { title: string; privacy: YouTubePrivacy; madeForKids: boolean; short?: boolean };

/** A Short: YouTube makes any vertical or square video up to 3 minutes a Short; #Shorts in the description helps it. */
export function withShortsTag(description: string, short?: boolean): string {
  if (!short || /(^|\s)#shorts\b/i.test(description)) return description;
  return description.trim() ? `${description.trimEnd()}\n\n#Shorts` : "#Shorts";
}
export const YOUTUBE_TITLE_MAX = 100;

/** Why these YouTube details cannot be used, or null. YouTube refuses titles over 100 characters or with < >. */
export function youtubeOptionsError(o: YouTubeOptions | undefined): string | null {
  if (!o) return "YouTube needs a video title.";
  const t = o.title.trim();
  if (!t) return "YouTube needs a video title.";
  if ([...t].length > YOUTUBE_TITLE_MAX) return `The YouTube title can be up to ${YOUTUBE_TITLE_MAX} characters.`;
  if (/[<>]/.test(t)) return "YouTube titles cannot contain < or >.";
  return null;
}

/** TikTok has no draft of its own: it posts the Instagram caption with the same image. */
export const draftFor = (p: ArticlePlatform): DraftPlatform => (p === "tiktok" ? "instagram" : p);

/** Characters each platform accepts in the post body. */
export const POST_LIMITS: Record<SocialPlatform, number> = { linkedin: 3000, x: 280, instagram: 2200, tiktok: 4000, youtube: 5000 }; // YouTube: the description

export const URL_RE = /https?:\/\/[^\s]+/g;

/**
 * - LinkedIn and X: the article link is in the text (what makes the platform draw a link card).
 * - Instagram and TikTok: captions do not make links clickable, so the link is left out.
 * - Hashtags last, after a blank line.
 */
export function finalPost(platform: SocialPlatform, text: string, hashtags: string[], link?: string): string {
  let body = text.trim();
  if (link && (platform === "linkedin" || platform === "x") && !body.includes(link)) body = `${body}\n\n${link}`;
  return hashtags.length ? `${body}\n\n${hashtags.join(" ")}` : body;
}

/** Length as the platform counts it: X counts every link as 23 characters. */
export function postLength(platform: SocialPlatform, post: string): number {
  return platform === "x" ? post.replace(URL_RE, "x".repeat(23)).length : post.length;
}
