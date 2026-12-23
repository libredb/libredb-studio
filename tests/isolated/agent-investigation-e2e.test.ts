import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { RegisterGrants } from "@/lib/grant-register";
import {
  AgentComposedSqlError,
  attach,
  type CatalogRows,
  type ComposedKindResolver,
  emptyTable,
  equalsClause,
  markPrimary,
  type TableIndex,
} from "@libredb/provider-sdk/agent";
import { type ExecuteAnswer, type ExecuteRequest, rowsSource } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS, catalogReadPolicy } from "@/lib/agent/execution-policy";
import { clearProviderCache } from "@/lib/db/factory";
import { type EngineConnection, forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { type EditableEngine, kindWordsModel } from "../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../helpers/package-session-fixture";
import { plantedSqlAgent } from "../helpers/planted-sql-agent";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { driveArc, expectTheWholeArc, type Fixture, TIME } from "./fixtures/agent-e2e-arc";
import { releaseLedgerFolders } from "../helpers/local-world";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The capstone (#329 T14, epic #325): one whole investigation, driven against engines
 * whose answers reach the run through the production path.
 *
 * Every other agent suite substitutes something for the database. `tools.ts`'s unit
 * tests hand the tool layer a spy `queryReadOnly`; `agent-investigation.test.ts` does
 * the same so it can assert what the loop DECIDES without an engine's opinions in the
 * way. Both are the right shape for what they prove, and neither can prove the thing
 * this file exists for: that the arc works when the answers come back through the
 * provider package the run really opens: an error text, a catalog, rows and column
 * names, each in the package's own shape.
 *
 * The arc itself, its drive and its assertions, is shared with SQLite's own suite
 * (`tests/isolated/fixtures/agent-e2e-arc.ts`), and this file drives it against two
 * provider packages' SQL engines, each written into a scratch providers directory and
 * admitted through Studio's own boot admission:
 *
 *  - **an engine without schemas**, whose catalog is one row per column, which refuses a
 *    schema selector, and whose capture reads two catalogs;
 *  - **a schema-qualified engine**, whose catalog is one row per relation with its columns
 *    aggregated, whose relation names carry their schema, whose kind words are not the
 *    kind ids, and whose capture reads three catalogs. Its refusal carries double quotes,
 *    so the transcript's escaping of engine words is on the path.
 *
 * The run reaches each through the engine's read-only metadata and statement sessions,
 * as a package engine's run does in production. What is real is Studio's side of the
 * package boundary: admission, the catalog its record composes, the sessions, the
 * read-only execute and the composed catalog reads. The packages' answers are the
 * plants', stated below. The model is the ratified provider package over a scripted
 * transport, as in the sibling suites: a stubbed model would prove the loop calls what
 * it calls, not that the transcript it builds is one an SDK will send.
 *
 * No engine's driver is mocked: a published provider package inlines its driver, so a
 * mock of the driver's module never reaches it. What a real engine's package sends
 * inside its read-only envelope, and the words its engine refuses in, are that package's
 * own tests' to prove, in the provider plugins repository.
 *
 * The arc is the acceptance bar's, beat for beat: a drafted statement, a failure on a
 * wrong identifier, a repair informed by the schema tool, a verified statement, stored
 * artifacts, and a report whose claims cite them.
 *
 * One honest limit on how far "end to end" reaches: the tool resources are composed by
 * hand, in parallel with `src/lib/agent/runtime.ts`, because that module exports no
 * composer to reuse. So a production wiring change that stays type-compatible (a
 * differently clocked deadline, another tracker) would not surface here. What this file
 * pins is the RUN, not the composition root; `runtime.ts` has its own suite for that.
 */

// ─── the package SQL engines ────────────────────────────────────────────────

/** A composer of one catalog read, as a package's function table answers it. */
type CatalogComposer = (
  selector: { readonly table?: string; readonly schema?: string },
  quoteLiteral: (value: string) => string,
) => string;

/** One catalog a planted engine answers: the table its composed reads name, and its rows with their fields in order. */
interface PlantedCatalog {
  readonly table: string;
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
}

/** A planted SQL engine of the arc: its package, its catalog reads, its capture builder and its answers. */
interface ArcEngine {
  readonly pkg: SessionPackage;
  /** The table each catalog read the SQL language composes names. */
  readonly catalog: Readonly<Record<"columns" | "relations" | "indexes" | "statistics", string>>;
  /** The composer of a read of `table`. */
  readonly compose: (table: string) => CatalogComposer;
  readonly captureBuild: (rows: CatalogRows, kindOf: ComposedKindResolver) => TableIndex;
  /** The catalogs its execute answers; a read is narrowed on the table its statement selects. */
  readonly answers: readonly PlantedCatalog[];
  /** The package's own words for a relation that is not there. */
  readonly failure: string;
  /** What the repaired statement returns. */
  readonly statusRows: readonly Record<string, unknown>[];
}

/** What the repaired statement returns from either package. The same shape every arc's status rows have. */
const STATUS_ROWS: readonly Record<string, unknown>[] = Object.freeze([
  { status: "paid", order_count: 3 },
  { status: "pending", order_count: 1 },
]);

/** The manifest's edit: an object model of the kinds `kindWords` names, and the agent segment with its capture. */
function declaredAs(
  kinds: readonly ("columns" | "relations" | "indexes" | "statistics")[],
  kindWords: readonly { readonly word: string; readonly kind: string }[],
): (engine: EditableEngine) => void {
  return (engine) => {
    const model = kindWordsModel(kindWords) as { objectKinds: Record<string, unknown>[] };
    for (const kind of model.objectKinds) {
      kind.label = kind.id === "view" ? "View" : "Table";
      kind.labelPlural = kind.id === "view" ? "Views" : "Tables";
    }
    (engine as Record<string, unknown>).objects = model;
    engine.agent = plantedSqlAgent(null, "This engine records no per-column statistics.", {
      kinds: [...kinds],
      kindWords: [...kindWords],
    });
  };
}

/** The kinds the engine without schemas reads in its capture, in order: two catalog reads per capture. */
const FLAT_CAPTURE_KINDS = Object.freeze(["columns", "indexes"] as const);

/**
 * The engine without schemas' words for its two relation kinds, as its catalog rows carry them. The view is here
 * because it is the object a kindless inventory hands over under the word table (#414).
 */
const FLAT_KIND_WORDS = Object.freeze([
  { word: "table", kind: "table" },
  { word: "view", kind: "view" },
] as const);

/** The engine without schemas' columns catalog: one row per column, each with the word of its relation's kind. */
const FLAT_COLUMN_ROWS: readonly Record<string, unknown>[] = Object.freeze([
  { table_name: "customers", column_name: "id", column_type: "integer", word: "table" },
  { table_name: "customers", column_name: "name", column_type: "text", word: "table" },
  { table_name: "orders", column_name: "id", column_type: "integer", word: "table" },
  { table_name: "orders", column_name: "customer_id", column_type: "integer", word: "table" },
  { table_name: "orders", column_name: "status", column_type: "text", word: "table" },
  { table_name: "orders", column_name: "total_cents", column_type: "integer", word: "table" },
  { table_name: "paid_orders", column_name: "id", column_type: "integer", word: "view" },
  { table_name: "paid_orders", column_name: "status", column_type: "text", word: "view" },
]);

/** The engine without schemas: a composer narrows on a table and refuses a schema selector, since it has none. */
const FLAT: ArcEngine = (() => {
  const catalog = {
    columns: "acme_columns",
    relations: "acme_relations",
    indexes: "acme_indexes",
    statistics: "acme_statistics",
  } as const;
  return {
    pkg: {
      name: "acme-arc-sql",
      engine: "acmearcsql",
      honours: ["readOnly"],
      edit: declaredAs(FLAT_CAPTURE_KINDS, FLAT_KIND_WORDS),
    },
    catalog,
    compose: (table) => (selector, quoteLiteral) => {
      if (selector.schema !== undefined) {
        throw new AgentComposedSqlError("this engine has no schema to select", "SELECTOR_UNSUPPORTED_BY_DIALECT");
      }
      return `SELECT * FROM ${table} WHERE kind = 'object'${equalsClause("table_name", selector.table, "table", quoteLiteral)}`;
    },
    // A relation per columns row's table, of the kind its word names, then its indexes.
    captureBuild: (rows, kindOf) => {
      const tables: TableIndex = new Map();
      for (const row of rows.get("columns") ?? []) {
        const name = String(row.table_name);
        const table = tables.get(name) ?? { ...emptyTable(name), kind: kindOf(row.word) };
        table.columns.push({
          name: String(row.column_name),
          type: String(row.column_type),
          nullable: false,
          isPrimary: false,
        });
        tables.set(name, table);
      }
      for (const row of rows.get("indexes") ?? []) {
        attach(tables, String(row.table_name), (table) => {
          table.indexes.push({ name: String(row.index_name), columns: [String(row.column_name)], unique: false });
        });
      }
      return tables;
    },
    answers: [
      { table: catalog.columns, fields: ["table_name", "column_name", "column_type", "word"], rows: FLAT_COLUMN_ROWS },
      {
        table: catalog.indexes,
        fields: ["table_name", "index_name", "column_name"],
        rows: [{ table_name: "orders", index_name: "orders_status_idx", column_name: "status" }],
      },
    ],
    failure: "acme: no relation named ordrs",
    statusRows: STATUS_ROWS,
  };
})();

/** The kinds the schema-qualified engine reads in its capture, in order: three catalog reads per capture. */
const QUALIFIED_CAPTURE_KINDS = Object.freeze(["columns", "relations", "indexes"] as const);

/** The schema-qualified engine's words for its two relation kinds: one letter each, not the kind ids. */
const QUALIFIED_KIND_WORDS = Object.freeze([
  { word: "r", kind: "table" },
  { word: "v", kind: "view" },
] as const);

/**
 * The schema-qualified engine's columns catalog: one row per relation, its columns aggregated into one cell, with the
 * relation's schema and the word of its kind.
 */
const QUALIFIED_COLUMN_ROWS: readonly Record<string, unknown>[] = Object.freeze([
  { table_schema: "public", table_name: "customers", relkind: "r", columns: "id integer, name text" },
  {
    table_schema: "public",
    table_name: "orders",
    relkind: "r",
    columns: "id integer, customer_id integer, status text, total_cents integer",
  },
  { table_schema: "public", table_name: "paid_orders", relkind: "v", columns: "id integer, status text" },
]);

/** The name a schema-qualified catalog row's relation is captured under. */
function qualifiedName(row: Record<string, unknown>): string {
  return `${String(row.table_schema)}.${String(row.table_name)}`;
}

/** The schema-qualified engine: a composer narrows on a schema and on a table, each where the selector names one. */
const QUALIFIED: ArcEngine = (() => {
  const catalog = {
    columns: "acme_schema_columns",
    relations: "acme_schema_relations",
    indexes: "acme_schema_indexes",
    statistics: "acme_schema_statistics",
  } as const;
  return {
    pkg: {
      name: "acme-arc-qualified",
      engine: "acmearcqualified",
      honours: ["readOnly"],
      edit: declaredAs(QUALIFIED_CAPTURE_KINDS, QUALIFIED_KIND_WORDS),
    },
    catalog,
    compose: (table) => (selector, quoteLiteral) =>
      `SELECT * FROM ${table} WHERE kind = 'object'${equalsClause("table_schema", selector.schema, "schema", quoteLiteral)}${equalsClause("table_name", selector.table, "table", quoteLiteral)}`,
    // A relation per columns row, of the kind its word names, with its aggregated columns; then its foreign keys and
    // its indexes, a primary one marking its column.
    captureBuild: (rows, kindOf) => {
      const tables: TableIndex = new Map();
      for (const row of rows.get("columns") ?? []) {
        const table = { ...emptyTable(qualifiedName(row)), kind: kindOf(row.relkind) };
        for (const column of String(row.columns).split(", ")) {
          const [name, type] = column.split(" ");
          table.columns.push({ name: String(name), type: String(type), nullable: false, isPrimary: false });
        }
        tables.set(table.name, table);
      }
      for (const row of rows.get("relations") ?? []) {
        attach(tables, qualifiedName(row), (table) => {
          table.foreignKeys.push({
            columnName: String(row.column_name),
            referencedTable: `${String(row.referenced_schema)}.${String(row.referenced_table)}`,
            referencedPath: [String(row.referenced_schema), String(row.referenced_table)],
            referencedColumn: String(row.referenced_column),
          });
        });
      }
      for (const row of rows.get("indexes") ?? []) {
        attach(tables, qualifiedName(row), (table) => {
          const column = String(row.column_name);
          table.indexes.push({ name: String(row.index_name), columns: [column], unique: row.is_unique === true });
          if (row.is_primary === true) markPrimary(table, column);
        });
      }
      return tables;
    },
    answers: [
      {
        table: catalog.columns,
        fields: ["table_schema", "table_name", "relkind", "columns"],
        rows: QUALIFIED_COLUMN_ROWS,
      },
      {
        table: catalog.relations,
        fields: [
          "table_schema",
          "table_name",
          "column_name",
          "referenced_schema",
          "referenced_table",
          "referenced_column",
        ],
        rows: [
          {
            table_schema: "public",
            table_name: "orders",
            column_name: "customer_id",
            referenced_schema: "public",
            referenced_table: "customers",
            referenced_column: "id",
          },
        ],
      },
      {
        table: catalog.indexes,
        fields: ["table_schema", "table_name", "index_name", "is_unique", "is_primary", "column_name"],
        rows: [
          {
            table_schema: "public",
            table_name: "orders",
            index_name: "orders_pkey",
            is_unique: true,
            is_primary: true,
            column_name: "id",
          },
          {
            table_schema: "public",
            table_name: "orders",
            index_name: "orders_status_idx",
            is_unique: false,
            is_primary: false,
            column_name: "status",
          },
        ],
      },
    ],
    failure: 'relation "ordrs" does not exist',
    statusRows: STATUS_ROWS,
  };
})();

/** Rows as a package's execute answers them: one rows source, in `fields` order. */
function packageAnswer(fields: readonly string[], rows: readonly Record<string, unknown>[]): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        fields.map((name) => ({ name })),
        rows.map((row) => fields.map((field) => row[field])),
      ),
    ],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
  };
}

