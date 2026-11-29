/**
 * The metadata-only rows check reads each cell of a page once, by its own descriptor, and never descends into a cell
 * (docs/providers/CONTRACT.md, clause M-62), proven where a failure is bounded.
 *
 * A check that walked a cell would take 2^200 steps over a name cell built as 200 levels of `[x, x]` over one array per
 * level, and one that read a row through its `get` or more than once would read rows that share one array by
 * reference more often than distinct rows. So no case runs in this process: each runs in a Node child under the
 * helper's bound (tests/helpers/node-child.ts) and prints one JSON line. Every line the child reaches,
 * metadata-only.test.ts reaches in process too.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { CallRefusal, checkMetadataOnlyRows } from "@libredb/provider-sdk/calls";
import { boundedChild } from "../helpers/node-child";

/** The old space each child may use: far less than a walk of the nested cell would need. */
const HEAP_LIMIT_MIB = 64;

interface ChildDeps {
  readonly checkMetadataOnlyRows: typeof checkMetadataOnlyRows;
}

interface ChildReport {
  readonly name: string;
  readonly refusals: readonly CallRefusal[];
  readonly descriptorReads: number;
  readonly gets: number;
  readonly rows: readonly (readonly unknown[])[];
}

/**
 * Runs in the child, from its text: `shared`, a page of 1,000 rows that are one array behind one counting Proxy;
 * `distinct`, a page of 1,000 rows each its own array behind its own counting Proxy, with the same cells; `nested`, a
 * page whose one row's name cell is 200 levels of `[x, x]` over one array per level. Each Proxy counts its
 * `getOwnPropertyDescriptor` and `get` traps.
 */
function runCase(deps: ChildDeps, name: string): ChildReport {
  const counts = { descriptorReads: 0, gets: 0 };
  const counted = (row: unknown[]): unknown[] =>
    new Proxy(row, {
      getOwnPropertyDescriptor: (target, key) => {
        counts.descriptorReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      get: (target, key, receiver) => {
        counts.gets += 1;
        return Reflect.get(target, key, receiver);
      },
    });
  const operation = {
    operation: "things",
    columns: [
      { column: "label", kind: "name" as const },
      { column: "total", kind: "count" as const },
      { column: "live", kind: "flag" as const },
    ],
  };
  const rowCount = 1000;
  let rows: unknown[][];
  if (name === "shared") {
    const one = counted(["a", 1, true]);
    rows = Array.from({ length: rowCount }, () => one);
  } else if (name === "distinct") {
    rows = Array.from({ length: rowCount }, () => counted(["a", 1, true]));
  } else {
    let cell: unknown = ["x"];
    for (let level = 0; level < 200; level += 1) cell = [cell, cell];
    rows = [[cell, 1, true]];
  }
  const check = deps.checkMetadataOnlyRows(operation, rows);
  return {
    name,
    refusals: check.kind === "read" ? [] : check.refusals,
    descriptorReads: counts.descriptorReads,
    gets: counts.gets,
    rows: check.kind === "read" ? check.answer.slice(0, 2) : [],
  };
}

const child = boundedChild({
  label: "metadata-only-bounds",
  imports: [
    {
      from: path.join(import.meta.dir, "..", "..", "src", "calls", "index.ts"),
      names: ["checkMetadataOnlyRows"],
    },
  ],
  runCase,
  heapLimitMiB: HEAP_LIMIT_MIB,
  timeoutMs: 20_000,
});

beforeAll(() => child.build(), 60_000);

afterAll(() => {
  child.remove();
});

describe(`the metadata-only rows check in a Node child under --max-old-space-size=${HEAP_LIMIT_MIB}`, () => {
  test("the metadata-only rows check reads each cell once by its own descriptor, so rows that share one array cost what distinct rows cost, in a bounded child", async () => {
    const shared = await child.run<ChildReport>("shared");
    const distinct = await child.run<ChildReport>("distinct");

    expect(shared.refusals).toEqual([]);
    expect(shared.descriptorReads).toBe(distinct.descriptorReads);
    expect(shared.gets).toBe(distinct.gets);
    expect(shared.descriptorReads).toBeLessThanOrEqual(1000 * 3);
    expect(shared.gets).toBe(0);
    expect(shared.rows).toEqual([
      ["a", 1, true],
      ["a", 1, true],
    ]);
    expect(distinct.rows).toEqual(shared.rows);
  }, 60_000);

  test("a cell nested with shared arrays is refused at its pointer without being walked, in a bounded child", async () => {
    expect((await child.run<ChildReport>("nested")).refusals).toEqual([
      { rule: "metadata-only-answer-unreadable", pointer: "/rows/0/0", name: "label" },
    ]);
  }, 30_000);
});
