import { useCallback, useEffect, useState } from "react";
import type { ModelWindow } from "@/lib/agent/context/window/model-window";
import { windowRange } from "@/lib/agent/context/window/ranges";
import type { AgentRunStatus } from "@/lib/agent/types";
import { appFetch } from "@/lib/config/base-path";
import { isRecord } from "@/lib/is-record";
import { logger } from "@/lib/logger";

/** What `GET /api/agent/window` answers a person; `asked` is an administrator's and is not drawn. */
export type WindowAnswer = {
  readonly model: string;
  /** What to change, present while the window is smaller than the agent is tested with. */
  readonly fix?: string;
} & ({ readonly window: ModelWindow } | { readonly notLoaded: true });

const isWindowAnswer = (body: unknown): body is WindowAnswer =>
  isRecord(body) && typeof body.model === "string" && (isRecord(body.window) || body.notLoaded === true);

export interface ModelWindowView {
  /** The latest answer, `unreadable` when it could not be read, and null before the first one. */
  readonly answer: WindowAnswer | "unreadable" | null;
  /** The window is known, and the agent does not start in one of its size. A drive refuses it too, in the same words. */
  readonly tooSmall: boolean;
  readonly checking: boolean;
  readonly checkAgain: () => void;
}

async function readAnswer(): Promise<WindowAnswer | "unreadable"> {
  try {
    const response = await appFetch("/api/agent/window");
    const body: unknown = await response.json();
    if (response.ok && isWindowAnswer(body)) return body;
  } catch (error) {
    logger.debug("The model's context window could not be read", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return "unreadable";
}

/**
 * The window of the configured model, as the server read it (#3883).
 *
 * It is read when the panel opens, when the person asks for it, and again whenever the run in front of them changes its
 * state (`readAgainOn`): a question can load a model that had no window before it, and a server can be restarted with
 * another one.
 */
export function useModelWindow(readAgainOn: AgentRunStatus): ModelWindowView {
  const [answer, setAnswer] = useState<ModelWindowView["answer"]>(null);
  /** How often the person asked, and the ask that was answered last. */
  const [asks, setAsks] = useState(0);
  const [answeredAsk, setAnsweredAsk] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void readAnswer().then((next) => {
      if (cancelled) return;
      setAnswer(next);
      setAnsweredAsk(asks);
    });
    return () => {
      cancelled = true;
    };
  }, [readAgainOn, asks]);

  return {
    answer,
    tooSmall:
      answer !== null &&
      answer !== "unreadable" &&
      "window" in answer &&
      windowRange(answer.window.total) === "too-small",
    checking: answeredAsk !== asks,
    checkAgain: useCallback(() => setAsks((count) => count + 1), []),
  };
}