/**
 * Applies the composed `AND table_name = '<name>'` narrowing, when the read carries one. The narrowing is HONOURED
 * rather than ignored: `inspect_schema({table})` composes it, and a plant that answered the whole inventory either way
 * would let a regression that dropped the clause pass unnoticed here.
 */
function narrowPackageRows(rows: readonly Record<string, unknown>[], statement: string) {
  const selector = /table_name = '([^']+)'/.exec(statement);
  return selector === null ? rows : rows.filter((row) => row.table_name === selector[1]);
}

/** Every execute request the package received in the current case, in order. */
let packageExecutes: ExecuteRequest[] = [];

/**
 * Sets `arc`'s hooks for one drive, after closing the sessions an earlier drive opened, so the drive opens the package
 * afresh. Its execute answers its catalog reads, refuses the wrong identifier in the package's own words, answers the
 * grouped read, and refuses any other statement by name as a test defect.
 */
async function installPackageHooks(arc: ArcEngine): Promise<void> {
  await clearProviderCache();
  packageExecutes = [];
  setHooks(arc.pkg.engine, {
    catalogColumns: arc.compose(arc.catalog.columns),
    catalogRelations: arc.compose(arc.catalog.relations),
    catalogIndexes: arc.compose(arc.catalog.indexes),
    catalogStatistics: arc.compose(arc.catalog.statistics),
    declaredSchema: (schema: string) => schema,
    emailShapeTest: (quoted: string, likePattern: string) => `${quoted} LIKE '${likePattern}'`,
    digitRunShapeTest: (quoted: string, runLength: number) => `${quoted} LIKE '%${"_".repeat(runLength)}%'`,
    statisticsBuild: () => new Map(),
    captureBuild: arc.captureBuild,
    open: async () => ({ handle: { session: arc.pkg.engine } }),
    close: async () => undefined,
    health: async () => ({ ok: true }),
    execute: async (_handle: unknown, request: unknown) => {
      const sent = request as ExecuteRequest;
      packageExecutes.push(sent);
      const statement = sent.statement;
      const read = arc.answers.find((answer) => statement.includes(answer.table));
      if (read !== undefined) return packageAnswer(read.fields, narrowPackageRows(read.rows, statement));
      if (/\bordrs\b/.test(statement)) throw providerError("query", { message: arc.failure });
      if (/\bFROM orders\b/i.test(statement)) return packageAnswer(["status", "order_count"], arc.statusRows);
      throw new Error(`the package fixture has no answer for: ${statement}`);
    },
  } as never);
}

