/**
 * What a person confirms before a migration is applied (`planMigration`): the statements that are sent, where they run
 * and whether a failure undoes them. The engines are the bundled packages' own, so each case holds for what they ship.
 */
import { describe, expect, test } from "bun:test";
import { mayHaveChangedSchema, type MigrationPlan, planMigration } from "@/lib/schema-diff/apply-migration";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import type { SchemaDiff, TableDiff } from "@/lib/schema-diff/types";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { committedPackageEngine } from "../../helpers/committed-package-catalog";

function table(path: readonly string[] | undefined, overrides: Partial<TableDiff> = {}): TableDiff {
  return {
    action: "removed",
    tableName: path?.at(-1) ?? "t",
    ...(path === undefined ? {} : { path }),
    kind: "table",
    columns: [],
    indexes: [],
    foreignKeys: [],
    ...overrides,
  };
}

const diffOf = (...tables: TableDiff[]): SchemaDiff => ({
  tables,
  summary: { added: 0, removed: tables.length, modified: 0 },
  hasChanges: true,
});

const DROPS = "DROP TABLE a;\nDROP TABLE b;";

function planOn(
  engineId: string,
  options: {
    connection?: Partial<DatabaseConnection>;
    tables?: TableDiff[];
    sql?: string;
    /** What a server-level read says beside the engine's own capabilities. */
    reading?: { catalog: string; containerLevels: ProviderCapabilities["containerLevels"] };
  } = {},
) {
  const { engine, capabilities } = committedPackageEngine(`provider-${engineId}`, engineId);
  const { reading } = options;
  return planMigration({
    connection: { id: "c", name: "Shop", type: engineId, createdAt: new Date(0), ...options.connection },
    engine,
    diff: diffOf(...(options.tables ?? [])),
    sql: options.sql ?? DROPS,
    capabilities: reading === undefined ? capabilities : { ...capabilities, containerLevels: reading.containerLevels },
    catalog: reading?.catalog,
  });
}

function planned(...args: Parameters<typeof planOn>): MigrationPlan {
  const outcome = planOn(...args);
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.plan;
}

const placesText = (plan: MigrationPlan) => plan.places.map(({ label, names }) => `${label}: ${names.join(", ")}`);

describe("planMigration: where the migration runs", () => {
  test("a connection to one SQL Server database can change another: the tables' own database is named", () => {
    const plan = planned("mssql", {
      connection: { database: "master" },
      tables: [table(["shop", "dbo", "customers"])],
    });
    expect(placesText(plan)).toEqual(["Database: shop", "Schema: dbo"]);
  });

  test("every database and schema it changes is named, each once", () => {
    const tables = [
      table(["shop", "dbo", "a"]),
      table(["shop", "sales", "b"]),
      table(["archive", "dbo", "c"], { action: "added" }),
    ];
    const plan = planned("mssql", { connection: { database: "master" }, tables });
    expect(placesText(plan)).toEqual(["Databases: shop, archive", "Schemas: dbo, sales"]);
  });

  test("where the paths hold no database, the one the connection opens is named beside the schema they do hold", () => {
    const plan = planned("postgres", { connection: { database: "appdb" }, tables: [table(["public", "customers"])] });
    expect(placesText(plan)).toEqual(["Database: appdb", "Schema: public"]);
    expect(plan.catalog).toBeUndefined();
  });

  test("a connection string decides the database a session opens, so the record's own field is not named", () => {
    const connection = { database: "staging", connectionString: "postgres://db.local/prod" };
    expect(placesText(planned("postgres", { connection, tables: [table(["public", "customers"])] }))).toEqual([
      "Schema: public",
    ]);
  });

  test("a server-level connection runs it in the database the panel read", () => {
    const plan = planned("postgres", {
      tables: [table(["analytics", "public", "customers"])],
      reading: {
        catalog: "analytics",
        containerLevels: [
          { id: "catalog", label: "Database", labelPlural: "Databases" },
          { id: "schema", label: "Schema", labelPlural: "Schemas" },
        ],
      },
    });
    expect(placesText(plan)).toEqual(["Database: analytics", "Schema: public"]);
    expect(plan.catalog).toBe("analytics");
  });

  test("a MySQL table's own database replaces the one the connection opens", () => {
    const plan = planned("mysql", { connection: { database: "crm" }, tables: [table(["shop", "customers"])] });
    expect(placesText(plan)).toEqual(["Database: shop"]);
  });

  test("a catalog the paths name replaces the connection's own, which is only its default", () => {
    const connection = { database: "tpch", schema: "tiny" };
    expect(placesText(planned("trino", { connection, tables: [table(["hive", "sales", "orders"])] }))).toEqual([
      "Catalog: hive",
      "Schema: sales",
    ]);
  });

  test("statements that name no container run where the connection opens", () => {
    const tables = [table(["customers"], { action: "added" })];
    expect(placesText(planned("mssql", { connection: { database: "shop", schema: "dbo" }, tables }))).toEqual([
      "Database: shop",
      "Schema: dbo",
    ]);
    const file = planned("sqlite", { connection: { database: "/data/app.db" }, tables: [table(["customers"])] });
    expect(placesText(file)).toEqual(["Database: /data/app.db"]);
  });

  test("a view the migration only names in a comment is no place it changes", () => {
    const tables = [table(["shop", "customers"]), table(["reports", "totals"], { kind: "view" })];
    expect(placesText(planned("mysql", { tables }))).toEqual(["Database: shop"]);
  });

  test("tables of a snapshot that does not say where they are are refused, but on an engine with no containers", () => {
    const tables = [table(undefined, { action: "added" })];
    expect(planOn("mssql", { tables })).toEqual({
      ok: false,
      error: "The snapshot does not say which schema its tables are in. Take a new one to apply a migration.",
    });
    expect(planOn("sqlite", { tables }).ok).toBe(true);
  });
});

