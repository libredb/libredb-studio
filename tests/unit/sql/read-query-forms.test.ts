/**
 * The read query forms an engine's record carries: a package engine's composed once from the statements it declares and
 * the paging words of the clause its declared paging states, and `readQueryFormsOf`, the one reader of a record's
 * forms, which refuses by name a record that holds none. The by-value refusals of a type that names no engine are held
 * where the forms are read by type, in tests/unit/mcp/read-query-limits.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { HostPaging } from "@/lib/db/host-paging";
import { type EngineId, servedEngineRecord } from "@/lib/db/server-catalog";
import { composeReadQueryForms, readQueryFormsOf } from "@/lib/sql/read-query-forms";
import { mcpStatementToolFor } from "@/lib/mcp/tools/statement-arms";
import { mcpPackageSqlCatalog } from "../../helpers/agent-package-catalog";
import { plantedEngineId } from "../../helpers/generator-engine";
import { type EditableEngine, withCatalog } from "../../helpers/package-catalog";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";
import { sdkSchemaFile } from "../../helpers/sdk-files";

/** The grants of an engine whose grammar a register row reviewed and whose text Studio reads as SQL. */
const REVIEWED = Object.freeze({ readsSqlText: true });

/** A statement grammar the forms carry by reference, told apart by a generated mark. */
const GRAMMAR = Object.freeze({ planted: randomUUID() }) as unknown as SqlGrammar;

/** The session paging of an engine whose SQL has no LIMIT, in neutral words no engine of Studio's writes. */
const SESSION_PAGING = Object.freeze({
  paging: "ORDER BY ... SKIP m ROWS TAKE n ROWS",
  pagesWithOffset: true,
  rowLimit: Object.freeze({ own: "TAKE FIRST or SKIP ... TAKE", add: "TAKE FIRST n ROWS" }),
});

/** An engine edit that states the read query forms `statements` with `SESSION_PAGING` and no SQL paging. */
const withSessionPaging =
  (statements: string) =>
  (engine: EditableEngine): void => {
    delete (engine.sqlText as { paging?: unknown }).paging;
    engine.sqlText.readQueryForms = { statements, sessionPaging: structuredClone(SESSION_PAGING) };
  };

const SCHEMA_FILE = sdkSchemaFile();

/** Every clause value the schema admits for `sqlText.paging`, read from the schema file itself. */
function schemaClauses(): readonly HostPaging["clause"][] {
  const schema = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as {
    $defs: { hostPaging: { properties: { clause: { enum: HostPaging["clause"][] } } } };
  };
  return schema.$defs.hostPaging.properties.clause.enum;
}

describe("composeReadQueryForms", () => {
  test("the paging words of a package engine are the words of the clause it declares, for every clause the schema admits", () => {
    const statements = `planted ${randomUUID()}`;
    const clauses = schemaClauses();

    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) {
      const forms = composeReadQueryForms({ statements }, { clause, grammar: GRAMMAR }, GRAMMAR, REVIEWED);
      expect(forms?.statements).toBe(statements);
      expect(typeof forms?.paging).toBe("string");
      expect(typeof forms?.pagesWithOffset).toBe("boolean");
      expect(Object.isFrozen(forms)).toBe(true);
    }
    // limit-offset's words are the constant every legacy row that pages with LIMIT n OFFSET m holds.
    expect(
      composeReadQueryForms({ statements }, { clause: "limit-offset", grammar: GRAMMAR }, GRAMMAR, REVIEWED),
    ).toEqual({
      statements,
      paging: "LIMIT n OFFSET m",
      pagesWithOffset: true,
      grammar: GRAMMAR,
    });
    expect(
      "rowLimit" in
        (composeReadQueryForms({ statements }, { clause: "limit-offset", grammar: GRAMMAR }, GRAMMAR, REVIEWED) ?? {}),
    ).toBe(false);
    // No declared forms, or no paging Studio writes: none.
    expect(
      composeReadQueryForms(undefined, { clause: "limit-offset", grammar: GRAMMAR }, GRAMMAR, REVIEWED),
    ).toBeNull();
    expect(composeReadQueryForms({ statements }, null, GRAMMAR, REVIEWED)).toBeNull();
  });

  test("the paging words of the offset-limit clause are OFFSET m LIMIT n, paging with an offset", () => {
    const statements = `planted ${randomUUID()}`;

    expect(
      composeReadQueryForms({ statements }, { clause: "offset-limit", grammar: GRAMMAR }, GRAMMAR, REVIEWED),
    ).toEqual({
      statements,
      paging: "OFFSET m LIMIT n",
      pagesWithOffset: true,
      grammar: GRAMMAR,
    });
  });

  test("a limit clause pages by key and names no next offset", () => {
    const statements = `planted ${randomUUID()}`;

    expect(composeReadQueryForms({ statements }, { clause: "limit", grammar: GRAMMAR }, GRAMMAR, REVIEWED)).toEqual({
      statements,
      paging: "ORDER BY a unique field, and for the next page add WHERE that field > the last value read",
      pagesWithOffset: false,
      grammar: GRAMMAR,
    });
  });
});

