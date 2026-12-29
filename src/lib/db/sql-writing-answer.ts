/**
 * The arm of a `SqlWritingAnswer` each form of `SqlWritingInput` is answered with, as the readers of Studio's server's
 * answer hold it: the route's wire reader in the standalone shell (`httpSqlWriter` in src/hooks/server-request.ts) and
 * the embedded workspace's reader of its host's `writeEngineSql` (src/workspace/hooks/use-connection-adapter.ts). Each
 * reads the answer of one form and refuses the other arm with that form's sentence, so a caller reads the arm its form
 * asked for by type.
 *
 * Imports nothing of the server: the shells' bundles load it.
 */
import type { SqlWritingAnswer, SqlWritingAnswerOf, SqlWritingInput } from "@/lib/db/types";

/** The sentence each form's answer of the other arm is refused with. */
const OTHER_ARM_SENTENCES: Readonly<Record<SqlWritingInput["form"], string>> = Object.freeze({
  export: "Studio's server answered an export with no text.",
  migration: "Studio's server answered this migration with no text.",
  "bound-edit": "Studio's server answered values that do not match these edits.",
});

/**
 * `answer`, read as the answer of `form`: a text for an export or a migration, values and binds for the bound edits.
 *
 * @throws {Error} With the form's sentence (`OTHER_ARM_SENTENCES`), for an answer of the other arm.
 */
export function answerOfForm<F extends SqlWritingInput["form"]>(
  form: F,
  answer: SqlWritingAnswer,
): SqlWritingAnswerOf<F> {
  if ((form !== "bound-edit") !== "text" in answer) throw new Error(OTHER_ARM_SENTENCES[form]);
  return answer as SqlWritingAnswerOf<F>;
}
