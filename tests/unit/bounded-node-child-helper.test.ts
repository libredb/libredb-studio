/**
 * The start allowance of the bounded Node child (tests/helpers/bounded-node-child.ts): the spawn's timeout is the
 * case's own budget plus one allowance for node's start and the load of the bundle, so a child whose load is slow is
 * not killed as though its case hung.
 *
 * Linux starts take well under 200 ms, so no file that uses the helper can tell the allowance from its absence; this
 * child's stub module blocks 1.5 s at load, longer than its 1 s case budget, and the case reports how long that took.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { boundedChild } from "../helpers/bounded-node-child";

/** The case's own budget, and how long the stub module blocks at load: longer than that budget. */
const CASE_BUDGET_MS = 1_000;
const LOAD_MS = 1_500;

const slowStart = boundedChild({
  label: "slow-start",
  imports: [{ from: "planted:slow-load", names: ["LOADED_AFTER_MS"] }],
  runCase: (deps: { LOADED_AFTER_MS: number }) => deps.LOADED_AFTER_MS,
  heapLimitMiB: 64,
  caseBudgetMs: CASE_BUDGET_MS,
  stubs: [
    {
      specifier: "planted:slow-load",
      source: [
        "const from = Date.now();",
        `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${LOAD_MS});`,
        "export const LOADED_AFTER_MS = Date.now() - from;",
        "",
      ].join("\n"),
    },
  ],
});

beforeAll(async () => {
  await slowStart.build();
});

afterAll(() => {
  slowStart.remove();
});

test("a load slower than the case budget runs the case instead of reading as a hang", async () => {
  expect(await slowStart.run<number>("slow-start")).toBeGreaterThan(CASE_BUDGET_MS);
}, 20_000);
