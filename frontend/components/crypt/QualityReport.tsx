"use client";

import { useMemo, useState } from "react";
import { catchError } from "next/error";
import { useAction, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, ChevronDown, Info, Loader2, ShieldAlert, Sparkles, Wand2 } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import type { Id } from "@backend/convex/_generated/dataModel";
import type { ReviewedReport } from "@backend/convex/qualityNode";
import { checkPost, type QualityReport as Report } from "@backend/lib/quality/check";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/field";
import { quality as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";
import type { SocialPlatform, YouTubeOptions } from "@/lib/post";
import { cn } from "@/lib/utils";

/**
 * The quality check under a draft: rule-based scores for the text as it is being edited (with the article and the
 * real video facts from the server), an optional AI editor's review, and "Improve with AI" for a targeted edit.
 */
export function QualityReport(props: Parameters<typeof QualityPanel>[0]) {
  return (
    <QualityGuard>
      <QualityPanel {...props} />
    </QualityGuard>
  );
}

// A failing check (e.g. the backend not deployed yet) hides this panel only, never the whole page.
const QualityGuard = catchError(() => <p className="text-meta text-subtle">{copy.unavailable}</p>);

function QualityPanel({
  draftId,
  platform,
  text,
  hashtags,
  youtube,
  video,
  onRefined,
}: {
  draftId: Id<"drafts">;
  platform: SocialPlatform;
  text: string;
  hashtags: string[];
  youtube?: YouTubeOptions;
  /** YouTube: the video attached in the editor (null: none); left out, the saved one. */
  video?: Id<"_storage"> | null;
  onRefined?: (text: string) => void;
}) {
  const context = useQuery(api.quality.contextForDraft, { draftId, platform, ...(video !== undefined ? { video } : {}) });
  const review = useAction(api.qualityNode.review);
  const refine = useAction(api.qualityNode.refine);
  const [open, setOpen] = useState(false);
  const [ai, setAi] = useState<{ for: string; report: ReviewedReport } | null>(null);
  const [busy, setBusy] = useState<null | "review" | "refine">(null);
  const [error, setError] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<{ text: string; changes: string } | null>(null);

  const key = `${platform}|${text}|${hashtags.join(" ")}|${JSON.stringify(youtube ?? null)}|${video ?? ""}`;
  const rules = useMemo<Report | null>(
    () => (context === undefined ? null : checkPost({ platform, text, hashtags, youtube, link: context?.link, sourceText: context?.sourceText, media: context?.media })),
    [context, platform, text, hashtags, youtube],
  );
  // An AI review is for the exact text it read; after an edit the live rule-based report shows again.
  const report: ReviewedReport | null = ai && ai.for === key ? ai.report : rules;
  if (!report) return null;

  async function runReview() {
    setBusy("review");
    setError(null);
    try {
      setAi({ for: key, report: await review({ draftId, platform, text, hashtags, youtube, ...(video !== undefined ? { video } : {}) }) });
      setOpen(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function runRefine(how: string) {
    if (!how.trim()) return;
    setBusy("refine");
    setError(null);
    try {
      const r = await refine({ draftId, platform, text, instruction: how });
      setProposal({ text: r.text, changes: r.changes });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const tone = report.blocked ? "text-danger" : report.score >= 80 ? "text-ecto-ink" : "text-warn";
  const Icon = report.blocked ? ShieldAlert : report.score >= 80 ? CheckCircle2 : AlertTriangle;

  return (
    <section className="rounded-lg border border-line" aria-label={copy.heading}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-left text-meta">
        <Icon aria-hidden className={cn("size-4 shrink-0", tone)} />
        <span className="font-semibold text-ink">{copy.heading}</span>
        <span className={cn("font-bold tabular-nums", tone)}>{copy.score(report.score)}</span>
        <span className="truncate text-subtle">{report.summary}</span>
        <ChevronDown aria-hidden className={cn("ml-auto size-4 shrink-0 text-subtle transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-line px-3 py-3 text-meta">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {Object.entries(report.scores).map(([area, n]) => (
              <div key={area} className="rounded-md bg-surface-muted px-2 py-1.5">
                <p className="text-[0.7rem] text-subtle">{copy.areas[area] ?? area}</p>
                <p className={cn("font-bold tabular-nums", n < 60 ? "text-danger" : n < 85 ? "text-warn" : "text-ink")}>{n}</p>
              </div>
            ))}
          </div>
          {report.blocked ? <Notice tone="error">{copy.blocked}</Notice> : null}
          {context?.media?.inspecting ? <p className="text-subtle">{copy.inspecting}</p> : null}
          {report.issues.length ? (
            <ul className="flex flex-col gap-2">
              {report.issues.map((i, n) => (
                <li key={n} className="flex gap-2">
                  {i.severity === "critical" ? (
                    <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
                  ) : i.severity === "warning" ? (
                    <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
                  ) : (
                    <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-subtle" />
                  )}
                  <span>
                    <span className="font-semibold text-ink">{copy.severity[i.severity]}: </span>
                    {i.message} <span className="text-subtle">{i.fix}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {report.verdict ? <p className="italic text-copy">“{report.verdict}”</p> : null}
          <p className="text-[0.75rem] text-subtle">
            {report.aiNote ?? (report.checkedBy === "rules" ? copy.rulesOnly : copy.reviewedBy(report.checkedBy.replace(/^rules \+ /, "")))}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => void runReview()} disabled={!!busy || !text.trim()}>
              {busy === "review" ? <Loader2 aria-hidden className="animate-spin" /> : <Sparkles aria-hidden strokeWidth={1.75} />}
              {busy === "review" ? copy.reviewing : copy.aiReview}
            </Button>
          </div>

          {onRefined ? (
            <div className="flex flex-col gap-2 rounded-md bg-surface-muted p-2">
              <div className="flex flex-wrap gap-1">
                {copy.suggestions.map((s) => (
                  <button key={s} type="button" disabled={!!busy} onClick={() => void runRefine(s)} className="rounded-full border border-line bg-surface px-2 py-0.5 text-[0.75rem] hover:bg-surface-muted">
                    {s}
                  </button>
                ))}
              </div>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runRefine(instruction);
                }}
              >
                <input
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder={copy.refinePlaceholder}
                  maxLength={500}
                  aria-label={copy.refine}
                  className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1.5 text-body"
                />
                <Button size="sm" type="submit" disabled={!!busy || !instruction.trim()}>
                  {busy === "refine" ? <Loader2 aria-hidden className="animate-spin" /> : <Wand2 aria-hidden strokeWidth={1.75} />}
                  {busy === "refine" ? copy.refining : copy.refine}
                </Button>
              </form>
              {proposal ? (
                <div className="flex flex-col gap-2 rounded-md border border-line bg-surface p-2">
                  <p className="text-subtle">{proposal.changes}</p>
                  <p className="whitespace-pre-line text-copy">{proposal.text}</p>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => {
                        onRefined(proposal.text);
                        setProposal(null);
                      }}
                    >
                      {copy.apply}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setProposal(null)}>
                      {copy.discard}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
        </div>
      ) : null}
    </section>
  );
}
