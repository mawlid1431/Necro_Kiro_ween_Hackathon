import type { MetricTotals } from "./types";

export type YoutubeDaily = { day: string } & MetricTotals;
export type YoutubeContent = {
  platformContentId: string;
  title?: string;
  url?: string;
  thumbnailUrl?: string;
  publishedAt?: number;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
};

export type YoutubeCounters = { lifetimeViews?: number; lifetimeLikes?: number };
export type YoutubeAnalyticsResult = {
  daily: (YoutubeDaily & YoutubeCounters)[];
  content: YoutubeContent[];
  /** Running counters at the end of YouTube Analytics' last reported day (to compare the first live day with). */
  seed?: { day: string } & YoutubeCounters;
};

type ReportBody = { columnHeaders?: { name: string }[]; rows?: (string | number)[][] };

function colIndex(headers: { name: string }[] | undefined, name: string): number {
  return headers?.findIndex((h) => h.name === name) ?? -1;
}

function num(row: (string | number)[], i: number): number | undefined {
  if (i < 0 || i >= row.length) return undefined;
  const v = row[i];
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Turn a YouTube Analytics day report into daily snapshots. Pure; no network. */
export function normalizeYoutubeDayReport(body: ReportBody): YoutubeDaily[] {
  const headers = body.columnHeaders ?? [];
  const dayI = colIndex(headers, "day");
  const viewsI = colIndex(headers, "views");
  const likesI = colIndex(headers, "likes");
  const commentsI = colIndex(headers, "comments");
  const sharesI = colIndex(headers, "shares");
  const watchI = colIndex(headers, "estimatedMinutesWatched");
  const subsGainedI = colIndex(headers, "subscribersGained");
  const subsLostI = colIndex(headers, "subscribersLost");
  const impressionsI = colIndex(headers, "impressions");
  const out: YoutubeDaily[] = [];
  for (const row of body.rows ?? []) {
    const day = dayI >= 0 ? String(row[dayI]) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const gained = num(row, subsGainedI) ?? 0;
    const lost = num(row, subsLostI) ?? 0;
    const watchMin = num(row, watchI);
    const point: YoutubeDaily = { day };
    const views = num(row, viewsI);
    if (views !== undefined) point.views = views;
    const likes = num(row, likesI);
    if (likes !== undefined) point.likes = likes;
    const comments = num(row, commentsI);
    if (comments !== undefined) point.comments = comments;
    const shares = num(row, sharesI);
    if (shares !== undefined) point.shares = shares;
    if (impressionsI >= 0) {
      const impressions = num(row, impressionsI);
      if (impressions !== undefined) point.impressions = impressions;
    }
    if (watchMin !== undefined) point.watchTimeSec = Math.round(watchMin * 60);
    if (subsGainedI >= 0 || subsLostI >= 0) point.followersDelta = gained - lost;
    out.push(point);
  }
  return out;
}

/** Map video list + optional stats into content rows. */
export function normalizeYoutubeVideos(
  items: {
    id?: string;
    snippet?: { title?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } };
    statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  }[],
): YoutubeContent[] {
  return items
    .filter((it) => it.id)
    .map((it) => {
      const id = it.id!;
      const views = it.statistics?.viewCount !== undefined ? Number(it.statistics.viewCount) : undefined;
      const likes = it.statistics?.likeCount !== undefined ? Number(it.statistics.likeCount) : undefined;
      const comments = it.statistics?.commentCount !== undefined ? Number(it.statistics.commentCount) : undefined;
      const publishedAt = it.snippet?.publishedAt ? Date.parse(it.snippet.publishedAt) : undefined;
      return {
        platformContentId: id,
        title: it.snippet?.title,
        url: `https://www.youtube.com/watch?v=${id}`,
        thumbnailUrl: it.snippet?.thumbnails?.medium?.url ?? it.snippet?.thumbnails?.default?.url,
        publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
        ...(views !== undefined && Number.isFinite(views) ? { views } : {}),
        ...(likes !== undefined && Number.isFinite(likes) ? { likes } : {}),
        ...(comments !== undefined && Number.isFinite(comments) ? { comments } : {}),
      };
    });
}

