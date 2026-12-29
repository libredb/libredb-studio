import { memo, useEffect, useId, useMemo, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import type { MaskingConfig } from "@/lib/data-masking";
import { AnswerText } from "./AnswerText";
import { choiceNames } from "./chosen-containers";
import {
  BUTTONS,
  EARLIER_NOT_SENT,
  EARLIER_OTHER_DATABASE,
  EARLIER_SHORTENED,
  EARLIER_UNREAD,
  onlyThese,
  withAttachments,
} from "./copy";
import type { EarlierQuestions, ShownTurn } from "./conversation-turns";
import type { EditorDesk } from "./editor-desk";
import { type AgentActions, FactLines, Notice } from "./Notice";
import { QueryCard } from "./QueryCard";
import { useReplacement } from "./ReplaceButton";
import { ResultCard } from "./ResultCard";
import type { ResultRows } from "./result-rows";
import { StepsLine } from "./StepsLine";
import type { AgentTurnFact, AgentTurnResult } from "./turn-types";
import { sameQuery } from "./turn-queries";
import { WorkingLine } from "./WorkingLine";

/** What the shell lends the conversation. Where it has no editor or no grid, the button for it is not there. */
export interface TurnHost {
  readonly masking: MaskingConfig | null;
  readonly onOpenInTab?: (statement: string) => void;
  readonly onShowRows?: (result: AgentTurnResult, question: string) => void;
  /** The editor beside the panel, left out for a conversation about another database than the open one. */
  readonly editor?: EditorDesk;
}

const isAboutRows = ({ kind }: AgentTurnFact): boolean =>
  kind === "earlier-rows" || kind === "row-limit" || kind === "part-read";

/** That the model answered without the earlier questions weakens the answer, so it stands with the facts. */
const WITHOUT_EARLIER: Partial<Readonly<Record<EarlierQuestions, string>>> = {
  "not-sent": EARLIER_NOT_SENT,
  repointed: EARLIER_OTHER_DATABASE,
  unread: EARLIER_UNREAD,
};

function OpenedResult({
  result,
  question,
  facts,
  rows,
  readsRows,
  host,
}: {
  readonly result: AgentTurnResult;
  readonly question: string;
  readonly facts: readonly AgentTurnFact[];
  readonly rows: ResultRows;
  readonly readsRows: boolean;
  readonly host: TurnHost;
}) {
  const held = useSyncExternalStore(rows.subscribe, () => rows.of(result));
  useEffect(() => {
    if (readsRows && rows.of(result).state === "unasked") void rows.read(result);
  }, [readsRows, rows, result]);

  const { onShowRows } = host;
  return (
    <ResultCard
      result={result}
      rows={held}
      facts={facts}
      masking={host.masking}
      onShowAll={onShowRows && (() => onShowRows(result, question))}
      onRead={() => void rows.read(result)}
      onReadAgain={result.resultId === null ? undefined : () => void rows.readAgain(result)}
      onOpenInTab={host.onOpenInTab}
    />
  );
}

/** One question with everything that belongs to it: its answer, the rows, the queries, the facts and what was read. */
export const Turn = memo(function Turn({
  shown,
  connection,
  model,
  rows,
  readsRows,
  host,
  reconnecting,
  actions,
  canChoose,
  fix,
  details,
  onCorrect,
  earlierStatement,
}: {
  readonly shown: ShownTurn;
  readonly connection: string;
  /** The model of this server, for an answer that ended before it named its own. */
  readonly model: string;
  readonly rows: ResultRows;
  /** Whether the rows are read without a press, which only the newest answers do. */
  readonly readsRows: boolean;
  readonly host: TurnHost;
  readonly reconnecting: boolean;
  readonly actions: AgentActions;
  /** Whether the button the schemas are chosen with stands under the box. */
  readonly canChoose: boolean;
  readonly fix?: string;
  readonly details?: string;
  /** Present on the last answer, which is the one a correction is about. */
  readonly onCorrect?: () => void;
  /** The query of an open result that an earlier question read, where that question is on the screen. */
  readonly earlierStatement: string | null;
}) {
  const heading = useId();
  const { turn, earlier, endedHere, attached } = shown;
  const { question, attachments, containers, text, queries, facts, failure, state } = turn;
  const opened = useMemo(
    () =>
      turn.opened === null || earlierStatement === null ? turn.opened : { ...turn.opened, statement: earlierStatement },
    [turn, earlierStatement],
  );
  const { onShowRows, editor } = host;
  const replacement = useReplacement(editor, attached, state === "working" ? null : text);
  const replace =
    editor === undefined || replacement === null || text === null
      ? undefined
      : { label: replacement.button, onPress: () => editor.replace(replacement, attached, text) };
  const card = replacement === null ? -1 : queries.findIndex((query) => sameQuery(query.statement, replacement.query));
  return (
    <>
      {turn.earlierShortened && (
        <p className="border-t border-hairline pt-1.5 text-center text-xs text-fg-tertiary">{EARLIER_SHORTENED}</p>
      )}
      <article aria-labelledby={heading} data-testid="agent-turn" data-state={state} className="space-y-2">
        <div className="ml-auto w-fit max-w-[85%] rounded-md bg-fill px-2.5 py-1.5 text-sm text-fg">
          <h3 id={heading} className="whitespace-pre-wrap break-words">
            {question}
          </h3>
          {attachments.length > 0 && (
            <p className="break-words text-xs text-fg-secondary">{withAttachments(attachments)}</p>
          )}
          {containers !== null && (
            <p className="break-words text-xs text-fg-secondary">{onlyThese(choiceNames(containers))}</p>
          )}
        </div>
        {failure !== null && (
          <Notice
            failure={failure}
            connection={connection}
            model={turn.model?.id ?? model}
            keeps={opened !== null || text !== null}
            announced={endedHere}
            fix={fix}
            details={details}
            actions={actions}
          />
        )}
        {text !== null && (
          <AnswerText
            text={text}
            carded={queries.map(({ statement }) => statement)}
            writing={state === "working"}
            replace={card === -1 ? replace : undefined}
          />
        )}
        {opened !== null && (
          <OpenedResult
            result={opened}
            question={question}
            facts={facts.filter(isAboutRows)}
            rows={rows}
            readsRows={readsRows}
            host={host}
          />
        )}
        {queries.map((query, index) => (
          <QueryCard
            key={index}
            query={query}
            connection={connection}
            replace={index === card ? replace : undefined}
            onOpenInTab={host.onOpenInTab}
          />
        ))}
        <FactLines
          facts={opened === null ? facts : facts.filter((fact) => !isAboutRows(fact))}
          canChoose={canChoose}
          also={WITHOUT_EARLIER[earlier]}
        />
        {onCorrect !== undefined && (
          <Button type="button" variant="ghost" size="sm" className="-ml-1 h-7 px-2 text-xs" onClick={onCorrect}>
            {BUTTONS.correct}
          </Button>
        )}
        {state === "working" ? (
          <WorkingLine shown={shown} reconnecting={reconnecting} />
        ) : (
          <StepsLine turn={turn} earlier={earlier} onShow={onShowRows && ((result) => onShowRows(result, question))} />
        )}
      </article>
    </>
  );
});
