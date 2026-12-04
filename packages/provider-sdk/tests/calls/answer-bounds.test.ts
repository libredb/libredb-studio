/**
 * Every list of an execute answer and of a tree answer is refused by its length before any item is read, and a list's
 * first hole ends its reading (docs/providers/CONTRACT.md, clauses C-62 and C-112), proven where a failure is bounded.
 *
 * A check that walked a list to its `length` would loop over a sparse array of length 2^32 - 1 and push a refusal per
 * hole until the heap is gone, and one that read past a hole would push a refusal per hole of a list within its bound.
 * So no case runs in this process: each runs in a Node child under the helper's bound (tests/helpers/node-child.ts)
 * and prints one JSON line. Every line the child reaches, answers.test.ts reaches in process too.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type {
  CallRefusal,
  checkAgentReadingAnswer,
  checkExecuteAnswer,
  checkTreeAnswer,
} from "@libredb/provider-sdk/calls";
import { boundedChild } from "../helpers/node-child";

/** The old space each child may use: far less than a refusal per hole of the longest array would need. */
const HEAP_LIMIT_MIB = 64;

interface ChildDeps {
  readonly checkExecuteAnswer: typeof checkExecuteAnswer;
  readonly checkTreeAnswer: typeof checkTreeAnswer;
  readonly checkAgentReadingAnswer: typeof checkAgentReadingAnswer;
}

interface ChildReport {
  readonly name: string;
  readonly refusals: readonly CallRefusal[];
  /** The kind of the answer a check read, where it refused nothing. */
  readonly read?: string;
}

/**
 * Runs in the child, from its text: an answer one of whose lists is a sparse array of the longest length an array can
 * have, or, for the two `holes` cases, a list within its bound whose every item is a hole, or, for the `shifting`
 * cases, a list whose length converts to 0 on its first conversion and to the longest length on every later one, and
 * whose every index answers an item its form refuses. The answer's refusals are reported, and the kind of the answer a
 * check read where it refused nothing.
 */
function runCase(deps: ChildDeps, name: string): ChildReport {
  const longest: unknown[] = [];
  longest.length = 2 ** 32 - 1;
  const holes: unknown[] = [];
  holes.length = 2 ** 20;
  const container = ["c"];
  const shifting = (): unknown[] => {
    let conversions = 0;
    const length = { valueOf: () => (conversions++ === 0 ? 0 : 2 ** 32 - 1) };
    const item = { value: 1, writable: true, enumerable: true, configurable: true };
    return new Proxy([] as unknown[], {
      get: (target, key) => (key === "length" ? length : Reflect.get(target, key)),
      getOwnPropertyDescriptor: (target, key) =>
        key === "length" ? { ...Reflect.getOwnPropertyDescriptor(target, key), value: length } : item,
    });
  };
  const execute = (answer: Record<string, unknown>) =>
    deps.checkExecuteAnswer({ results: [], warnings: [], executionTimeMs: 1, ...answer });
  // A curated reading of no refusal, asked for at most 50 rows: only its refusal codes and the request's maxRows
  // are read.
  const reading = (answer: Record<string, unknown>) =>
    deps.checkAgentReadingAnswer(
      { refusals: [] } as unknown as Parameters<typeof checkAgentReadingAnswer>[0],
      { reading: "sample", input: {}, maxRows: 50, maxBytes: 65_536 },
      { kind: "rows", columns: [], rows: [], ...answer },
    );
  const checks: Record<
    string,
    () =>
      | ReturnType<typeof checkExecuteAnswer>
      | ReturnType<typeof checkTreeAnswer>
      | ReturnType<typeof checkAgentReadingAnswer>
  > = {
    results: () => execute({ results: longest }),
    columns: () => execute({ results: [{ columns: longest }] }),
    warnings: () => execute({ warnings: longest }),
    executeHoles: () => execute({ warnings: holes.slice(0, 2 ** 16) }),
    containers: () => deps.checkTreeAnswer({ action: "containers" }, { containers: longest }),
    path: () =>
      deps.checkTreeAnswer({ action: "containers" }, { containers: [{ path: longest, name: "c", level: 0 }] }),
    objects: () => deps.checkTreeAnswer({ action: "list", container, kind: "table" }, { objects: longest }),
    details: () => deps.checkTreeAnswer({ action: "describeMany", container, kind: "table" }, { details: longest }),
    treeHoles: () => deps.checkTreeAnswer({ action: "list", container, kind: "table" }, { objects: holes }),
    shiftingWarnings: () => execute({ warnings: shifting() }),
    shiftingObjects: () => deps.checkTreeAnswer({ action: "list", container, kind: "table" }, { objects: shifting() }),
    shiftingDetails: () =>
      deps.checkTreeAnswer({ action: "describeMany", container, kind: "table", limit: 2 }, { details: shifting() }),
    readingColumns: () => reading({ columns: longest }),
    readingRows: () => reading({ rows: longest }),
    readingHoles: () => reading({ rows: holes.slice(0, 50) }),
    shiftingReadingRows: () => reading({ rows: shifting() }),
  };
  const check = checks[name]();
  if (check.kind === "refused") return { name, refusals: check.refusals };
  const answer: unknown = check.answer;
  const kind = (answer as { readonly kind?: unknown }).kind;
  return typeof kind === "string" ? { name, refusals: [], read: kind } : { name, refusals: [] };
}