// ─── the run ────────────────────────────────────────────────────────────────

let providers = "";

// Both packages are admitted once: the loader's registry keeps every package a process admitted, and this file runs in
// its own process. Each planted package's register row grants it the SQL language, agent execution and
// `ownWords: "scrubbed"`, without which the package's own failure words would reach the model only as Studio's sentence
// that the server's log holds them (src/lib/api/package-errors.ts), and the repair would have no engine words to read.
beforeAll(async () => {
  providers = scratchDirectory("studio-e2e-package-");
  const row = (pkg: SessionPackage): Partial<RegisterGrants> => ({
    deniedFileAccessRefusal: null,
    statementLanguage: "sql",
    grammarSha256: declaredGrammarSha256(pkg),
    agentExecution: true,
    readRootsRequired: false,
    ownWords: "scrubbed",
  });
  await admitSessionPackages(providers, [FLAT.pkg, QUALIFIED.pkg], {
    [FLAT.pkg.engine]: row(FLAT.pkg),
    [QUALIFIED.pkg.engine]: row(QUALIFIED.pkg),
  });
});

afterAll(() => {
  forgetServerCatalog();
  removeScratch(providers);
});

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

beforeEach(() => {
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await clearProviderCache();
  consoleSpy.mockRestore();
  expect(await releaseLedgerFolders()).toEqual([]);
});