async function youtubeJson<T>(accessToken: string, url: URL): Promise<{ ok: true; body: T } | { ok: false; status: number; text: string }> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) return { ok: false, status: res.status, text };
  return { ok: true, body: (text ? JSON.parse(text) : {}) as T };
}

const count = (raw?: string) => {
  const n = raw !== undefined ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** The channel's live counters: subscribers, all-time views and how many videos it has. */
async function fetchChannelStats(accessToken: string): Promise<{ subscribers?: number; views?: number; videos?: number } | null> {
  const statsUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
  statsUrl.searchParams.set("part", "statistics");
  statsUrl.searchParams.set("mine", "true");
  const stats = await youtubeJson<{ items?: { statistics?: { subscriberCount?: string; viewCount?: string; videoCount?: string } }[] }>(accessToken, statsUrl);
  if (!stats.ok) return null;
  const st = stats.body.items?.[0]?.statistics;
  return st ? { subscribers: count(st.subscriberCount), views: count(st.viewCount), videos: count(st.videoCount) } : null;
}

/** YouTube Analytics' all-time views and likes up to `endDay` (one row, no dimensions). */
async function fetchCumulative(accessToken: string, endDay: string): Promise<{ views?: number; likes?: number } | null> {
  const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  url.searchParams.set("ids", "channel==MINE");
  url.searchParams.set("startDate", "2005-02-14");
  url.searchParams.set("endDate", endDay);
  url.searchParams.set("metrics", "views,likes");
  const r = await youtubeJson<ReportBody>(accessToken, url);
  const row = r.ok ? r.body.rows?.[0] : undefined;
  if (!r.ok || !row) return null;
  return { views: num(row, colIndex(r.body.columnHeaders, "views")), likes: num(row, colIndex(r.body.columnHeaders, "likes")) };
}

async function fetchVideoContent(accessToken: string): Promise<YoutubeContent[]> {
  const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
  searchUrl.searchParams.set("part", "snippet");
  searchUrl.searchParams.set("forMine", "true");
  searchUrl.searchParams.set("type", "video");
  searchUrl.searchParams.set("order", "date");
  searchUrl.searchParams.set("maxResults", "25");
  const search = await youtubeJson<{ items?: { id?: { videoId?: string } }[] }>(accessToken, searchUrl);
  let ids = search.ok ? (search.body.items ?? []).map((it) => it.id?.videoId).filter((id): id is string => !!id) : [];

  if (!ids.length) {
    const chUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
    chUrl.searchParams.set("part", "contentDetails");
    chUrl.searchParams.set("mine", "true");
    const ch = await youtubeJson<{ items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] }>(accessToken, chUrl);
    const uploads = ch.ok ? ch.body.items?.[0]?.contentDetails?.relatedPlaylists?.uploads : undefined;
    if (uploads) {
      const plUrl = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
      plUrl.searchParams.set("part", "contentDetails");
      plUrl.searchParams.set("playlistId", uploads);
      plUrl.searchParams.set("maxResults", "25");
      const pl = await youtubeJson<{ items?: { contentDetails?: { videoId?: string } }[] }>(accessToken, plUrl);
      if (pl.ok) ids = (pl.body.items ?? []).map((it) => it.contentDetails?.videoId).filter((id): id is string => !!id);
    }
  }

  if (!ids.length) return [];
  const videosUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
  videosUrl.searchParams.set("part", "snippet,statistics");
  videosUrl.searchParams.set("id", ids.slice(0, 25).join(","));
  const videos = await youtubeJson<{
    items?: {
      id?: string;
      snippet?: { title?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } };
      statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
    }[];
  }>(accessToken, videosUrl);
  return videos.ok ? normalizeYoutubeVideos(videos.body.items ?? []) : [];
}

