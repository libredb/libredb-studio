import { SQL_GRAMMAR } from "@/lib/db/sql-grammar";
import type { SqlGrammarSpec } from "@/lib/db/sql-grammar/types";

/** Studio's grammar table, read by any id: a key it does not hold answers undefined. */
const TABLE: Readonly<Record<string, SqlGrammarSpec | undefined>> = SQL_GRAMMAR;

/**
 * The grammar row the browser reads engine `id`'s statement text with: Studio's grammar table's own row for the id (its
 * grammar and whether its text is SQL, as declared), or null where the table holds none, which is every provider
 * package's engine: a package's id names no bundled engine (docs/providers/CONTRACT.md, C-106) and the browser is served
 * no grammar (C-116). A reader handed null reads the text with no grammar: it declines what it would read the text for,
 * and never reads it under another grammar. Read by own key, so a prototype key answers null. Each caller reads it with
 * the id of a served engine (`servedEngine`), which has already refused an id the catalog does not serve.
 */
export function heldSqlText(id: string): SqlGrammarSpec | null {
  return Object.hasOwn(TABLE, id) ? (TABLE[id] ?? null) : null;
}
