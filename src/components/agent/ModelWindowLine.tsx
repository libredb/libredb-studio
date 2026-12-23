import React from "react";
import { WINDOW_NOT_LOADED_SENTENCE, windowSentence } from "@/lib/agent/context/window/model-window";
import { windowRangeSentence } from "@/lib/agent/context/window/ranges";
import type { ModelWindowView, WindowAnswer } from "./use-model-window";

const UNREADABLE = "The context window could not be read.";

/** The sentence about a window that is too small, for the control it disables to name as its reason. */
export const WINDOW_NOTICE_ID = "agent-window-notice";

/**
 * Which model answers, how many tokens it is served with and who said so (#3883), and, under the size the agent is tested
 * with, a standing line with the repair (#3884).
 */
export function ModelWindowLine({ view }: { readonly view: ModelWindowView }) {
  const { answer } = view;
  if (answer === null) return null;
  return (
    <div className="px-3 py-1.5 border-b border-hairline shrink-0 text-[0.625rem] text-fg-muted">
      {answer !== "unreadable" && (
        <p data-testid="agent-model" className="break-words">
          Model: {answer.model}
        </p>
      )}
      <p data-testid="agent-model-window">{sentenceOf(answer)}</p>
      {answer !== "unreadable" && <WindowNotice answer={answer} view={view} />}
    </div>
  );
}

function sentenceOf(answer: WindowAnswer | "unreadable"): string {
  if (answer === "unreadable") return UNREADABLE;
  return "window" in answer ? windowSentence(answer.window) : WINDOW_NOT_LOADED_SENTENCE;
}

function WindowNotice({ answer, view }: { readonly answer: WindowAnswer; readonly view: ModelWindowView }) {
  const sentence = "window" in answer ? windowRangeSentence(answer.window) : null;
  if (sentence === null) return null;
  return (
    <div data-testid="agent-window-notice" className="mt-1.5 text-xs text-warning-bright">
      <p id={WINDOW_NOTICE_ID}>{sentence}</p>
      <div className="mt-1 flex items-start justify-between gap-2">
        <details data-testid="agent-window-fix" className="min-w-0">
          <summary className="cursor-pointer text-fg-secondary">How to fix it</summary>
          <p className="mt-0.5 break-words text-fg-secondary">{answer.fix}</p>
        </details>
        {view.tooSmall && (
          <button
            type="button"
            data-testid="agent-window-check"
            disabled={view.checking}
            onClick={view.checkAgain}
            className="shrink-0 px-1.5 py-0.5 rounded text-brand-bright hover:bg-fill transition-colors disabled:opacity-40"
          >
            Check again
          </button>
        )}
      </div>
    </div>
  );
}
