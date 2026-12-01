/**
 * ClickHouse's export and migration answers at its move into its provider package: Studio's real writers
 * (`buildResultExport`, `migrationDdlOf`, `generateMigrationSQL`) read through the engine the browser holds from a
 * catalog composed over the package's committed manifest, `packages/provider-clickhouse/libredb-provider.json`, admitted
 * as boot admits a bundled package, its grants its own manifest's, against what the same writers answered through the
 * legacy bundled entry at a2b360bb6, the commit before the legacy provider was deleted
 * (`tests/fixtures/package-parity/clickhouse-legacy-writers.json`, whose `//` member says how each half was captured).
 *
 * A package test cannot hold this: a provider package's tests import no Studio module (tests/unit/package-imports.test.ts),
 * and the writers are Studio's. Every answer that differs is one of `ANSWER_CHANGES`, each naming its row of the parity
 * ledger (tests/unit/isolation-parity-ledger.json), and every listed change is met, so neither an unrecorded difference
 * nor a stale entry passes. The file goes with the package when ClickHouse leaves the repository.
 */
import { describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { migrationDdlOf } from "@/lib/db/migration-ddl";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { buildResultExport } from "@/lib/export/result-export";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { generateMigrationSQL } from "@/lib/schema-diff/migration-generator";
import type { ColumnDiff, SchemaDiff } from "@/lib/schema-diff/types";
import { agentRailOfRecords } from "../../../helpers/bundled-agent-registry";
import { admittedFor, VALIDATOR } from "../../../helpers/package-catalog";
import { FROZEN_NOW, FULL_DIFF } from "../migration-ddl/fixtures";
import { renderExportGolden } from "../sql-writing/export-fixtures";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
const PACKAGE_DIRECTORY = path.join(ROOT, "packages", "provider-clickhouse");
const LEGACY_FILE = path.join(ROOT, "tests", "fixtures", "package-parity", "clickhouse-legacy-writers.json");

interface LegacyWriters {
  readonly exportGolden: readonly string[];
  readonly migrationGolden: string;
  readonly cells: readonly {
    readonly columnTypes: Record<string, string>;
    readonly row: Record<string, unknown>;
    readonly legacy: string;
  }[];
  readonly columns: readonly {
    readonly column: ColumnDiff;
    readonly columnDef: string;
    readonly modifyColumn: unknown;
  }[];
  readonly csv: readonly {
    readonly columnTypes: Record<string, string>;
    readonly rows: Record<string, unknown>[];
    readonly legacy: string;
  }[];
}

const LEGACY = JSON.parse(readFileSync(LEGACY_FILE, "utf8")) as LegacyWriters;

/** One answer the move changed: the legacy text, the text now, and the parity ledger row recording it. */
interface AnswerChange {
  readonly row: string;
  readonly legacy: string;
  readonly now: string;
}

const skipped = (column: string, holds: string): string =>
  `-- Row 1 skipped: column "${column}" holds ${holds}, which clickhouse has no literal for.`;
const goldenLine = (call: string, answer: string): string => `${call} => ${JSON.stringify(answer)}`;
const insertOf = (value: string): string => `INSERT INTO t ("c") VALUES (${value});`;

const WRONG_SHAPE = "clickhouse/exportWrongShapeSentence";
const CONTAINER_CASE = "clickhouse/exportContainerCase";

/** Every answer the move changed over the inputs below, each recorded in the parity ledger. */
const ANSWER_CHANGES: readonly AnswerChange[] = [
  ...[
    ["t", "a Tuple that does not have its declared elements", "a row that does not have its declared shape"],
    ["a", "a Array that does not have its declared shape", "an array that does not have its declared shape"],
    ["m", "a Map that does not have its declared shape", "a map that does not have its declared shape"],
  ].map(([column, legacy, now]) => ({
    row: WRONG_SHAPE,
    legacy: skipped(column as string, legacy as string),
    now: skipped(column as string, now as string),
  })),
  ...[
    ['insert("Array(Array(Int32))", ["x"])', "a Array that does not have its declared shape", "an array"],
    ['insert("Map(String, Array(Int32))", {"a":"x"})', "a Array that does not have its declared shape", "an array"],
    ['insert("Array(Map(String, Int32))", ["x"])', "a Map that does not have its declared shape", "a map"],
    ['insert("Array(Tuple(Int32, Int32))", [[1,2,3]])', "a Tuple that does not have its declared elements", "a row"],
    [
      'insert("Array(Tuple(a Int32, b Int32))", [{"a":1}])',
      "a Tuple that does not have its declared elements",
      "a row",
    ],
    ['insert("Array(Tuple(Int32))", [{"a":1}])', "a Tuple that does not have its declared elements", "a row"],
  ].map(([call, legacy, now]) => ({
    row: WRONG_SHAPE,
    legacy: goldenLine(call as string, skipped("c", legacy as string)),
    now: goldenLine(call as string, skipped("c", `${now} that does not have its declared shape`)),
  })),
  {
    row: CONTAINER_CASE,
    legacy: goldenLine('insert("array(double)", ["NaN",1.5])', insertOf(`'["NaN",1.5]'`)),
    now: goldenLine('insert("array(double)", ["NaN",1.5])', insertOf("[nan, 1.5]")),
  },
  {
    row: CONTAINER_CASE,
    legacy: goldenLine('insert("map(varchar, integer)", [])', insertOf("'[]'")),
    now: goldenLine('insert("map(varchar, integer)", [])', skipped("c", "a map that does not have its declared shape")),
  },
  {
    row: CONTAINER_CASE,
    legacy: goldenLine('insert("MAP(VARCHAR, INTEGER)", {"k":1})', insertOf(`'{"k":1}'`)),
    now: goldenLine('insert("MAP(VARCHAR, INTEGER)", {"k":1})', insertOf("map('k', 1)")),
  },
  {
    row: CONTAINER_CASE,
    legacy: goldenLine('insert("MAP(VARCHAR, INTEGER)", [1])', insertOf("'[1]'")),
    now: goldenLine(
      'insert("MAP(VARCHAR, INTEGER)", [1])',
      skipped("c", "a map that does not have its declared shape"),
    ),
  },
  {
    row: "clickhouse/migrationTypelessColumn",
    legacy: JSON.stringify(['ALTER TABLE "t" MODIFY COLUMN "c" String;']),
    now: JSON.stringify(['ALTER TABLE "t" MODIFY COLUMN "c" TEXT;']),
  },
  ...["BFloat16", "Nullable(BFloat16)"].map((declared) => ({
    row: "clickhouse/csvBFloat16",
    legacy: `${declared}: ${JSON.stringify('f\n"\'-Infinity"\n"\'=1+1"\nNaN')}`,
    now: `${declared}: ${JSON.stringify('f\n-Infinity\n"\'=1+1"\nNaN')}`,
  })),
];

/** The engine the browser holds for ClickHouse from a catalog composed over the package's committed manifest. */
function servedClickHouse(): ClientEngine {
  const verdict = VALIDATOR.validate(
    JSON.parse(readFileSync(path.join(PACKAGE_DIRECTORY, "libredb-provider.json"), "utf8")),
  );
  if (!verdict.admitted) throw new Error(`the ClickHouse manifest is refused: ${JSON.stringify(verdict.refusals)}`);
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
      "ClickHouse parity catalog",
    ),
  ) as { engines: ClientEngine[] };
  const engine = catalog.engines.find(({ id }) => id === "clickhouse");
  if (engine === undefined) throw new Error("the composed catalog serves no clickhouse");
  return engine;
}

