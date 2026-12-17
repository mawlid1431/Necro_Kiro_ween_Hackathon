"use client";

import { cn } from "@/lib/utils";
import React, { useRef } from "react";
import { motion } from "motion/react";
import { Loader2, Upload } from "lucide-react";
import { useDropzone } from "react-dropzone";

const mainVariant = {
  initial: { x: 0, y: 0 },
  animate: { x: 20, y: -20, opacity: 0.9 },
};

const secondaryVariant = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
};

export type FileUploadProps = {
  onChange?: (files: File[]) => void;
  /** HTML accept string, e.g. image/jpeg,video/mp4 */
  accept?: string;
  title?: string;
  hint?: string;
  busy?: boolean;
  /** 0–100 while uploading */
  progress?: number;
  disabled?: boolean;
  className?: string;
};

/** Drag-and-drop media picker (Aceternity motion, Necro tokens). Parent owns preview after upload. */
export function FileUpload({
  onChange,
  accept,
  title = "Upload file",
  hint = "Drag or drop here, or click to upload",
  busy = false,
  progress = 0,
  disabled = false,
  className,
}: FileUploadProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const locked = busy || disabled;

  const acceptMap = accept
    ? Object.fromEntries(
        accept
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((type) => [type, [] as string[]]),
      )
    : undefined;

  const handleFiles = (newFiles: File[]) => {
    if (locked || !newFiles.length) return;
    onChange?.(newFiles);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const { getRootProps, isDragActive } = useDropzone({
    multiple: false,
    noClick: true,
    disabled: locked,
    accept: acceptMap,
    onDrop: handleFiles,
  });

  return (
    <div
      className={cn(
        "w-full overflow-hidden rounded-xl border border-dashed border-line bg-surface-muted/40",
        isDragActive && "border-ecto-dim bg-ecto/10",
        locked && "opacity-70",
        className,
      )}
      {...getRootProps()}
    >
      <motion.div
        onClick={() => !locked && fileInputRef.current?.click()}
        whileHover={locked ? undefined : "animate"}
        className={cn("group/file relative block w-full p-8 sm:p-10", locked ? "cursor-wait" : "cursor-pointer")}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={accept}
          disabled={locked}
          onChange={(e) => handleFiles(Array.from(e.target.files || []))}
          className="hidden"
        />
        <div className="absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,white,transparent)]">
          <GridPattern />
        </div>
        <div className="relative z-20 flex flex-col items-center justify-center text-center">
          <p className="font-display text-base font-bold text-ink">{busy ? "Uploading…" : title}</p>
          <p className="mt-2 max-w-md text-meta text-subtle">{busy && progress > 0 ? `${progress}%` : hint}</p>
          {busy && progress > 0 ? (
            <span className="mt-4 h-1.5 w-48 overflow-hidden rounded-full bg-line" aria-hidden>
              <span className="block h-full bg-ecto-dim transition-[width]" style={{ width: `${progress}%` }} />
            </span>
          ) : null}
          <div className="relative mx-auto mt-8 w-full max-w-xl">
            <motion.div
              layoutId="necro-file-upload"
              variants={mainVariant}
              transition={{ type: "spring", stiffness: 300, damping: 20 }}
              className={cn(
                "relative z-40 mx-auto flex h-28 w-full max-w-[7.5rem] items-center justify-center rounded-xl border border-line bg-surface shadow-[var(--card-shadow)]",
                "group-hover/file:shadow-lg",
              )}
            >
              {busy ? (
                <Loader2 className="size-5 animate-spin text-ecto-ink" aria-hidden />
              ) : isDragActive ? (
                <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center gap-1 text-meta font-semibold text-ecto-ink">
                  Drop it
                  <Upload className="size-4" aria-hidden />
                </motion.p>
              ) : (
                <Upload className="size-5 text-ecto-ink" aria-hidden />
              )}
            </motion.div>
            <motion.div
              variants={secondaryVariant}
              className="absolute inset-0 z-30 mx-auto mt-0 flex h-28 w-full max-w-[7.5rem] items-center justify-center rounded-xl border border-dashed border-ecto-dim bg-transparent opacity-0"
            />
          </div>
        </div>
      </motion.div>
    </div>
  );
}

export function GridPattern() {
  const columns = 41;
  const rows = 11;
  return (
    <div className="flex shrink-0 scale-105 flex-wrap items-center justify-center gap-x-px gap-y-px bg-surface-muted">
      {Array.from({ length: rows }).map((_, row) =>
        Array.from({ length: columns }).map((_, col) => {
          const index = row * columns + col;
          return (
            <div
              key={`${col}-${row}`}
              className={cn(
                "flex h-10 w-10 shrink-0 rounded-[2px]",
                index % 2 === 0 ? "bg-surface" : "bg-surface shadow-[0px_0px_1px_3px_var(--color-page)_inset]",
              )}
            />
          );
        }),
      )}
    </div>
  );
}
