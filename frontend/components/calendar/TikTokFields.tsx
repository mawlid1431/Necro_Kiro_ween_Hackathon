"use client";

import { useEffect, useId, useState } from "react";
import { useAction } from "convex/react";
import { api } from "@backend/convex/_generated/api";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { tiktokFields as copy } from "@/lib/copy";
import type { TikTokPrivacy, TikTokVideoOptions } from "@/lib/post";
import type { TikTokCreator } from "@backend/lib/social/providers";

/** What the creator picks on the post screen. `privacyLevel` starts empty: TikTok forbids a default audience. */
export type TikTokChoice = Omit<TikTokVideoOptions, "privacyLevel" | "consentAt"> & { privacyLevel: TikTokPrivacy | ""; disclose: boolean };

export const emptyTikTok = (): TikTokChoice => ({
  privacyLevel: "",
  allowComments: false,
  allowDuet: false,
  allowStitch: false,
  disclose: false,
  yourBrand: false,
  brandedContent: false,
  aiGenerated: false,
});

/** The saved choices back into the form (Edit dialog). */
export const fromTikTok = (o: TikTokVideoOptions): TikTokChoice => ({ ...o, disclose: o.yourBrand || o.brandedContent });

/** Why the post button must stay off, or null. */
export function tiktokChoiceError(v: TikTokChoice): string | null {
  if (!v.privacyLevel) return copy.who;
  if (v.disclose && !v.yourBrand && !v.brandedContent) return copy.pickOne;
  if (v.brandedContent && v.privacyLevel === "SELF_ONLY") return copy.brandedPrivate;
  return null;
}

/** The choices as the backend saves them. Pressing Post or Schedule under TikTok's consent line is the consent. */
export function toTikTok(v: TikTokChoice): TikTokVideoOptions | undefined {
  if (!v.privacyLevel) return undefined;
  const commercial = v.disclose;
  return {
    privacyLevel: v.privacyLevel,
    allowComments: v.allowComments,
    allowDuet: v.allowDuet,
    allowStitch: v.allowStitch,
    yourBrand: commercial && v.yourBrand,
    brandedContent: commercial && v.brandedContent,
    aiGenerated: v.aiGenerated,
    consentAt: Date.now(),
  };
}

/**
 * The post screen TikTok's Content Sharing Guidelines require for a video: the creator's name, an audience picked from
 * the options their account allows (no default), interactions that start off (and stay off when the account turned
 * them off), the commercial-content disclosure, an AI-generated label, and the consent line above the post button.
 */
