"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { Overview } from "@/components/home/Overview";
import { Analytics } from "@/components/home/Analytics";
import { AnalyticsBoundary } from "@/components/home/AnalyticsBoundary";

/**
 * One Dashboard page: live Analytics first, then the existing Home overview.
 * `?tab=analytics` (old links) just scrolls to the analytics block.
 */
export function DashboardShell() {
  const params = useSearchParams();

  useEffect(() => {
    if (params.get("tab") !== "analytics") return;
    const el = document.getElementById("analytics");
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [params]);

  return (
    <div className="flex flex-col gap-10">
      <AnalyticsBoundary>
        <Analytics embedded />
      </AnalyticsBoundary>
      <Overview />
    </div>
  );
}
