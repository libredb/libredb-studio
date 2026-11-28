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

describe("check-coverage CLI", () => {
  test("passes on a fully covered report", () => {
    const report =
      lcov("src/a.ts", [
        [1, 3],
        [2, 1],
      ]) + lcov("src/b.tsx", [[10, 7]]);

    const { exitCode, stdout } = runCheck("full", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("OK");
    expect(stdout).toContain("3/3 lines (100.00%)");
  });

  test("fails below the floor and prints compressed file:line ranges", () => {
    const report =
      lcov("src/gappy.ts", [
        [1, 5],
        [2, 0],
        [3, 0],
        [4, 0],
        [9, 0],
      ]) + lcov("src/clean.ts", [[1, 2]]);

    const { exitCode, stderr } = runCheck("gaps", report);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("80% floor");
    expect(stderr).toContain("src/gappy.ts: 4 line(s) [2-4,9]");
    expect(stderr).not.toContain("src/clean.ts");
  });

  test("passes at exactly the 80% floor, naming the percentage and the floor", () => {
    const report =
      lcov("src/a.ts", [
        [1, 1],
        [2, 1],
        [3, 0],
      ]) +
      lcov("src/b.ts", [
        [1, 1],
        [2, 1],
      ]);

    const { exitCode, stdout } = runCheck("at-floor", report);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("OK");
    expect(stdout).toContain("4/5 lines (80.00%)");
    expect(stdout).toContain("80% floor");
  });

  test("passes with a few gaps among many covered lines and does not list them", () => {
    const lines: Array<[number, number]> = Array.from({ length: 10 }, (_, index) => [index + 1, index === 6 ? 0 : 1]);

    const { exitCode, stdout, stderr } = runCheck("few-gaps", lcov("src/mostly.ts", lines));
    expect(exitCode).toBe(0);
    expect(stdout).toContain("9/10 lines (90.00%)");
    expect(stdout).not.toContain("src/mostly.ts");
    expect(stderr).toBe("");
  });

  test("fails just below the floor, naming the floor and listing the uncovered ranges", () => {
    const report = lcov("src/short.ts", [
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 0],
    ]);

    const { exitCode, stderr } = runCheck("below-floor", report);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("3/4 lines (75.00%)");
    expect(stderr).toContain("80% floor");
    expect(stderr).toContain("src/short.ts: 1 line(s) [4]");
  });

  test("does not round a share just under the floor up to it", () => {
    const lines: Array<[number, number]> = Array.from({ length: 100000 }, (_, index) => [
      index + 1,
      index < 79999 ? 1 : 0,
    ]);

    const { exitCode, stderr } = runCheck("just-under", lcov("src/large.ts", lines));
    expect(exitCode).toBe(1);
    expect(stderr).toContain("79999/100000 lines (79.99%)");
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
