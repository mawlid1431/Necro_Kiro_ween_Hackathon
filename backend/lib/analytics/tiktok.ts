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
  view_count?: number;
  likes?: number;
  like_count?: number;
  comments?: number;
  comment_count?: number;
  shares?: number;
  share_count?: number;
  reach?: number;
  caption?: string;
  title?: string;
  video_description?: string;
  share_url?: string;
  thumbnail_url?: string;
  cover_image_url?: string;
  create_time?: number | string;
};

/** Map TikTok Display API / business video list items into content rows. Pure. */
export function normalizeTikTokVideos(items: VideoItem[]): TikTokContent[] {
  const out: TikTokContent[] = [];
  for (const it of items) {
    const id = it.item_id ?? it.id;
    if (!id) continue;
    const publishedAt =
      typeof it.create_time === "number"
        ? it.create_time * (it.create_time < 1e12 ? 1000 : 1)
        : typeof it.create_time === "string"
          ? Date.parse(it.create_time)
          : undefined;
    const caption = it.caption ?? it.video_description ?? it.title;
    const views = it.view_count ?? it.video_views;
    const likes = it.like_count ?? it.likes;
    const comments = it.comment_count ?? it.comments;
    const shares = it.share_count ?? it.shares;
    const row: TikTokContent = {
      platformContentId: String(id),
      caption,
      title: (it.title ?? caption)?.slice(0, 80),
      url: it.share_url,
      thumbnailUrl: it.cover_image_url ?? it.thumbnail_url,
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
    };
    if (typeof views === "number") row.views = views;
    if (typeof likes === "number") row.likes = likes;
    if (typeof comments === "number") row.comments = comments;
    if (typeof shares === "number") row.shares = shares;
    if (typeof it.reach === "number") row.reach = it.reach;
    out.push(row);
  }
  return out;
}

type ListBody = {
  data?: { videos?: VideoItem[]; cursor?: number; has_more?: boolean };
  error?: { code?: string; message?: string; log_id?: string };
};

const VIDEO_FIELDS =
  "id,create_time,cover_image_url,share_url,video_description,title,like_count,comment_count,share_count,view_count";

async function listPage(
  accessToken: string,
  cursor: number | undefined,
): Promise<{ videos: VideoItem[]; cursor?: number; hasMore: boolean }> {
  const url = new URL("https://open.tiktokapis.com/v2/video/list/");
  url.searchParams.set("fields", VIDEO_FIELDS);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({
      max_count: 20,
      ...(cursor !== undefined ? { cursor } : {}),
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let body: ListBody = {};
  try {
    body = text ? (JSON.parse(text) as ListBody) : {};
  } catch {
    body = { error: { message: text.slice(0, 200) } };
  }
  const errCode = body.error?.code;
  const errMsg = body.error?.message || `TikTok Analytics HTTP ${res.status}`;
  if (!res.ok || (errCode && errCode !== "ok")) {
    if (/scope|permission|auth|403|401|access_token/i.test(errMsg) || res.status === 401 || res.status === 403) {
      throw new Error(
        `TikTok needs the video.list product on your TikTok app, then Allow analytics again. (${errMsg.slice(0, 140)})`,
      );
    }
    throw new Error(`TikTok Analytics: ${errMsg.slice(0, 200)}`);
  }
  return {
    videos: body.data?.videos ?? [],
    cursor: body.data?.cursor,
    hasMore: !!body.data?.has_more,
  };
}

async function fetchFollowerCount(accessToken: string): Promise<number | undefined> {
  const url = new URL("https://open.tiktokapis.com/v2/user/info/");
  url.searchParams.set("fields", "follower_count,likes_count,video_count");
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) return undefined;
  const body = (await res.json()) as {
    data?: { user?: { follower_count?: number; likes_count?: number } };
    error?: { code?: string };
  };
  if (body.error?.code && body.error.code !== "ok") return undefined;
  const n = body.data?.user?.follower_count;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

/**
 * Fetch TikTok organic video metrics via Login Kit Display API (`/v2/video/list/`).
 * Requires `video.list`. Does not use the Business API — Necro tokens are Login Kit tokens.
 * Followers need `user.info.stats` when TikTok has approved that scope on the app.
 */
export async function fetchTikTokAnalytics(
  accessToken: string,
  opts: { openId: string; startDay: string; endDay: string },
): Promise<TikTokAnalyticsResult> {
  void opts.openId;
  void opts.startDay;

  const items: VideoItem[] = [];
  let cursor: number | undefined;
  // Cap pages to stay inside rate limits; newest videos first.
  for (let page = 0; page < 3; page++) {
    const batch = await listPage(accessToken, cursor);
    items.push(...batch.videos);
    if (!batch.hasMore || batch.cursor === undefined) break;
    cursor = batch.cursor;
  }

  const content = normalizeTikTokVideos(items);
  const totals = content.reduce(
    (acc, c) => {
      if (c.views !== undefined) acc.views = (acc.views ?? 0) + c.views;
      if (c.likes !== undefined) acc.likes = (acc.likes ?? 0) + c.likes;
      if (c.comments !== undefined) acc.comments = (acc.comments ?? 0) + c.comments;
      if (c.shares !== undefined) acc.shares = (acc.shares ?? 0) + c.shares;
      return acc;
    },
    {} as MetricTotals,
  );
  const followers = await fetchFollowerCount(accessToken).catch(() => undefined);
  if (followers !== undefined) totals.followers = followers;
  const daily: TikTokDaily[] = Object.keys(totals).length ? [{ day: opts.endDay, ...totals }] : [];
  return {
    daily,
    content,
    note: "TikTok Display API returns lifetime totals per video, not a day series.",
  };
}
