/**
 * What the embedded workspace asks its host for an AI schema description through (`onDescribeSchema` of
 * `StudioWorkspaceProps`), and the two sentences it draws where the host gives it none.
 *
 * Browser code: no React, no `node:` import, and only the type of the module that asks the model.
 */
import type { SchemaDescriptionInput } from "@/lib/ai/describe-schema";

/** The sentence an answer that is not text is refused in: a `Response` or a stream handed on unread, most likely. */
export const UNREADABLE_SCHEMA_DESCRIPTION = "This host answered no text for this schema description.";

/** The sentence a description that failed with no sentence of its own (a throw of no `Error` message) is drawn in. */
export const SCHEMA_DESCRIPTION_FAILED = "This host's schema description failed without a sentence.";

export type SchemaDescriber = (input: SchemaDescriptionInput) => Promise<string>;

/**
 * `describe`, the host's callback, held to its contract: it is handed a frozen copy of the input; its `Error` is passed
 * on where it carries a message, and any other throw is raised as `SCHEMA_DESCRIPTION_FAILED`; an answer that is not
 * text is raised as `UNREADABLE_SCHEMA_DESCRIPTION`, quoting nothing. So the surface that asked always has text to draw.
 */
export function schemaDescriberOf(describe: SchemaDescriber): SchemaDescriber {
  return async (input) => {
    let answer: unknown;
    try {
      answer = await describe(Object.freeze({ ...input }));
    } catch (error) {
      throw error instanceof Error && error.message !== "" ? error : new Error(SCHEMA_DESCRIPTION_FAILED);
    }
    if (typeof answer !== "string") throw new Error(UNREADABLE_SCHEMA_DESCRIPTION);
    return answer;
  };
}