const ENGINE = servedClickHouse();

type Pairs = readonly (readonly [legacy: string, now: string])[];

/** The export golden's lines, legacy against now, line for line. */
function exportPairs(): Pairs {
  const now = renderExportGolden("clickhouse", ENGINE).split("\n");
  expect(now.length).toBe(LEGACY.exportGolden.length);
  return LEGACY.exportGolden.map((legacy, index) => [legacy, now[index] as string] as const);
}

/** Each composite cell's SQL INSERT, legacy against now. */
function cellPairs(): Pairs {
  return LEGACY.cells.map(({ columnTypes, row, legacy }) => {
    const now = buildResultExport("sql-insert", {
      rows: [row],
      fields: Object.keys(row),
      tabName: "t",
      engine: ENGINE,
      columnTypes,
    }).content;
    return [legacy, now] as const;
  });
}

/** Each column change's definition and statements, legacy against now. */
function columnPairs(): Pairs {
  const ddl = migrationDdlOf(ENGINE);
  if (ddl === null || ddl.tableDdl !== "written") throw new Error("ClickHouse's served entry writes no table DDL");
  return LEGACY.columns.flatMap(({ column, columnDef, modifyColumn }) => [
    [columnDef, ddl.columnDef(column, '"c"')] as const,
    [JSON.stringify(modifyColumn), JSON.stringify(ddl.modifyColumn(column, '"c"', '"t"'))] as const,
  ]);
}

