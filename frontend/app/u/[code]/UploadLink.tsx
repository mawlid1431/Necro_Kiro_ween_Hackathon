"use client";

import { use, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "@backend/convex/_generated/api";

/** One-tap upload for an MCP request_upload_link: no sign-in; the code is the secret. */
export function UploadLink({ params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = use(params);
  const code = raw.trim().toLowerCase();
  const link = useQuery(api.mcpUploadLink.publicGet, { code });
  const ticketForCode = useAction(api.mcpUploadLinkNode.ticketForCode);
  const registerForCode = useAction(api.mcpUploadLinkNode.registerForCode);
  const [pct, setPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function onFile(file: File | null) {
    if (!file || !link || link.status === "expired" || link.status === "done") return;
    setError(null);
    setBusy(true);
    setPct(0);
    try {
      const ticket = await ticketForCode({ code, contentType: file.type || "video/mp4", size: file.size });
      const send = (url: string, fields: Record<string, string>) =>
        new Promise<void>((resolve, reject) => {
          const form = new FormData();
          for (const [k, v] of Object.entries(fields)) form.append(k, v);
          form.append("file", file);
          const xhr = new XMLHttpRequest();
          xhr.open("POST", url);
          xhr.upload.onprogress = (e) => e.lengthComputable && setPct(Math.round((e.loaded / e.total) * 90));
          xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Upload failed. Try again.")));
          xhr.onerror = () => reject(new Error("Upload failed. Check your connection."));
          xhr.send(form);
        });
      let publicId = ticket.publicId;
      try {
        await send(ticket.url, ticket.fields);
      } catch (e) {
        // Cloudinary refused it: the same file goes to the ImageKit fallback.
        if (!ticket.fallback) throw e;
        setPct(0);
        await send(ticket.fallback.url, ticket.fallback.fields);
        publicId = ticket.fallback.publicId;
      }
      await registerForCode({ code, publicId, resourceType: ticket.resourceType });
      setPct(100);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  if (link === undefined) {
    return (
      <main style={shell}>
        <p style={{ color: "#94A3B8" }}>Loading…</p>
      </main>
    );
  }
  if (link === null) {
    return (
      <main style={shell}>
        <h1 style={h1}>Link not found</h1>
        <p style={p}>Ask the assistant for a new upload link.</p>
      </main>
    );
  }
  if (link.status === "expired") {
    return (
      <main style={shell}>
        <h1 style={h1}>Link expired</h1>
        <p style={p}>Ask the assistant for a new upload link.</p>
      </main>
    );
  }
  if (link.status === "done" || done) {
    return (
      <main style={shell}>
        <h1 style={h1}>Uploaded</h1>
        <p style={p}>You can close this tab. The assistant will continue on its own.</p>
      </main>
    );
  }

  const accept =
    link.kind === "image"
      ? "image/jpeg,image/png"
      : link.kind === "video"
        ? "video/mp4,video/quicktime,video/webm"
        : "video/mp4,video/quicktime,video/webm,image/jpeg,image/png";
  const label = link.kind === "image" ? "Choose a photo" : "Choose a video";

  return (
    <main style={shell}>
      <h1 style={h1}>Upload for Necro</h1>
      <p style={p}>{link.kind === "image" ? "Pick a JPG or PNG (up to 8 MB)." : "Pick an MP4, MOV or WebM (up to 100 MB)."}</p>
      <label
        style={{
          ...drop,
          opacity: busy ? 0.6 : 1,
          pointerEvents: busy ? "none" : "auto",
        }}
      >
        <input
          type="file"
          accept={accept}
          style={{ display: "none" }}
          disabled={busy}
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
        />
        {busy ? `Uploading… ${pct}%` : label}
      </label>
      {busy && (
        <div style={{ marginTop: 16, height: 6, background: "#1E293B", borderRadius: 99, overflow: "hidden", width: "100%", maxWidth: 360 }}>
          <div style={{ width: `${pct}%`, height: "100%", background: "#5EEAD4", transition: "width 0.2s" }} />
        </div>
      )}
      {error && <p style={{ color: "#F87171", marginTop: 16 }}>{error}</p>}
    </main>
  );
}

const shell: React.CSSProperties = {
  minHeight: "100dvh",
  margin: 0,
  padding: "48px 24px",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  background: "linear-gradient(160deg, #020617 0%, #0B1020 50%, #111827 100%)",
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
  color: "#F8FAFC",
};
const h1: React.CSSProperties = { fontSize: 28, fontWeight: 700, margin: "0 0 8px" };
const p: React.CSSProperties = { color: "#94A3B8", margin: "0 0 24px", textAlign: "center", maxWidth: 360 };
const drop: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: "100%",
  maxWidth: 360,
  minHeight: 160,
  border: "2px dashed #334155",
  borderRadius: 16,
  background: "#0F172A",
  cursor: "pointer",
  fontSize: 18,
  fontWeight: 600,
};
