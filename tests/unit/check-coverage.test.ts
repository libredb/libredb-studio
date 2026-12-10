import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      ]) +
      lcov("src/b.tsx", [[10, 7]]) +
      lcov("packages/planted/src/index.ts", [[1, 2]]);

    const { exitCode, stdout, stderr } = runCheck("full", report);
    expect(exitCode).toBe(0);
    expect(stdout.trim().split("\n")).toEqual([
      "check-coverage: OK, the whole report: 4/4 lines (100.00%), at or above the 99% floor",
      "check-coverage: OK, 2 area(s), each at or above the 90% floor; the lowest is packages/planted: 1/1 lines (100.00%)",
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
    // src/ as an area holds 98.90%, over its own 90% floor, so that floor still passes.
    expect(stdout).toContain("check-coverage: OK, 1 area(s), each at or above the 90% floor");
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

  test("a package under 90% fails by name while the whole report passes", () => {
    const report = lcov("src/a.ts", lines(2000)) + lcov("packages/planted/src/index.ts", lines(10, [3, 7]));

    const { exitCode, stdout, stderr } = runCheck("package-under", report);
    expect(exitCode).toBe(1);
    expect(stdout).toContain(
      "check-coverage: OK, the whole report: 2008/2010 lines (99.90%), at or above the 99% floor",
    );
    expect(stderr).toContain("check-coverage: FAIL, packages/planted: 8/10 lines (80.00%), below the 90% floor");
    expect(stderr).toContain("Uncovered lines of packages/planted:");
    expect(stderr).toContain("packages/planted/src/index.ts: 2 line(s) [3,7]");
    expect(stderr).not.toContain("src/a.ts");
    expect(stderr).not.toContain("Uncovered lines of the whole report");
  });

  test("a package at exactly 90% passes and is named as the lowest area", () => {
    const report = lcov("src/a.ts", lines(2000)) + lcov("packages/planted/src/index.ts", lines(10, [7]));

    const { exitCode, stdout, stderr } = runCheck("package-at-floor", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      "check-coverage: OK, 2 area(s), each at or above the 90% floor; the lowest is packages/planted: 9/10 lines (90.00%)",
    );
    expect(stderr).toBe("");
  });

  test("src/ is one area: a directory of it under 90% does not fail while src/ holds", () => {
    const report = lcov("src/weak/x.ts", lines(10, [3, 7])) + lcov("src/strong/y.ts", lines(1000));

    const { exitCode, stdout, stderr } = runCheck("src-one-area", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      "check-coverage: OK, 1 area(s), each at or above the 90% floor; the lowest is src/: 1008/1010 lines (99.80%)",
    );
    expect(stdout).not.toContain("src/weak");
    expect(stderr).toBe("");
  });

  test("src/ under 90% fails by name while the whole report passes", () => {
    const report = lcov("src/a.ts", lines(10, [3, 7])) + lcov("packages/planted/src/index.ts", lines(2000));

    const { exitCode, stdout, stderr } = runCheck("src-under", report);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("check-coverage: OK, the whole report: 2008/2010 lines (99.90%)");
    expect(stderr).toContain("check-coverage: FAIL, src/: 8/10 lines (80.00%), below the 90% floor");
    expect(stderr).toContain("Uncovered lines of src/:");
    expect(stderr).toContain("src/a.ts: 2 line(s) [3,7]");
    expect(stderr).not.toContain("packages/planted");
  });

  test("both floors failing print the whole report and each area with its own ranges", () => {
    const report =
      lcov("src/a.ts", lines(10, [1, 2])) +
      lcov("packages/zeta/src/z.ts", lines(10, [1, 2, 3, 4, 5])) +
      lcov("packages/alpha/src/a.ts", lines(10, [8, 9, 10])) +
      lcov("packages/fine/src/f.ts", lines(10));

    const { exitCode, stdout, stderr } = runCheck("both-fail", report);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");

    const whole = stderr.indexOf("check-coverage: FAIL, the whole report: 30/40 lines (75.00%), below the 99% floor");
    const alpha = stderr.indexOf("check-coverage: FAIL, packages/alpha: 7/10 lines (70.00%), below the 90% floor");
    const zeta = stderr.indexOf("check-coverage: FAIL, packages/zeta: 5/10 lines (50.00%), below the 90% floor");
    const source = stderr.indexOf("check-coverage: FAIL, src/: 8/10 lines (80.00%), below the 90% floor");
    expect(whole).toBe(0);
    expect(alpha).toBeGreaterThan(whole);
    expect(zeta).toBeGreaterThan(alpha);
    expect(source).toBeGreaterThan(zeta);

    const wholeBlock = stderr.slice(whole, alpha);
    expect(wholeBlock).toContain("Uncovered lines of the whole report:");
    expect(wholeBlock).toContain("packages/zeta/src/z.ts: 5 line(s) [1-5]");
    expect(wholeBlock).toContain("packages/alpha/src/a.ts: 3 line(s) [8-10]");
    expect(wholeBlock).toContain("src/a.ts: 2 line(s) [1-2]");

    const alphaBlock = stderr.slice(alpha, zeta);
    expect(alphaBlock).toContain("Uncovered lines of packages/alpha:");
    expect(alphaBlock).toContain("packages/alpha/src/a.ts: 3 line(s) [8-10]");
    expect(alphaBlock).not.toContain("packages/zeta/src/");
    expect(alphaBlock).not.toContain("  src/a.ts");

    const zetaBlock = stderr.slice(zeta, source);
    expect(zetaBlock).toContain("packages/zeta/src/z.ts: 5 line(s) [1-5]");
    expect(zetaBlock).not.toContain("packages/alpha/src/");

    const sourceBlock = stderr.slice(source);
    expect(sourceBlock).toContain("Uncovered lines of src/:");
    expect(sourceBlock).toContain("src/a.ts: 2 line(s) [1-2]");
    expect(sourceBlock).not.toContain("packages/");
    expect(stderr).not.toContain("packages/fine");
  });

  test("a report with no package record, as the extension's is, is one area held at 99%", () => {
    const passing = runCheck("extension-pass", lcov("src/extension.ts", lines(1000, [1, 2, 3, 4, 5])));
    expect(passing.exitCode).toBe(0);
    expect(passing.stdout).toContain("the whole report: 995/1000 lines (99.50%), at or above the 99% floor");
    expect(passing.stdout).toContain(
      "1 area(s), each at or above the 90% floor; the lowest is src/: 995/1000 lines (99.50%)",
    );

    const failing = runCheck(
      "extension-fail",
      lcov(
        "src/extension.ts",
        lines(
          1000,
          Array.from({ length: 15 }, (_, i) => i + 1),
        ),
      ),
    );
    expect(failing.exitCode).toBe(1);
    expect(failing.stderr).toContain(
      "check-coverage: FAIL, the whole report: 985/1000 lines (98.50%), below the 99% floor",
    );
    expect(failing.stderr).not.toContain("FAIL, src/");
  });

  test("refuses a record outside every area by name", () => {
    const report =
      lcov("src/a.ts", lines(10)) + lcov("tests/helpers/y.ts", lines(5)) + lcov("packages/planted/build.mjs", lines(5));

    const { exitCode, stdout, stderr } = runCheck("outside", report);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("under neither src/ nor packages/<name>/src/");
    expect(stderr).toContain("  tests/helpers/y.ts");
    expect(stderr).toContain("  packages/planted/build.mjs");
    expect(stderr).toContain("scripts/merge-lcov.mjs");
    expect(stderr).not.toContain("  src/a.ts");
  });

  test("reads a backslash SF path as its forward-slash spelling", () => {
    // The report is synthetic, so this reaches the same step on Linux, macOS and Windows:
    // c8 on Windows writes SF:src\x.ts, which must land in the src/ area, not be refused.
    const report = lcov("src\\win.ts", lines(3)) + lcov("packages\\planted\\src\\index.ts", lines(2));

    const { exitCode, stdout, stderr } = runCheck("backslash", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      "2 area(s), each at or above the 90% floor; the lowest is packages/planted: 2/2 lines (100.00%)",
    );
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

describe("check-coverage expects every workspace package", () => {
  /** A throwaway root holding packages/planted with a package.json and one source file. */
  function packagesRoot(): string {
    const root = mkdtempSync(path.join(workDir, "packages-root-"));
    mkdirSync(path.join(root, "packages/planted/src"), { recursive: true });
    writeFileSync(path.join(root, "packages/planted/package.json"), '{ "name": "@libredb/planted" }\n');
    writeFileSync(path.join(root, "packages/planted/src/index.ts"), "export const planted = 1;\n");
    return root;
  }

  function runWith(args: string[], content: string): { exitCode: number; stdout: string; stderr: string } {
    const reportPath = path.join(workDir, `packages-${args.length}-${content.length}.info`);
    writeFileSync(reportPath, content);
    const result = Bun.spawnSync(["node", SCRIPT, ...args, reportPath]);
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  }

  test("fails naming a package with source and no record", () => {
    const root = packagesRoot();

    const { exitCode, stderr } = runWith([`--packages-from=${root}`], lcov("src/a.ts", [[1, 1]]));

    expect(exitCode).toBe(1);
    expect(stderr).toContain("packages/planted");
    expect(stderr).toContain("no coverage record under packages/planted/src/");
  });

  test("passes when the package has a record", () => {
    const root = packagesRoot();
    const report = lcov("src/a.ts", [[1, 1]]) + lcov("packages/planted/src/index.ts", [[1, 2]]);

    const { exitCode, stdout } = runWith([`--packages-from=${root}`], report);

    expect(exitCode).toBe(0);
    expect(stdout).toContain("2/2 lines (100.00%)");
  });

  test("a package without src/ is expected to contribute nothing", () => {
    const root = mkdtempSync(path.join(workDir, "packages-bare-"));
    mkdirSync(path.join(root, "packages/bare"), { recursive: true });
    writeFileSync(path.join(root, "packages/bare/package.json"), "{}\n");

    expect(runWith([`--packages-from=${root}`], lcov("src/a.ts", [[1, 1]])).exitCode).toBe(0);
  });

  test("expects nothing without --packages-from", () => {
    expect(runWith([], lcov("src/a.ts", [[1, 1]])).exitCode).toBe(0);
  });

  test("refuses --packages-from without a value", () => {
    for (const option of ["--packages-from=", "--packages-from"]) {
      const { exitCode, stderr } = runWith([option], lcov("src/a.ts", [[1, 1]]));
      expect(exitCode).toBe(1);
      expect(stderr).toContain("--packages-from needs a directory");
    }
  });

  test("the root coverage:check script passes --packages-from=.", () => {
    const manifest = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../package.json"), "utf8"));

    expect(manifest.scripts["coverage:check"]).toBe(
      "node scripts/check-coverage.mjs --packages-from=. coverage/lcov.info",
    );
  });
});