/** The arc's fixture over `arc`'s engine, its facts read as a drive reads a package engine's, from its declarations. */
function fixtureOf(arc: ArcEngine, name: string): Fixture {
  const record = servedEngineRecord(arc.pkg.engine);
  const { capabilities, labels } = agentEngineDeclarations(record);
  return {
    connection: { id: `conn_${arc.pkg.engine}_e2e`, name, type: arc.pkg.engine, createdAt: TIME } as EngineConnection,
    capabilities,
    labels,
    arm: { kind: "package", engine: record },
    failingSql: "SELECT status, COUNT(*) AS order_count FROM ordrs GROUP BY status ORDER BY status",
    repairedSql: "SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status ORDER BY status",
  };
}

/** Asserts every statement of the drive reached the package's read-only statement session once, within the budget. */
function expectEachStatementOnceReadOnly(captureReads: number): void {
  // The capture's catalog reads, one per kind it reads, then the model's three calls, the first of which failed at the
  // package: each one execute, and each one read-only, the capture's within the limits of a catalog read and the
  // model's within the run's read budget.
  expect(packageExecutes).toHaveLength(captureReads + 3);
  const { policy } = AGENT_WORKFLOW_BUDGETS.investigation;
  expect(packageExecutes.map((request) => request.readOnly?.budget)).toEqual(
    packageExecutes.map((_, index) => {
      const { budgets } = index < captureReads ? catalogReadPolicy(policy) : policy;
      return { maxRows: budgets.maxResultRows, maxBytes: budgets.maxResultBytes };
    }),
  );
  // Every one is a DISTINCT statement: nothing was sent twice, the failed one included. Note what this does NOT prove:
  // the script never asks for the failed statement again, so the repair ledger's refusal of a fingerprint it has
  // already failed on is not what keeps the count here; that refusal is asserted in tests/unit/lib/agent/tools.test.ts.
  expect(new Set(packageExecutes.map((request) => request.statement)).size).toBe(packageExecutes.length);
}

