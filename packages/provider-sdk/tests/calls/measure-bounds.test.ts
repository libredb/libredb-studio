/**
 * The pump's row measure stops at the page's byte limit (docs/providers/CONTRACT.md, clauses C-13 and C-15), proven
 * where a failure is bounded.
 *
 * A measure that read a row whole before comparing its size with a limit would take 2^200 steps over a cell built as
 * 200 levels of `[x, x]` over one array per level, and would hold the text of a 48 MiB bytes cell on the heap. So no
 * case runs in this process: each runs in a Node child under the helper's bound (tests/helpers/node-child.ts) and
 * prints one JSON line, so a regression fails within seconds and never hangs the runner. Every line the child reaches,
 * results.test.ts and codec.test.ts reach in process too.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { BATCH_MAX_BYTES, CallRefusal, PAGE_MAX_BYTES, pumpPage } from "@libredb/provider-sdk/calls";
import { boundedChild } from "../helpers/node-child";

/** The old space each child may use: far less than a whole walk of the nested cell, or a 48 MiB cell's text, needs. */
const HEAP_LIMIT_MIB = 64;
const BATCH = 1048576;
const PAGE = 33554432;

interface ChildDeps {
  readonly pumpPage: typeof pumpPage;
  readonly BATCH_MAX_BYTES: typeof BATCH_MAX_BYTES;
  readonly PAGE_MAX_BYTES: typeof PAGE_MAX_BYTES;
}

interface ChildReport {
  readonly name: string;
  readonly refusals: readonly CallRefusal[];
  readonly measured: readonly number[];
  readonly reads: number;
}

/**
 * Runs in the child, from its text, so it names nothing outside itself. `nested` builds a cell of 200 levels of `[x, x]`
 * over one array per level, leaf `[0]`; `flat` a row of `BATCH_MAX_BYTES / 2 + 1` zeros. With `counted`, every level
 * and the flat row sit behind a Proxy that counts index reads. Under the batch's limits a source answers one row and
 * sizes it with the pull's measure (`sized`) or leaves it to the pump (`unsized`); under the host's limits it answers
 * the deep row (`page`), a 48 MiB bytes cell (`bytes`), or a batch of a small row and the deep row (`batch`).
 */
async function runCase(deps: ChildDeps, name: string): Promise<ChildReport> {
  const counts = { reads: 0 };
  const counted = (cells: unknown[]): unknown[] =>
    new Proxy(cells, {
      get: (target, key, receiver) => {
        if (typeof key === "string" && /^\d+$/.test(key)) counts.reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
  const proxied = name !== "page";
  const nested = (): unknown => {
    let cell: unknown = proxied ? counted([0]) : [0];
    for (let level = 0; level < 200; level += 1) cell = proxied ? counted([cell, cell]) : [cell, cell];
    return cell;
  };
  const batchLimits = { maxRows: 1000, maxBytes: deps.BATCH_MAX_BYTES, batchMaxBytes: deps.BATCH_MAX_BYTES };
  const hostLimits = { maxRows: 1000, maxBytes: deps.PAGE_MAX_BYTES, batchMaxBytes: deps.BATCH_MAX_BYTES };
  const plans: Record<
    string,
    () => { rows: unknown[][]; limits: { maxRows: number; maxBytes: number; batchMaxBytes: number }; sized: boolean }
  > = {
    sized: () => ({ rows: [[nested()]], limits: batchLimits, sized: true }),
    unsized: () => ({ rows: [[nested()]], limits: batchLimits, sized: false }),
    flat: () => ({
      rows: [[counted(Array.from({ length: deps.BATCH_MAX_BYTES / 2 + 1 }, () => 0))]],
      limits: batchLimits,
      sized: true,
    }),
    page: () => ({ rows: [[nested()]], limits: hostLimits, sized: false }),
    bytes: () => ({ rows: [[new Uint8Array(48 * 1048576)]], limits: hostLimits, sized: false }),
    batch: () => ({ rows: [[[0]], [nested()]], limits: batchLimits, sized: false }),
  };
  const plan = plans[name]();
  const measured: number[] = [];
  const source = {
    columns: [{ name: "v" }],
    async next(limit: { measure: (row: readonly unknown[]) => number }) {
      if (plan.sized) for (const row of plan.rows) measured.push(limit.measure(row));
      return { rows: plan.rows, done: true };
    },
    async close() {},
  };
  try {
    await deps.pumpPage(source, plan.limits, { deadline: Date.now() + 60_000, signal: new AbortController().signal });
    return { name, refusals: [], measured, reads: counts.reads };
  } catch (error) {
    const refusals = (error as { refusals?: CallRefusal[] }).refusals;
    if (refusals === undefined) throw error;
    return { name, refusals, measured, reads: counts.reads };
  }
}

const child = boundedChild({
  label: "measure-bounds",
  imports: [
    {
      from: path.join(import.meta.dir, "..", "..", "src", "calls", "index.ts"),
      names: ["pumpPage", "BATCH_MAX_BYTES", "PAGE_MAX_BYTES"],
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

describe(`the pump's row measure in a Node child under --max-old-space-size=${HEAP_LIMIT_MIB}`, () => {
  test("a row whose cell nests arrays that share one array per level is measured within the batch's byte limit, reading no more cells than a flat row of that size and one per level of the nesting, in a bounded child", async () => {
    const sized = await child.run<ChildReport>("sized");
    const unsized = await child.run<ChildReport>("unsized");
    const flat = await child.run<ChildReport>("flat");

    expect(sized.measured).toEqual([BATCH + 1]);
    expect(flat.measured).toEqual([BATCH + 1]);
    for (const report of [sized, unsized, flat]) {
      expect(report.refusals, report.name).toEqual([{ rule: "row-over-page", pointer: "/rows/0", limit: BATCH }]);
      // The walk reads one cell of each level on its way down to the first leaf before it counts that leaf's bytes.
      expect(report.reads, report.name).toBeLessThanOrEqual(flat.reads + 200);
      expect(report.reads, report.name).toBeLessThanOrEqual(BATCH);
    }
  }, 60_000);

  test("a row larger than the page is refused at the host's page limit without being read whole, in a bounded child", async () => {
    const refused: CallRefusal[] = [{ rule: "row-over-page", pointer: "/rows/0", limit: PAGE }];
    expect((await child.run<ChildReport>("page")).refusals).toEqual(refused);
    expect((await child.run<ChildReport>("bytes")).refusals).toEqual(refused);
  }, 60_000);

  test("a batch of more than one row holding such a row is refused over bytes without a size, in a bounded child", async () => {
    expect((await child.run<ChildReport>("batch")).refusals).toEqual([
      { rule: "batch-over-bytes", pointer: "/rows", limit: BATCH },
    ]);
  }, 30_000);
});