/** Each BFloat16 or Float64 column's CSV, legacy against now, each prefixed by its declared type. */
function csvPairs(): Pairs {
  return LEGACY.csv.map(({ columnTypes, rows, legacy }) => {
    const now = buildResultExport("csv", { rows, fields: ["f"], tabName: "t", engine: ENGINE, columnTypes }).content;
    const declared = columnTypes.f as string;
    return [`${declared}: ${JSON.stringify(legacy)}`, `${declared}: ${JSON.stringify(now)}`] as const;
  });
}

/** The pairs that differ and are no entry of `ANSWER_CHANGES`, each written out. */
function unrecorded(pairs: Pairs): string[] {
  return pairs
    .filter(([legacy, now]) => legacy !== now)
    .filter(([legacy, now]) => !ANSWER_CHANGES.some((entry) => entry.legacy === legacy && entry.now === now))
    .map(([legacy, now]) => `legacy: ${legacy}\nnow:    ${now}`);
}

describe("ClickHouse's writers over its package's manifest", () => {
  test("the export golden's inputs write what the legacy entry wrote, but the recorded answer changes", () => {
    expect(unrecorded(exportPairs())).toEqual([]);
  });

  test("the migration golden's diffs write what the legacy entry wrote, word for word", () => {
    const noChanges: SchemaDiff = { tables: [], summary: { added: 0, removed: 0, modified: 0 }, hasChanges: false };
    setSystemTime(new Date(FROZEN_NOW));
    let rendered: string;
    try {
      rendered = `-- fixture: full\n${generateMigrationSQL(FULL_DIFF, ENGINE)}\n-- fixture: none\n${generateMigrationSQL(noChanges, ENGINE)}\n`;
    } finally {
      setSystemTime();
    }
    expect(rendered).toBe(LEGACY.migrationGolden);
  });

  test("an Array, Map and Tuple cell writes what the legacy writer wrote, but the recorded answer changes", () => {
    const pairs = cellPairs();
    expect(pairs.length).toBe(27);
    expect(unrecorded(pairs)).toEqual([]);
  });

  test("a column's definition and change write what the legacy statements wrote, but the recorded answer changes", () => {
    const pairs = columnPairs();
    expect(pairs.length).toBe(26);
    expect(unrecorded(pairs)).toEqual([]);
  });

  test("a BFloat16 column's CSV writes what the legacy entry wrote, but the recorded answer changes", () => {
    expect(unrecorded(csvPairs())).toEqual([]);
  });

  test("every recorded answer change is met by an input above, and names a row of the parity ledger", () => {
    const pairs = [...exportPairs(), ...cellPairs(), ...columnPairs(), ...csvPairs()];
    const unmet = ANSWER_CHANGES.filter(
      (change) => !pairs.some(([legacy, now]) => legacy === change.legacy && now === change.now),
    );
    expect(unmet).toEqual([]);
    const ledger = JSON.parse(
      readFileSync(path.join(ROOT, "tests", "unit", "isolation-parity-ledger.json"), "utf8"),
    ) as {
      answerChanges: { id: string }[];
    };
    const ids = new Set(ledger.answerChanges.map(({ id }) => id));
    expect([...new Set(ANSWER_CHANGES.map(({ row }) => row))].filter((row) => !ids.has(row))).toEqual([]);
  });
});