describe("the whole investigation, against a provider package's SQL engine without schemas", () => {
  test("drafts, fails on a wrong identifier, repairs from the catalog, and reports with evidence", async () => {
    await installPackageHooks(FLAT);
    const arc = await driveArc(fixtureOf(FLAT, "Orders (provider package)"));

    expectTheWholeArc(arc, {
      failureText: FLAT.failure,
      columnNames: ["status", "order_count"],
      rowCount: 2,
      rowValue: "paid",
      // The package's catalog read is a column inventory, one row per column, so a column
      // of the table the selector narrowed to is what the model sees.
      catalogText: "customer_id",
      // One row per column of `orders`: the selector narrowed the read to that table.
      catalogRowCount: FLAT_COLUMN_ROWS.filter((row) => row.table_name === "orders").length,
      rows: FLAT.statusRows,
      // Read out of the package's catalog rows: each row's word, mapped onto the kinds its
      // object model declares.
      groundedAs: [
        ["customers", "table"],
        ["orders", "table"],
        ["paid_orders", "view"],
      ],
    });
  });

  test("every statement of the run reached its read-only statement session once", async () => {
    await installPackageHooks(FLAT);
    await driveArc(fixtureOf(FLAT, "Orders (provider package)"));
    expectEachStatementOnceReadOnly(FLAT_CAPTURE_KINDS.length);
  });
});

