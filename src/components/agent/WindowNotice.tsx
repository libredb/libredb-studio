import { TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ModelWindow, WINDOW_NOT_LOADED_SENTENCE, windowSentence } from "@/lib/agent/context/window/model-window";
import { windowRangeSentence } from "@/lib/agent/context/window/ranges";
import { READING_WINDOW, WINDOW_UNREADABLE } from "./copy";
import { ACTIONS, HOW_TO_FIX } from "./failure-copy";
import { Fold } from "./Fold";
import type { ModelWindowView } from "./use-model-window";

/** The window the server read, null while there is none to speak of. */
export const windowOf = ({ answer }: ModelWindowView): ModelWindow | null =>
  answer !== null && answer !== "unreadable" && "window" in answer ? answer.window : null;

/** What is known of a window that was not read, so that it is never shown as a number. */
export function unreadWindow({ answer }: ModelWindowView): string | null {
  if (answer === "unreadable") return WINDOW_UNREADABLE;
  return answer !== null && "notLoaded" in answer ? WINDOW_NOT_LOADED_SENTENCE : null;
}

/** What a press of "Check again" found. */
function foundBy(view: ModelWindowView): string {
  const window = windowOf(view);
  return window === null ? (unreadWindow(view) ?? "") : (windowRangeSentence(window) ?? windowSentence(window));
}

/**
 * A window under the tested size, with its repair, above the box (#3884). Under the size the agent starts in nothing
 * can be sent, and the window can be read again.
 *
 * What a press found is said from a region of its own, which stays when the notice goes. `onRoom` is called when that
 * press found a window the agent starts in and nobody took the focus elsewhere: the button is gone by then.
 */
export function WindowNotice({
  id,
  view,
  onRoom,
}: {
  /** Named by the box and by Send as the reason why nothing can be sent. */
  readonly id: string;
  readonly view: ModelWindowView;
  readonly onRoom: () => void;
}) {
  const { answer, tooSmall, checking } = view;
  const [asked, setAsked] = useState(false);
  const awaited = useRef(false);
  const window = windowOf(view);
  const sentence = window === null ? null : windowRangeSentence(window);
  const fix = answer === null || answer === "unreadable" ? undefined : answer.fix;

  useEffect(() => {
    if (!awaited.current || checking) return;
    awaited.current = false;
    // The button that had the focus is off the page, so the page itself has it, unless the person went elsewhere.
    if (!tooSmall && document.activeElement === document.body) onRoom();
  }, [checking, tooSmall, onRoom]);

  return (
    <>
      <output className="sr-only" data-testid="agent-window-status">
        {asked && (checking ? READING_WINDOW : foundBy(view))}
      </output>
      {sentence !== null && (
        <div data-testid="agent-window-notice" className="space-y-1 border-t border-hairline px-3 py-2">
          <div className="flex items-start gap-1.5 text-xs text-fg">
            <TriangleAlert aria-hidden strokeWidth={1.5} className="mt-px size-3.5 shrink-0 text-warning-bright" />
            <p id={id} className="min-w-0 break-words">
              {sentence}
            </p>
          </div>
          <div className="flex items-start justify-between gap-2">
            {fix !== undefined && (
              <Fold label={HOW_TO_FIX}>
                <p className="break-words text-xs text-fg-secondary">{fix}</p>
              </Fold>
            )}
            {tooSmall && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs aria-disabled:opacity-50"
                // Not `disabled`, which would drop the focus of the person who pressed it.
                aria-disabled={checking}
                onClick={() => {
                  if (checking) return;
                  awaited.current = true;
                  setAsked(true);
                  view.checkAgain();
                }}
              >
                {ACTIONS["check-again"]}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
