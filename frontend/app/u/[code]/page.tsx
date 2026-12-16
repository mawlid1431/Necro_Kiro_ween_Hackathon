import { Suspense } from "react";
import { UploadLink } from "./UploadLink";

// Dynamic [code] + live Convex query: allow a blocking route (same pattern as /circle/[slug]).
export const instant = false;

export const metadata = { title: "Upload", robots: { index: false } };

/** One-tap upload for an MCP request_upload_link. */
export default function UploadLinkPage({ params }: { params: Promise<{ code: string }> }) {
  return (
    <Suspense
      fallback={
        <main
          style={{
            minHeight: "100dvh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#0B1020",
            color: "#94A3B8",
          }}
        >
          Loading…
        </main>
      }
    >
      <UploadLink params={params} />
    </Suspense>
  );
}
