/**
 * The host's page writer (src/lib/db/host-paging.ts): the page Studio writes into a SELECT of an engine whose record
 * states that Studio writes its pages, under the engine's own grammar, and every other statement left as written.
 *
 * The planted engine's grammar is the SDK's minimal manifest's, and its unpaged ending a made-up clause, `KEEP <word>`,
 * no engine's own. The census at the end holds the writer to every bundled provider whose prepare is the SQL base's own,
 * found by the class that owns `prepareQuery`, so no engine is named here.
 */
import { describe, expect, test } from "bun:test";
import type { HostPaging as DeclaredHostPaging } from "@libredb/provider-sdk/manifest";
import { createDatabaseProvider } from "@/lib/db/factory";
import { QueryError } from "@/lib/db/errors";
import { composeHostPaging, type HostPaging, prepareHostPage } from "@/lib/db/host-paging";
import { SQLBaseProvider } from "@/lib/db/providers/sql/sql-base";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { rawManifest } from "../../helpers/package-catalog";

/** The planted unpaged ending: a statement that ends in `KEEP <word>` is sent as written. */
const KEEP_ENDING = Object.freeze({ source: "\\bKEEP\\s+[A-Z]+\\s*$", flags: "i" as const });

/** The grammar of the SDK's minimal manifest's engine, as the composer compiles a declared one. */
const PLANTED_GRAMMAR = grammarFromFacts(
  rawManifest("acmepaging").engines[0]?.sqlText?.grammar as SqlTextEntry["grammar"],
);

/** Both conditions of the host paging an engine's grants hold. */
const REVIEWED = Object.freeze({ reviewedGrammar: true, readsSqlText: true });

/** The planted engine's host paging, with the planted ending, by the clause `clause`. */
function plantedPaging(
  endings: DeclaredHostPaging["unpagedEndings"] = [KEEP_ENDING],
  clause: DeclaredHostPaging["clause"] = "limit-offset",
): HostPaging {
  const paging = composeHostPaging({ clause, unpagedEndings: endings }, PLANTED_GRAMMAR, REVIEWED);
  if (paging === null) throw new Error("a reviewed planted engine is host-paged");
  return paging;
}

