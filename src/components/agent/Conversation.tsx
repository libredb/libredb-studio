import { ArrowDown } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Button } from "@/components/ui/button";
import type { ConversationShown } from "./conversation-turns";
import { BUTTONS, NAMES, READING_CONVERSATION } from "./copy";
import type { AgentActions } from "./Notice";
import type { ResultRows } from "./result-rows";
import { Turn, type TurnHost } from "./Turn";
import type { AgentTurn } from "./turn-types";
import { useFollowEnd } from "./use-follow-end";
import { useSpokenStatus } from "./use-spoken-status";

/**
 * The newest answers read their rows by themselves. Reading rows counts against the same limit as asking questions, so
 * a long conversation that is opened again must not spend it.
 */
const READS_ROWS = 3;

const NO_ACTIONS = {};

/** Whether the question ended with something to correct, whatever the rule that judged it says of it. */
const isAnswer = ({ state, failure }: AgentTurn): boolean =>
  state !== "working" && state !== "stopped" && failure === null;

/** The query of the result `turn` opens with, where an earlier question of these read it, else null. */
function earlierStatement({ runId, opened }: AgentTurn, turns: ConversationShown["turns"]): string | null {
  if (opened === null || opened.runId === runId) return null;
  const { steps = [] } = turns.find(({ turn }) => turn.runId === opened.runId)?.turn ?? {};
  for (const step of steps) {
    if (step.kind === "read" && step.result?.correlationId === opened.correlationId) return step.result.statement;
  }
  return null;
}

/** The questions with their answers, oldest first, and `children` while there is none. */
export function Conversation({
  shown,
  connection,
  model,
  rows,
  host,
  actions,
  canChoose,
  fix,
  details,
  onCorrect,
  children,
}: {
  readonly shown: ConversationShown;
  readonly connection: string;
  readonly model: string;
  readonly rows: ResultRows;
  readonly host: TurnHost;
  /** What can be done about the last question where it was not answered. */
  readonly actions: AgentActions;
  /** Whether the button the schemas are chosen with stands under the box. */
  readonly canChoose: boolean;
  readonly fix?: string;
  readonly details?: string;
  /** Left out where the box is not this conversation's. */
  readonly onCorrect?: () => void;
  readonly children: ReactNode;
}) {
  const { turns, opening, reconnecting } = shown;
  const last = turns.at(-1);
  const lastRun = last?.turn.runId;
  const { scroller, content, atEnd, onScroll, toEnd } = useFollowEnd();
  // A question that was just asked, and a conversation that was just opened, are read from their end.
  useEffect(toEnd, [toEnd, lastRun]);
  const spoken = useSpokenStatus(last);

  return (
    <div className="relative min-h-0 flex-1">
      <output className="sr-only" data-testid="agent-status">
        {spoken}
      </output>
      <div
        ref={scroller}
        role="log"
        aria-live="off"
        aria-label={NAMES.conversation}
        // The keyboard scrolls it, which not every browser gives a box that scrolls.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onScroll={onScroll}
        className="h-full select-text overflow-y-auto overscroll-contain px-3 py-3"
      >
        <div ref={content} className="space-y-5">
          {opening && <p className="text-xs text-fg-secondary">{READING_CONVERSATION}</p>}
          {!opening && last === undefined && children}
          {turns.map((turn, index) => {
            const isLast = turn === last;
            return (
              <Turn
                key={turn.turn.runId}
                shown={turn}
                connection={connection}
                model={model}
                rows={rows}
                readsRows={index >= turns.length - READS_ROWS || turn.endedHere}
                host={host}
                reconnecting={isLast && reconnecting}
                actions={isLast ? actions : NO_ACTIONS}
                canChoose={canChoose}
                fix={isLast ? fix : undefined}
                details={details}
                earlierStatement={earlierStatement(turn.turn, turns)}
                onCorrect={isLast && isAnswer(turn.turn) ? onCorrect : undefined}
              />
            );
          })}
        </div>
      </div>
      {!atEnd && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="absolute bottom-2 left-1/2 h-7 -translate-x-1/2 bg-surface px-2.5 text-xs dark:bg-surface"
          onClick={toEnd}
        >
          <ArrowDown aria-hidden strokeWidth={1.5} className="size-3.5" />
          {BUTTONS.latest}
        </Button>
      )}
    </div>
  );
}
