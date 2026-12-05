/**
 * Druid's generated statements at its move into its provider package: Studio's query generators
 * (`generateTableQuery`, `generateSelectQuery`, `quoteIdentifier`, `quoteObjectPath`) read through the engine the
 * browser holds from a catalog composed over the package's committed manifest,
 * `packages/provider-druid/libredb-provider.json`, admitted as boot admits a bundled package, its grants its own
 * manifest's, under the capabilities provider-meta answers for its record. The titles are the legacy "Druid (8888)
 * generation" block of tests/unit/lib/query-generators.test.ts at 0ebdf19d0, the parent of the move, byte for byte:
 * there the bundled entry's generator quote quoted every name, and here the manifest's `sqlStatements` states it as
 * `identifierQuoting: "double-always"`, which the capabilities carry.
 *
 * A package test cannot hold this: a provider package's tests import no Studio module (tests/unit/package-imports.test.ts),
 * and the generators are Studio's. The file goes with the package when Druid leaves the repository.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { generateSelectQuery, generateTableQuery, quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
import type { ColumnSchema } from "@/lib/types";
import { agentRailOfRecords } from "../../../helpers/bundled-agent-registry";
import { composedCapabilities } from "../../../helpers/generator-engine";
import { admittedFor, VALIDATOR } from "../../../helpers/package-catalog";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
const PACKAGE_DIRECTORY = path.join(ROOT, "packages", "provider-druid");

/**
 * Druid as the browser holds it, from a catalog composed over the package's manifest alone, and the capabilities
 * provider-meta answers for its record.
 */
