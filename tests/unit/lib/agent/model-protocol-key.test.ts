/**
 * The key of protocol 2, `tests/fixtures/agent/model-protocol/key.json`: each row it calls right is what its statement
 * reads from the database it is about, so no answer is judged by a number somebody typed.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  PROTOCOL_2_MOST_RUNS,
  PROTOCOL_2_PASSES_IN_A_ROW,
  PROTOCOL_2_QUESTION_OF,
  PROTOCOL_2_TASKS,
} from "@/lib/agent/model-tuning/schema";
import { companySql } from "../../../fixtures/agent/model-protocol/app-500";
import key from "../../../fixtures/agent/model-protocol/key.json";

const SAMPLE = path.resolve(
  import.meta.dir,
  "../../../../distribution/bundled/node_modules/@libredb/provider-sqlite/sample/employee.db",
);

/**
 * The sample from its bytes. Opened as a file in WAL mode it would leave two files in the installed package; bytes 18
 * and 19 of the header say that mode, and a database in memory has none.
 */
function sample(): Database {
  const bytes = readFileSync(SAMPLE);
  bytes[18] = 1;
  bytes[19] = 1;
  return Database.deserialize(bytes, true);
}

const company = new Database(":memory:");
company.run(companySql());
const DATABASES: Readonly<Record<string, Database>> = {
  sample: sample(),
  "app-500": company,
};

/** As the key writes a number: two decimals at most. */
const written = (cell: unknown): unknown => (typeof cell === "number" ? Math.round(cell * 100) / 100 : cell);

interface Reading {
  readonly name: string;
  readonly sql: string;
  readonly atLeast: number;
  readonly columns: readonly unknown[];
  readonly rows: readonly (readonly unknown[])[];
}

const readings = key.tasks.flatMap((task) =>
  Object.entries(task.databases).flatMap(([database, answer]) =>
    ("readings" in answer ? (answer.readings as readonly Reading[]) : []).map(
      (reading) => [task.id, database, reading.name, reading] as const,
    ),
  ),
);

describe("the key of protocol 2", () => {
  test("asks the five tasks, the first two on both databases", () => {
    expect(key.tasks.map(({ id, databases }) => [id, Object.keys(databases)])).toEqual([
      ["cost", ["sample", "app-500"]],
      ["large", ["sample", "app-500"]],
      ["slow", ["sample"]],
      ["suggest", ["sample"]],
      ["server", ["app-500"]],
    ]);
  });

  test("asks what a profile of the protocol states, in the same order", () => {
    const asked = key.tasks.flatMap(({ id, databases }) => Object.keys(databases).map((name) => `${id} on ${name}`));
    expect(asked).toEqual([...PROTOCOL_2_TASKS]);
    expect([PROTOCOL_2_PASSES_IN_A_ROW, PROTOCOL_2_MOST_RUNS]).toEqual([5, 10]);
    const continued = (key.tasks as readonly { id: string; follows?: string; databases: object }[]).flatMap(
      ({ id, follows, databases }) =>
        follows === undefined
          ? []
          : Object.keys(databases).map((name) => [`${id} on ${name}`, `${follows} on ${name}`]),
    );
    expect(Object.fromEntries(continued)).toEqual(PROTOCOL_2_QUESTION_OF);
  });

  test.each(readings)("%s on %s, %s: the rows are what the statement reads", (_task, database, _name, reading) => {
    const read = DATABASES[database].query(reading.sql).values();
    expect(read.map((row) => row.map(written))).toEqual(reading.rows as unknown[][]);
    expect(reading.rows.every((row) => row.length === reading.columns.length)).toBe(true);
    expect(reading.atLeast).toBeLessThanOrEqual(reading.rows.length);
  });

  test("the plan of the attached query is the one the key describes", () => {
    const slow = key.tasks.find(({ id }) => id === "slow");
    const plan = DATABASES.sample.query(`EXPLAIN QUERY PLAN ${slow?.attachment}`).values();
    expect(plan.map((row) => row[3])).toEqual(slow?.databases.sample?.plan ?? []);
  });
});
