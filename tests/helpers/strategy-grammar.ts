/**
 * The grammar an explain strategy's test hands it: the statement grammar of the shipped engines that declare the
 * strategy's format (`editor.explainFormat`), read from the shipped engines list (tests/helpers/shipped-engines.ts) and
 * composed by `grammarFromFacts`, exactly as the server catalog composes an engine's statement grammar.
 *
 * A strategy reads a statement under the grammar of the engine the plan is asked of, never under one its module
 * resolves, so its test finds that grammar by the format: an engine's move from the legacy layout into its package edits
 * no strategy test.
 *
 * Thrown by name: a format no shipped engine declares, a declaring engine that states no SQL text, and two declaring
 * engines whose grammar facts differ, since a test handed one of them would then pin only that engine's reading.
 */
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import type { ExplainFormat } from "@/lib/db/types";
import { shippedEngines } from "./shipped-engines";

/** The statement grammar of the shipped engines that declare `format`, or an error naming the format. */
export function grammarDeclaring(format: ExplainFormat): SqlGrammar {
  const declaring = shippedEngines().filter((engine) => engine.declaration.editor?.explainFormat === format);
  if (declaring.length === 0) throw new Error(`no shipped engine declares the explain format ${format}`);
  const facts = declaring.map((engine) => {
    const sqlText = engine.declaration.sqlText as SqlTextEntry | null | undefined;
    if (!sqlText) throw new Error(`${engine.id} declares the explain format ${format} and states no SQL text`);
    return { id: engine.id, grammar: sqlText.grammar };
  });
  const [first, ...rest] = facts;
  for (const other of rest) {
    if (JSON.stringify(other.grammar) !== JSON.stringify(first.grammar)) {
      throw new Error(`${first.id} and ${other.id} declare the explain format ${format} under different grammars`);
    }
  }
  return grammarFromFacts(first.grammar);
}

/** `grammar` with its block comments read by `rule`, every other fact as it states it. */
export function withBlockComment(grammar: SqlGrammar, rule: SqlGrammar["blockComment"]): SqlGrammar {
  return Object.freeze({ ...grammar, blockComment: rule });
}

/** A write behind a comment that holds a SELECT: a DELETE where block comments nest, a SELECT where they are flat. */
export const WRITE_BEHIND_A_NESTED_COMMENT = "/* a /* b */ SELECT 1 */ DELETE FROM t";

/** A SELECT behind a comment that holds an opener: one SELECT where block comments are flat, all comment where they nest. */
export const SELECT_BEHIND_A_FLAT_COMMENT = "/* a /* b */ SELECT 1";
