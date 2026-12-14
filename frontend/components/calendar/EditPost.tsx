"use client";

import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Loader2, Save } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import type { TimelineEntry } from "@backend/convex/social";
import { CaptionStyles } from "@/components/calendar/CaptionStyles";
import { emptyYouTube, YouTubeFields } from "@/components/calendar/YouTubeFields";
import { fromTikTok, TikTokFields, tiktokChoiceError, toTikTok, type TikTokChoice } from "@/components/calendar/TikTokFields";
import { toLocalInput } from "@/components/crypt/ScheduleControl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Notice, Textarea } from "@/components/ui/field";
import { connectors as names, editPost as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";
import { POST_LIMITS, postLength, youtubeOptionsError, type YouTubeOptions } from "@/lib/post";

/**
 * Edit a scheduled post you made in the composer or through an AI assistant: caption, YouTube or TikTok details and time.
 * Saving a TikTok video post re-confirms its choices under TikTok's consent line (consent covers the exact caption).
 * Saved with social.editScheduled, which rebuilds the whole post (every account) with the same checks as a new one,
 * duplicates included.
 */
export function EditPost({ entry, open, onOpenChange }: { entry: TimelineEntry; open: boolean; onOpenChange: (o: boolean) => void }) {
  const editScheduled = useMutation(api.social.editScheduled);
  const captionInput = useRef<HTMLTextAreaElement>(null);
  const [caption, setCaption] = useState(entry.text ?? entry.post);
  const [youtube, setYouTube] = useState<YouTubeOptions>(() => ({ ...emptyYouTube(), ...entry.youtube }));
  const [tiktok, setTikTok] = useState<TikTokChoice | null>(() => (entry.tiktok ? fromTikTok(entry.tiktok) : null));
  const [when, setWhen] = useState(() => toLocalInput(entry.at));
  const [minWhen] = useState(() => toLocalInput(Date.now() + 2 * 60_000));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const isYouTube = entry.platform === "youtube";
  const isTikTokVideo = entry.platform === "tiktok" && !!entry.tiktok;
  const tooLong = postLength(entry.platform, caption.trim()) > POST_LIMITS[entry.platform];
  const youtubeError = isYouTube ? youtubeOptionsError(youtube) : null;
  const tiktokError = isTikTokVideo && tiktok ? tiktokChoiceError(tiktok) : null;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const at = new Date(when).getTime();
      await editScheduled({
        publishId: entry._id,
        text: caption !== (entry.text ?? entry.post) ? caption : undefined,
        at: at !== entry.at ? at : undefined,
        youtube: isYouTube ? youtube : undefined,
        tiktok: isTikTokVideo && tiktok ? toTikTok(tiktok) : undefined,
      });
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={copy.title} description={copy.body} className="max-w-2xl">
      {saved ? (
        <div className="flex flex-col gap-3">
          <Notice tone="ok">{copy.saved}</Notice>
          <div className="flex justify-end">
            <Button onClick={() => onOpenChange(false)}>{copy.close}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {entry.imageUrl ? (
            entry.mediaType === "video" ? (
              <video src={entry.imageUrl} controls preload="metadata" className="max-h-48 w-auto max-w-[60%] rounded-md border border-line bg-black" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- the user's own uploaded image
              <img src={entry.imageUrl} alt="" className="max-h-40 w-auto max-w-[50%] rounded-md border border-line object-contain" />
            )
          ) : null}

          <section className="flex flex-col gap-2">
            <h3 className="text-meta font-bold">{copy.caption}</h3>
            <CaptionStyles textarea={captionInput} value={caption} onChange={setCaption} />
            <Textarea ref={captionInput} aria-label={copy.caption} value={caption} onChange={(e) => setCaption(e.target.value)} className="min-h-32" />
            <p className={tooLong ? "text-meta font-semibold text-danger" : "text-meta text-subtle"}>
              {postLength(entry.platform, caption.trim())} / {POST_LIMITS[entry.platform]}
            </p>
          </section>

          {isYouTube ? <YouTubeFields value={youtube} onChange={setYouTube} /> : null}
          {isTikTokVideo && tiktok ? <TikTokFields value={tiktok} onChange={setTikTok} /> : null}

          <label className="flex flex-col gap-1 text-meta">
            <span className="font-bold">{copy.when}</span>
            <input
              type="datetime-local"
              value={when}
              min={minWhen}
              onChange={(e) => setWhen(e.target.value)}
              className="w-fit rounded-md border border-line bg-surface px-2 py-1.5 text-body"
            />
          </label>

          {tooLong ? <Notice tone="error">{copy.tooLong(names.names[entry.platform])}</Notice> : null}
          {youtubeError ? <Notice>{youtubeError}</Notice> : null}
          {tiktokError ? <Notice>{tiktokError}</Notice> : null}
          {error ? <Notice tone="error">{error}</Notice> : null}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              {copy.close}
            </Button>
            <Button onClick={() => void save()} disabled={saving || tooLong || !!youtubeError || !!tiktokError || !(caption.trim() || entry.imageUrl)}>
              {saving ? <Loader2 aria-hidden className="animate-spin" /> : <Save aria-hidden strokeWidth={1.75} />}
              {saving ? copy.saving : copy.save}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
