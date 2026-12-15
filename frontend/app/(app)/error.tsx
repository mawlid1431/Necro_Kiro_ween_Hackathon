"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/field";
import { appError as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-16">
      <h1 className="font-display text-2xl">{copy.title}</h1>
      <Notice tone="error">{errorMessage(error)}</Notice>
      <div className="flex gap-2">
        <Button onClick={() => retry()}>{copy.retry}</Button>
        <Button variant="secondary" onClick={() => window.location.reload()}>
          {copy.reload}
        </Button>
      </div>
    </main>
  );
}
