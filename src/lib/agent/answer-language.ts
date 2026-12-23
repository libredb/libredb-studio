import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { editorLanguageOfTabType, lineCommentMarks, tabTypeOf } from "@/lib/catalog/editor-facts";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import type { AnswerLanguage } from "./replacement";

/**
 * What the open connection's engine says of the text an answer writes for it (#3892). The grammar counts where the
 * engine's query tab is an SQL tab, as it does for Run: the entry of an engine with a language of its own has one too.
 */
export function answerLanguage(catalog: ClientCatalog, engine: ClientEngine): AnswerLanguage {
  const isSql = editorLanguageOfTabType(catalog, tabTypeOf(engine)) === "sql";
  return {
    fenceTags: clientFenceTags(catalog),
    grammar: isSql ? (sqlTextOf(engine)?.grammar ?? null) : null,
    commentMarks: lineCommentMarks(engine),
  };
}
