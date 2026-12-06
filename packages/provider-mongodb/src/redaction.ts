/**
 * MongoDB's command redaction reader, at the function table's slot `/sqlText/redaction/reader` under the name the
 * manifest's `sqlText.redaction.reader` and the engine's granted redaction state, `redactionReader`: what the query
 * event log keeps of a statement under `redacted`. Ported verbatim from Studio's legacy reader
 * (`MONGODB_REDACTION_READER`, src/lib/db/providers/document/mongodb/sql-grammar.ts at 99045ca7a), with the two
 * pieces of Studio it read, `isRecord` and `REDACTED_VALUE`, as the package's own.
 *
 * Studio keeps the answer as the statement, masks the userinfo of a URI in each of its words, and fingerprints it.
 */

/** What stands for a value the reader does not keep, and for a text it keeps nothing of. */
const REDACTED_VALUE = "?";

/** Whether a parsed JSON value is an object, the only shape a command document has (Studio's `isRecord`). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The fields of a MongoDB command whose top-level string values say what it runs on, kept as SQL keeps table names.
 * Anywhere else, and as any other type, a value is data.
 */
const MONGODB_NAME_FIELDS: ReadonlySet<string> = new Set(["collection", "operation", "database"]);

/**
 * A MongoDB command's shape: its keys and its top-level `collection`, `operation` and `database` names, every other
 * value replaced by `?`, as compact JSON. Text that is not one JSON document keeps nothing, since the provider does
 * not run it either.
 *
 * The document is walked with a stack of its own rather than by recursion: the text is the caller's, and `JSON.parse`
 * reads a document nested far deeper than a recursive walk can follow.
 */
export function redactMongoCommand(text: string): string {
  let command: unknown;
  try {
    command = JSON.parse(text.trim());
  } catch {
    return REDACTED_VALUE;
  }
  const pieces: string[] = [];
  const pending: (string | { readonly value: unknown; readonly top: boolean })[] = [{ value: command, top: true }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (typeof next === "string") {
      pieces.push(next);
      continue;
    }
    const { value, top } = next;
    if (Array.isArray(value)) {
      pending.push("]");
      for (let i = value.length - 1; i >= 0; i--) {
        pending.push({ value: value[i], top: false });
        if (i > 0) pending.push(",");
      }
      pending.push("[");
    } else if (isRecord(value)) {
      const fields = Object.entries(value);
      pending.push("}");
      for (let i = fields.length - 1; i >= 0; i--) {
        const [key, field] = fields[i];
        const named = top && MONGODB_NAME_FIELDS.has(key) && typeof field === "string";
        pending.push(named ? JSON.stringify(field) : { value: field, top: false });
        pending.push(`${JSON.stringify(key)}:`);
        if (i > 0) pending.push(",");
      }
      pending.push("{");
    } else {
      pieces.push(REDACTED_VALUE);
    }
  }
  return pieces.join("");
}
