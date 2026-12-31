/**
 * What is left of a statement's rows when the next statement of a script begins, in a bounded Node child
 * (src/lib/provider-host/core/console.ts): every execute begins with a turn of the event loop, and the values of the
 * statement before are let go by then, so they do not stand in memory beside the batches the other requests read in it.
 *
 * Under Node, where the server runs and whose collector knows every reference. Bun's takes what is left on the stack for
 * one too: on windows-latest it kept the row of 18 statements of 20 (CI run 52621401807).
 *
 * `console-pages.test.ts` holds that the turn comes before the call and not after it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { setFlagsFromString } from "node:v8";
import type { runInNewContext } from "node:vm";
import type { rowsSource } from "@libredb/provider-sdk/calls";
import type { consoleCalls } from "@/lib/provider-host/core/console";
import type { createPageBudget } from "@/lib/provider-host/core/page-budget";
import { boundedChild } from "../../../../helpers/bounded-node-child";

interface ChildDeps {
  readonly consoleCalls: typeof consoleCalls;
  readonly createPageBudget: typeof createPageBudget;
  readonly rowsSource: typeof rowsSource;
  readonly runInNewContext: typeof runInNewContext;
  readonly setFlagsFromString: typeof setFlagsFromString;
}

const CORE = path.join(import.meta.dir, "..", "..", "..", "..", "..", "src", "lib", "provider-host", "core");

const child = boundedChild({
  label: "console-let-go-bounds",
  imports: [
    { from: path.join(CORE, "console.ts"), names: ["consoleCalls"] },
    { from: path.join(CORE, "page-budget.ts"), names: ["createPageBudget"] },
    { from: Bun.resolveSync("@libredb/provider-sdk/calls", import.meta.dir), names: ["rowsSource"] },
    { from: "node:v8", names: ["setFlagsFromString"] },
    { from: "node:vm", names: ["runInNewContext"] },
  ],
  runCase: async (deps: ChildDeps) => {
    deps.setFlagsFromString("--expose-gc");
    const collect = deps.runInNewContext("gc") as () => void;
    const { executeCall } = deps.consoleCalls(deps.createPageBudget(1));
    const rows: WeakRef<object>[] = [];
    const session = {
      calls: {
        console: {
          execute: { honours: [] },
          cancel: "not-offered",
          endScope: "not-offered",
          transaction: "not-offered",
        },
        objects: { tree: "not-offered", source: "not-offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      readOnlyStatements: false,
      execute: async () => {
        const row = [1];
        rows.push(new WeakRef(row));
        return {
          results: [deps.rowsSource([{ name: "v" }], [row])],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: true,
        };
      },
    } as unknown as Parameters<typeof executeCall>[0];

    let isDone = false;
    let turns = 0;
    let mostAlive = 0;
    const inTurn = () => {
      if (isDone) return;
      collect();
      turns += 1;
      mostAlive = Math.max(mostAlive, rows.filter((row) => row.deref() !== undefined).length);
      setImmediate(inTurn);
    };
    setImmediate(inTurn);
    for (let statement = 0; statement < 20; statement += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a script runs its statements one after the other.
      await executeCall(
        session,
        { statement: "one row", page: { limit: 1, offset: 0 } },
        { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: { get: () => undefined } },
        () => ({
          maxRows: 1,
          maxBytes: 1_000,
          batchMaxBytes: 1_000,
          into: { room: () => undefined, take: () => {} },
        }),
        { late: () => {}, cancelFailed: () => {} },
      );
    }
    isDone = true;
    return { statements: rows.length, hadATurnEach: turns >= rows.length, mostAlive };
  },
  heapLimitMiB: 128,
  caseBudgetMs: 5_000,
});

beforeAll(async () => {
  await child.build();
});

afterAll(() => {
  child.remove();
});

describe("a script's statements in a bounded child", () => {
  test("the rows of a statement are let go before the turn in which the next one begins", async () => {
    expect(await child.run<unknown>("rows-let-go")).toEqual({ statements: 20, hadATurnEach: true, mostAlive: 0 });
  }, 20_000);
});
