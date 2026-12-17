import type { ConnectPlatform } from "../social/post";

const NEED: Partial<Record<ConnectPlatform, string[]>> = {
  youtube: ["https://www.googleapis.com/auth/yt-analytics.readonly"],
  linkedin: ["r_member_postAnalytics"],
  tiktok: ["video.list"],
  instagram: ["instagram_business_manage_insights"],
};

/** True when the stored OAuth scope string includes every analytics scope this platform needs. */
export function canReadAnalytics(platform: ConnectPlatform, scope: string | undefined): boolean {
  const need = NEED[platform];
  if (!need?.length || !scope) return false;
  const granted = new Set(scope.split(/[\s,]+/).filter(Boolean));
  return need.every((s) => granted.has(s));
}

export const ANALYTICS_SCOPE_HINTS: Partial<Record<ConnectPlatform, string>> = {
  youtube: "Reconnect YouTube to allow Necro to read channel analytics.",
  linkedin: "Reconnect LinkedIn to allow Necro to read post analytics.",
  tiktok: "Reconnect TikTok to allow Necro to read video analytics.",
  instagram: "Reconnect Instagram to allow Necro to read reach and views.",
};
