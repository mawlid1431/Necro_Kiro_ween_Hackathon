"use client";

import { useState, type FormEvent } from "react";
import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { Link2, Plus } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input, Notice } from "@/components/ui/field";
import { SummonDialog } from "@/components/graveyard/SummonDialog";
import { summon as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";

type Result = { tone: "ok" | "error" | "info"; text: string; suggestions?: string[] } | null;

/** The other feeds the server found (on success) or recommends instead (on failure). */
function suggestionsOf(err: unknown): string[] {
  const data = err instanceof ConvexError ? (err.data as { suggestions?: unknown }) : null;
  return Array.isArray(data?.suggestions) ? data.suggestions.filter((s): s is string => typeof s === "string").slice(0, 4) : [];
}

const shortUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "");

/** Inline add box on the Graveyard: paste a website or feed link and press Enter. OPML import lives in the dialog. */
export function QuickSummon() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const summonFeed = useAction(api.feedsNode.summon);

  async function add(target: string) {
    setBusy(true);
    setResult(null);
    try {
      const r = await summonFeed({ url: target });
      if (r.status === "duplicate") setResult({ tone: "info", text: copy.duplicate });
      else {
        setResult({ tone: "ok", text: copy.summoned(r.title, r.itemCount), suggestions: r.alternatives });
        setUrl("");
      }
    } catch (err) {
      setResult({ tone: "error", text: errorMessage(err, "That address did not return a feed."), suggestions: suggestionsOf(err) });
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (url.trim()) void add(url.trim());
  }

  return (
    <div className="flex flex-col gap-2">
      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="quick-summon-url" className="sr-only">
          {copy.urlLabel}
        </label>
        <div className="relative flex-1">
          <Link2 aria-hidden strokeWidth={1.75} className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <Input
            id="quick-summon-url"
            type="text"
            inputMode="url"
            autoComplete="url"
            maxLength={2000}
            placeholder={copy.quickPlaceholder}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={busy}
            className="pl-9"
          />
        </div>
        <Button type="submit" disabled={busy || !url.trim()}>
          <Plus aria-hidden strokeWidth={1.75} />
          {busy ? copy.working : copy.quickSubmit}
        </Button>
      </form>
      {result ? <Notice tone={result.tone}>{result.text}</Notice> : null}
      {result?.suggestions?.length ? (
        <div className="flex flex-wrap items-center gap-2 text-meta">
          <span className="text-subtle">{result.tone === "ok" ? copy.alsoOnSite : copy.tryInstead}</span>
          {result.suggestions.map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => void add(s)}
              title={s}
              className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-line bg-surface px-3 py-1 font-semibold text-ink transition-colors hover:border-ecto-dim hover:bg-ecto/10 disabled:opacity-50"
            >
              <Plus aria-hidden className="size-3.5 shrink-0" /> <span className="truncate">{shortUrl(s)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="text-meta text-subtle">
        {copy.quickMore} <SummonDialog variant="link" />
      </div>
    </div>
  );
}
