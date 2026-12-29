/**
 * What a person attached, as the model reads it (#3890): one message for each attachment, a line of Studio's own that
 * says where it comes from and the attached text in a fence of its own.
 */
import {
  fenceUntrustedContent,
  nameForPrompt,
  neutraliseUntrustedMarkers,
  quoteIdentifierForPrompt,
} from "@/lib/ai/untrusted-content";
import { offsetsOf } from "@/lib/editor/text-range";
import { AGENT_MAX_ATTACHED_CHARACTERS, type AgentAttachment, attachmentPlace, linesOf } from "../attachments";

/** A tab's name as Studio's sentence writes it: "Query 1" as it is, and quoted where it holds more than plain words. */
const tabName = (name: string): string =>
  /^[\p{L}\p{M}\p{N}_$.-]+(?: [\p{L}\p{M}\p{N}_$.-]+)*$/u.test(name) ? name : quoteIdentifierForPrompt(name);

/**
 * The one line that names an attachment. An earlier question that is sent short keeps only this of it.
 *
 * `outside` says that the question does not cover the attached object (`isOutsideLimit` in ../attachments.ts).
 */
export const attachmentLine = (attachment: AgentAttachment, outside = false): string =>
  neutraliseUntrustedMarkers(
    `Attached by the person: ${attachmentPlace(attachment, attachment.kind === "object" ? nameForPrompt : tabName)}.${outside ? " This question does not cover it." : ""}`,
  );

/** Nobody relayed it to this server but the person's own browser. */
const fenced = (text: string, label: string, number: number): string =>
  fenceUntrustedContent(text, {
    label,
    operationId: "agent/attachment",
    reference: `attachment-${number}`,
    relayedBy: null,
  });

/**
 * What was selected, and what a replacement is written for (#3892). Studio puts it exactly there, by line and column, so
 * a model that wrote the whole line for a part of it would double the rest of the line.
 */
function selectionSentence({ range, surrounding }: Extract<AgentAttachment, { kind: "editor-text" }>): string {
  const lines = linesOf(range);
  const sentence = (selected: string, replaced: string) =>
    `The person selected ${selected}. When you suggest a replacement, write only the text that takes the place of ${replaced}, in one fenced block.`;
  const place = surrounding === undefined ? null : offsetsOf(surrounding, range);
  if (surrounding === undefined || place === null) {
    return sentence(`text in ${lines} of a longer query`, "the selected text");
  }
  // What stands on the first line before the selection, and on its last line after it.
  const before =
    surrounding
      .slice(0, place.start)
      .split(/[\r\n]/)
      .at(-1) ?? "";
  const after = range.endColumn === 1 ? "" : surrounding.slice(place.end).split(/[\r\n]/)[0];
  return before.trim() === "" && after.trim() === ""
    ? sentence(`${lines} of the query below`, lines.startsWith("lines") ? "those lines" : "that line")
    : sentence(`a part of ${lines} of the query below`, "the selected text, not the whole line");
}

function bodyOf(attachment: AgentAttachment, number: number): readonly string[] {
  switch (attachment.kind) {
    case "editor-text": {
      const { text, whole, surrounding } = attachment;
      if (whole) {
        return [
          "When you suggest a replacement, write the whole query, in one fenced block.",
          fenced(text, "text of an editor tab", number),
        ];
      }
      return [
        selectionSentence(attachment),
        fenced(text, "selected text of an editor tab", number),
        ...(surrounding === undefined
          ? [
              `The rest of the tab is not attached, because it is longer than ${AGENT_MAX_ATTACHED_CHARACTERS.toLocaleString("en-US")} characters.`,
            ]
          : ["The whole tab it was selected in:", fenced(surrounding, "whole text of the editor tab", number)]),
      ];
    }
    case "query-error":
      return [
        "When you suggest a correction, write the whole statement, in one fenced block.",
        fenced(attachment.statement, "statement that failed", number),
        "What was answered to it:",
        fenced(attachment.message, "error message", number),
      ];
    case "object":
      return [fenced(attachment.address.map(nameForPrompt).join("."), "name of an object", number)];
    case "result":
      return [
        fenced(attachment.statement, "statement behind a result", number),
        "The rows of that result are not attached.",
      ];
  }
}

export const attachmentBlock = (attachment: AgentAttachment, number: number, outside = false): string =>
  [attachmentLine(attachment, outside), ...bodyOf(attachment, number)].join("\n");

/** What the ranking of the tables reads of the attachments: names in a statement, and the address of an object. */
export function attachedNames(attachments: readonly AgentAttachment[]): {
  readonly texts: readonly string[];
  readonly tables: readonly string[];
} {
  return {
    texts: attachments.flatMap((attached) =>
      attached.kind === "object" ? [] : [attached.kind === "editor-text" ? attached.text : attached.statement],
    ),
    tables: attachments.flatMap((attached) => (attached.kind === "object" ? [attached.address.join(".")] : [])),
  };
}
