/**
 * DuckDB's SQL grammar, compiled once from the facts the manifest states at `sqlText.grammar`, the facts Studio's grammar
 * for the engine was compiled from while Studio held them (`resolveSqlGrammar("duckdb")`, src/lib/sql/grammar.ts at
 * 1689df5c3). The Unicode-space refusal and the read-only statement guard read a statement under it, so the statement
 * they check is the one DuckDB parses.
 *
 * DuckDB readings Studio's statement readers were shaped by, moved here from their comments (DuckDB 1.5.5 unless
 * stated): on 2026-10-27 it ran all four read query forms, a `SELECT` or `WITH`, `VALUES`, `TABLE`, and `EXPLAIN`
 * without `ANALYZE`; `SELECT * EXCEPT (id) FROM t` is a parser error, the column exclusion being spelled `EXCLUDE`;
 * `(PIVOT orders ON k USING max(note))` is a scalar subquery that answers with another table's value, and `SUMMARIZE`,
 * `DESCRIBE`, `SHOW` and `UNNEST` parse in that place too; a query may lead with `FROM`, so `(FROM t)` is a complete
 * query; `[` opens a list literal; a `--` comment ends at a bare carriage return; and on 1.5 a select-list subquery
 * (`SELECT p.id, (SELECT o.note FROM orders o WHERE ...) AS note FROM products p`) supplies another table's value under
 * a name of this table's.
 */
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };

export const DUCKDB_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as Parameters<typeof grammarFromFacts>[0],
);
