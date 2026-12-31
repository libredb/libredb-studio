import { afterAll, beforeAll, describe, test, expect } from "bun:test";
import { totalmem } from "node:os";
import path from "node:path";
import { memoryLines, readServerMemory, type ServerMemory } from "@/lib/server-memory";
import { boundedChild, CHILD_START_ALLOWANCE_MS } from "../helpers/bounded-node-child";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
/** What `process.constrainedMemory()` answers under Node.js on Linux where no limit is set: 2 ** 64, as a double. */
const NO_LIMIT_ON_LINUX = 2 ** 64;
const MACHINE = 65739792384;

const ADVICE =
  "A server that many people use should have a limit: https://github.com/libredb/libredb-studio/blob/main/docs/MEMORY.md";

describe("memoryLines", () => {
  test("with a limit, names the limit and the heap in one line", () => {
    expect(memoryLines({ constrainedBytes: 1073741824, machineBytes: MACHINE, heapLimitBytes: 562036736 })).toEqual([
      "Memory  ->  1 GiB, heap up to 536 MiB",
    ]);
    expect(memoryLines({ constrainedBytes: 536870912, machineBytes: MACHINE, heapLimitBytes: 293601280 })).toEqual([
      "Memory  ->  512 MiB, heap up to 280 MiB",
    ]);
  });

  test("without a limit, names the machine's memory and where to read about a limit", () => {
    const expected = ["Memory  ->  no limit set, the machine has 61.2 GiB, heap up to 4.2 GiB", ADVICE];
    // 0, the machine's own memory and a number past it are the ways a runtime says that there is no limit.
    for (const constrainedBytes of [0, MACHINE, NO_LIMIT_ON_LINUX]) {
      expect(memoryLines({ constrainedBytes, machineBytes: MACHINE, heapLimitBytes: 4496293888 })).toEqual(expected);
    }
  });

  test("names no heap where the runtime has no limit of it", () => {
    expect(memoryLines({ constrainedBytes: GIB, machineBytes: MACHINE, heapLimitBytes: undefined })).toEqual([
      "Memory  ->  1 GiB",
    ]);
    expect(memoryLines({ constrainedBytes: MACHINE, machineBytes: MACHINE, heapLimitBytes: undefined })).toEqual([
      "Memory  ->  no limit set, the machine has 61.2 GiB",
      ADVICE,
    ]);
  });

  test("a limit one byte under the machine's memory is a limit", () => {
    expect(memoryLines({ constrainedBytes: 2 * GIB - 1, machineBytes: 2 * GIB, heapLimitBytes: GIB })).toEqual([
      "Memory  ->  2 GiB, heap up to 1 GiB",
    ]);
  });

  test("writes at most one digit after the point and no trailing zero", () => {
    const heap = (heapLimitBytes: number) =>
      memoryLines({ constrainedBytes: 8 * GIB, machineBytes: MACHINE, heapLimitBytes })[0]?.split("heap up to ")[1];
    expect(heap(4345298944)).toBe("4 GiB");
    expect(heap(1.5 * GIB)).toBe("1.5 GiB");
    expect(heap(652.4 * MIB)).toBe("652 MiB");
    // Rounded to whole MiB this is 1024 of them, which is the next unit.
    expect(heap(GIB - 1)).toBe("1 GiB");
  });
});

describe("readServerMemory", () => {
  const MODULE = path.join(import.meta.dir, "../../src/lib/server-memory.ts");
  const HEAP_MIB = 128;
  const CASE_BUDGET_MS = 2_000;
  const underNode = boundedChild({
    label: "server-memory",
    imports: [{ from: MODULE, names: ["readServerMemory"] }],
    runCase: (deps: { readServerMemory: typeof readServerMemory }) => deps.readServerMemory(),
    heapLimitMiB: HEAP_MIB,
    caseBudgetMs: CASE_BUDGET_MS,
  });

  beforeAll(() => underNode.build());
  afterAll(() => underNode.remove());

  test("on Bun, reads the memory and leaves the heap out", () => {
    const facts = readServerMemory();

    expect(facts.machineBytes).toBe(totalmem());
    expect(facts.constrainedBytes).toBeGreaterThanOrEqual(0);
    expect(facts.heapLimitBytes).toBeUndefined();
  });

  test(
    "on Node.js, reads the heap limit V8 was given too",
    async () => {
      const facts = await underNode.run<ServerMemory>("read");

      expect(facts.machineBytes).toBe(totalmem());
      expect(facts.constrainedBytes).toBeGreaterThanOrEqual(0);
      // V8 adds its young generation, 192 MiB on a 64-bit machine, to the old space the child was started with.
      expect(facts.heapLimitBytes).toBeGreaterThanOrEqual(HEAP_MIB * MIB);
      expect(facts.heapLimitBytes).toBeLessThan(GIB);
    },
    CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 1_000,
  );
});
