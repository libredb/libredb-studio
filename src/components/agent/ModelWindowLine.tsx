"use client";

import React, { useEffect, useState } from "react";
import { type ModelWindow, WINDOW_NOT_LOADED_SENTENCE, windowSentence } from "@/lib/agent/context/window/model-window";
import type { AgentRunStatus } from "@/lib/agent/types";
import { appFetch } from "@/lib/config/base-path";
import { isRecord } from "@/lib/is-record";
import { logger } from "@/lib/logger";

/** What `GET /api/agent/window` answers a person; `asked` is an administrator's and is not drawn. */
type WindowAnswer = { readonly model: string } & ({ readonly window: ModelWindow } | { readonly notLoaded: true });

const isWindowAnswer = (body: unknown): body is WindowAnswer =>
  isRecord(body) && typeof body.model === "string" && (isRecord(body.window) || body.notLoaded === true);

const UNREADABLE = "The context window could not be read.";

/**
 * Which model answers, and under it how many tokens it is served with and who said so (#3883).
 *
 * The sentences are `windowSentence`'s. The answer is read when the panel opens and again whenever the run in front of
 * the person changes its state (`readAgainOn`): a question can load a model that had no window before it, and a server
 * can be restarted with another one.
 */
export function ModelWindowLine({ readAgainOn }: { readonly readAgainOn: AgentRunStatus }) {
  const [answer, setAnswer] = useState<WindowAnswer | "unreadable" | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function read(): Promise<void> {
      let next: WindowAnswer | "unreadable" = "unreadable";
      try {
        const response = await appFetch("/api/agent/window");
        const body: unknown = await response.json();
        if (response.ok && isWindowAnswer(body)) next = body;
      } catch (error) {
        logger.debug("The model's context window could not be read", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!cancelled) setAnswer(next);
    }

    void read();
    return () => {
      cancelled = true;
    };
  }, [readAgainOn]);

  if (answer === null) return null;
  return (
    <div className="px-3 py-1.5 border-b border-hairline shrink-0 text-[0.625rem] text-fg-muted">
      {answer !== "unreadable" && (
        <p data-testid="agent-model" className="break-words">
          Model: {answer.model}
        </p>
      )}
      <p data-testid="agent-model-window">{sentenceOf(answer)}</p>
    </div>
  );
}

function sentenceOf(answer: WindowAnswer | "unreadable"): string {
  if (answer === "unreadable") return UNREADABLE;
  return "window" in answer ? windowSentence(answer.window) : WINDOW_NOT_LOADED_SENTENCE;
}