describe("the host's page writer", () => {
  test("the host's page writer bounds a SELECT under the engine's grammar and leaves every other statement as written", () => {
    const paging = plantedPaging();
    const written = (statement: string, options: QueryPrepareOptions = {}) =>
      prepareHostPage(paging, statement, options);

    expect(written("SELECT * FROM t")).toEqual({
      query: "SELECT * FROM t LIMIT 500",
      wasLimited: true,
      limit: 500,
      offset: 0,
    });
    expect(written("WITH x AS (SELECT 1) SELECT * FROM x", { limit: 20, offset: 40 })).toEqual({
      query: "WITH x AS (SELECT 1) SELECT * FROM x LIMIT 20 OFFSET 40",
      wasLimited: true,
      limit: 20,
      offset: 40,
    });
    // The bound goes before a trailing comment and a terminator, which stay as written.
    expect(written("SELECT * FROM t -- note").query).toBe("SELECT * FROM t LIMIT 500 -- note");
    expect(written("SELECT * FROM t;").query).toBe("SELECT * FROM t LIMIT 500;");
    // Load All is a page of 100,000 rows written the same way.
    expect(written("SELECT * FROM t", { unlimited: true, limit: 5 })).toEqual({
      query: "SELECT * FROM t LIMIT 100000",
      wasLimited: true,
      limit: 100_000,
      offset: 0,
    });
    // A statement with its own bound, a write that returns rows and a plan are sent as written.
    for (const statement of [
      "SELECT * FROM t LIMIT 50",
      "INSERT INTO t (a) VALUES (1) RETURNING a",
      "UPDATE t SET a = 1 RETURNING *",
      "EXPLAIN SELECT * FROM t",
    ]) {
      expect(written(statement, { limit: 10, offset: 30 })).toEqual({
        query: statement,
        wasLimited: false,
        limit: 10,
        offset: 30,
      });
    }
    // A limit or offset that is no row bound is the limiter's refusal, for a SELECT.
    expect(() => written("SELECT * FROM t", { limit: -1 })).toThrow(QueryError);
    expect(() => written("SELECT * FROM t", { limit: 10, offset: 1.5 })).toThrow(QueryError);
  });

  test("a limit clause writes LIMIT n at offset 0 and leaves a later page unwritten", () => {
    const paging = plantedPaging([KEEP_ENDING], "limit");
    const written = (statement: string, options: QueryPrepareOptions = {}) =>
      prepareHostPage(paging, statement, options);

    expect(written("SELECT * FROM t", { limit: 20 })).toEqual({
      query: "SELECT * FROM t LIMIT 20",
      wasLimited: true,
      limit: 20,
      offset: 0,
    });
    expect(written("SELECT * FROM t;", { unlimited: true }).query).toBe("SELECT * FROM t LIMIT 100000;");
    // A page past offset 0 is no page the clause writes, so the statement is answered as written and the host refuses
    // its offset before sending it (`unwrittenOffsetRefusal`).
    expect(written("SELECT * FROM t", { limit: 20, offset: 40 })).toEqual({
      query: "SELECT * FROM t",
      wasLimited: false,
      limit: 20,
      offset: 40,
    });
    // A page option that is no row bound is still the limiter's refusal.
    expect(() => written("SELECT * FROM t", { limit: 10, offset: 1.5 })).toThrow(QueryError);
  });

  test("a statement whose end matches an unpaged ending is left as written, its words inside a literal or before a comment read as the engine's grammar reads them", () => {
    const paging = plantedPaging();
    const written = (statement: string) => prepareHostPage(paging, statement, { limit: 10 });

    for (const statement of [
      "SELECT * FROM t KEEP ROWS",
      "select * from t keep rows;",
      "SELECT * FROM t KEEP ROWS -- why",
    ]) {
      expect(written(statement)).toEqual({ query: statement, wasLimited: false, limit: 10, offset: 0 });
    }
    // The ending's words inside a literal or a comment are no end of the statement's code.
    expect(written("SELECT * FROM t WHERE note = 'KEEP ROWS'").query).toBe(
      "SELECT * FROM t WHERE note = 'KEEP ROWS' LIMIT 10",
    );
    expect(written("SELECT * FROM t /* KEEP ROWS */").query).toBe("SELECT * FROM t LIMIT 10 /* KEEP ROWS */");
    // An engine that states no ending has every SELECT bounded.
    expect(prepareHostPage(plantedPaging([]), "SELECT * FROM t KEEP ROWS", { limit: 10 }).query).toBe(
      "SELECT * FROM t KEEP ROWS LIMIT 10",
    );
  });

  test("a text of more than one statement is sent as written, with no bound, whatever its first statement is", () => {
    const paging = plantedPaging();
    for (const statement of [
      "SELECT 1; DELETE FROM t",
      "SELECT * FROM t; SELECT * FROM u",
      "SELECT * FROM t;\nUPDATE t SET a = 1;",
      "WITH x AS (SELECT 1) SELECT * FROM x; INSERT INTO t SELECT * FROM x",
    ]) {
      expect(prepareHostPage(paging, statement, { limit: 5, offset: 10 })).toEqual({
        query: statement,
        wasLimited: false,
        limit: 5,
        offset: 10,
      });
    }
    // One statement with a comment after its terminator is one statement, and still bounded.
    expect(prepareHostPage(paging, "SELECT * FROM t; -- note", { limit: 5 }).query).toBe(
      "SELECT * FROM t LIMIT 5; -- note",
    );
  });

  test("an engine's host paging holds only where a register row reviewed its grammar and Studio reads its text as SQL", () => {
    const declared: DeclaredHostPaging = { clause: "limit-offset", unpagedEndings: [KEEP_ENDING] };
    const paging = composeHostPaging(declared, PLANTED_GRAMMAR, REVIEWED);

    expect(paging?.clause).toBe("limit-offset");
    expect(paging?.grammar).toBe(PLANTED_GRAMMAR);
    expect(paging?.unpagedEndings.map((ending) => [ending.source, ending.flags])).toEqual([[KEEP_ENDING.source, "i"]]);
    expect(Object.isFrozen(paging)).toBe(true);
    expect(Object.isFrozen(paging?.unpagedEndings)).toBe(true);
    expect(composeHostPaging(undefined, PLANTED_GRAMMAR, REVIEWED)).toBeNull();
    expect(composeHostPaging(declared, null, REVIEWED)).toBeNull();
    expect(composeHostPaging(declared, PLANTED_GRAMMAR, { ...REVIEWED, reviewedGrammar: false })).toBeNull();
    expect(composeHostPaging(declared, PLANTED_GRAMMAR, { ...REVIEWED, readsSqlText: false })).toBeNull();
  });
});

