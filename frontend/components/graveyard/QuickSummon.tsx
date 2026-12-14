"use client";

import { useState, type FormEvent } from "react";
import { useAction } from "convex/react";
import { Link2, Plus } from "lucide-react";
import { api } from "@backend/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input, Notice } from "@/components/ui/field";
import { SummonDialog } from "@/components/graveyard/SummonDialog";
import { summon as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";

type Result = { tone: "ok" | "error" | "info"; text: string } | null;

/** Inline add box on the Graveyard: paste a website or feed link and press Enter. OPML import lives in the dialog. */
export function QuickSummon() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const summonFeed = useAction(api.feedsNode.summon);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await summonFeed({ url: url.trim() });
      if (r.status === "duplicate") setResult({ tone: "info", text: copy.duplicate });
      else {
        setResult({ tone: "ok", text: copy.summoned(r.title, r.itemCount) });
        setUrl("");
      }
    } catch (err) {
      setResult({ tone: "error", text: errorMessage(err, "That address did not return a feed.") });
    } finally {
      setBusy(false);
    }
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
      <div className="text-meta text-subtle">
        {copy.quickMore} <SummonDialog variant="link" />
      </div>
    </div>
  );
}
