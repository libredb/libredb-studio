/**
 * The page Studio writes into an engine's statement (docs/providers/CONTRACT.md, clauses S-25 and C-85).
 *
 * An engine whose declaration states `sqlText.paging` asks Studio to write its bounded pages. The record's member
 * (`EngineRecord.paging`) is composed once, by `composeHostPaging`, from that declaration, the grammar its statements
 * are read under and its grants: it holds only where a register row reviewed the grammar the engine declares and Studio
 * grants that its text is SQL, and is null otherwise, so an engine whose grammar no row reviewed keeps its session's own
 * page. Every host reader reads that one member and nothing else of the declaration for it.
 *
 * `prepareHostPage` is the writer: the SQL base's `prepareQuery` (src/lib/db/providers/sql/sql-base.ts) with the
 * record's grammar in place of a type and the engine's unpaged endings, in the shape the legacy steps read
 * (`PreparedQuery`), so the page probe (`probePastPage` and `pageOfProbe` in src/lib/api/page-probe.ts) applies to it
 * unchanged. A SELECT is bounded by the limiter under the record's grammar (`applyLimitUnderGrammar`), a trailing
 * `LIMIT n OFFSET m`, or `LIMIT n` alone at offset 0, before the statement's trailing limit clauses; under the
 * `offset-limit` clause the bound the limiter wrote is then transposed into `OFFSET m LIMIT n` in place
 * (`transposedBound`), for a grammar that reads `OFFSET` only before `LIMIT`; under the `limit` clause, an engine's
 * whose SQL has no `OFFSET`, only the page at offset 0 is written, so a page past it meets the statement as written and
 * the host refuses its offset; a statement that
 * is no SELECT, one the limiter leaves alone (its own bound, an end it may not cut), one whose code up to its end
 * matches an unpaged ending and a text of more than one statement are answered as written, `wasLimited` false. tests/unit/db/host-paging.test.ts holds the
 * writer equal to every bundled provider whose prepare is the SQL base's own.
 *
 * A statement the writer did not bound runs the same at every offset, so the host never sends one with a non-zero
 * offset: `unwrittenOffsetRefusal` is Studio's refusal of that request, not-sent, before anything is sent.
 */
import type { HostPaging as DeclaredHostPaging } from "@libredb/provider-sdk/manifest";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { StudioOffsetRefusal } from "@/lib/db/errors";
import type { PreparedQuery, QueryPrepareOptions } from "@/lib/db/types";
import {
  analyzeUnderGrammar,
  applyLimitUnderGrammar,
  DEFAULT_QUERY_LIMIT,
  MAX_UNLIMITED_ROWS,
} from "@/lib/db/utils/query-limiter";
import { readStatementEnd } from "@/lib/sql/statement-end";
import { countCodeStatements, type ExecutionUnit, unitIsModuleBody } from "@/lib/sql/statement-splitter";

/**
 * That Studio writes an engine's bounded pages: the clause it writes (the declared `clause`), the grammar the engine's
 * statements are read under, by reference (`EngineRecord.statementGrammar`), and its unpaged endings, compiled once.
 * Frozen, its list of endings too; a compiled pattern carries no global flag, so testing one keeps no state.
 */
export interface HostPaging {
  readonly clause: DeclaredHostPaging["clause"];
  readonly grammar: SqlGrammar;
  readonly unpagedEndings: readonly RegExp[];
}

/**
 * The host paging of an engine that declares `declared` (its `sqlText.paging`, undefined where it states none), whose
 * statements are read under `grammar` and whose grants are `grants`: the clause, `grammar` by reference and each
 * unpaged ending compiled with its flags, where the engine declares paging, a register row reviewed the grammar it
 * declares (`grants.reviewedGrammar`) and Studio reads its text as SQL (`grants.readsSqlText`); null otherwise, and
 * null for an engine whose grammar is null, which states no SQL text. The SDK's validator compiled each ending at
 * admission, so a pattern that does not compile reaching this is a host defect, thrown as the same error.
 */
export function composeHostPaging(
  declared: DeclaredHostPaging | undefined,
  grammar: SqlGrammar | null,
  grants: Pick<EngineGrants, "reviewedGrammar" | "readsSqlText">,
): HostPaging | null {
  if (declared === undefined || grammar === null || !grants.reviewedGrammar || !grants.readsSqlText) return null;
  return Object.freeze({
    clause: declared.clause,
    grammar,
    unpagedEndings: Object.freeze(declared.unpagedEndings.map(({ source, flags }) => new RegExp(source, flags))),
  });
}

/** Whether `statement`'s code up to its end, its terminator and trailing comments outside, matches an unpaged ending. */
function endsUnpaged(paging: HostPaging, statement: string): boolean {
  const code = statement.slice(0, readStatementEnd(statement, paging.grammar).end);
  return paging.unpagedEndings.some((ending) => ending.test(code));
}

/**
 * The statement Studio sends for `statement` with the page `options` on an engine `paging` describes, in the shape the
 * legacy prepare answers: the effective limit, `MAX_UNLIMITED_ROWS` for `unlimited` and otherwise the limit or
 * `DEFAULT_QUERY_LIMIT`, the offset, and, for a SELECT the limiter bounds whose end matches no unpaged ending, the
 * statement with the bound written and `wasLimited` true; every other statement as written, `wasLimited` false, and so
 * a page past offset 0 under the `limit` clause, which writes no `OFFSET`, and a text of more than one statement, counted under the engine's grammar as the confirmation gate and the script path
 * split it (`countCodeStatements`), whatever its first statement is.
 *
 * @throws {QueryError} For a SELECT, a limit or offset that is no row bound (`assertRowBounds`), as the limiter refuses
 *   it, and a statement that ends in more trailing limit clauses than the limiter strips.
 */