describe("composeReadQueryForms for an engine whose session writes its own page", () => {
  test("an engine whose session writes its own page states its paging words, and run_read_query reads them", async () => {
    const statements = `a SELECT, or a planted ${randomUUID()}`;
    const forms = composeReadQueryForms({ statements, sessionPaging: SESSION_PAGING }, null, GRAMMAR, REVIEWED);

    // The forms carry the grammar they are read under, by reference.
    expect(forms).toEqual({ statements, ...SESSION_PAGING, grammar: GRAMMAR });
    expect(forms?.grammar).toBe(GRAMMAR);
    expect(Object.isFrozen(forms)).toBe(true);
    expect(Object.isFrozen(forms?.rowLimit)).toBe(true);
    // A session paging with no row limit states none, and the refusals name LIMIT.
    const unlimited = composeReadQueryForms(
      { statements, sessionPaging: { paging: SESSION_PAGING.paging, pagesWithOffset: true } },
      null,
      GRAMMAR,
      REVIEWED,
    );
    expect(unlimited).toEqual({ statements, paging: SESSION_PAGING.paging, pagesWithOffset: true, grammar: GRAMMAR });
    expect("rowLimit" in (unlimited ?? {})).toBe(false);

    // Over a served record: the forms its declaration states, with no paging Studio writes.
    const id = plantedEngineId();
    await withCatalog(mcpPackageSqlCatalog({ id, statements: null, declare: withSessionPaging(statements) }), () => {
      const engine = servedEngineRecord(id);
      expect(engine.paging).toBeNull();
      expect<unknown>(readQueryFormsOf(engine)).toEqual({
        statements,
        ...SESSION_PAGING,
        grammar: engine.statementGrammar,
      });
      expect(readQueryFormsOf(engine).grammar).toBe(
        engine.statementGrammar as NonNullable<typeof engine.statementGrammar>,
      );
      expect(mcpStatementToolFor(id)).toBe("run_read_query");
    });
  });

  test("a session paging that leaves its offset claim out refuses an offset", () => {
    // An engine whose session pages with no offset leaves the claim out (#3252); the composition writes its none, so
    // run_read_query names no next offset and refuses one before anything is sent.
    const statements = `a SELECT, or a planted ${randomUUID()}`;
    const forms = composeReadQueryForms(
      { statements, sessionPaging: { paging: SESSION_PAGING.paging } },
      null,
      GRAMMAR,
      REVIEWED,
    );

    expect(forms?.pagesWithOffset).toBe(false);
    expect(Object.hasOwn(forms ?? {}, "pagesWithOffset")).toBe(true);
    expect(forms).toEqual({ statements, paging: SESSION_PAGING.paging, pagesWithOffset: false, grammar: GRAMMAR });
  });

  test("session paging under a grammar no register row reviews serves nothing", async () => {
    const statements = `a SELECT, or a planted ${randomUUID()}`;
    const declared = { statements, sessionPaging: SESSION_PAGING };

    // No reviewed grammar is null, and a reviewed one whose text Studio does not read as SQL serves nothing either.
    expect(composeReadQueryForms(declared, null, null, { readsSqlText: true })).toBeNull();
    expect(composeReadQueryForms(declared, null, GRAMMAR, { readsSqlText: false })).toBeNull();
    expect(composeReadQueryForms(declared, null, null, { readsSqlText: false })).toBeNull();

    // Over a served record whose row reviews no grammar: no forms, so run_read_query does not serve it.
    const id = plantedEngineId();
    await withCatalog(
      mcpPackageSqlCatalog({
        id,
        statements: null,
        declare: withSessionPaging(statements),
        row: { grammarSha256: null },
      }),
      () => {
        const engine = servedEngineRecord(id);
        expect(engine.grants.reviewedGrammar).toBe(false);
        expect(engine.readQueryForms).toBeNull();
        expect(mcpStatementToolFor(id)).toBeNull();
      },
    );
  });

  test("forms that state session paging beside a paging Studio writes are a host defect, refused by name", () => {
    expect(() =>
      composeReadQueryForms(
        { statements: "a SELECT", sessionPaging: SESSION_PAGING },
        { clause: "limit-offset", grammar: GRAMMAR },
        GRAMMAR,
        REVIEWED,
      ),
    ).toThrow(
      "composeReadQueryForms: the read query forms state sessionPaging beside a paging Studio writes, which admission refuses (read-query-forms-two-pagings)",
    );
  });
});

describe("readQueryFormsOf", () => {
  test("a record's read query forms are answered by reference, and a record that holds none is refused by name", () => {
    const forms = composeReadQueryForms(
      { statements: `planted ${randomUUID()}` },
      { clause: "limit-offset", grammar: GRAMMAR },
      GRAMMAR,
      REVIEWED,
    );
    const record = { id: "acmeformed" as EngineId, readQueryForms: forms };

    expect(readQueryFormsOf(record)).toBe(forms as NonNullable<typeof forms>);
    // A legacy record whose row of core's table is null had LibreDB's as its last subject (#3182).
    // A planted package engine that states no forms.
    const { server } = plantedClientCatalog(["acmereads"]);
    const planted = server.engines.get("acmereads");
    expect(planted?.readQueryForms).toBeNull();
    expect(() => readQueryFormsOf(planted as NonNullable<typeof planted>)).toThrow(
      "run_read_query has no read query forms for acmereads",
    );
  });
});
