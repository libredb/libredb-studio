/**
 * The collection profile of the `profile` curated reading (`statementLanguageData.agent.readings` in the manifest):
 * one `$group` over the whole collection that counts, for each field the sampled documents name, the documents that
 * hold a value there and, for a field the sample typed as a string, the values of an email shape and of a run of nine
 * or more digits. Only COUNTS cross the wire, which is the whole acceptability of pointing a profile at a collection of
 * personal data. Ported from the legacy mongo agent leg's profile (`mongoProfileTablePlan` and `shapeCount` in
 * src/lib/agent/languages/mongo/tools.ts at 99045ca7a), whose aliases (`row_count`, `present_N`, `shaped_N`,
 * `digits_N`) the composed stage keeps.
 *
 * What changed is where the fields come from: the legacy leg read them from the run's captured inventory, and the
 * package reads them from a sample of the collection's documents, inferred by the rule that inventory was inferred by
 * (the session's `inferSchemaFromDocuments`), so the fields counted are the fields the inventory lists. Every field the
 * sample names is counted in one stage, at most the inference's bound, where the legacy leg counted sixteen a call.
 *
 * Pure: it composes a command and reads an answer, and reaches nothing.
 */

/** A field the profile counts: its path, and the type the sample inferred for it. */
export interface ProfiledField {
  readonly name: string;
  readonly type: string;
}

/** The length of a digit run the profile counts, the SQL profile's `DIGIT_RUN_LENGTH`. */
const DIGIT_RUN_LENGTH = 9;

/**
 * The shape tests as `$regexMatch` patterns: the same shapes the SQL dialects test inside their engines. The email
 * shape is `LIKE '%_@_%._%'` unanchored - a character, an `@`, a character, anything, a dot, a character - so the
 * counts mean the same on every engine; `s` lets `.` match a newline, as `_` matches any character.
 */
const EMAIL_SHAPE_REGEX = ".@.+\\..";
const DIGIT_RUN_REGEX = `[0-9]{${DIGIT_RUN_LENGTH},}`;

/** The columns of the profile's answer, one row per field, in the sample's order. */
export const COLLECTION_PROFILE_COLUMNS = Object.freeze(["field", "type", "documents", "present", "shaped", "digits"]);

/** Whether a field's inferred type is a string, alone or among the types a mixed field holds. */
const textual = (field: ProfiledField): boolean => /\bstring\b/.test(field.type);

/**
 * One count of a shape, over string values only: `$and` stops at the type test, so the pattern never meets a value
 * that is not a string. Nothing is converted to text first: converting an object to a string fails the whole
 * aggregation on 7.0 and tests the object's JSON on 8.3 and 9.0 (measured during the legacy leg's review).
 */
function shapeCount(path: string, regex: string): unknown {
  return {
    $sum: {
      $cond: [
        { $and: [{ $eq: [{ $type: path }, "string"] }, { $regexMatch: { input: path, regex, options: "s" } }] },
        1,
        0,
      ],
    },
  };
}

/**
 * The profile command of `collection` over `fields`: one `aggregate` envelope whose one `$group` stage answers the
 * document count as `row_count` and, by each field's index, `present_N` and, for a textual field, `shaped_N` and
 * `digits_N`.
 */
export function collectionProfileCommand(collection: string, fields: readonly ProfiledField[]): string {
  const group: Record<string, unknown> = { _id: null, row_count: { $sum: 1 } };
  fields.forEach((field, index) => {
    const path = `$${field.name}`;
    group[`present_${index}`] = { $sum: { $cond: [{ $in: [{ $type: path }, ["missing", "null"]] }, 0, 1] } };
    if (textual(field)) {
      group[`shaped_${index}`] = shapeCount(path, EMAIL_SHAPE_REGEX);
      group[`digits_${index}`] = shapeCount(path, DIGIT_RUN_REGEX);
    }
  });
  return JSON.stringify({ collection, operation: "aggregate", pipeline: [{ $group: group }] });
}

/** A count the `$group` answered, or an error naming the alias where it answered anything else. */
function count(row: Readonly<Record<string, unknown>>, alias: string): number {
  const value = row[alias];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`The collection profile's ${alias} is not a count.`);
  }
  return value;
}

/**
 * The profile's rows, one per field in `fields`' order, each `[field, type, documents, present, shaped, digits]`, read
 * from the rows the profile command answered. A `$group` over no document answers no row at all, which is the engine's
 * answer for an empty collection, so it is read as every count being zero. `shaped` and `digits` are null for a field
 * that is not textual, which the stage does not count.
 *
 * @throws {Error} Naming the alias, where a count the stage answers is not a whole number, or where more than one row
 *   came back.
 */
export function collectionProfileRows(
  fields: readonly ProfiledField[],
  answered: readonly Readonly<Record<string, unknown>>[],
): unknown[][] {
  if (answered.length > 1) throw new Error("The collection profile answered more than one row.");
  const row = answered[0];
  const read = (alias: string): number => (row === undefined ? 0 : count(row, alias));
  const documents = read("row_count");
  return fields.map((field, index) => [
    field.name,
    field.type,
    documents,
    read(`present_${index}`),
    textual(field) ? read(`shaped_${index}`) : null,
    textual(field) ? read(`digits_${index}`) : null,
  ]);
}