/**
 * Prefer YouTube Analytics day series when yt-analytics.readonly is granted.
 * If Analytics API is missing/denied, fall back to Data API video + subscriber totals
 * so a connected channel still shows real views/likes/subscribers.
 */
export async function fetchYouTubeAnalytics(
  accessToken: string,
  opts: { startDay: string; endDay: string },
): Promise<YoutubeAnalyticsResult> {
  const metrics = "views,likes,comments,shares,estimatedMinutesWatched,subscribersGained,subscribersLost";
  const reportUrl = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  reportUrl.searchParams.set("ids", "channel==MINE");
  reportUrl.searchParams.set("startDate", opts.startDay);
  reportUrl.searchParams.set("endDate", opts.endDay);
  reportUrl.searchParams.set("metrics", metrics);
  reportUrl.searchParams.set("dimensions", "day");
  reportUrl.searchParams.set("sort", "day");
  const report = await youtubeJson<ReportBody>(accessToken, reportUrl);

  let daily: YoutubeDaily[] = [];
  if (report.ok) {
    daily = normalizeYoutubeDayReport(report.body);
  } else {
    const denied =
      report.status === 401 ||
      report.status === 403 ||
      /insufficient|scope|accessNotConfigured|ACCESS_TOKEN|youtubeAnalytics/i.test(report.text);
    // Data API fallback still needs youtube.readonly — do not pretend Analytics succeeded.
    if (!denied) {
      throw new Error(`YouTube Analytics HTTP ${report.status}: ${report.text.slice(0, 200)}`);
    }
  }

  const content = await fetchVideoContent(accessToken);
  const channel = await fetchChannelStats(accessToken);
  // Likes as a running counter only when every video is in the list (the channel's video count says so).
  const allVideos = channel?.videos !== undefined && content.length >= channel.videos;
  const likesNow = allVideos && content.every((c) => c.likes !== undefined) ? content.reduce((n, c) => n + (c.likes ?? 0), 0) : undefined;
  const live: YoutubeCounters = {
    ...(channel?.views !== undefined ? { lifetimeViews: channel.views } : {}),
    ...(likesNow !== undefined ? { lifetimeLikes: likesNow } : {}),
  };
  const lastReported = daily.filter((d) => d.views !== undefined).map((d) => d.day).sort().pop();
  let seed: YoutubeAnalyticsResult["seed"];
  if (report.ok && lastReported && lastReported < opts.endDay && live.lifetimeViews !== undefined) {
    const cum = await fetchCumulative(accessToken, lastReported);
    if (cum?.views !== undefined) {
      seed = { day: lastReported, lifetimeViews: cum.views, ...(live.lifetimeLikes !== undefined && cum.likes !== undefined ? { lifetimeLikes: cum.likes } : {}) };
    }
  }

  if (!daily.length && content.length) {
    const totals = content.reduce(
      (acc, c) => {
        if (c.views !== undefined) acc.views = (acc.views ?? 0) + c.views;
        if (c.likes !== undefined) acc.likes = (acc.likes ?? 0) + c.likes;
        if (c.comments !== undefined) acc.comments = (acc.comments ?? 0) + c.comments;
        return acc;
      },
      {} as MetricTotals,
    );
    if (Object.keys(totals).length) daily.push({ day: opts.endDay, ...totals });
  }

  if (channel && (channel.subscribers !== undefined || Object.keys(live).length)) {
    const today: YoutubeDaily & YoutubeCounters = {
      day: opts.endDay,
      ...(channel.subscribers !== undefined ? { followers: channel.subscribers } : {}),
      ...live,
    };
    const end = daily.find((d) => d.day === opts.endDay);
    if (end) Object.assign(end, today);
    else daily.push(today);
  }

  if (!daily.length && !content.length) {
    throw new Error(
      "YouTube returned no analytics. Enable YouTube Analytics API in Google Cloud, then Allow analytics again (needs yt-analytics.readonly).",
    );
  }

  return { daily, content, ...(seed ? { seed } : {}) };
}
