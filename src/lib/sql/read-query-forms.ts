import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type {
  HostPaging as DeclaredHostPaging,
  ReadQueryForms as DeclaredReadQueryForms,
} from "@libredb/provider-sdk/manifest";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { EngineGrants } from "@/lib/db/claim-grants";
import type { HostPaging } from "@/lib/db/host-paging";
import type { EngineRecord } from "@/lib/db/server-catalog";

/**
 * What `run_read_query` tells a caller about one engine's SQL: the statements the
 * engine runs among those the MCP execution fence admits (a `SELECT` or `WITH`, `VALUES`, `TABLE`, and `EXPLAIN`
 * without `ANALYZE`), and how the engine's own SQL pages a result. The fence is one rule for every engine, so a
 * refusal that listed its whole set would offer `TABLE` on an engine that has no such statement; the refusal reads the
 * engine's forms instead (`src/lib/mcp/tools/read-query-limits.ts`). Every engine's record carries its forms
 * (`EngineRecord.readQueryForms`), composed from its package's declaration (`composeReadQueryForms`).
 *
 * Each engine's forms were measured from 2026-10-27 to 2026-11-02 by running each form, most of them through the agent
 * read-only path, and they differ widely: one engine refuses `TABLE`, another runs all four, another has no `EXPLAIN`,
 * another pages by key because its SQL has no `OFFSET`, and another has no `LIMIT`, so its row refusals name its own
 * row limiting clause. Each package states its forms as its `sqlText.readQueryForms` and its page clause as its
 * `sqlText.paging`, or writes its own pages and states no paging, and the package's own source or tests state the
 * measurement.
 */
export interface ReadQueryForms {
  /** The statements, as the refusal names them after "runs one read-only statement:". */
  readonly statements: string;
  /** The engine's own paging clause, as the answer names it after "Page it in SQL:". */
  readonly paging: string;
  /**
   * Whether the engine's SQL has an `OFFSET` for `prepareQuery` to page with. Where it has none, `run_read_query` names
   * no next offset and refuses one before anything is sent, and `paging` says how to page without it.
   */
  readonly pagesWithOffset: boolean;
  /**
   * The engine's own row limiting clause, on an engine whose SQL has no `LIMIT`: `own` names every clause that makes a
   * query its own limit, as "This query has its own ..." reads, and `add` is the clause that reads at most n rows.
   * Absent, the refusals name `LIMIT`.
   */
  readonly rowLimit?: { readonly own: string; readonly add: string };
  /**
   * The statement grammar the engine's statements are read under, the one a register row reviewed
   * (`EngineRecord.statementGrammar`), by reference: `run_read_query`'s fence and its offset refusal read under it.
   */
  readonly grammar: SqlGrammar;
}

const LIMIT_OFFSET = "LIMIT n OFFSET m";

/** The paging words of the `offset-limit` clause. */
const OFFSET_LIMIT = "OFFSET m LIMIT n";

/**
 * The paging words of each clause a package engine's declared paging may state (`sqlText.paging.clause`): an exhaustive
 * Record over the schema's clause values, so a clause the schema adds fails the typecheck until it has words. Each names
 * the order the host's page writer writes for that clause (`prepareHostPage`), so a package engine's forms agree with
 * its declared paging by construction and state no paging words of their own: `limit-offset` pages with
 * `LIMIT n OFFSET m`, and `limit`, under which Studio writes no page past offset 0,
 * names no next offset and pages by key.
 */
const CLAUSE_PAGING_WORDS: Readonly<
  Record<DeclaredHostPaging["clause"], Pick<ReadQueryForms, "paging" | "pagesWithOffset">>
> = Object.freeze({
  "limit-offset": Object.freeze({ paging: LIMIT_OFFSET, pagesWithOffset: true }),
  "offset-limit": Object.freeze({ paging: OFFSET_LIMIT, pagesWithOffset: true }),
  limit: Object.freeze({
    paging: "ORDER BY a unique field, and for the next page add WHERE that field > the last value read",
    pagesWithOffset: false,
  }),
});

/**
 * The read query forms of a package engine whose declaration states `declared` (its `sqlText.readQueryForms`, undefined
 * where it states none), whose pages Studio writes as `paging` states (`EngineRecord.paging`), whose statement grammar
 * is `grammar` (`EngineRecord.statementGrammar`) and whose grants are `grants`, frozen, each carrying the grammar it is
 * read under, or null where `run_read_query` serves none. The tool reads a package's statement only under a
 * grammar a register row reviewed and whose text Studio reads as SQL, since its fence and its offset refusal read the
 * statement under that grammar, and every page it names is either Studio's own writing or the engine session's:
 * - forms that state `sessionPaging`, an engine whose session writes its own page, are its declared statements and the
 *   paging words, offset paging and row limit that member states, where `grants` says a register row reviewed the
 *   grammar (`reviewedGrammar`) and Studio reads its text as SQL (`readsSqlText`);
 * - any other forms are its declared statements and the paging words of the clause Studio writes (`paging`, itself
 *   null without the same two grants).
 * Composed once per record (`composeServerCatalog`).
 *
 * @throws {Error} A host defect: for forms that state `sessionPaging` beside a paging Studio writes, which admission
 *   refuses (`read-query-forms-two-pagings`).
 */
export function composeReadQueryForms(
  declared: DeclaredReadQueryForms | undefined,
  paging: Pick<HostPaging, "clause" | "grammar"> | null,
  grammar: SqlGrammar | null,
  grants: Pick<EngineGrants, "reviewedGrammar" | "readsSqlText">,
): ReadQueryForms | null {
  if (declared === undefined) return null;
  const { statements, sessionPaging } = declared;
  if (sessionPaging === undefined) {
    return paging === null
      ? null
      : Object.freeze({ statements, ...CLAUSE_PAGING_WORDS[paging.clause], grammar: paging.grammar });
  }
  if (paging !== null) {
    throw new Error(
      "composeReadQueryForms: the read query forms state sessionPaging beside a paging Studio writes, which admission refuses (read-query-forms-two-pagings)",
    );
  }
  // A row reviews the grammar the engine declares, so an engine whose grammar a row reviewed holds it.
  if (!grants.reviewedGrammar || !grants.readsSqlText || grammar === null) return null;
  const { rowLimit } = sessionPaging;
  return Object.freeze({
    statements,
    paging: sessionPaging.paging,
    pagesWithOffset:
      sessionPaging.pagesWithOffset ?? absentReading("engines[].sqlText.readQueryForms.sessionPaging.pagesWithOffset"),
    ...(rowLimit === undefined ? {} : { rowLimit: Object.freeze({ own: rowLimit.own, add: rowLimit.add }) }),
    grammar,
  });
}

/**
 * The read query forms `engine`'s record carries, by reference; a record that carries none, an engine
 * `run_read_query` does not serve, is a server fault, refused by name.
 *
 * @throws {Error} Naming the engine, for a record whose `readQueryForms` is null.
 */
export function readQueryFormsOf(engine: Pick<EngineRecord, "id" | "readQueryForms">): ReadQueryForms {
  if (engine.readQueryForms === null) throw new Error(`run_read_query has no read query forms for ${engine.id}`);
  return engine.readQueryForms;
}