export function prepareHostPage(
  paging: HostPaging,
  statement: string,
  options: QueryPrepareOptions = {},
): PreparedQuery {
  const { limit = DEFAULT_QUERY_LIMIT, offset = 0, unlimited = false } = options;
  const effectiveLimit = unlimited ? MAX_UNLIMITED_ROWS : limit;
  const asWritten = { query: statement, wasLimited: false, limit: effectiveLimit, offset };
  if (analyzeUnderGrammar(statement, paging.grammar).type !== "SELECT") return asWritten;
  // The limiter first, as the SQL base's prepare runs it, so a page option that is no row bound is refused alike.
  const written = applyLimitUnderGrammar(statement, effectiveLimit, offset, paging.grammar);
  if (paging.clause === "limit" && offset > 0) return asWritten;
  if (endsUnpaged(paging, statement) || countCodeStatements(statement, paging.grammar) > 1) return asWritten;
  const query =
    paging.clause === "offset-limit" && written.wasLimited && offset > 0
      ? transposedBound(statement, written.sql, effectiveLimit, offset)
      : written.sql;
  return { query, wasLimited: written.wasLimited, limit: effectiveLimit, offset };
}

/**
 * `written`, the statement the limiter bounded `statement` into with `LIMIT limit OFFSET offset`, with that bound
 * rewritten as `OFFSET offset LIMIT limit` in the place the limiter chose (before a trailing comment, a terminator and
 * the grammar's trailing limit clauses). The occurrence rewritten is chosen by reconstruction, not by position: the one
 * whose removal, with the single space the limiter wrote before it, yields the statement back, since an identical pair
 * may stand inside a trailing comment (which `lastIndexOf` would find) or a subquery (which `indexOf` would find).
 *
 * @throws {Error} Where no occurrence reconstructs the statement, a host defect: the limiter wrote its bound otherwise
 *   than as one inserted clause.
 */
function transposedBound(statement: string, written: string, limit: number, offset: number): string {
  const emitted = `LIMIT ${limit} OFFSET ${offset}`;
  const source = statement.trim();
  let appended = -1;
  for (let at = written.indexOf(emitted); at !== -1; at = written.indexOf(emitted, at + 1)) {
    if (written.slice(0, at - 1) + written.slice(at + emitted.length) === source) appended = at;
  }
  if (appended === -1) {
    throw new Error(`The host's page writer found no bound "${emitted}" it inserted into the statement to transpose.`);
  }
  return `${written.slice(0, appended)}OFFSET ${offset} LIMIT ${limit}${written.slice(appended + emitted.length)}`;
}

/**
 * The text the last unit of the editor's script (POST /api/db/multi-query) is sent as on an engine `paging` describes,
 * read with the request's page `options`: its last statement with the page written into it where the writer bounds it
 * (`prepareHostPage`), spliced back in place, and everything else as written; a unit of several statements that is a
 * module definition (`unitIsModuleBody`) is sent whole as written, since its last statement is part of the body the
 * server stores. The legacy bridge bounds a legacy provider's last unit by the same rule (`boundedText` in
 * src/lib/provider-host/legacy-bridge.ts). No row past the page is probed: a script's answer is every row its statement
 * returned.
 *
 * @throws {QueryError} A limit or offset that is no row bound, for a last statement that is a SELECT.
 */
export function hostScriptUnitText(paging: HostPaging, unit: ExecutionUnit, options: QueryPrepareOptions): string {
  if (unit.statements.length > 1 && unitIsModuleBody(unit, paging.grammar)) return unit.sql;
  const tail = unit.statements[unit.statements.length - 1] as ExecutionUnit["statements"][number];
  const { query } = prepareHostPage(paging, tail.sql, options);
  return unit.sql.slice(0, tail.start - unit.start) + query + unit.sql.slice(tail.end - unit.start);
}

/**
 * The text the last unit of a script inside a transaction is sent as on an engine `paging` describes, read with the
 * request's page `options`: a unit of one statement prepared by the writer (`prepareHostPage`), any other unit as
 * written, as the legacy bridge bounds a legacy provider's (`bridgedTransactionScriptUnit` in
 * src/lib/provider-host/legacy-bridge.ts). No row past the page is probed.
 *
 * @throws {QueryError} A limit or offset that is no row bound, for a unit that is a SELECT.
 */
export function hostTransactionUnitText(paging: HostPaging, unit: ExecutionUnit, options: QueryPrepareOptions): string {
  return unit.statements.length === 1 ? prepareHostPage(paging, unit.sql, options).query : unit.sql;
}

/**
 * Studio's refusal, before anything is sent, of the non-zero `offset` asked of a statement the host's page writer did
 * not bound, or of a statement Studio composed on a provider package's session (`composedStatement` in
 * src/lib/api/session-target.ts): the statement runs the same at every offset, so its first rows would be answered as
 * the page the offset names, and a statement that writes would run again.
 */
export function unwrittenOffsetRefusal(offset: number): StudioOffsetRefusal {
  return new StudioOffsetRefusal(
    `Studio did not write a page into this statement, so it did not send it at offset ${offset}: its first rows would have been answered as the page that offset names.`,
  );
}