describe("planMigration: what is sent, and what a failure leaves", () => {
  const wrapped = (begin: string) => `-- header\n${begin}\n\n${DROPS}\n\nCOMMIT;`;

  test("one transaction where the engine runs its DDL in one: the wrapper is not counted as statements", () => {
    const postgres = planned("postgres", { sql: wrapped("BEGIN;") });
    expect(postgres).toMatchObject({
      transactional: true,
      wrapperNotSent: false,
      statementCount: 2,
      unit: "statement",
    });
    expect(postgres.units).toEqual(["DROP TABLE a", "DROP TABLE b"]);
    const mssql = planned("mssql", { sql: wrapped("BEGIN TRANSACTION;") });
    // One batch of two statements: a failure is reported by the batch, the confirmation counts the statements.
    expect(mssql).toMatchObject({ transactional: true, statementCount: 2, unit: "batch" });
    expect(mssql.units).toHaveLength(1);
  });

  test("statement by statement elsewhere, saying so where the SQL shows a BEGIN and a COMMIT that are not sent", () => {
    for (const engine of ["mysql", "duckdb"]) {
      expect(planned(engine, { sql: wrapped("BEGIN;") })).toMatchObject({
        transactional: false,
        wrapperNotSent: true,
        statementCount: 2,
      });
    }
    for (const engine of ["db2", "sqlite", "oracle"]) {
      expect(planned(engine)).toMatchObject({ transactional: false, wrapperNotSent: false, statementCount: 2 });
    }
  });

  test("a migration the server would refuse is refused before it is confirmed, in the same sentence", () => {
    expect(planOn("postgres", { sql: "DROP TABLE a;\nCOMMIT;\nDROP TABLE b;" })).toEqual({
      ok: false,
      error: "A migration cannot contain COMMIT, because Studio decides where its transaction begins and ends.",
    });
  });
});

describe("mayHaveChangedSchema", () => {
  test("only an outcome that may have changed the database asks for a new read", () => {
    const result = (schemaRefreshRecommended: boolean) =>
      ({ kind: "result", result: { schemaRefreshRecommended } as MigrationExecutionResult }) as const;
    expect(mayHaveChangedSchema(result(true))).toBe(true);
    expect(mayHaveChangedSchema(result(false))).toBe(false);
    expect(mayHaveChangedSchema({ kind: "refused", message: "" })).toBe(false);
    expect(mayHaveChangedSchema({ kind: "unknown", message: "" })).toBe(true);
  });
});
