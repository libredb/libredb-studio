/**
 * InfluxDB's generator cases: describe "the influxql arms", moved out of the shared test
 * tests/unit/lib/query-generators.test.ts whole, with its titles, inputs, assertions and comments kept, and `makeCaps`
 * copied. The rules over every engine stay in that file: the `double-always` quoting and the preview time window on a
 * planted SQL engine, and a language row's text on the Cypher describe. The pair's switch ports or removes
 * tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { generateSelectQuery, generateTableQuery, quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
// The whole module, for the Count assertion, read as the shared file reads it.
import * as generators from "@/lib/query-generators";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { ProviderCapabilities } from "@/lib/db/types";
import { offersSchemaDiagram } from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";
import { evaluateInfluxql } from "@/lib/languages/influxql/policy";
import { influxqlSelectQuery, influxqlTableQuery } from "@/lib/db/providers/timeseries/influxdb/influxql-generators";
import { InfluxqlQuoteError } from "@/lib/db/providers/timeseries/influxdb/influxql-quote";
import { censusConnection } from "../../../helpers/census-connection";
import { generatorEngine } from "../../../helpers/generator-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "CREATE|ALTER|DROP|TRUNCATE",
    ...overrides,
  };
}

// InfluxQL (InfluxDB spec 6.6, 6.7): the arms read the browser-safe InfluxQL generators and quoter, so a tree click
// and Generate Query write the text the provider's read policy allows, the measurement source `"db".."m"`.
describe("the influxql arms", () => {
  const path = ["home", "home"];
  const columns: ColumnSchema[] = [
    { name: "time", type: "time", nullable: false, isPrimary: false },
    { name: "room", type: "tag", nullable: true, isPrimary: false },
    { name: "temp", type: "float", nullable: true, isPrimary: false },
  ];
  let influxCaps: ProviderCapabilities;

  beforeAll(async () => {
    influxCaps = (await createDatabaseProvider(censusConnection("influxdb"))).getCapabilities();
  });

  test("the InfluxDB (InfluxQL) provider declares the influxql language these arms read", () => {
    expect(influxCaps.queryLanguage).toBe("influxql");
  });

  test("quoteIdentifier always double-quotes, with the InfluxQL escapes", () => {
    expect(quoteIdentifier("temp", generatorEngine("influxdb"), influxCaps)).toBe('"temp"');
    expect(quoteIdentifier('we"ird name;x', generatorEngine("influxdb"), influxCaps)).toBe('"we\\"ird name;x"');
    expect(() => quoteIdentifier("bad\u0001name", generatorEngine("influxdb"), influxCaps)).toThrow(InfluxqlQuoteError);
  });

  test('quoteObjectPath writes a [database, measurement] path as the source "db".."m"', () => {
    expect(quoteObjectPath(path, generatorEngine("influxdb"), influxCaps)).toBe('"home".."home"');
    expect(quoteObjectPath(["home", 'we"ird name;x'], generatorEngine("influxdb"), influxCaps)).toBe(
      '"home".."we\\"ird name;x"',
    );
    expect(() => quoteObjectPath(["home"], generatorEngine("influxdb"), influxCaps)).toThrow(RangeError);
    expect(() => quoteObjectPath(["home", "rp", "m"], generatorEngine("influxdb"), influxCaps)).toThrow(RangeError);
  });

  test("quoteObjectPath writes no object as the empty string, as every other dialect does", () => {
    // A modal that is mounted before an object is chosen renders with the empty path (StudioModals);
    // a throw there took the whole Studio down for every influxdb connection.
    expect(quoteObjectPath([], generatorEngine("influxdb"), influxCaps)).toBe("");
    expect(quoteObjectPath([], generatorEngine("postgres"), makeCaps())).toBe("");
  });

  test("a tree click writes the windowed preview of the InfluxQL generator, which the read policy allows", () => {
    const text = generateTableQuery(path, generatorEngine("influxdb"), influxCaps, columns);
    expect(text).toBe(influxqlTableQuery(path));
    expect(text).toBe(
      "-- Newest points of the last hour, LIMIT 50 per series. No row means no point is newer: widen 1h below.\n" +
        'SELECT * FROM "home".."home" WHERE time > now() - 1h ORDER BY time DESC LIMIT 50',
    );
    expect(evaluateInfluxql(text).allowed).toBe(true);
  });

  test("Generate Query writes the preview with its example lines, from the described columns", () => {
    const text = generateSelectQuery(path, columns, generatorEngine("influxdb"), influxCaps);
    expect(text).toBe(influxqlSelectQuery(path, columns));
    expect(text).toContain('SELECT mean("temp") FROM "home".."home"');
    expect(text).toContain('WITH KEY = "room"');
    expect(evaluateInfluxql(text).allowed).toBe(true);
  });

  test("a path that is not [database, measurement] is refused, never spelled", () => {
    expect(() => generateTableQuery(["home"], generatorEngine("influxdb"), influxCaps)).toThrow(RangeError);
    expect(() => generateSelectQuery(["a", "b", "c"], columns, generatorEngine("influxdb"), influxCaps)).toThrow(
      RangeError,
    );
  });

  test("Count stays gated, and the schema diagram is not offered for influxql", () => {
    expect(generators.generateCountQuery(path, generatorEngine("influxdb"), influxCaps)).toBeNull();
    expect(offersSchemaDiagram(influxCaps)).toBe(false);
    // The control: the language the diagram line above it reads, and SQL, keep their answers.
    expect(offersSchemaDiagram(makeCaps({ queryLanguage: "cypher" }))).toBe(false);
    expect(offersSchemaDiagram(makeCaps())).toBe(true);
  });
});