export function TikTokFields({ value, onChange, videoSeconds }: { value: TikTokChoice; onChange: (v: TikTokChoice) => void; videoSeconds?: number }) {
  const ids = useId();
  const load = useAction(api.socialNode.tiktokCreator);
  const [creator, setCreator] = useState<TikTokCreator | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    load({})
      .then((c) => live && setCreator(c))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [load]);
  const set = (patch: Partial<TikTokChoice>) => onChange({ ...value, ...patch });

  const box = "flex flex-col gap-3 rounded-lg border border-line p-3 text-meta";
  const legend = (
    <legend className="flex items-center gap-1.5 px-1 text-meta font-bold">
      <PlatformIcon platform="tiktok" brand className="size-4" /> {copy.heading}
    </legend>
  );
  if (failed) return <fieldset className={box}>{legend}<p className="text-danger">{copy.loadFailed}</p></fieldset>;
  if (creator === undefined) return <fieldset className={box}>{legend}<p className="text-subtle">{copy.loading}</p></fieldset>;
  if (creator === null) return <fieldset className={box}>{legend}<p className="text-subtle">{copy.notConnected}</p></fieldset>;

  const options = (creator.privacyOptions.length ? creator.privacyOptions : Object.keys(copy.privacy)) as TikTokPrivacy[];
  const interactions = [
    { key: "allowComments", label: copy.comments, off: creator.commentDisabled },
    { key: "allowDuet", label: copy.duet, off: creator.duetDisabled },
    { key: "allowStitch", label: copy.stitch, off: creator.stitchDisabled },
  ] as const;
  const tooLong = creator.maxVideoDuration && videoSeconds && videoSeconds > creator.maxVideoDuration;

  return (
    <fieldset className={box}>
      {legend}
      <p className="font-semibold text-ink">{copy.postingAs(creator.nickname || creator.username || "TikTok")}</p>
      {tooLong ? <p className="font-semibold text-danger">{copy.tooLong(creator.maxVideoDuration!)}</p> : null}

      <label className="flex flex-col gap-1" htmlFor={`${ids}-who`}>
        <span className="font-semibold text-ink">{copy.who}</span>
        <select
          id={`${ids}-who`}
          value={value.privacyLevel}
          onChange={(e) => set({ privacyLevel: e.target.value as TikTokPrivacy })}
          className="rounded-md border border-line bg-surface px-2 py-2 text-body"
        >
          <option value="" disabled>
            {copy.choose}
          </option>
          {options.map((o) => (
            <option key={o} value={o} disabled={o === "SELF_ONLY" && value.brandedContent}>
              {copy.privacy[o] ?? o}
            </option>
          ))}
        </select>
      </label>

      <div className="flex flex-col gap-1">
        <span className="font-semibold text-ink">{copy.allow}</span>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {interactions.map((i) => (
            <label key={i.key} className={i.off ? "flex items-center gap-1.5 text-subtle" : "flex items-center gap-1.5"}>
              <input type="checkbox" disabled={i.off} checked={!i.off && value[i.key]} onChange={(e) => set({ [i.key]: e.target.checked })} />
              {i.label} {i.off ? copy.offForAccount : null}
            </label>
          ))}
        </div>
      </div>

      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={value.disclose} onChange={(e) => set({ disclose: e.target.checked, ...(e.target.checked ? {} : { yourBrand: false, brandedContent: false }) })} />
        <span>
          <span className="block font-semibold text-ink">{copy.disclose}</span>
          <span className="text-subtle">{copy.discloseHint}</span>
        </span>
      </label>
      {value.disclose ? (
        <div className="ml-6 flex flex-col gap-2">
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={value.yourBrand} onChange={(e) => set({ yourBrand: e.target.checked })} />
            <span>
              <span className="block font-semibold text-ink">{copy.yourBrand}</span>
              <span className="text-subtle">{copy.yourBrandHint}</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={value.brandedContent}
              onChange={(e) => set({ brandedContent: e.target.checked, ...(e.target.checked && value.privacyLevel === "SELF_ONLY" ? { privacyLevel: "" } : {}) })}
            />
            <span>
              <span className="block font-semibold text-ink">{copy.branded}</span>
              <span className="text-subtle">{copy.brandedHint}</span>
            </span>
          </label>
          {!value.yourBrand && !value.brandedContent ? <p className="text-danger">{copy.pickOne}</p> : null}
        </div>
      ) : null}

      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={value.aiGenerated} onChange={(e) => set({ aiGenerated: e.target.checked })} />
        <span>
          <span className="block font-semibold text-ink">{copy.ai}</span>
          <span className="text-subtle">{copy.aiHint}</span>
        </span>
      </label>

      <p className="text-subtle">
        {copy.agree}{" "}
        {value.disclose && value.brandedContent ? (
          <>
            <a href={copy.brandedLink} target="_blank" rel="noreferrer" className="underline">
              {copy.brandedPolicy}
            </a>{" "}
            {copy.and}{" "}
          </>
        ) : null}
        <a href={copy.musicLink} target="_blank" rel="noreferrer" className="underline">
          {copy.music}
        </a>
        .
      </p>
      <p className="text-[0.75rem] text-subtle">{copy.auditNote}</p>
    </fieldset>
  );
}
