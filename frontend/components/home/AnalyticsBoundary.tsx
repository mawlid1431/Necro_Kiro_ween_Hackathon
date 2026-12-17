"use client";

import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { analytics as copy } from "@/lib/copy";
import { errorMessage } from "@/lib/errors";

type Props = { children: ReactNode };
type State = { error: string | null };

/** Keeps the rest of Dashboard alive if analytics queries/sync throw. */
export class AnalyticsBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: errorMessage(error) };
  }

  render() {
    if (this.state.error) {
      return (
        <section
          id="analytics"
          className="scroll-mt-24 rounded-2xl border border-line bg-surface p-5 shadow-[var(--card-shadow)]"
        >
          <h2 className="font-display text-h3 font-bold">{copy.title}</h2>
          <p className="mt-2 text-meta text-danger">{this.state.error}</p>
          <Button size="sm" className="mt-3" onClick={() => this.setState({ error: null })}>
            {copy.refresh}
          </Button>
        </section>
      );
    }
    return this.props.children;
  }
}
