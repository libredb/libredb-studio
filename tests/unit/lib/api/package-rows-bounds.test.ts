/**
 * What the rows of a package take once they are Studio's records (`packageRows` in src/lib/api/package-rows.ts) and once
 * their non-finite numbers are words (`rowsWithNonFiniteWords` in src/lib/api/non-finite-rows.ts), in a Node child of a small heap
 * (tests/helpers/bounded-node-child.ts): an object whose keys are numbers takes many times as much under V8 where it is
 * given them one after the other.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import type { packageRows } from "@/lib/api/package-rows";
import type { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";
import { boundedChild, CHILD_START_ALLOWANCE_MS } from "../../../helpers/bounded-node-child";

const CASE_BUDGET_MS = 10_000;

const child = boundedChild({
  label: "package-rows",
  imports: [
    { from: path.join(import.meta.dir, "../../../../src/lib/api/package-rows.ts"), names: ["packageRows"] },
    {
      from: path.join(import.meta.dir, "../../../../src/lib/api/non-finite-rows.ts"),
      names: ["rowsWithNonFiniteWords"],
    },
  ],
  runCase: (
    deps: { packageRows: typeof packageRows; rowsWithNonFiniteWords: typeof rowsWithNonFiniteWords },
    name: string,
  ) => {
    if (name === "rows") {
      const rows = deps.packageRows(["1000"], Array<unknown[]>(95_001).fill([1]));
      return { rows: rows.length, last: rows.at(-1) };
    }
    const documents = JSON.parse(`[${'{"1000":1},'.repeat(95_000)}{"1000":2}]`) as unknown[];
    if (name === "words") {
      for (const document of documents as Record<string, unknown>[]) document["1000"] = Number.NaN;
      const [row] = deps.rowsWithNonFiniteWords([{ documents }]);
      const words = row.documents as unknown[];
      return { documents: words.length, last: words.at(-1) };
    }
    const [row] = deps.packageRows(["id", "1000"], [[1, documents]]);
    const copies = row["1000"] as unknown[];
    return { id: row.id, documents: copies.length, last: copies.at(-1), copied: copies[0] !== documents[0] };
  },
  heapLimitMiB: 96,
  caseBudgetMs: CASE_BUDGET_MS,
});

beforeAll(() => child.build());
afterAll(() => child.remove());

test(
  "a cell of 95,000 documents with a number for a key is copied in the memory its text allows",
  async () => {
    expect(await child.run("documents")).toEqual({ id: 1, documents: 95_001, last: { "1000": 2 }, copied: true });
  },
  CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 5_000,
);

test(
  "95,000 rows of a column whose name is a number are made in the memory of their cells",
  async () => {
    expect(await child.run("rows")).toEqual({ rows: 95_001, last: { "1000": 1 } });
  },
  CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 5_000,
);

test(
  "a cell of 95,000 documents with a number for a key and NaN for its value is copied with the word in that memory too",
  async () => {
    expect(await child.run("words")).toEqual({ documents: 95_001, last: { "1000": "NaN" } });
  },
  CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 5_000,
);
