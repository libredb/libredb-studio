/**
 * The read query forms an engine's record carries (docs/providers/CONTRACT.md, clause S-27): a package engine's
 * composed once from the statements it declares and the paging words of the clause its declared paging states, and
 * `readQueryFormsOf`, the one reader of a record's forms, which refuses by name a record that holds none. The by-value
 * refusals of a type that names no engine are held where the forms are read by type, in
 * tests/unit/mcp/read-query-limits.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { HostPaging } from "@/lib/db/host-paging";
import { type EngineId, servedEngineRecord } from "@/lib/db/server-catalog";
import { composeReadQueryForms, READ_QUERY_FORMS, readQueryFormsOf } from "@/lib/sql/read-query-forms";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

const SCHEMA_FILE = path.resolve(
  import.meta.dir,
  "..",
  "..",
  "..",
  "packages/provider-sdk/src/manifest/manifest.schema.json",
);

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
      const forms = composeReadQueryForms({ statements }, { clause });
      expect(forms?.statements).toBe(statements);
      expect(typeof forms?.paging).toBe("string");
      expect(typeof forms?.pagesWithOffset).toBe("boolean");
      expect(Object.isFrozen(forms)).toBe(true);
    }
    // limit-offset's words are the constant every legacy row that pages with LIMIT n OFFSET m holds.
    expect(composeReadQueryForms({ statements }, { clause: "limit-offset" })).toEqual({
      statements,
      paging: "LIMIT n OFFSET m",
      pagesWithOffset: true,
    });
    expect(READ_QUERY_FORMS.postgres).toMatchObject({ paging: "LIMIT n OFFSET m", pagesWithOffset: true });
    expect("rowLimit" in (composeReadQueryForms({ statements }, { clause: "limit-offset" }) ?? {})).toBe(false);
    // No declared forms, or no paging Studio writes: none.
    expect(composeReadQueryForms(undefined, { clause: "limit-offset" })).toBeNull();
    expect(composeReadQueryForms({ statements }, null)).toBeNull();
  });

  test("the paging words of the offset-limit clause are OFFSET m LIMIT n, paging with an offset", () => {
    const statements = `planted ${randomUUID()}`;

    expect(composeReadQueryForms({ statements }, { clause: "offset-limit" })).toEqual({
      statements,
      paging: "OFFSET m LIMIT n",
      pagesWithOffset: true,
    });
  });

  test("a limit clause pages by key and names no next offset", () => {
    const statements = `planted ${randomUUID()}`;

    expect(composeReadQueryForms({ statements }, { clause: "limit" })).toEqual({
      statements,
      paging: "ORDER BY a unique field, and for the next page add WHERE that field > the last value read",
      pagesWithOffset: false,
    });
  });
});

describe("readQueryFormsOf", () => {
  test("a record's read query forms are answered by reference, and a record that holds none is refused by name", () => {
    const forms = composeReadQueryForms({ statements: `planted ${randomUUID()}` }, { clause: "limit-offset" });
    const record = { id: "acmeformed" as EngineId, readQueryForms: forms };

    expect(readQueryFormsOf(record)).toBe(forms as NonNullable<typeof forms>);
    // A legacy record whose row of core's table is null.
    expect(() => readQueryFormsOf(servedEngineRecord("snowflake"))).toThrow(
      "run_read_query has no read query forms for snowflake",
    );
    // A planted package engine that states no forms.
    const { server } = plantedClientCatalog(["acmereads"]);
    const planted = server.engines.get("acmereads");
    expect(planted?.readQueryForms).toBeNull();
    expect(() => readQueryFormsOf(planted as NonNullable<typeof planted>)).toThrow(
      "run_read_query has no read query forms for acmereads",
    );
  });
});