function servedDruid(): { readonly engine: ClientEngine; readonly capabilities: ProviderCapabilities } {
  const verdict = VALIDATOR.validate(
    JSON.parse(readFileSync(path.join(PACKAGE_DIRECTORY, "libredb-provider.json"), "utf8")),
  );
  if (!verdict.admitted) throw new Error(`the Druid manifest is refused: ${JSON.stringify(verdict.refusals)}`);
  const manifest: ProviderManifest = verdict.manifest;
  const { name, version } = JSON.parse(readFileSync(path.join(PACKAGE_DIRECTORY, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  const pkg = admittedFor(name, manifest, { version, bundled: true, directory: PACKAGE_DIRECTORY });
  const server = composeServerCatalog(
    [pkg],
    [],
    STUDIO_GRANT_REGISTER.withPackageRows(manifestGrantRows(pkg, manifest)),
  );
  const catalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "Druid parity catalog",
    ),
  ) as { engines: ClientEngine[] };
  const engine = catalog.engines.find(({ id }) => id === "druid");
  const record = server.engines.get("druid");
  if (engine === undefined || record === undefined) throw new Error("the composed catalog serves no druid");
  return { engine, capabilities: composedCapabilities(record) };
}

const { engine: ENGINE, capabilities: DRUID_CAPABILITIES } = servedDruid();

const sampleColumns: ColumnSchema[] = [
  { name: "id", type: "integer", nullable: false, isPrimary: true },
  { name: "name", type: "varchar(255)", nullable: false, isPrimary: false },
];

// Every string below was run against Apache Druid 37.0.0 through POST /druid/v2/sql and accepted (issue #265).
describe("Druid (8888) generation", () => {
  const druidCaps = DRUID_CAPABILITIES;

  test("generateTableQuery quotes the datasource and emits the bare statement", () => {
    expect(generateTableQuery(["libredb_demo"], ENGINE, druidCaps)).toBe('SELECT * FROM "libredb_demo";');
  });

  // The trap that makes the default branch correct for Druid rather than merely
  // adequate: Druid rejects ORDER BY on a non-__time column of a plain table scan
  // with 400 "SQL query requires ordering a table by non-time column [[qty]], which
  // is not supported." A generator that ordered by the primary key - the obvious
  // thing to do for a "top 50" - would produce a query that cannot be planned on
  // any Druid datasource. So no provider-generated scan may ever carry ORDER BY.
  test("no generated Druid statement carries ORDER BY", () => {
    expect(generateTableQuery(["libredb_demo"], ENGINE, druidCaps)).not.toContain("ORDER BY");
    expect(generateSelectQuery(["libredb_demo"], sampleColumns, ENGINE, druidCaps)).not.toContain("ORDER BY");
  });

  test("generateSelectQuery emits a double-quoted column list and LIMIT 100", () => {
    const cols: ColumnSchema[] = [
      { name: "id", type: "BIGINT", nullable: true, isPrimary: false },
      { name: "region", type: "VARCHAR", nullable: true, isPrimary: false },
    ];
    expect(generateSelectQuery(["libredb_demo"], cols, ENGINE, druidCaps)).toBe(
      'SELECT\n  "id",\n  "region"\nFROM "libredb_demo"\nWHERE 1=1\nLIMIT 100;',
    );
  });

  test("the __time column is quoted like every other column", () => {
    // __time is mandatory on every datasource, so it is in almost every generated
    // projection. It parses both bare and quoted; quoting it needs no exception.
    const cols: ColumnSchema[] = [{ name: "__time", type: "TIMESTAMP", nullable: false, isPrimary: true }];
    expect(generateSelectQuery(["libredb_demo"], cols, ENGINE, druidCaps)).toContain('  "__time"');
  });

  // The defect this branch exists for (issue #265 review): Calcite reserves a large
  // set of plain lowercase words, so a bare one is a SYNTAX error, not a
  // column-not-found. Verified against Apache Druid 37.0.0:
  //   SELECT count FROM libredb_demo LIMIT 1
  //     -> 400 "Received an unexpected token [count FROM] (line [1], column [8])"
  //   SELECT "count" FROM libredb_demo LIMIT 1
  //     -> 400 "Column 'count' not found in any table"   (syntax fine, no such column)
  // `count` matters most: it is Druid's conventional rollup metric name, so the
  // standard rollup ingestion produces a datasource that has one.
  test("quoteIdentifier quotes reserved words, so a rollup metric column parses", () => {
    for (const word of [
      "count",
      "value",
      "start",
      "end",
      "date",
      "time",
      "year",
      "rows",
      "result",
      "system",
      "window",
      "position",
      "language",
      "period",
      "range",
    ]) {
      expect(quoteIdentifier(word, ENGINE, druidCaps)).toBe(`"${word}"`);
    }
  });

  test("quoteIdentifier quotes unconditionally, reserved or not", () => {
    // No safe unquoted subset is worth detecting: Calcite's reserved list is large
    // and version-dependent, so an ordinary-looking name gets the same treatment.
    expect(quoteIdentifier("libredb_demo", ENGINE, druidCaps)).toBe('"libredb_demo"');
    expect(quoteIdentifier("snowflake_id", ENGINE, druidCaps)).toBe('"snowflake_id"');
    expect(quoteIdentifier("Region", ENGINE, druidCaps)).toBe('"Region"');
    expect(quoteIdentifier("weird name", ENGINE, druidCaps)).toBe('"weird name"');
  });

  test("quoteIdentifier doubles an embedded double quote so it cannot terminate its quoting", () => {
    // Verified via `SELECT 1 AS "we""ird"`, which returns the column name `we"ird`.
    expect(quoteIdentifier('we"ird', ENGINE, druidCaps)).toBe('"we""ird"');
  });

  test("quoteObjectPath quotes each segment and keeps the schema separator intact", () => {
    // Druid's single catalog exposes one user schema, `druid`, and both the bare and
    // the schema-qualified form resolve, so the dot must stay a separator:
    // `SELECT * FROM "druid"."libredb_demo" LIMIT 1` -> HTTP 200.
    expect(quoteObjectPath(["druid", "libredb_demo"], ENGINE, druidCaps)).toBe('"druid"."libredb_demo"');
  });

  test("generateSelectQuery with no columns falls back to a bare star, not a quoted one", () => {
    // `SELECT "*"` would be a column literally named `*`; the star must stay bare.
    expect(generateSelectQuery(["libredb_demo"], [], ENGINE, druidCaps)).toBe(
      'SELECT\n  *\nFROM "libredb_demo"\nWHERE 1=1\nLIMIT 100;',
    );
  });
});
