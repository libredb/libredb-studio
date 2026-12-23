/** What the person attached to a question (#3890), as the question names it. The text itself stays with the run. */
import type { AgentTurnAttachment } from "./turn";

interface AttachedTab {
  readonly id: string;
  readonly name: string;
}

interface AttachedRange {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

/** An attachment as a run's header and a conversation's turn hold it. Only what names it is read here. */
export type RecordedAttachment =
  | {
      readonly kind: "editor-text";
      readonly tab: AttachedTab;
      readonly range: AttachedRange;
      readonly whole: boolean;
      readonly text: string;
    }
  | {
      readonly kind: "query-error";
      readonly tab: AttachedTab;
      readonly statement: string;
      readonly message: string;
      readonly range?: AttachedRange;
    }
  | { readonly kind: "object"; readonly address: readonly string[]; readonly objectKind: string }
  | { readonly kind: "result"; readonly tab: AttachedTab; readonly statement: string };

const linesOf = (range: AttachedRange | undefined): Pick<AgentTurnAttachment, "lines"> =>
  range === undefined ? {} : { lines: { from: range.startLine, to: range.endLine } };

export function namedAttachment(attachment: RecordedAttachment): AgentTurnAttachment {
  switch (attachment.kind) {
    case "editor-text":
      return { name: attachment.tab.name, ...linesOf(attachment.whole ? undefined : attachment.range) };
    case "query-error":
      return { name: `the error in ${attachment.tab.name}`, ...linesOf(attachment.range) };
    case "object":
      return { name: attachment.address.join(".") };
    case "result":
      return { name: `the result of ${attachment.tab.name}` };
  }
}
