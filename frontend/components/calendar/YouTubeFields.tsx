"use client";

import { useId, useState } from "react";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { youtubeFields as copy } from "@/lib/copy";
import { cleanYouTubeTags, YOUTUBE_TAGS_MAX_CHARS, YOUTUBE_TITLE_MAX, youtubeTagsLength, type YouTubeOptions, type YouTubePrivacy } from "@/lib/post";
import { cn } from "@/lib/utils";

export const emptyYouTube = (): YouTubeOptions => ({ title: "", privacy: "public", madeForKids: false, short: false });

/**
 * The details YouTube needs on top of the caption (which becomes the description): title, who can watch,
 * the made-for-kids answer YouTube requires, and whether to post it as a Short.
 * Shared by the composer and the Edit dialog in Witching Hour.
 */
export function YouTubeFields({ value, onChange, note }: { value: YouTubeOptions; onChange: (v: YouTubeOptions) => void; note?: boolean }) {
  const ids = useId();
  const set = (patch: Partial<YouTubeOptions>) => onChange({ ...value, ...patch });
  const left = YOUTUBE_TITLE_MAX - [...value.title].length;
  // Typed as text ("ai, rss, open web") so commas survive while typing; stored as a clean list.
  const [rawTags, setRawTags] = useState(() => (value.tags ?? []).join(", "));
  const tagsLeft = YOUTUBE_TAGS_MAX_CHARS - youtubeTagsLength(value.tags ?? []);

  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <legend className="flex items-center gap-1.5 px-1 text-meta font-bold">
        <PlatformIcon platform="youtube" brand className="size-4" /> {copy.heading}
      </legend>

      <label className="flex flex-col gap-1 text-meta" htmlFor={`${ids}-title`}>
        <span className="flex justify-between">
          <span className="font-semibold text-ink">{copy.title}</span>
          <span className={cn("text-[0.75rem]", left < 0 ? "font-semibold text-danger" : "text-subtle")}>{left}</span>
        </span>
        <input
          id={`${ids}-title`}
          value={value.title}
          onChange={(e) => set({ title: e.target.value })}
          placeholder={copy.titlePlaceholder}
          className="rounded-md border border-line bg-surface px-2 py-2 text-body"
        />
      </label>

      <label className="flex flex-col gap-1 text-meta" htmlFor={`${ids}-tags`}>
        <span className="flex justify-between">
          <span className="font-semibold text-ink">{copy.tags}</span>
          <span className={cn("text-[0.75rem]", tagsLeft < 0 ? "font-semibold text-danger" : "text-subtle")}>{tagsLeft}</span>
        </span>
        <input
          id={`${ids}-tags`}
          value={rawTags}
          onChange={(e) => {
            setRawTags(e.target.value);
            set({ tags: cleanYouTubeTags(e.target.value) });
          }}
          placeholder={copy.tagsPlaceholder}
          className="rounded-md border border-line bg-surface px-2 py-2 text-body"
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-meta" htmlFor={`${ids}-privacy`}>
          <span className="font-semibold text-ink">{copy.privacy}</span>
          <select
            id={`${ids}-privacy`}
            value={value.privacy}
            onChange={(e) => set({ privacy: e.target.value as YouTubePrivacy })}
            className="rounded-md border border-line bg-surface px-2 py-2 text-body"
          >
            {(Object.keys(copy.privacyOptions) as YouTubePrivacy[]).map((p) => (
              <option key={p} value={p}>
                {copy.privacyOptions[p]}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-col gap-1 text-meta" role="radiogroup" aria-labelledby={`${ids}-kids`}>
          <span id={`${ids}-kids`} className="font-semibold text-ink">
            {copy.madeForKids}
          </span>
          <div className="flex gap-4 py-2">
            <label className="flex items-center gap-1.5">
              <input type="radio" name={`${ids}-kids`} checked={!value.madeForKids} onChange={() => set({ madeForKids: false })} /> No
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" name={`${ids}-kids`} checked={value.madeForKids} onChange={() => set({ madeForKids: true })} /> Yes
            </label>
          </div>
        </div>
      </div>
      <p className="-mt-2 text-[0.75rem] text-subtle">{copy.madeForKidsHint}</p>

      <label className="flex items-start gap-2 text-meta">
        <input type="checkbox" checked={!!value.short} onChange={(e) => set({ short: e.target.checked })} className="mt-1" />
        <span>
          <span className="block font-semibold text-ink">{copy.short}</span>
          <span className="text-subtle">{copy.shortHint}</span>
        </span>
      </label>

      {note === false ? null : (
        <p className="text-[0.75rem] text-subtle">
          {copy.descriptionNote} {copy.auditNote}
        </p>
      )}
    </fieldset>
  );
}
