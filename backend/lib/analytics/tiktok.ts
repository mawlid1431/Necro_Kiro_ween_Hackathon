import type { MetricTotals } from "./types";

export type TikTokDaily = { day: string } & MetricTotals;
export type TikTokContent = {
  platformContentId: string;
  title?: string;
  caption?: string;
  url?: string;
  thumbnailUrl?: string;
  publishedAt?: number;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  reach?: number;
};

export type TikTokAnalyticsResult = { daily: TikTokDaily[]; content: TikTokContent[]; note?: string };

type VideoItem = {
  item_id?: string;
  id?: string;
  video_views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  reach?: number;
  caption?: string;
  share_url?: string;
  thumbnail_url?: string;
  create_time?: number | string;
};

/** Map TikTok business/video list items into content rows. Pure. */
export function normalizeTikTokVideos(items: VideoItem[]): TikTokContent[] {
  return items
    .map((it) => {
      const id = it.item_id ?? it.id;
      if (!id) return null;
      const publishedAt =
        typeof it.create_time === "number"
          ? it.create_time * (it.create_time < 1e12 ? 1000 : 1)
          : typeof it.create_time === "string"
            ? Date.parse(it.create_time)
            : undefined;
      return {
        platformContentId: String(id),
        caption: it.caption,
        title: it.caption?.slice(0, 80),
        url: it.share_url,
        thumbnailUrl: it.thumbnail_url,
        publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
        ...(typeof it.video_views === "number" ? { views: it.video_views } : {}),
        ...(typeof it.likes === "number" ? { likes: it.likes } : {}),
        ...(typeof it.comments === "number" ? { comments: it.comments } : {}),
        ...(typeof it.shares === "number" ? { shares: it.shares } : {}),
        ...(typeof it.reach === "number" ? { reach: it.reach } : {}),
      } satisfies TikTokContent;
    })
    .filter((x): x is TikTokContent => !!x);
}

/**
 * Fetch TikTok organic video metrics when the app/token allows it.
 * Login-Kit-only tokens without video.list will fail — caller marks needs_reconnect.
 */
export async function fetchTikTokAnalytics(
  accessToken: string,
  opts: { openId: string; startDay: string; endDay: string },
): Promise<TikTokAnalyticsResult> {
  void opts.startDay;
  void opts.endDay;
  // Prefer Business API video list when available; fall back with a clear note.
  const url = new URL("https://business-api.tiktok.com/open_api/v1.3/business/video/list/");
  url.searchParams.set("business_id", opts.openId);
  url.searchParams.set("fields", JSON.stringify(["item_id", "caption", "share_url", "thumbnail_url", "create_time", "video_views", "likes", "comments", "shares", "reach"]));
  url.searchParams.set("max_count", "20");
  const res = await fetch(url, {
    headers: { "Access-Token": accessToken },
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let body: { code?: number; message?: string; data?: { videos?: VideoItem[]; list?: VideoItem[] } } = {};
  try {
    body = text ? (JSON.parse(text) as typeof body) : {};
  } catch {
    body = { message: text.slice(0, 200) };
  }
  if (!res.ok || (typeof body.code === "number" && body.code !== 0)) {
    const msg = body.message || `TikTok Analytics HTTP ${res.status}`;
    if (/scope|permission|auth|403|401/i.test(msg) || res.status === 401 || res.status === 403) {
      throw new Error(`TikTok analytics needs video.list (and product approval). Reconnect TikTok. (${msg.slice(0, 160)})`);
    }
    throw new Error(`TikTok Analytics: ${msg.slice(0, 200)}`);
  }
  const items = body.data?.videos ?? body.data?.list ?? [];
  const content = normalizeTikTokVideos(items);
  const totals = content.reduce(
    (acc, c) => {
      if (c.views !== undefined) acc.views = (acc.views ?? 0) + c.views;
      if (c.likes !== undefined) acc.likes = (acc.likes ?? 0) + c.likes;
      if (c.comments !== undefined) acc.comments = (acc.comments ?? 0) + c.comments;
      if (c.shares !== undefined) acc.shares = (acc.shares ?? 0) + c.shares;
      if (c.reach !== undefined) acc.reach = (acc.reach ?? 0) + c.reach;
      return acc;
    },
    {} as MetricTotals,
  );
  const daily: TikTokDaily[] = Object.keys(totals).length ? [{ day: opts.endDay, ...totals }] : [];
  return { daily, content };
}
