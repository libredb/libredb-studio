/**
 * Which grammar the readers in this folder are reading.
 *
 * Every reader here answers a question about a statement's STRUCTURE from
 * characters alone, and a handful of those characters mean different things in
 * different engines. Where they do, a reader with no dialect has to take one
 * engine's side, and taking the wrong one moves where a construct ends: a `)`
 * that closes a CTE body, a comment that hides a bound, a keyword that types the
 * statement. The SDK's `sql/operative-keyword.ts` records what that costs - a
 * statement that WRITES typed as a read, and a row bound then appended to it,
 * which on PostgreSQL and MySQL commits part of the write (#287).
 *
 * The dialect was always available at the callers - every provider knows its own
 * `type`, the multi-statement route resolves its provider before it asks, and
 * both client-side execution paths hold the active connection - so this module
 * threads information that already exists rather than inferring it from the text
 * (#292).
 *
 * Two rules keep this from becoming the type-switching this project bans
 * ("no `=== 'mongodb'` type-checks outside provider classes - drive behaviour
 * through capabilities"):
 *
 * 1. **An engine's grammar facts come from its catalog entry** - composed in
 *    `src/lib/db/sql-grammar/` from the SQL text its package's manifest states.
 *    Readers receive the resolved record and never see a type id, so no reader can
 *    grow a dialect test of its own.
 * 2. **A fact that could not be established from an authoritative source is not
 *    guessed.** It stays at the compatibility default, and which dialects are
 *    there is stated (in `docs/editor/query-optimization.md`) rather than
 *    implied. Never read one dialect's rule off another's behaviour.
 *
 * The facts' type, `SqlGrammar`, and the compatibility default, `DEFAULT_SQL_GRAMMAR`, are the SDK's
 * (`@libredb/provider-sdk/sql`), so this module holds only the one reader of the no-connection row.
 */

import { sqlGrammarFor } from "@/lib/db/sql-grammar";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";

export type { SqlGrammar };

/**
 * The grammar to read a statement under when no engine is named: the compatibility default, `DEFAULT_SQL_GRAMMAR`. A
 * reader holding an engine reads the grammar its catalog entry serves (`sqlTextOf`, or the engine record's
 * `statementGrammar`); Studio holds no grammar by type id.
 */
export function resolveSqlGrammar(): SqlGrammar {
  return sqlGrammarFor().grammar;
}
