/**
 * The host page benchmark (scripts/host-page-benchmark.ts; docs/TOOLCHAIN.md, "The host page benchmark") cannot drift
 * from the path it measures: its case module imports the production facade, session target and core and declares no pump,
 * source or measure of its own, each case answers its whole generated page, and its thresholds are the owner-signed T4
 * and T5. The benchmark itself runs only when the lead runs it, never in the default test run.
 *
 * Specifiers are read with the scanner of tests/unit/lib/db/provider-imports/scan.ts, so a path in a comment or a
 * string is never one; declarations are read from the TypeScript syntax tree.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import * as ts from "typescript/ast";
import {
  assertWholePage,
  type CaseReport,
  generateRows,
  heapAdded,
  heldRows,
  hostText,
  type RowCount,
  runCase,
  type Shape,
} from "../../scripts/host-page-benchmark/case";
import { THRESHOLDS, verdicts } from "../../scripts/host-page-benchmark";
import { parseSources } from "../../scripts/typescript-syntax.mjs";
import { moduleSpecifiers } from "./lib/db/provider-imports/scan";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The editor query reads the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const CASE_FILE = path.join(import.meta.dir, "..", "..", "scripts", "host-page-benchmark", "case.ts");
const OWN_PUMP = new Set(["pumpPage", "rowsSource", "encodedRowBytes"]);

/** Every name the module declares as a function, a variable or a method, at any depth. */
async function declaredNames(text: string): Promise<string[]> {
  const [source] = await parseSources([{ path: CASE_FILE, text }]);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      names.push(node.name.text);
    }
    node.forEachChild(visit);
  };
  visit(source as ts.SourceFile);
  return names;
}

describe("the host page benchmark", () => {
  test("the benchmark runs the production facade, session target and core, with no pump of its own", async () => {
    const text = readFileSync(CASE_FILE, "utf8");

    expect((await moduleSpecifiers([{ path: CASE_FILE, text }]))[0]).toEqual(
      expect.arrayContaining(["@/lib/api/editor-query", "@/lib/api/session-target", "@/lib/provider-host/instance"]),
    );
    expect((await declaredNames(text)).filter((name) => OWN_PUMP.has(name))).toEqual([]);
    expect(await declaredNames("function pumpPage() {}\nconst rowsSource = () => 1;")).toEqual([
      "pumpPage",
      "rowsSource",
    ]);
  });

  test("the host answers every generated row of a page past the default limit, with no next page", async () => {
    const answer = JSON.parse(await hostText("narrow", generateRows("narrow", 10_000)));

    expect(answer.rows).toHaveLength(10_000);
    expect(answer.pagination.hasMore).toBe(false);
  });

  test("a host answer that is not the whole page is refused by name", () => {
    const bodyOf = (count: number, hasMore: boolean) => ({
      rows: Array.from({ length: count }, (_, n) => ({ n })),
      pagination: { hasMore },
    });

    expect(() => assertWholePage(bodyOf(500, true), 10_000, 10_000)).toThrow("500 of 10000 rows");
    expect(() => assertWholePage(bodyOf(10_000, true), 10_000, 10_000)).toThrow("no next page");
    expect(() => assertWholePage(bodyOf(10_000, false), 10_000, 10_000)).not.toThrow();
    expect(() => assertWholePage(bodyOf(17_000, true), 100_000, 17_762)).toThrow("17000 of 17762 rows");
    expect(() => assertWholePage(bodyOf(17_762, false), 100_000, 17_762)).toThrow("a next page");
    expect(() => assertWholePage(bodyOf(17_762, true), 100_000, 17_762)).not.toThrow();
  });

  test("a case past 32 MiB is answered up to the rows the page budget holds, with a next page", async () => {
    const rows = generateRows("wide", 18_000);
    const held = heldRows("wide", rows);
    const answer = JSON.parse(await hostText("wide", rows));

    expect(held).toBeLessThan(18_000);
    expect(answer.rows).toHaveLength(held);
    expect(() => assertWholePage(answer, rows.length, held)).not.toThrow();
    expect(heldRows("narrow", generateRows("narrow", 10_000))).toBe(10_000);
  });

  test("a case runs the host path alone from its shape and row count, and reports the rows' own heap", async () => {
    const runtime = globalThis as unknown as { gc?: () => void };
    const own = runtime.gc;
    runtime.gc = () => {};
    try {
      const report = await runCase(["--shape", "narrow", "--rows", "50"]);

      expect(report.rows).toBe(50);
      expect(Number.isFinite(report.rowsHeapMiB)).toBe(true);
      expect(report).not.toHaveProperty("path");
    } finally {
      runtime.gc = own;
    }
  });

  test("the heap reading's forced gc ends with its answer, so it never runs inside the slice read after it", async () => {
    const runtime = globalThis as unknown as { gc?: () => void };
    const own = runtime.gc;
    let collections = 0;
    runtime.gc = () => {
      collections += 1;
    };
    try {
      const added = await heapAdded("wide", generateRows("wide", 50));
      const atAnswer = collections;
      await nextTurn();
      await nextTurn();

      expect(Number.isFinite(added)).toBe(true);
      expect(atAnswer).toBeGreaterThan(2);
      expect(collections).toBe(atAnswer);
    } finally {
      runtime.gc = own;
    }
  });

  test("the thresholds are the owner-signed T4 and T5, the two that read the host path alone", () => {
    expect(THRESHOLDS).toEqual({ T4: 50, T5: 160 });
    expect(Object.isFrozen(THRESHOLDS)).toBe(true);
  });

  test("the verdicts read T4 over every case and T5 at each shape's max case, a missing case failing", () => {
    const shapes = ["narrow", "wide"] as const;
    const counts = ["50", "500", "10000", "100000", "max"] as const;
    const reportOf = (shape: Shape, rowsArg: RowCount, sliceMaxMs: number, heapAddedMiB: number): CaseReport => ({
      runtime: "node v0",
      shape,
      rowsArg,
      rows: 1,
      reps: 1,
      answerBytes: 1,
      medianMs: 1,
      p95Ms: 1,
      heapAddedMiB,
      rowsHeapMiB: 1,
      sliceMaxMs,
    });
    const all = () =>
      new Map(
        shapes.flatMap((shape) => counts.map((rows) => [`${shape} ${rows}`, reportOf(shape, rows, 10, 20)] as const)),
      );
    const outcome = (reports: Map<string, CaseReport>) => verdicts(reports).map(({ id, pass }) => [id, pass]);

    expect(verdicts(all()).map(({ id, reads }) => [id, reads])).toEqual([
      ["T4", "longest execute slice ms, every case"],
      ["T5", "narrow max heap added MiB"],
      ["T5", "wide max heap added MiB"],
    ]);
    expect(outcome(all())).toEqual([
      ["T4", true],
      ["T5", true],
      ["T5", true],
    ]);

    const slow = all();
    slow.set("narrow 500", reportOf("narrow", "500", 51, 20));
    expect(outcome(slow)).toEqual([
      ["T4", false],
      ["T5", true],
      ["T5", true],
    ]);

    const heavyWide = all();
    heavyWide.set("wide max", reportOf("wide", "max", 10, 161));
    expect(outcome(heavyWide)).toEqual([
      ["T4", true],
      ["T5", true],
      ["T5", false],
    ]);

    const missing = all();
    missing.delete("narrow max");
    expect(outcome(missing)).toEqual([
      ["T4", false],
      ["T5", false],
      ["T5", true],
    ]);
  });
});
