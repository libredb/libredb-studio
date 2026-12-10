import { hasCodeCharacter } from "@libredb/provider-sdk/sql";
import { DUCKDB_GRAMMAR } from "./grammar";

/**
 * Moved from Studio's legacy provider (src/lib/db/providers/sql/duckdb/statement-shape.ts at 1689df5c3).
 *
 * The refusal the DuckDB session makes before the engine reads a statement, on the editor's execute and the read-only
 * execute alike, read under the DuckDB grammar so the statement DuckDB parses is the one Studio's readers check first: the confirmation
 * gate and the row limiter on the editor path, the row limiter and the read-only statement guard on the agent and MCP
 * path. The sentence names no one path for that reason. Pure: no I/O, no logger.
 */
export const DUCKDB_UNICODE_SPACE_SENTENCE =
  "This statement holds a non-breaking or other Unicode space outside a string. DuckDB reads it as a space and Studio's readers do not, so what Studio checks before it runs could differ from what DuckDB runs; replace it with an ordinary space.";

/**
 * The characters DuckDB 1.5.5 reads as a space between two code words and Studio's span reader does not, measured one
 * by one: `SELECT<c>1` answers 1 and `INSERT<c>OR<c>REPLACE` replaced a row for each of them. With U+0085, U+1680,
 * U+180E, U+200C, U+200D, U+2028 or U+2029 there the statement is a Parser Error instead.
 */
const UNICODE_SPACE = /[\u00A0\u2000-\u200B\u202F\u205F\u2060\u3000\uFEFF]/;

/**
 * The Unicode-space refusal when one of those spaces stands at a code position under the DuckDB grammar: outside every
 * string, dollar string, quoted name and comment span of `readSqlSpan`, with a `[` and the contents of a subscript
 * read as code (`hasCodeCharacter`, which says why a `[` is not handed to the span reader). The Spark provider's
 * `unicodeSpaceRefusal` asks the same question with its own measured characters.
 */
export function unicodeSpaceRefusal(sql: string): string | undefined {
  return hasCodeCharacter(sql, DUCKDB_GRAMMAR, UNICODE_SPACE) ? DUCKDB_UNICODE_SPACE_SENTENCE : undefined;
}
