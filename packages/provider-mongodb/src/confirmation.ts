/**
 * mongo's confirmation reader, for the function table's slot `/statementLanguageData/confirmation/function`: Studio
 * calls it on its server with the statement alone, for a text of up to the SDK's `CONFIRMATION_TEXT_MAX_BYTES` (the
 * language bounds no text, as the legacy row did not), and its answer does not decide alone: Studio's SQL keyword
 * reading stays in front of it.
 *
 * It serves MongoDB's legacy row of Studio's confirmation vocabulary (src/lib/languages/mongo/destructive.ts at
 * 99045ca7a, its operations and its reader ported verbatim) as a package's reader, by the rule Studio's tests serve a
 * legacy row with (`fromLegacyRow`): `unreadable` where its reader answers none, else the names it answers that the
 * language declares, in the order it answers them, once each. MongoDB's row refuses no text and asks for no typed text.
 *
 * The two pipeline stages the row named as `$out` and `$merge` are named `out` and `merge` here (`STAGE_OPERATIONS`):
 * an operation a confirmation reader names begins with a letter (the SDK's `operationName` form), and the gate reads
 * only whether a statement names an operation that asks, so the spelling changes no answer.
 */
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";

/** Whether a parsed JSON value is an object, the only shape a command document has (Studio's `isJsonObject`). */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * MongoDB operations whose effect is to remove documents or overwrite fields.
 *
 * Exactly the destructive members of the provider's own `SUPPORTED_OPERATIONS`, in
 * the provider's spelling: `find`, `findOne`, `aggregate`, `count`, `distinct`,
 * `insertOne`, `insertMany`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany` are
 * the whole set it dispatches, and anything else is refused with
 * `Unsupported operation` before a collection is touched. So `drop`,
 * `dropDatabase`, `renameCollection` and the index commands are deliberately absent:
 * they cannot be run from this editor, and a row for them would be a prompt about
 * text that is going to error anyway.
 *
 * The inserts are absent for the same reason the SQL half has no `INSERT`: this gate
 * asks about statements that destroy or change what is already there.
 *
 * `$out` and `$merge` are pipeline STAGES rather than operations, and they are here
 * because `aggregate` hands `query.pipeline` to the driver unchanged: `$out`
 * replaces a whole collection and `$merge` can replace matched documents, which
 * makes an `aggregate` the one read-shaped operation that can destroy data. The
 * reader below only looks at TOP-LEVEL stages - neither stage is legal inside a
 * `$lookup` or `$facet` sub-pipeline.
 */
const MONGODB_DESTRUCTIVE_OPERATIONS: readonly string[] = Object.freeze([
  "deleteOne",
  "deleteMany",
  "updateOne",
  "updateMany",
  "out",
  "merge",
]);

/** The operation each writing pipeline stage is named as: the stage's name without its `$`. */
const STAGE_OPERATIONS: ReadonlyMap<string, string> = new Map([
  ["$out", "out"],
  ["$merge", "merge"],
]);

/**
 * The top-level stage names of an aggregate pipeline, as far as they can be read.
 *
 * A pipeline that is not an array, or a stage that is not an object, names nothing:
 * the driver rejects both, so there is no operation to ask about.
 */
function pipelineStageNames(pipeline: unknown): string[] {
  if (!Array.isArray(pipeline)) return [];
  return pipeline.filter(isJsonObject).flatMap((stage) => Object.keys(stage));
}

/**
 * What a MongoDB payload would run.
 *
 * The shape is the provider's own: one JSON document with `collection` and
 * `operation`, dispatched on `operation` case-sensitively (so `DELETEMANY` is refused
 * rather than run, and matching it here would only prompt about text that errors).
 *
 * Anything that does not parse as JSON, or parses as something other than a document
 * with a string `operation`, is UNREADABLE rather than safe - mongosh syntax
 * (`db.users.deleteMany({})`), a half-typed document, an array. The provider refuses
 * all of it, so the cost of asking is one click on text that was not going to run;
 * the cost of the other answer is the silence this whole file exists to remove. The
 * one exception is text with nothing in it: an empty editor is not a command, and
 * both callers hand this predicate the buffer as it stands, so treating blank text as
 * unreadable would prompt on every execute of an empty tab.
 */
function readMongodbOperations(query: string): string[] | undefined {
  const text = query.trim();
  if (text === "") return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isJsonObject(parsed)) return undefined;

  const operation = parsed.operation;
  if (typeof operation !== "string") return undefined;

  // Only an aggregate can carry a writing stage; every other operation's effect is
  // its own name.
  return operation === "aggregate" ? [operation, ...pipelineStageNames(parsed.pipeline)] : [operation];
}

/** The confirmation part of mongo's statement language data, the legacy row's. */
export const MONGO_CONFIRMATION = Object.freeze({
  operations: MONGODB_DESTRUCTIVE_OPERATIONS,
  decidesAlone: false,
  safetyAnalysis: true,
  maxTextBytes: null,
});

/** The confirmation gate's reading of one MongoDB text: `unreadable`, or the declared operations it runs. */
export function mongoConfirmation(text: string): ConfirmationReading {
  const named = readMongodbOperations(text);
  if (named === undefined) return { kind: "unreadable" };
  return {
    kind: "operations",
    operations: [
      ...new Set(
        named
          .map((name) => STAGE_OPERATIONS.get(name) ?? name)
          .filter((name) => MONGODB_DESTRUCTIVE_OPERATIONS.includes(name)),
      ),
    ],
  };
}
