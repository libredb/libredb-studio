import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Exercise the CLI end-to-end on synthetic reports, mirroring
// tests/unit/merge-lcov.test.ts: the script gates every merge, so both its
// verdicts and its diagnostics (compressed file:line ranges) are locked here.
const SCRIPT = path.resolve(import.meta.dir, "../../scripts/check-coverage.mjs");
const workDir = mkdtempSync(path.join(tmpdir(), "check-coverage-test-"));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function runCheck(name: string, content: string | null): { exitCode: number; stdout: string; stderr: string } {
  const reportPath = path.join(workDir, `${name}.info`);
  if (content !== null) {
    writeFileSync(reportPath, content);
  }
  const result = Bun.spawnSync(["node", SCRIPT, reportPath]);
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function lcov(sf: string, lines: Array<[number, number]>): string {
  const da = lines.map(([ln, hits]) => `DA:${ln},${hits}`).join("\n");
  const lh = lines.filter(([, hits]) => hits > 0).length;
  return `SF:${sf}\nFNF:1\nFNH:1\n${da}\nLF:${lines.length}\nLH:${lh}\nend_of_record\n`;
}

/** `count` DA lines numbered from 1, every one covered except the line numbers in `uncovered`. */
function lines(count: number, uncovered: number[] = []): Array<[number, number]> {
  const gaps = new Set(uncovered);
  return Array.from({ length: count }, (_, index) => [index + 1, gaps.has(index + 1) ? 0 : 1]);
}

describe("check-coverage CLI", () => {
  test("passes both floors on a fully covered report, with one line for each", () => {
    const report =
      lcov("src/a.ts", [
        [1, 3],
        [2, 1],
      ]) + lcov("src/b.tsx", [[10, 7]]);

    const { exitCode, stdout, stderr } = runCheck("full", report);
    expect(exitCode).toBe(0);
    expect(stdout.trim().split("\n")).toEqual([
      "check-coverage: OK, the whole report: 3/3 lines (100.00%), at or above the 99% floor",
      "check-coverage: OK, src/: 3/3 lines (100.00%), at or above the 90% floor",
    ]);
    expect(stderr).toBe("");
  });

  test("passes at exactly the 99% floor of the whole report", () => {
    const { exitCode, stdout, stderr } = runCheck("at-floor", lcov("src/a.ts", lines(100, [42])));
    expect(exitCode).toBe(0);
    expect(stdout).toContain("the whole report: 99/100 lines (99.00%), at or above the 99% floor");
    expect(stderr).toBe("");
  });

  test("fails just under the 99% floor, naming the whole report and its ranges", () => {
    const report =
      lcov("src/gappy.ts", lines(500, [2, 3, 4, 9, 100, 101, 102, 103, 104, 105, 106])) +
      lcov("src/clean.ts", lines(500));

    const { exitCode, stdout, stderr } = runCheck("under-floor", report);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("check-coverage: FAIL, the whole report: 989/1000 lines (98.90%), below the 99% floor");
    expect(stderr).toContain("Uncovered lines of the whole report:");
    expect(stderr).toContain("src/gappy.ts: 11 line(s) [2-4,9,100-106]");
    expect(stderr).not.toContain("src/clean.ts");
    // src/ holds 98.90%, over its own 90% floor, so that floor still passes.
    expect(stdout).toContain("check-coverage: OK, src/: 989/1000 lines (98.90%), at or above the 90% floor");
  });

  test("does not round a share just under the floor up to it", () => {
    const large: Array<[number, number]> = Array.from({ length: 100000 }, (_, index) => [
      index + 1,
      index < 98999 ? 1 : 0,
    ]);

    const { exitCode, stderr } = runCheck("just-under", lcov("src/large.ts", large));
    expect(exitCode).toBe(1);
    expect(stderr).toContain("98999/100000 lines (98.99%)");
    expect(stderr).not.toContain("99.00%");
  });

  test("src/ at exactly 90% holds its floor", () => {
    const { stdout } = runCheck("src-at-floor", lcov("src/a.ts", lines(10, [7])));
    expect(stdout).toContain("check-coverage: OK, src/: 9/10 lines (90.00%), at or above the 90% floor");
  });

  test("src/ is held as a whole: a directory of it under 90% does not fail while src/ holds", () => {
    const report = lcov("src/weak/x.ts", lines(10, [3, 7])) + lcov("src/strong/y.ts", lines(1000));

    const { exitCode, stdout, stderr } = runCheck("src-whole", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("check-coverage: OK, src/: 1008/1010 lines (99.80%), at or above the 90% floor");
    expect(stdout).not.toContain("src/weak");
    expect(stderr).toBe("");
  });

  test("both floors failing print the whole report and src/, each with its ranges", () => {
    const report = lcov("src/a.ts", lines(10, [1, 2])) + lcov("src/z.ts", lines(10, [6, 7]));

    const { exitCode, stdout, stderr } = runCheck("both-fail", report);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");

    const whole = stderr.indexOf("check-coverage: FAIL, the whole report: 16/20 lines (80.00%), below the 99% floor");
    const source = stderr.indexOf("check-coverage: FAIL, src/: 16/20 lines (80.00%), below the 90% floor");
    expect(whole).toBe(0);
    expect(source).toBeGreaterThan(whole);

    const wholeBlock = stderr.slice(whole, source);
    expect(wholeBlock).toContain("Uncovered lines of the whole report:");
    expect(wholeBlock).toContain("src/a.ts: 2 line(s) [1-2]");
    expect(wholeBlock).toContain("src/z.ts: 2 line(s) [6-7]");

    const sourceBlock = stderr.slice(source);
    expect(sourceBlock).toContain("Uncovered lines of src/:");
    expect(sourceBlock).toContain("src/a.ts: 2 line(s) [1-2]");
    expect(sourceBlock).toContain("src/z.ts: 2 line(s) [6-7]");
  });

  test("refuses a record outside src/ by name", () => {
    const report =
      lcov("src/a.ts", lines(10)) + lcov("tests/helpers/y.ts", lines(5)) + lcov("packages/planted/src/x.ts", lines(5));

    const { exitCode, stdout, stderr } = runCheck("outside", report);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("record(s) in");
    expect(stderr).toContain("are outside src/:");
    expect(stderr).toContain("  tests/helpers/y.ts");
    expect(stderr).toContain("  packages/planted/src/x.ts");
    expect(stderr).toContain("scripts/merge-lcov.mjs");
    expect(stderr).not.toContain("  src/a.ts");
  });

  test("reads a backslash SF path as its forward-slash spelling", () => {
    // The report is synthetic, so this reaches the same step on Linux, macOS and Windows:
    // c8 on Windows writes SF:src\x.ts, which must count under src/, not be refused.
    const report = lcov("src\\win.ts", lines(3)) + lcov("src\\lib\\deep.ts", lines(2));

    const { exitCode, stdout, stderr } = runCheck("backslash", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("check-coverage: OK, src/: 5/5 lines (100.00%), at or above the 90% floor");
    expect(stderr).toBe("");
  });

  test("fails when the report file is missing", () => {
    const { exitCode, stderr } = runCheck("missing", null);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("cannot read");
    expect(stderr).toContain("test:coverage");
  });

  test("fails on a report with no DA records", () => {
    const { exitCode, stderr } = runCheck("empty", "SF:src/a.ts\nend_of_record\n");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("no DA records");
  });

  test("fails fast on a DA record appearing before any SF record", () => {
    const { exitCode, stderr } = runCheck("da-before-sf", "DA:1,5\nSF:src/a.ts\nDA:2,1\nend_of_record\n");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("malformed lcov");
    expect(stderr).toContain("DA record before any SF record");
  });

  test("fails fast on non-numeric DA fields, naming the offending line", () => {
    const { exitCode, stderr } = runCheck("da-nan", "SF:src/a.ts\nDA:abc,5\nend_of_record\n");
    expect(exitCode).toBe(1);
    expect(stderr).toContain("malformed lcov");
    expect(stderr).toContain("DA:abc,5");
  });

  test("tolerates the optional lcov checksum field on DA records", () => {
    const { exitCode, stdout } = runCheck("da-checksum", "SF:src/a.ts\nDA:1,5,3kA9x\nDA:2,2,zzzz\nend_of_record\n");
    expect(exitCode).toBe(0);
    expect(stdout).toContain("2/2 lines (100.00%)");
  });
});
