import { CopyButton } from "@/components/copy-button";
import { renderProse } from "@/components/rich-text";
import { BUTTONS } from "./copy";

/**
 * The answer in the model's words. They are drawn as nodes and never as HTML, and Copy takes them as they were written,
 * a query that has a card of its own included.
 */
export function AnswerText({
  text,
  carded,
  writing,
}: {
  readonly text: string;
  /** The queries drawn as cards under the text, which is why the text leaves them out. */
  readonly carded: readonly string[];
  readonly writing: boolean;
}) {
  return (
    <div data-testid="agent-answer-text">
      <div className="space-y-2 break-words">{renderProse(text, { size: "reading", cardedStatement: carded })}</div>
      {!writing && (
        <CopyButton
          text={text}
          testId="agent-answer-copy"
          label={BUTTONS.copyAnswer}
          className="mt-1 -ml-1.5 text-xs"
        />
      )}
    </div>
  );
}
