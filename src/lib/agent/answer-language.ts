import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { lineCommentMarks } from "@/lib/catalog/editor-facts";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import type { AnswerLanguage } from "./replacement";

/**
 * What the open connection's engine says of the text an answer writes for it (#3892). Its grammar counts only where its
 * statements are SQL: the entry of an engine with a language of its own states one too.
 */
export function answerLanguage(catalog: ClientCatalog, engine: ClientEngine): AnswerLanguage {
  return {
    fenceTags: clientFenceTags(catalog),
    grammar: engine.grants.readsSqlText ? (sqlTextOf(engine)?.grammar ?? null) : null,
    commentMarks: lineCommentMarks(engine),
  };
}
