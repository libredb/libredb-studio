import { renderProse } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import type { EarlierQuestions } from "./conversation-turns";
import {
  BUTTONS,
  EARLIER_NOT_SENT,
  EARLIER_OTHER_DATABASE,
  EARLIER_ROWS,
  EARLIER_UNREAD,
  modelLine,
  showName,
  stepLine,
  summaryLine,
} from "./copy";
import { Fold } from "./Fold";
import { Quoted } from "./Notice";
import { QueryText } from "./QueryCard";
import type { AgentTurn, AgentTurnResult, AgentTurnStep } from "./turn";

/** What stands under a step's line: a query that has no card of its own, and the words of whoever refused it. */
function StepBody({ step }: { readonly step: AgentTurnStep }) {
  switch (step.kind) {
    case "schema":
    case "schema-unread":
    case "looked-up":
      return null;
    case "schema-part-unread":
      return <Quoted>{step.reason}</Quoted>;
    case "noted":
      return <Quoted>{step.detail}</Quoted>;
    case "text":
      return <div className="mt-1 space-y-1 break-words">{renderProse(step.text, { size: "reading" })}</div>;
    case "plans-compared":
      return <QueryText statement={step.statement} />;
    case "read":
      return (
        <>
          {step.outcome !== "done" && step.statement !== null && <QueryText statement={step.statement} />}
          {step.message !== null && <Quoted>{step.message}</Quoted>}
        </>
      );
  }
}

const EARLIER: Readonly<Record<EarlierQuestions, string | null>> = {
  none: null,
  unknown: null,
  sent: EARLIER_ROWS,
  "not-sent": EARLIER_NOT_SENT,
  repointed: EARLIER_OTHER_DATABASE,
  unread: EARLIER_UNREAD,
};

/** The one line under an answer that says what was read, and opens the steps, the model and the window it used. */
export function StepsLine({
  turn,
  earlier,
  onShow,
}: {
  readonly turn: AgentTurn;
  /** What the model was given of the questions before this one. */
  readonly earlier: EarlierQuestions;
  /** Shows the rows of a result that is not open. Left out where the host has nowhere to show them. */
  readonly onShow?: (result: AgentTurnResult) => void;
}) {
  const { steps, model, noun, opened } = turn;
  const summary = summaryLine(turn);
  if (steps.length === 0 && model === null) return <p className="py-1 text-xs text-fg-tertiary">{summary}</p>;

  return (
    <Fold label={summary}>
      <ul className="space-y-1.5 pb-1 text-xs text-fg-secondary">
        {steps.map((step, index) => {
          const line = stepLine(step, noun);
          const result = step.kind === "read" ? step.result : null;
          const shows = result !== null && result.correlationId !== opened?.correlationId;
          return (
            // The list only grows, so a step keeps its place.
            <li key={index}>
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words">{line}</span>
                {shows && onShow !== undefined && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-my-1 h-6 px-2 text-xs"
                    aria-label={showName(line)}
                    onClick={() => onShow(result)}
                  >
                    {BUTTONS.show}
                  </Button>
                )}
              </div>
              <StepBody step={step} />
            </li>
          );
        })}
        {EARLIER[earlier] !== null && <li>{EARLIER[earlier]}</li>}
        {model !== null && <li className="break-words">{modelLine(model)}</li>}
      </ul>
    </Fold>
  );
}