describe("the whole investigation, against a provider package's schema-qualified SQL engine", () => {
  test("drafts, fails on a wrong identifier, repairs from the catalog, and reports with evidence", async () => {
    await installPackageHooks(QUALIFIED);
    const arc = await driveArc(fixtureOf(QUALIFIED, "Orders (schema-qualified package)"));

    expectTheWholeArc(arc, {
      // The package's words carry double quotes, which the transcript holds escaped.
      failureText: QUALIFIED.failure,
      columnNames: ["status", "order_count"],
      rowCount: 2,
      rowValue: "paid",
      // The catalog read is a structured column inventory, aggregated per relation, so a
      // column of the table the selector narrowed to is what the model sees.
      catalogText: "customer_id",
      // One row per RELATION: the selector narrowed to `orders`, so exactly one.
      catalogRowCount: 1,
      rows: QUALIFIED.statusRows,
      // Each relation under its schema-qualified name, of the kind its one-letter word names.
      groundedAs: [
        ["public.customers", "table"],
        ["public.orders", "table"],
        ["public.paid_orders", "view"],
      ],
    });
  });

  test("every statement of the run reached its read-only statement session once", async () => {
    await installPackageHooks(QUALIFIED);
    await driveArc(fixtureOf(QUALIFIED, "Orders (schema-qualified package)"));
    expectEachStatementOnceReadOnly(QUALIFIED_CAPTURE_KINDS.length);
  });
});
