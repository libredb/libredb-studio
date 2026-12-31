/**
 * What a person attaches to a question (#3890): text of an editor tab, an error, a table, or the statement of a result.
 *
 * An attachment is a copy taken when it was sent, stored on the run's header beside the question and never read again
 * from the tab. The rows of a result are never attached, only the statement that read them. The panel and the server
 * both read this module, so it holds the shapes, the bounds and the words for a place, and nothing that parses.
 */
import { isWithin } from "@/lib/db/object-path";
import type { TextRange } from "@/lib/editor/text-range";

export const AGENT_MAX_ATTACHMENTS = 4;
/** Of one attachment: `text`, `statement` and `message` together, and `surrounding` for itself. Never cut to it. */
export const AGENT_MAX_ATTACHED_CHARACTERS = 16_000;

export type { TextRange };

export interface TabAtSending {
  readonly id: string;
  readonly name: string;
  /** The SHA-256 of the tab's whole text at that moment, in lower-case hex: it says later whether the tab changed. */
  readonly textHash: string;
}

export type AgentAttachment =
  | {
      readonly kind: "editor-text";
      readonly tab: TabAtSending;
      readonly range: TextRange;
      readonly whole: boolean;
      readonly text: string;
      /** The tab's whole text where `whole` is false. Absent where that is longer than an attachment may be. */
      readonly surrounding?: string;
    }
  | {
      readonly kind: "query-error";
      readonly tab: TabAtSending;
      readonly statement: string;
      readonly message: string;
      /** Where the statement stands in the tab, where Studio knows it. */
      readonly range?: TextRange;
    }
  | {
      /** A table, view or collection of the object tree. */
      readonly kind: "object";
      readonly address: readonly string[];
      readonly objectKind: string;
    }
  | { readonly kind: "result"; readonly tab: TabAtSending; readonly statement: string };

/** Whether it is text of the editor, which a query in the answer can take the place of (#3892). */
export const isFromEditor = (
  attachment: AgentAttachment,
): attachment is Extract<AgentAttachment, { kind: "editor-text" | "query-error" }> =>
  attachment.kind === "editor-text" || attachment.kind === "query-error";

/** "lines 4 to 9". A selection that ends before the first character of a line does not reach that line. */
export function linesOf({ startLine, endLine, endColumn }: TextRange): string {
  const last = endColumn === 1 && endLine > startLine ? endLine - 1 : endLine;
  return last === startLine ? `line ${startLine}` : `lines ${startLine} to ${last}`;
}

/**
 * Where an attachment comes from, in the words the panel and the model both read: "Query 1, lines 4 to 9".
 *
 * `written` writes the names in it, which are not Studio's own words; the prompt passes one that keeps a name on its
 * line.
 */
export function attachmentPlace(attachment: AgentAttachment, written = (name: string): string => name): string {
  switch (attachment.kind) {
    case "editor-text":
      return `${written(attachment.tab.name)}${attachment.whole ? "" : `, ${linesOf(attachment.range)}`}`;
    case "query-error": {
      const { tab, range } = attachment;
      return `the error in ${written(tab.name)}${range === undefined ? "" : `, ${linesOf(range)}`}`;
    }
    case "object":
      return `the ${attachment.objectKind} ${attachment.address.map(written).join(".")}`;
    case "result":
      return `the result of ${written(attachment.tab.name)}`;
  }
}

/**
 * The container the object at `address` stands in, at most `depth` parts and never the object's own name, or null where
 * it stands in another database than the question reads.
 *
 * `database` is that database on a connection that reaches a whole server, and null on any other: there an address
 * begins with the database, which is none of the `depth` levels the engine's record states.
 */
export function containerOf(
  address: readonly string[],
  database: string | null,
  depth: number,
): readonly string[] | null {
  if (database !== null && address[0] !== database) return null;
  return address.slice(database === null ? 0 : 1, -1).slice(0, depth);
}

/**
 * Whether an attachment is an object that a question limited to `chosen` does not cover, on the terms of `containerOf`.
 * One that stands above a chosen container, as in its database, is not said to be outside.
 */
export function isOutsideLimit(
  attachment: AgentAttachment,
  chosen: readonly (readonly string[])[],
  database: string | null,
  depth: number,
): boolean {
  if (attachment.kind !== "object") return false;
  const container = containerOf(attachment.address, database, depth);
  return container === null || !chosen.some((path) => isWithin(container, path) || isWithin(path, container));
}
