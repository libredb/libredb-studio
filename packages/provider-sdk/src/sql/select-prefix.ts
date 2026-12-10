/**
 * What a statement has to look like before a plan reader will wrap it in its plan statement.
 *
 * A plan reader declines a statement it cannot plan, which Studio's server answers as a declined plan
 * (`PLAN_DECLINED`). That check used to be a bare `/^\s*SELECT\b/i` copied into every reader, and it refused two
 * statements the engines plan perfectly well: a CTE, and a SELECT behind a comment. Each reader that wraps a query in
 * its plan statement records the engine measurements that showed both accepted through the exact prefix it writes.
 *
 * A CTE mattered for a second reason: Studio's query limiter already classifies `WITH ... SELECT` as a SELECT and
 * injects a LIMIT into one, so readers refusing it disagreed with the rest of the pipeline.
 *
 * The classification is shared but the POLICY is not: see `hasDataModifyingStatement` for the reader whose plan
 * statement runs what it plans and so has to be stricter.
 *
 * The comment skipping itself is not done here: it is the leading keyword reader's (`./leading-keyword.ts`), since
 * the query limiter needs the same tolerance (#275), and the ReDoS reasoning that shapes the reading lives there too.
 */
import type { SqlGrammar } from "./grammar";
import { readLeadingKeyword } from "./leading-keyword";

/**
 * Which keyword a statement leads with, ignoring whitespace and comments, or `null` when it leads with neither.
 *
 * The two are distinguished rather than collapsed into a boolean because a `WITH` can carry a statement that WRITES,
 * and whether that matters depends on whether the dialect's plan statement executes what it plans.
 */
export type SelectPrefix = "select" | "with";

/**
 * Statements that write. Used only to keep a dialect whose plan statement EXECUTES what it plans from executing one:
 * see `hasDataModifyingStatement`.
 *
 * These four and no others, because the list only has to cover what can ride inside a `WITH`. Both halves of that were
 * measured rather than assumed, as the reader that needs the screen records:
 *
 * - `MERGE` belongs here. It is a real carrier, not a defensive guess: a plan of a `WITH` whose body is a `MERGE ...
 *   RETURNING` really inserted the row.
 * - `TRUNCATE` does NOT belong here, and its absence is deliberate. It cannot be a carrier at all, since
 *   `WITH t AS (TRUNCATE probe) SELECT 1` is a *syntax* error, and a statement that leads with it is already refused by
 *   `classifySelectPrefix`, which only ever answers for `SELECT` or `WITH`. Same for `CREATE`, `DROP` and `ALTER`.
 *
 * Flat, with no nested quantifier, so it carries none of the backtracking risk the trivia pattern of
 * `./leading-keyword.ts` used to carry: the three measured failures that reader still records, and the reason it is a
 * scanner now.
 */
const DATA_MODIFYING = /\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i;

/**
 * The keyword this statement leads with, or `null` if it leads with neither.
 *
 * `null` is the "not explainable" answer a plan reader turns into a declined plan. A comment on its own is `null`: a
 * comment is not a statement. So is any other leading keyword: `readLeadingKeyword` reports what it finds, and only
 * these two are explainable.
 *
 * `grammar` is optional because for most readers the reading cannot cost more than a refused plan, and omitting it
 * keeps the dialect-less reading. A reader whose plan statement EXECUTES what it plans must pass it: that path skips
 * the confirmation gate (a plan request is not a dangerous-query check), and where block comments NEST, a flat reading
 * of `/* a /* b *\/ SELECT 1 *\/ DELETE FROM users` classifies it as a `SELECT` and the plan really deletes the rows. A
 * reader may pass it for the honest classification alone, where its plan only describes (#300).
 */
export function classifySelectPrefix(sql: string, grammar?: SqlGrammar): SelectPrefix | null {
  const leading = readLeadingKeyword(sql, grammar)?.keyword;

  if (leading === "SELECT") return "select";
  if (leading === "WITH") return "with";
  return null;
}

/**
 * Does this statement contain a writing keyword anywhere?
 *
 * For a dialect whose plan statement *executes* what it plans. A data-modifying CTE is a write wearing a `WITH`, so
 * planning one there performs it:
 *
 *     EXPLAIN (ANALYZE, ...)
 *       WITH t AS (INSERT INTO probe(id) VALUES (42) RETURNING id) SELECT * FROM t
 *
 *     -> the row is really inserted. 0 rows before, 1 row after "only explaining".
 *
 * So a `WITH` is only explainable there when nothing in it writes. This errs toward refusing:
 * `WITH t AS (SELECT 'insert') SELECT ...` is declined even though it is harmless, which costs a refused plan, while the
 * other direction would perform a write the user only asked to see. It cannot miss a real one where the dialect, as the
 * reader that calls it records, refuses a data-modifying CTE anywhere but the top level: there is then nowhere for such
 * a statement to hide behind a leading `SELECT`.
 *
 * That last point is why the guard is scoped to the `with` case in the caller rather than applied to every statement: a
 * statement leading with `SELECT` cannot carry one, so screening those too would only refuse a plan to queries that
 * merely mention a keyword: `SELECT 'insert'` is planned and must stay so.
 */
export function hasDataModifyingStatement(sql: string): boolean {
  return DATA_MODIFYING.test(sql);
}
