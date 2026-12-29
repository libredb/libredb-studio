import { CopyButton } from "@/components/copy-button";
import { renderProse } from "@/components/rich-text";
import { BUTTONS } from "./copy";
import { type ReplaceAction, ReplaceButton } from "./ReplaceButton";

/**
 * The answer in the model's words. They are drawn as nodes and never as HTML, and Copy takes them as they were written,
 * a query that has a card of its own included.
 */
export function AnswerText({
  text,
  carded,
  writing,
  replace,
}: {
  readonly text: string;
  /** The queries drawn as cards under the text, which is why the text leaves them out. */
  readonly carded: readonly string[];
  readonly writing: boolean;
  /** Present where the query that can go into the editor stands in the text and has no card. */
  readonly replace?: ReplaceAction;
}) {
  return (
    <div data-testid="agent-answer-text">
      <div className="space-y-2 break-words">{renderProse(text, { size: "reading", cardedStatement: carded })}</div>
      {!writing && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {replace !== undefined && <ReplaceButton {...replace} />}
          <CopyButton
            text={text}
            testId="agent-answer-copy"
            label={BUTTONS.copyAnswer}
            className={replace === undefined ? "-ml-1.5 text-xs" : "text-xs"}
          />
        </div>
      )}
    </div>
  );
}
