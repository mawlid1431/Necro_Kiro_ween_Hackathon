"use client";

import { useState } from "react";
import { CalendarClock, CheckCircle2, Loader2, Send, XCircle } from "lucide-react";
import { PlatformIcon } from "@/components/brand/PlatformIcon";
import { suggestedTime, toLocalInput } from "@/components/crypt/ScheduleControl";
import { Button } from "@/components/ui/button";
import { bulk as copy, connectors as names } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";
import type { SocialPlatform } from "@/lib/post";
import { cn } from "@/lib/utils";

export type BulkEntry = {
  platform: SocialPlatform;
  /** Why it cannot be scheduled at all (no draft, already posted, too long, no video), or null. */
  blocked: string | null;
  /** Why it cannot be posted right now (not connected, needs TikTok's choices), or null. */
  nowBlocked: string | null;
};

type Result = { platform: SocialPlatform; ok: boolean; message: string };

/**
 * Pick any of the platforms (Select all / Clear, or one by one), then post them all now or schedule them all for one
 * time. Each platform goes out through its own normal path, so every check still applies; results show per platform.
 */
export function BulkPublish({
  entries,
  act,
}: {
  entries: BulkEntry[];
  act: (kind: "now" | "later", platform: SocialPlatform, at?: number) => Promise<string>;
}) {
  const [selected, setSelected] = useState<Set<SocialPlatform>>(new Set());
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState(() => toLocalInput(suggestedTime()));
  const [minWhen] = useState(() => toLocalInput(Date.now() + 2 * 60_000));
  const [busy, setBusy] = useState<null | "now" | "later">(null);
  const [results, setResults] = useState<Result[]>([]);

  const usable = entries.filter((e) => !e.blocked).map((e) => e.platform);
  const chosen = [...selected].filter((p) => usable.includes(p));
  const nowReady = chosen.filter((p) => !entries.find((e) => e.platform === p)?.nowBlocked);

  const toggle = (p: SocialPlatform) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  async function run(kind: "now" | "later") {
    const list = kind === "now" ? nowReady : chosen;
    if (!list.length) return;
    setBusy(kind);
    setResults([]);
    const at = kind === "later" ? new Date(when).getTime() : undefined;
    const out: Result[] = [];
    // One by one, so the hourly cap and "one post, once" are checked against each post that just went in.
    for (const p of list) {
      try {
        out.push({ platform: p, ok: true, message: await act(kind, p, at) });
      } catch (e) {
        out.push({ platform: p, ok: false, message: errorMessage(e) });
      }
      setResults([...out]);
    }
    if (kind === "now") {
      for (const p of chosen.filter((x) => !list.includes(x))) {
        out.push({ platform: p, ok: false, message: entries.find((e) => e.platform === p)?.nowBlocked ?? "" });
      }
      setResults([...out]);
    }
    setSelected(new Set(out.filter((r) => !r.ok).map((r) => r.platform)));
    setScheduling(false);
    setBusy(null);
  }

  return (
    <section aria-label={copy.heading} className="mb-4 flex flex-col gap-3 rounded-lg border border-line bg-surface-muted/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-meta font-bold text-ink">{copy.heading}</h3>
        <span className="text-meta text-subtle">{copy.selected(chosen.length)}</span>
        <div className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(usable))} disabled={!usable.length || chosen.length === usable.length}>
            {copy.selectAll}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} disabled={!chosen.length}>
            {copy.clear}
          </Button>
        </div>
      </div>
      <ul className="flex flex-wrap gap-2">
        {entries.map((e) => {
          const on = selected.has(e.platform) && !e.blocked;
          return (
            <li key={e.platform}>
              <label
                title={e.blocked ?? e.nowBlocked ?? undefined}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-meta font-semibold transition-colors",
                  on ? "border-ecto-dim bg-surface text-ink" : "border-line bg-surface/60 text-subtle",
                  e.blocked && "cursor-not-allowed opacity-50",
                )}
              >
                <input type="checkbox" className="accent-[var(--color-ecto-ink)]" checked={on} disabled={!!e.blocked} onChange={() => toggle(e.platform)} />
                <PlatformIcon platform={e.platform} brand={on} className="size-4" />
                {names.names[e.platform]}
                {e.blocked ? <span className="font-normal">· {e.blocked}</span> : null}
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void run("now")} disabled={!nowReady.length || !!busy}>
          {busy === "now" ? <Loader2 aria-hidden className="animate-spin" /> : <Send aria-hidden strokeWidth={1.75} />}
          {copy.postNow(nowReady.length)}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setScheduling((s) => !s)} disabled={!chosen.length || !!busy}>
          <CalendarClock aria-hidden strokeWidth={1.75} /> {copy.schedule(chosen.length)}
        </Button>
        <span className="text-[0.75rem] text-subtle">{copy.unsaved}</span>
      </div>
      {scheduling ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-meta font-semibold">
            {copy.when}
            <input type="datetime-local" value={when} min={minWhen} onChange={(e) => setWhen(e.target.value)} className="rounded-md border border-line bg-surface px-2 py-2 text-body" />
          </label>
          <Button size="sm" onClick={() => void run("later")} disabled={!!busy || !when}>
            {busy === "later" ? <Loader2 aria-hidden className="animate-spin" /> : <CalendarClock aria-hidden strokeWidth={1.75} />}
            {busy === "later" ? copy.working : copy.confirm}
          </Button>
        </div>
      ) : null}
      {results.length ? (
        <ul aria-live="polite" aria-label={copy.results} className="flex flex-col gap-1 text-meta">
          {results.map((r) => (
            <li key={r.platform} className="flex items-start gap-2">
              {r.ok ? <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-ecto-ink" /> : <XCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />}
              <span>
                <span className="font-semibold">{names.names[r.platform]}:</span> {r.message}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
