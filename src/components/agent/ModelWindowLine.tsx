import React, { useEffect, useRef, useState } from "react";
import { WINDOW_NOT_LOADED_SENTENCE, windowSentence } from "@/lib/agent/context/window/model-window";
import { windowRangeSentence } from "@/lib/agent/context/window/ranges";
import type { ModelWindowView, WindowAnswer } from "./use-model-window";

const UNREADABLE = "The context window could not be read.";
const CHECKING = "Reading the window again.";

/** The sentence about a window that is too small, for the control it disables to name as its reason. */
export const WINDOW_NOTICE_ID = "agent-window-notice";

/**
 * Which model answers, how many tokens it is served with and who said so (#3883), and, under the size the agent is tested
 * with, a standing line with the repair (#3884).
 *
 * What a press of "Check again" found is announced from a region of its own, which stays mounted and is empty until
 * then. `onRoomRestored` is called when that press found a window the agent starts in: the button is gone by then, and
 * the focus with it.
 */
export function ModelWindowLine({
  view,
  onRoomRestored,
}: {
  readonly view: ModelWindowView;
  readonly onRoomRestored: () => void;
}) {
  const { answer, tooSmall, checking } = view;
  /**
   * How often the person pressed, and the last press whose result was seen. The effect reads the count of its own render:
   * one that belongs to the render before a press can run after it, and must not take that press for answered.
   */
  const [presses, setPresses] = useState(0);
  const settled = useRef(0);

  useEffect(() => {
    if (checking || settled.current === presses) return;
    settled.current = presses;
    if (!tooSmall) onRoomRestored();
  }, [presses, checking, tooSmall, onRoomRestored]);

  const checkAgain = (): void => {
    if (checking) return;
    setPresses((count) => count + 1);
    view.checkAgain();
  };

  return (
    <>
      {answer !== null && <WindowAnswerLine answer={answer} view={view} onCheckAgain={checkAgain} />}
      <output className="sr-only">
        {presses > 0 && answer !== null && (checking ? CHECKING : (noticeOf(answer) ?? sentenceOf(answer)))}
      </output>
    </>
  );
}

interface AnswerProps<Answer> {
  readonly answer: Answer;
  readonly view: ModelWindowView;
  readonly onCheckAgain: () => void;
}

function WindowAnswerLine({ answer, view, onCheckAgain }: AnswerProps<WindowAnswer | "unreadable">) {
  return (
    <div className="px-3 py-1.5 border-b border-hairline shrink-0 text-[0.625rem] text-fg-muted">
      {answer !== "unreadable" && (
        <p data-testid="agent-model" className="break-words">
          Model: {answer.model}
        </p>
      )}
      <p data-testid="agent-model-window">{sentenceOf(answer)}</p>
      {answer !== "unreadable" && <WindowNotice answer={answer} view={view} onCheckAgain={onCheckAgain} />}
    </div>
  );
}

function sentenceOf(answer: WindowAnswer | "unreadable"): string {
  if (answer === "unreadable") return UNREADABLE;
  return "window" in answer ? windowSentence(answer.window) : WINDOW_NOT_LOADED_SENTENCE;
}

/** The sentence of a window under the tested size; null for every other answer. */
function noticeOf(answer: WindowAnswer | "unreadable"): string | null {
  return answer !== "unreadable" && "window" in answer ? windowRangeSentence(answer.window) : null;
}

function WindowNotice({ answer, view, onCheckAgain }: AnswerProps<WindowAnswer>) {
  const sentence = noticeOf(answer);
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
            // Not `disabled`, which would drop the focus of the person who pressed it.
            aria-disabled={view.checking}
            onClick={onCheckAgain}
            className="shrink-0 px-1.5 py-0.5 rounded text-brand-bright hover:bg-fill transition-colors aria-disabled:opacity-40"
          >
            Check again
          </button>
        )}
      </div>
    </div>
  );
}
