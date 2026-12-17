"use client";

import { Overview } from "@/components/home/Overview";
import { Analytics } from "@/components/home/Analytics";
import { AnalyticsBoundary } from "@/components/home/AnalyticsBoundary";
import { PageTabs } from "@/components/layout/PageTabs";
import { home as copy, labels } from "@/lib/copy";

/**
 * Dashboard: Home first (greeting + overview), Analytics on its own tab.
 * `?tab=analytics` opens Analytics; plain `/dashboard` is Home.
 * Uses PageTabs (same as Graveyard / Omens) so refresh keeps one stable layout.
 */
export function DashboardShell() {
  return (
    <PageTabs
      label={labels.home.themed}
      tabs={[
        { key: "home", label: copy.tabHome, content: <Overview /> },
        {
          key: "analytics",
          label: copy.tabAnalytics,
          content: (
            <AnalyticsBoundary>
              <Analytics />
            </AnalyticsBoundary>
          ),
        },
      ]}
    />
  );
}