const child = boundedChild({
  label: "answer-bounds",
  imports: [
    {
      from: path.join(import.meta.dir, "..", "..", "src", "calls", "index.ts"),
      names: ["checkExecuteAnswer", "checkTreeAnswer", "checkAgentReadingAnswer"],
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

const execute = (pointer: string): CallRefusal => ({ rule: "execute-answer-unreadable", pointer });
const tree = (pointer: string): CallRefusal => ({ rule: "tree-answer-unreadable", pointer });
const reading = (pointer: string): CallRefusal => ({ rule: "agent-reading-answer-unreadable", pointer });

describe(`the answer checks' lists in a Node child under --max-old-space-size=${HEAP_LIMIT_MIB}`, () => {
  test.each([
    ["results", [execute("/results")]],
    ["columns", [execute("/results/0/columns")]],
    ["warnings", [execute("/warnings")]],
    ["containers", [tree("/containers")]],
    ["path", [tree("/containers/0/path")]],
    ["objects", [tree("/objects")]],
    ["details", [tree("/details")]],
    ["readingColumns", [reading("/columns")]],
  ])(
    "an answer list of the longest length, %s, is refused at the list, in a bounded child",
    async (name, refusals) => {
      expect(await child.run<ChildReport>(name)).toEqual({ name, refusals });
    },
    30_000,
  );

  test("a list within its bound whose every item is a hole is refused at its first hole alone, in a bounded child", async () => {
    expect(await child.run<ChildReport>("executeHoles")).toEqual({
      name: "executeHoles",
      refusals: [execute("/warnings/0")],
    });
    expect(await child.run<ChildReport>("treeHoles")).toEqual({ name: "treeHoles", refusals: [tree("/objects/0")] });
    expect(await child.run<ChildReport>("readingHoles")).toEqual({
      name: "readingHoles",
      refusals: [reading("/rows/0")],
    });
  }, 60_000);

  test("an agent reading's rows of the longest length read as over-ceiling, and a length that shifts is refused, in a bounded child", async () => {
    // Past the request's maxRows the rows are never read: the answer is the reading's over-ceiling.
    expect(await child.run<ChildReport>("readingRows")).toEqual({
      name: "readingRows",
      refusals: [],
      read: "over-ceiling",
    });
    // A length read once from its descriptor that is no count is refused at the list, before any row is read.
    expect(await child.run<ChildReport>("shiftingReadingRows")).toEqual({
      name: "shiftingReadingRows",
      refusals: [reading("/rows")],
    });
  }, 60_000);

  test.each([
    ["shiftingWarnings", [execute("/warnings")]],
    ["shiftingObjects", [tree("/objects")]],
    ["shiftingDetails", [tree("/details")]],
  ])(
    "a list whose length converts to 0 first and to the longest length after, %s, is refused at the list, in a bounded child",
    async (name, refusals) => {
      expect(await child.run<ChildReport>(name)).toEqual({ name, refusals });
    },
    30_000,
  );
});
