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

export type YoutubeAnalyticsResult = { daily: YoutubeDaily[]; content: YoutubeContent[] };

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
  const reportRes = await fetch(reportUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(60_000),
  });
  const reportText = await reportRes.text();
  if (!reportRes.ok) {
    if (reportRes.status === 401 || reportRes.status === 403 || /insufficient|scope|accessNotConfigured|ACCESS_TOKEN/i.test(reportText)) {
      throw new Error(`YouTube analytics needs yt-analytics.readonly (and YouTube Analytics API enabled). Reconnect YouTube. (${reportText.slice(0, 160)})`);
    }
    throw new Error(`YouTube Analytics HTTP ${reportRes.status}: ${reportText.slice(0, 200)}`);
  }
  const reportBody = JSON.parse(reportText) as ReportBody;
  const daily = normalizeYoutubeDayReport(reportBody);

  const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
  searchUrl.searchParams.set("part", "snippet");
  searchUrl.searchParams.set("forMine", "true");
  searchUrl.searchParams.set("type", "video");
  searchUrl.searchParams.set("order", "viewCount");
  searchUrl.searchParams.set("maxResults", "15");
  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(60_000),
  });
  let content: YoutubeContent[] = [];
  if (searchRes.ok) {
    const searchBody = (await searchRes.json()) as { items?: { id?: { videoId?: string } }[] };
    const ids = (searchBody.items ?? []).map((it) => it.id?.videoId).filter((id): id is string => !!id);
    if (ids.length) {
      const videosUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
      videosUrl.searchParams.set("part", "snippet,statistics");
      videosUrl.searchParams.set("id", ids.join(","));
      const videosRes = await fetch(videosUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(60_000),
      });
      if (videosRes.ok) {
        const videosBody = (await videosRes.json()) as {
          items?: {
            id?: string;
            snippet?: { title?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } };
            statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
          }[];
        };
        content = normalizeYoutubeVideos(videosBody.items ?? []);
      }
    }
  }

  return { daily, content };
}
