/**
 * DuckDB runs the migration Studio writes from this package's migration DDL, on a real embedded DuckDB: ported by title
 * from the DuckDB arms of Studio's tests/unit/schema-diff/migration-generator.test.ts at 1689df5c3, which generated the
 * statements and ran them in one test. Studio now pins the generated text (its "generateMigrationSQL: duckdb" block),
 * and this file sends that text, so a migration that only looks runnable fails here.
 *
 * - The created table's foreign key is declared inside CREATE TABLE, because `ALTER TABLE ... ADD CONSTRAINT ...
 *   FOREIGN KEY` is "Not implemented Error" on v1.5.5; the key is read back out of `duckdb_constraints()` to prove the
 *   engine kept it rather than parsed and dropped it.
 * - The `BEGIN;` and `COMMIT;` the migration brackets its statements with run a transaction: the same CREATE TABLE is
 *   forgotten after a ROLLBACK and kept after the COMMIT.
 *
 * An in-memory database, so no file is written and the same step is reached on Linux, macOS and Windows.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DuckDBDriver } from "../../src/driver";
import { NPM_DRIVER } from "../helpers/served";

/** The CREATE TABLE of an added `users` table keyed to `departments`, as Studio's migration writes it. */
const FOREIGN_KEY_TABLE = [
  'CREATE TABLE "users" (',
  '  "id" integer NOT NULL,',
  '  "name" varchar(255) NOT NULL,',
  '  "email" varchar(255),',
  '  "dept_id" integer',
  ',  PRIMARY KEY ("id")',
  ',  FOREIGN KEY ("dept_id") REFERENCES "departments"("id")',
  ");",
].join("\n");

/** The CREATE TABLE of an added `users` table with no key, as Studio's migration writes it. */
const PLAIN_TABLE = [
  'CREATE TABLE "users" (',
  '  "id" integer NOT NULL,',
  '  "name" varchar(255) NOT NULL,',
  '  "email" varchar(255)',
  ',  PRIMARY KEY ("id")',
  ");",
].join("\n");

type Instance = Awaited<ReturnType<DuckDBDriver["DuckDBInstance"]["create"]>>;
type Connection = Awaited<ReturnType<Instance["connect"]>>;

let instance: Instance;
let connection: Connection;

beforeEach(async () => {
  const { DuckDBInstance } = await NPM_DRIVER();
  instance = await DuckDBInstance.create(":memory:");
  connection = await instance.connect();
});

afterEach(() => {
  connection.disconnectSync();
  instance.closeSync();
});

test("an added table declares its foreign key inside CREATE TABLE, and the engine accepts it", async () => {
  // The parent the generated statement references; the diff carries only the child.
  await connection.run('CREATE TABLE "departments" ("id" integer NOT NULL, PRIMARY KEY ("id"))');
  await connection.run(FOREIGN_KEY_TABLE);

  const declared = await connection.runAndReadAll(
    "SELECT table_name, constraint_column_names, referenced_table FROM duckdb_constraints() WHERE constraint_type = 'FOREIGN KEY'",
  );
  expect(declared.getRowObjectsJson()).toEqual([
    { table_name: "users", constraint_column_names: ["dept_id"], referenced_table: "departments" },
  ]);
});

test("the emitted BEGIN;/COMMIT; bracket a transaction the engine really runs", async () => {
  const usersTables = async () =>
    (
      await connection.runAndReadAll("SELECT count(*) AS n FROM duckdb_tables() WHERE table_name = 'users'")
    ).getRowObjectsJson();

  await connection.run("BEGIN;");
  await connection.run(PLAIN_TABLE);
  await connection.run("ROLLBACK;");
  expect(await usersTables()).toEqual([{ n: "0" }]);

  await connection.run("BEGIN;");
  await connection.run(PLAIN_TABLE);
  await connection.run("COMMIT;");
  expect(await usersTables()).toEqual([{ n: "1" }]);
});