/** The planted engine's host paging under the offset-limit clause, with no unpaged ending. */
function offsetLimitPaging(): HostPaging {
  const paging = composeHostPaging({ clause: "offset-limit", unpagedEndings: [] }, PLANTED_GRAMMAR, REVIEWED);
  if (paging === null) throw new Error("a reviewed planted engine is host-paged");
  return paging;
}

describe("the host's page writer under the offset-limit clause", () => {
  test("an offset-limit clause puts OFFSET before LIMIT on a page past the first", () => {
    expect(prepareHostPage(offsetLimitPaging(), "SELECT * FROM t", { limit: 50, offset: 100 })).toEqual({
      query: "SELECT * FROM t OFFSET 100 LIMIT 50",
      wasLimited: true,
      limit: 50,
      offset: 100,
    });
    // Before a trailing comment and a terminator, where the limiter placed its bound.
    expect(prepareHostPage(offsetLimitPaging(), "SELECT * FROM t -- note", { limit: 5, offset: 10 }).query).toBe(
      "SELECT * FROM t OFFSET 10 LIMIT 5 -- note",
    );
  });

  test("an offset-limit clause transposes the bound it appended and not an identical pair inside a comment", () => {
    const prepared = prepareHostPage(offsetLimitPaging(), "SELECT * FROM (SELECT 1) t /* LIMIT 50 OFFSET 100 */", {
      limit: 50,
      offset: 100,
    });

    expect(prepared.query).toBe("SELECT * FROM (SELECT 1) t OFFSET 100 LIMIT 50 /* LIMIT 50 OFFSET 100 */");
    expect(prepared.wasLimited).toBe(true);
  });

  test("an offset-limit clause writes LIMIT n alone at offset 0", () => {
    expect(prepareHostPage(offsetLimitPaging(), "SELECT * FROM t", { limit: 50 })).toEqual({
      query: "SELECT * FROM t LIMIT 50",
      wasLimited: true,
      limit: 50,
      offset: 0,
    });
  });

  test("an offset-limit clause leaves a statement the limiter did not touch as written", () => {
    for (const statement of ["SHOW CATALOGS", "EXPLAIN SELECT * FROM t", "SELECT 1; SELECT 2"]) {
      expect(prepareHostPage(offsetLimitPaging(), statement, { limit: 50, offset: 100 })).toEqual({
        query: statement,
        wasLimited: false,
        limit: 50,
        offset: 100,
      });
    }
  });

  test("an offset-limit clause leaves a statement that carries its own OFFSET m LIMIT n alone", () => {
    const statement = "SELECT * FROM t OFFSET 1 LIMIT 3";

    expect(prepareHostPage(offsetLimitPaging(), statement, { limit: 50 })).toEqual({
      query: statement,
      wasLimited: false,
      limit: 50,
      offset: 0,
    });
    expect(prepareHostPage(offsetLimitPaging(), statement, { limit: 50, offset: 100 }).query).toBe(statement);
  });
});

