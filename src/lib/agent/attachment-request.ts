/** The check of the `attachments` a request carries (#3890). What does not fit is refused with the number, never cut. */
import { z } from "zod";
import { isKindWord } from "@/lib/db/object-kinds";
import { AGENT_MAX_ATTACHED_CHARACTERS, AGENT_MAX_ATTACHMENTS, type AgentAttachment } from "./attachments";

/** The most of one name: of a tab, or of one step of an object's address. */
const MAX_NAME = 1_000;
const MAX_ADDRESS = 10;

const name = z.string().min(1).max(MAX_NAME);
const text = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const position = z.number().int().min(1);
const range = z
  .strictObject({ startLine: position, startColumn: position, endLine: position, endColumn: position })
  .refine(
    (at) => at.endLine > at.startLine || (at.endLine === at.startLine && at.endColumn >= at.startColumn),
    "must not end before it starts",
  );
const tab = z.strictObject({
  id: name,
  name,
  textHash: z.string().regex(/^[0-9a-f]{64}$/, "must be a SHA-256 in lower-case hex"),
});

const attachment = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("editor-text"),
      tab,
      range,
      whole: z.boolean(),
      text,
      surrounding: z.string().optional(),
    })
    .refine((value) => !(value.whole && value.surrounding !== undefined), "is the whole tab, so nothing surrounds it"),
  z.strictObject({
    kind: z.literal("query-error"),
    tab,
    statement: text,
    message: text,
    range: range.optional(),
  }),
  z.strictObject({
    kind: z.literal("object"),
    address: z.array(name).min(1).max(MAX_ADDRESS),
    // It stands in Studio's own sentence, so it holds nothing but words.
    objectKind: z.string().refine(isKindWord, "must be a word"),
  }),
  z.strictObject({ kind: z.literal("result"), tab, statement: text }),
]);
const attachments = z.array(attachment).max(AGENT_MAX_ATTACHMENTS);

/** `attachments[1].tab.name`, as the caller wrote it. */
export const requestPath = (member: string, path: readonly PropertyKey[]): string =>
  path.reduce<string>((out, part) => out + (typeof part === "number" ? `[${part}]` : `.${String(part)}`), member);

/** The texts of an attachment that are bounded, each with what a refusal calls it. */
function boundedTexts(attached: AgentAttachment): readonly (readonly [string, string])[] {
  switch (attached.kind) {
    case "editor-text":
      return [
        ["text has", attached.text],
        ["surrounding has", attached.surrounding ?? ""],
      ];
    case "query-error":
      return [["statement and message together have", attached.statement + attached.message]];
    case "object":
      return [];
    case "result":
      return [["statement has", attached.statement]];
  }
}

export function attachmentsOf(
  value: unknown,
): { readonly attachments: readonly AgentAttachment[] } | { readonly refusal: string } {
  if (value === undefined) return { attachments: [] };
  if (Array.isArray(value) && value.length > AGENT_MAX_ATTACHMENTS) {
    return {
      refusal: `at most ${AGENT_MAX_ATTACHMENTS} attachments go with a question, and this one has ${value.length}`,
    };
  }
  const read = attachments.safeParse(value);
  if (!read.success) {
    const [issue] = read.error.issues;
    return { refusal: `${requestPath("attachments", issue.path)}: ${issue.message}` };
  }
  for (const [at, attached] of read.data.entries()) {
    const long = boundedTexts(attached).find(([, text]) => text.length > AGENT_MAX_ATTACHED_CHARACTERS);
    if (long !== undefined) {
      return {
        refusal: `attachments[${at}]: its ${long[0]} ${long[1].length} characters, and at most ${AGENT_MAX_ATTACHED_CHARACTERS} can be attached`,
      };
    }
  }
  return { attachments: read.data };
}
