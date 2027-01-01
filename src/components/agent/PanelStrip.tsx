import { PanelRightOpen } from "lucide-react";
import { useState } from "react";
import type { ShownTurn } from "./conversation-turns";
import { answerReady, BUTTONS, NAMES, NO_ANSWER, WORKING } from "./copy";
import type { AgentSide } from "./use-agent-side";

const endedRun = (last: ShownTurn | undefined): string | null =>
  last === undefined || last.turn.state === "working" ? null : last.turn.runId;

/** What the last question is at, or null where its end was on the screen already or is no news of this page. */
function newsOf(last: ShownTurn | undefined, seenRun: string | null): string | null {
  if (last === undefined) return null;
  if (last.turn.state === "working") return WORKING;
  if (!last.endedHere || last.turn.runId === seenRun) return null;
  return last.turn.state === "answered" ? answerReady(null) : NO_ANSWER;
}

/** What stands in the place of a hidden panel: its name, what became of the question it was asked, and the way back. */
export function PanelStrip({
  side: { onHiddenChange, toggle },
  last,
}: {
  readonly side: AgentSide;
  readonly last?: ShownTurn;
}) {
  // The strip is there only while the panel is not, so what had ended before it came was seen.
  const [seenRun] = useState(() => endedRun(last));
  const news = newsOf(last, seenRun);
  const label = news === null ? BUTTONS.showPanel : `${BUTTONS.showPanel}. ${news}`;
  return (
    <section aria-label={NAMES.panel} data-testid="agent-strip" className="h-full border-l border-hairline bg-surface">
      <output className="sr-only" data-testid="agent-status">
        {news}
      </output>
      <button
        ref={toggle}
        type="button"
        aria-label={label}
        title={label}
        className="flex size-full flex-col items-center gap-2 pt-2.5 text-xs text-fg-secondary hover:bg-fill hover:text-fg focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
        onClick={() => onHiddenChange(false)}
      >
        <PanelRightOpen aria-hidden strokeWidth={1.5} className="size-4 shrink-0" />
        <span className="font-medium [writing-mode:vertical-rl]">{NAMES.panel}</span>
        {news !== null && (
          <>
            <span
              aria-hidden
              className={`size-2 shrink-0 rounded-full bg-brand-bright ${news === WORKING ? "animate-pulse motion-reduce:animate-none" : ""}`}
            />
            <span className="[writing-mode:vertical-rl]">{news}</span>
          </>
        )}
      </button>
    </section>
  );
}
