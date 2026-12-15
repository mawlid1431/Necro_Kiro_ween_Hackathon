"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAction, useMutation } from "convex/react";
import { CalendarClock, ExternalLink, Film, Loader2, Save, Send, Sparkles, X as XIcon } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import type { Id } from "@backend/convex/_generated/dataModel";
import type { ConnectionView, PostState } from "@backend/convex/social";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { YouTubeFields } from "@/components/calendar/YouTubeFields";
import { suggestedTime, toLocalInput } from "@/components/crypt/ScheduleControl";
import { QualityReport } from "@/components/crypt/QualityReport";
import { Button } from "@/components/ui/button";
import { Notice, Textarea } from "@/components/ui/field";
import { ModelBadge } from "@/components/ui/model-badge";
import { connectors as names, resurrect as rcopy, youtubeResurrect as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";
import { finalPost, POST_LIMITS, postLength, youtubeOptionsError, type YouTubeOptions } from "@/lib/post";
import { MAX_VIDEO, uploadFile, VIDEO_ACCEPT } from "@/lib/upload";
import { cn } from "@/lib/utils";

export type YouTubeDraftView = {
  _id: Id<"drafts">;
  text: string;
  hashtags: string[];
  ghost: boolean;
  model?: string;
  youtube?: {
    title: string;
    tags: string[];
    thumbnailIdea?: string;
    videoId?: Id<"_storage">;
    videoUrl?: string;
    privacy?: "public" | "unlisted" | "private";
    madeForKids?: boolean;
    short?: boolean;
  };
};

/**
 * Resurrect → YouTube. Necro writes the title, description, tags and a thumbnail idea; an article is not a video,
 * so the user attaches the video file. Saved on the article's YouTube draft, then posted or scheduled from it.
 */
export function YouTubeResurrect({
  itemId,
  draft,
  link,
  conn,
  state,
  onDirty,
}: {
  itemId: Id<"items">;
  draft: YouTubeDraftView | undefined;
  link?: string;
  conn: ConnectionView | undefined;
  state: PostState | undefined;
  onDirty: (dirty: boolean) => void;
}) {
  const raise = useAction(api.aiNode.raiseYouTube);
  const update = useMutation(api.drafts.update);
  const queue = useMutation(api.social.queueYouTubeDraft);
  const generateUploadUrl = useMutation(api.social.generateUploadUrl);
  const registerUpload = useMutation(api.social.registerUpload);

  const fileInput = useRef<HTMLInputElement>(null);
  const [raising, setRaising] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [description, setDescription] = useState(draft?.text ?? "");
  const [meta, setMeta] = useState<YouTubeOptions>(() => fromDraft(draft));
  const [video, setVideo] = useState<{ id?: Id<"_storage">; url?: string }>({ id: draft?.youtube?.videoId, url: draft?.youtube?.videoUrl });
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState(() => toLocalInput(suggestedTime()));
  const [minWhen] = useState(() => toLocalInput(Date.now() + 2 * 60_000));
  const [busy, setBusy] = useState<null | "save" | "now" | "later">(null);

  // A fresh draft from the server (written again, or first written) replaces the local copy.
  const draftKey = draft?._id;
  useEffect(() => {
    setDescription(draft?.text ?? "");
    setMeta(fromDraft(draft));
    setVideo({ id: draft?.youtube?.videoId, url: draft?.youtube?.videoUrl });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the draft itself changes
  }, [draftKey]);

  const dirty =
    !!draft &&
    (description !== draft.text ||
      meta.title !== (draft.youtube?.title ?? "") ||
      (meta.tags ?? []).join(",") !== (draft.youtube?.tags ?? []).join(",") ||
      meta.privacy !== (draft.youtube?.privacy ?? "public") ||
      meta.madeForKids !== (draft.youtube?.madeForKids ?? false) ||
      !!meta.short !== !!draft.youtube?.short ||
      video.id !== draft.youtube?.videoId);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  async function write() {
    setRaising(true);
    setError(null);
    try {
      await raise({ itemId });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRaising(false);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!VIDEO_ACCEPT.includes(file.type) || file.size > MAX_VIDEO) return setError(copy.badVideo);
    setUploading(true);
    setProgress(0);
    try {
      const url = await generateUploadUrl({});
      const { storageId } = await uploadFile(url, file, setProgress);
      const r = await registerUpload({ storageId });
      setVideo({ id: storageId, url: r.url ?? URL.createObjectURL(file) });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function save(): Promise<boolean> {
    if (!draft) return false;
    try {
      await update({
        draftId: draft._id,
        text: description,
        hashtags: draft.hashtags,
        youtube: {
          title: meta.title,
          tags: meta.tags ?? [],
          thumbnailIdea: draft.youtube?.thumbnailIdea,
          videoId: video.id,
          privacy: meta.privacy,
          madeForKids: meta.madeForKids,
          short: !!meta.short,
        },
      });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  }

  async function act(kind: "save" | "now" | "later") {
    if (!draft) return;
    setBusy(kind);
    setError(null);
    setFlash(null);
    try {
      if (!(await save())) return;
      if (kind === "save") return setFlash("saved");
      const r = await queue({ draftId: draft._id, at: kind === "later" ? new Date(when).getTime() : undefined });
      setScheduling(false);
      setFlash(kind === "later" ? (r.mode === "auto" ? "scheduled" : "reminder") : r.mode === "auto" ? "sending" : "reminder");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  if (!draft) {
    return (
      <div className="flex flex-col gap-3 rounded-lg border border-line p-4">
        <p className="flex items-center gap-2 font-semibold text-ink">
          <PlatformIcon platform="youtube" brand className="size-5" /> {copy.introTitle}
        </p>
        <p className="text-meta text-subtle">{copy.introBody}</p>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button className="self-start" onClick={() => void write()} disabled={raising}>
          {raising ? <Loader2 aria-hidden className="animate-spin" /> : <Sparkles aria-hidden strokeWidth={1.75} />}
          {raising ? copy.writing : copy.write}
        </Button>
      </div>
    );
  }

  const post = finalPost("youtube", description, draft.hashtags, link);
  const total = postLength("youtube", post);
  const over = total > POST_LIMITS.youtube;
  const angle = /[<>]/.test(description);
  const metaError = youtubeOptionsError(meta);
  const ready = !!conn?.connected && conn.status !== "expired" && !conn.needsReconnect;
  const locked = !!state?.posted || !!state?.pending;
  const blocked = over || angle || !!metaError || !video.id || uploading || locked;

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_minmax(0,22rem)]">
      <div className="flex min-w-0 flex-col gap-4">
        {draft.ghost ? <Notice>{rcopy.template}: {rcopy.templateHint}</Notice> : null}
        <ModelBadge model={draft.model} />

        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-meta font-bold">
            <Film aria-hidden className="size-4" strokeWidth={1.75} /> {copy.videoHeading}
          </h3>
          {video.url ? (
            <div className="flex flex-wrap items-start gap-3">
              <video src={video.url} controls preload="metadata" className="max-h-56 w-auto max-w-full rounded-md border border-line bg-black sm:max-w-[70%]" />
              <div className="flex flex-col gap-1">
                <Button size="sm" variant="secondary" onClick={() => fileInput.current?.click()} disabled={uploading || locked}>
                  {copy.replaceVideo}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setVideo({})} disabled={uploading || locked}>
                  <XIcon aria-hidden /> {copy.removeVideo}
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={uploading}
              className="flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-line px-4 py-6 text-meta text-subtle transition-colors hover:bg-surface-muted"
            >
              {uploading ? <Loader2 aria-hidden className="size-6 animate-spin" /> : <Film aria-hidden className="size-6" />}
              <span className="font-semibold text-ink">{uploading ? copy.uploading(progress) : copy.attachVideo}</span>
              {uploading && progress > 0 ? (
                <span className="h-1.5 w-48 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                  <span className="block h-full bg-ecto transition-[width]" style={{ width: `${progress}%` }} />
                </span>
              ) : null}
              <span>{copy.videoRules}</span>
            </button>
          )}
          <input ref={fileInput} type="file" accept={VIDEO_ACCEPT.join(",")} className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
          {!video.id ? <Notice>{copy.needsVideo}</Notice> : null}
        </section>

        <YouTubeFields key={draft._id} value={meta} onChange={setMeta} note={false} />

        <section className="flex flex-col gap-2">
          <h3 className="text-meta font-bold">{copy.description}</h3>
          <Textarea aria-label={copy.description} value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-48" />
          <div className="flex flex-wrap items-center gap-2 text-meta">
            <span className={cn("font-semibold", over ? "text-danger" : "text-subtle")}>
              {total} / {POST_LIMITS.youtube}
            </span>
            {draft.hashtags.length ? <span className="text-subtle">{copy.hashtagsAdded(draft.hashtags.join(" "))}</span> : null}
            {link && !description.includes(link) ? <span className="text-subtle">{copy.sourceAdded}</span> : null}
          </div>
          {angle ? <Notice tone="error">{copy.noAngles}</Notice> : null}
        </section>

        {draft.youtube?.thumbnailIdea ? (
          <section className="rounded-md bg-surface-muted p-3 text-meta">
            <p className="font-semibold text-ink">{copy.thumbnailIdea}</p>
            <p className="text-copy">{draft.youtube.thumbnailIdea}</p>
            <p className="mt-1 text-[0.75rem] text-subtle">{copy.thumbnailNote}</p>
          </section>
        ) : null}

        {state?.posted ? (
          <Notice tone="ok">
            <span className="inline-flex flex-wrap items-center gap-2">
              {rcopy.alreadyPosted(names.names.youtube, new Date(state.posted.at))}
              {state.posted.url ? (
                <a href={state.posted.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                  {rcopy.viewPost} <ExternalLink aria-hidden className="size-3.5" />
                </a>
              ) : null}
            </span>
          </Notice>
        ) : state?.pending ? (
          <Notice>
            <span className="inline-flex flex-wrap items-center gap-2">
              {state.pending.status === "posting" ? rcopy.goingOut(names.names.youtube) : rcopy.alreadyWaiting(names.names.youtube, new Date(state.pending.at))}
              <Link href="/calendar" className="underline">
                {rcopy.openWitching}
              </Link>
            </span>
          </Notice>
        ) : null}

        {!ready ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-muted px-3 py-2 text-meta">
            <PlatformIcon platform="youtube" brand className="size-4" />
            <span className="font-semibold">{conn?.connected ? rcopy.reconnect(names.names.youtube) : copy.connectFirst}</span>
            <Button asChild variant="link" size="sm" className="ml-auto h-auto p-0">
              <Link href="/settings#connections">{rcopy.openConnectors}</Link>
            </Button>
          </div>
        ) : null}

        <QualityReport draftId={draft._id} platform="youtube" text={description} hashtags={draft.hashtags} youtube={meta} video={video.id ?? null} onRefined={setDescription} />

        {flash ? <Notice tone="ok">{copy.flash[flash as keyof typeof copy.flash]}</Notice> : null}
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void act("now")} disabled={blocked || !ready || !!busy}>
            {busy === "now" ? <Loader2 aria-hidden className="animate-spin" /> : <Send aria-hidden strokeWidth={1.75} />}
            {rcopy.postNow(names.names.youtube)}
          </Button>
          <Button variant="secondary" onClick={() => setScheduling((s) => !s)} disabled={blocked || !!busy}>
            <CalendarClock aria-hidden strokeWidth={1.75} /> {copy.scheduleForLater}
          </Button>
          <Button variant="ghost" onClick={() => void act("save")} disabled={!dirty || !!busy || !!metaError || over || angle}>
            {busy === "save" ? <Loader2 aria-hidden className="animate-spin" /> : <Save aria-hidden strokeWidth={1.75} />}
            {copy.save}
          </Button>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void write()} disabled={raising || locked}>
            {raising ? copy.writing : copy.writeAgain}
          </Button>
        </div>
        {scheduling ? (
          <div className="flex flex-wrap items-end gap-2 rounded-md border border-line p-3">
            <label className="flex flex-col gap-1 text-meta font-semibold">
              {copy.when}
              <input type="datetime-local" value={when} min={minWhen} onChange={(e) => setWhen(e.target.value)} className="rounded-md border border-line bg-surface px-2 py-2 text-body" />
            </label>
            <Button size="sm" onClick={() => void act("later")} disabled={!!busy || !when}>
              {busy === "later" ? <Loader2 aria-hidden className="animate-spin" /> : <CalendarClock aria-hidden strokeWidth={1.75} />}
              {ready ? copy.schedule : copy.scheduleReminder}
            </Button>
          </div>
        ) : null}
        {metaError && meta.title ? <Notice>{metaError}</Notice> : null}
      </div>

      <div className="min-w-0">
        <p className="mb-2 text-overline font-bold tracking-[0.12em] text-subtle uppercase">{rcopy.preview}</p>
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          {video.url ? (
            <video src={video.url} muted preload="metadata" className={cn("w-full bg-black object-contain", meta.short ? "aspect-[9/16] max-h-96" : "aspect-video")} />
          ) : (
            <div className={cn("grid w-full place-items-center bg-surface-muted text-meta text-subtle", meta.short ? "aspect-[9/16] max-h-96" : "aspect-video")}>{copy.noVideoYet}</div>
          )}
          <div className="flex flex-col gap-1 p-3">
            <p className="line-clamp-2 font-semibold text-ink">{meta.title || copy.untitled}</p>
            <p className="text-[0.75rem] text-subtle">
              {conn?.name ?? names.names.youtube} · {copy.privacyLabel[meta.privacy]}
              {meta.short ? " · Short" : ""}
            </p>
            <p className="line-clamp-4 text-meta whitespace-pre-line text-copy">{post}</p>
            {meta.tags?.length ? <p className="text-[0.75rem] text-subtle">{meta.tags.map((t) => `#${t.replace(/\s+/g, "")}`).join(" ")}</p> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function fromDraft(d: YouTubeDraftView | undefined): YouTubeOptions {
  return {
    title: d?.youtube?.title ?? "",
    privacy: d?.youtube?.privacy ?? "public",
    madeForKids: d?.youtube?.madeForKids ?? false,
    short: d?.youtube?.short ?? false,
    tags: d?.youtube?.tags ?? [],
  };
}
