"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Overview } from "@/components/home/Overview";
import { Analytics } from "@/components/home/Analytics";
import { home as copy } from "@/lib/copy";
import { cn } from "@/lib/utils";

/** Home stays as it is; Analytics is an extra tab on the same Dashboard. */
export function DashboardShell() {
  const params = useSearchParams();
  const tab = params.get("tab") === "analytics" ? "analytics" : "home";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2 border-b border-line pb-3" role="tablist" aria-label="Dashboard">
        <Link
          href="/dashboard"
          role="tab"
          aria-selected={tab === "home"}
          className={cn(
            "rounded-md px-3 py-1.5 text-meta font-semibold transition-colors",
            tab === "home" ? "bg-ecto/25 text-ecto-ink" : "text-subtle hover:text-ink",
          )}
        >
          {copy.tabHome}
        </Link>
        <Link
          href="/dashboard?tab=analytics"
          role="tab"
          aria-selected={tab === "analytics"}
          className={cn(
            "rounded-md px-3 py-1.5 text-meta font-semibold transition-colors",
            tab === "analytics" ? "bg-ecto/25 text-ecto-ink" : "text-subtle hover:text-ink",
          )}
        >
          {copy.tabAnalytics}
        </Link>
      </div>
      {tab === "analytics" ? <Analytics /> : <Overview />}
    </div>
  );
}