describe("the host's page writer against the bundled providers", () => {
  /** What a prepare answers, or the class and message of what it throws. */
  function answerOf(prepare: () => unknown): unknown {
    try {
      return prepare();
    } catch (error) {
      return { threw: (error as Error).constructor.name, message: (error as Error).message };
    }
  }

  const STATEMENTS = [
    "SELECT * FROM t",
    "select * from t;",
    "  SELECT a, b FROM t WHERE x = 1 -- note",
    "SELECT * FROM t /* c */",
    "SELECT * FROM t LIMIT 50",
    "SELECT * FROM t LIMIT 50 OFFSET 5",
    "WITH x AS (SELECT 1) SELECT * FROM x",
    "SELECT * FROM t WHERE note = 'FORMAT TSV'",
    "SELECT * FROM t ALLOW FILTERING",
    "SELECT * FROM t OFFSET 5",
    "INSERT INTO t (a) VALUES (1) RETURNING a",
    "UPDATE t SET a = 1 RETURNING *",
    "EXPLAIN SELECT * FROM t",
    "VALUES (1), (2)",
    "SELECT * FROM t WHERE name = 'O\\'Brien';",
    "SELECT * FROM t # trailing",
    "",
    "-- only a comment",
    "SELECT * FROM a UNION ALL SELECT * FROM b",
  ];
  const OPTIONS: QueryPrepareOptions[] = [
    {},
    { limit: 100 },
    { limit: 100, offset: 200 },
    { unlimited: true },
    { limit: -1 },
  ];

  test("for every bundled engine whose prepare is the SQL base's own, the host's page writer under its record's grammar prepares what its provider prepares", async () => {
    let compared = 0;
    let withClauses = 0;
    // Each provider built unconnected from its census connection, none ever dialled.
    const providers = await Promise.all(
      Object.entries(CENSUS_CONNECTION).map(
        async ([id, connection]) => [id, await createDatabaseProvider(connection)] as const,
      ),
    );
    for (const [id, provider] of providers) {
      if (!(provider instanceof SQLBaseProvider)) continue;
      // The class that owns `prepareQuery`, found up the prototype chain.
      let owner = Object.getPrototypeOf(provider);
      while (!Object.hasOwn(owner, "prepareQuery")) owner = Object.getPrototypeOf(owner);
      if (owner !== SQLBaseProvider.prototype) continue;
      const record = LEGACY_ENGINES.get(id);
      if (record?.statementGrammar === null || record === undefined)
        throw new Error(`${id} has no legacy record grammar`);
      const paging = composeHostPaging(
        { clause: "limit-offset", unpagedEndings: [] },
        record.statementGrammar,
        REVIEWED,
      );
      if (paging === null) throw new Error("a reviewed grammar is host-paged");
      if (record.statementGrammar.trailingLimitClauses.length > 0) withClauses += 1;
      for (const statement of STATEMENTS) {
        for (const options of OPTIONS) {
          compared += 1;
          expect({
            id,
            statement,
            options,
            answer: answerOf(() => prepareHostPage(paging, statement, { ...options })),
          }).toEqual({
            id,
            statement,
            options,
            answer: answerOf(() => provider.prepareQuery(statement, { ...options })),
          });
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
    // The writer meets a grammar whose trailing limit clauses follow the bound.
    expect(withClauses).toBeGreaterThan(0);
  });

  // The session-backed provider's query prepares again the statement its prepareQuery answered, so the writer handed
  // its own output must send that statement unchanged, never a second bound.
  test("the host's page writer leaves a statement it bounded unchanged when handed it again, under every grammar the tests resolve", () => {
    const grammars = new Set([PLANTED_GRAMMAR]);
    for (const record of LEGACY_ENGINES.values()) {
      if (record.statementGrammar !== null) grammars.add(record.statementGrammar);
    }
    const again: QueryPrepareOptions[] = [{}, { unlimited: true }];
    let bounded = 0;
    for (const grammar of grammars) {
      const paging = composeHostPaging({ clause: "limit-offset", unpagedEndings: [] }, grammar, REVIEWED);
      if (paging === null) throw new Error("a reviewed grammar is host-paged");
      for (const statement of STATEMENTS) {
        for (const options of OPTIONS) {
          const first = answerOf(() => prepareHostPage(paging, statement, { ...options }));
          if (!(first as { wasLimited?: boolean }).wasLimited) continue;
          bounded += 1;
          const { query } = first as { query: string };
          for (const second of again) {
            expect({ statement, options, second, query: prepareHostPage(paging, query, second).query }).toEqual({
              statement,
              options,
              second,
              query,
            });
          }
        }
      }
    }
    expect(grammars.size).toBeGreaterThan(1);
    expect(bounded).toBeGreaterThan(0);
  });
});
