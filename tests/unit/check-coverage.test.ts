import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Exercise the CLI end-to-end on synthetic reports, mirroring
// tests/unit/merge-lcov.test.ts: the script gates every merge, so both its
// verdicts and its diagnostics (compressed file:line ranges) are locked here.
const SCRIPT = path.resolve(import.meta.dir, "../../scripts/check-coverage.mjs");
const REPOSITORY = path.resolve(import.meta.dir, "../..");
const ACCEPTED_LIST = "scripts/coverage-accepted-lines.json";
const workDir = mkdtempSync(path.join(tmpdir(), "check-coverage-test-"));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function runCheck(name: string, content: string | null): { exitCode: number | null; stdout: string; stderr: string } {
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

interface AcceptedEntry {
  readonly file: string;
  readonly lines: readonly string[];
  readonly reason: string;
  readonly until: string;
}

/** An entry of the accepted list for `file`'s block `lines`, with a reason and the issue that removes it. */
function entry(file: string, lines: readonly string[]): AcceptedEntry {
  return { file, lines, reason: "A refused state no input reaches.", until: "libredb/libredb-studio#1" };
}

/**
 * Runs the check in `--every-line` mode from a directory of its own holding `sources` (path to text) and the accepted
 * list `accepted` (written as JSON, or as the raw text given), on `report`.
 */
function runEveryLine(
  name: string,
  report: string,
  sources: Readonly<Record<string, string>>,
  accepted: unknown,
  extraArgs: readonly string[] = [],
): { exitCode: number | null; stdout: string; stderr: string } {
  const root = path.join(workDir, `every-line-${name}`);
  mkdirSync(root, { recursive: true });
  for (const [file, text] of Object.entries(sources)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const listPath = path.join(root, "accepted.json");
  if (accepted !== null) {
    writeFileSync(listPath, typeof accepted === "string" ? accepted : JSON.stringify(accepted, null, 2));
  }
  writeFileSync(path.join(root, "lcov.info"), report);
  const result = Bun.spawnSync(["node", SCRIPT, ...extraArgs, `--every-line=${listPath}`, "lcov.info"], { cwd: root });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

const GUARDED = [
  "export function guarded(value: string | null): string {",
  "  if (value !== null) return value;",
  "  throw new Error(",
  "    `no value: a host defect.`,",
  "  );",
  "}",
  "",
].join("\n");

describe("check-coverage --every-line", () => {
  test("passes a report whose every line of src/ runs, with one line", () => {
    const { exitCode, stdout, stderr } = runEveryLine(
      "full",
      lcov("src/a.ts", lines(3)),
      { "src/a.ts": "a\nb\nc\n" },
      { accepted: [] },
    );
    expect(exitCode).toBe(0);
    expect(stdout.trim().split("\n")).toEqual([
      "check-coverage: OK, every line of src/ runs but the 0 the accepted list names: 3/3 lines",
    ]);
    expect(stderr).toBe("");
  });

  test("fails on a line that does not run and is not on the list, naming its file and range", () => {
    const { exitCode, stdout, stderr } = runEveryLine(
      "unlisted",
      lcov("src/guarded.ts", lines(5, [3, 4])) + lcov("src/clean.ts", lines(2)),
      { "src/guarded.ts": GUARDED, "src/clean.ts": "a\nb\n" },
      { accepted: [] },
    );
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("check-coverage: FAIL, 2 line(s) of src/ do not run and are not on the accepted list");
    expect(stderr).toContain("src/guarded.ts: 2 line(s) [3-4]");
    expect(stderr).not.toContain("src/clean.ts");
  });

  test("passes when the block that does not run is on the list, counting it", () => {
    const { exitCode, stdout, stderr } = runEveryLine(
      "listed",
      lcov("src/guarded.ts", lines(5, [3, 4])),
      { "src/guarded.ts": GUARDED },
      { accepted: [entry("src/guarded.ts", ["throw new Error(", "`no value: a host defect.`,"])] },
    );
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe(
      "check-coverage: OK, every line of src/ runs but the 2 the accepted list names: 3/5 lines",
    );
    expect(stderr).toBe("");
  });

  test("fails on a listed block that now runs, telling to remove its entry", () => {
    const { exitCode, stderr } = runEveryLine(
      "listed-runs",
      lcov("src/guarded.ts", lines(5, [3])),
      { "src/guarded.ts": GUARDED },
      { accepted: [entry("src/guarded.ts", ["throw new Error(", "`no value: a host defect.`,"])] },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain('src/guarded.ts "throw new Error(": line 4 runs');
    expect(stderr).toContain("remove the entry from");
  });

  test("fails on a listed block that is no longer in its file", () => {
    const { exitCode, stderr } = runEveryLine(
      "listed-gone",
      lcov("src/guarded.ts", lines(5)),
      { "src/guarded.ts": GUARDED },
      { accepted: [entry("src/guarded.ts", ["throw new TypeError(`gone`);"])] },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain('src/guarded.ts "throw new TypeError(`gone`);": the block is not in the file');
    expect(stderr).toContain("remove the entry from");
  });

  test("fails on a listed block found more than once, asking for a longer block", () => {
    const twice = `${GUARDED}${GUARDED.replace("guarded", "again")}`;
    const { exitCode, stderr } = runEveryLine(
      "listed-twice",
      lcov("src/guarded.ts", lines(12, [3, 10])),
      { "src/guarded.ts": twice },
      { accepted: [entry("src/guarded.ts", ["throw new Error("])] },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain('src/guarded.ts "throw new Error(": the block is in the file 2 times');
  });

  test("fails on a listed line the report does not measure", () => {
    const { exitCode, stderr } = runEveryLine(
      "listed-unmeasured",
      lcov("src/guarded.ts", [
        [1, 1],
        [2, 1],
        [3, 0],
      ]),
      { "src/guarded.ts": GUARDED },
      { accepted: [entry("src/guarded.ts", ["throw new Error(", "`no value: a host defect.`,"])] },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain('src/guarded.ts "throw new Error(": line 4 is not measured');
  });

  test("fails on a listed file the report does not hold", () => {
    const { exitCode, stderr } = runEveryLine(
      "listed-unreported",
      lcov("src/clean.ts", lines(2)),
      { "src/guarded.ts": GUARDED, "src/clean.ts": "a\nb\n" },
      { accepted: [entry("src/guarded.ts", ["throw new Error(", "`no value: a host defect.`,"])] },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain('src/guarded.ts "throw new Error(": the report holds no record of the file');
  });

  test("refuses two entries that name the same line", () => {
    const { exitCode, stderr } = runEveryLine(
      "listed-overlap",
      lcov("src/guarded.ts", lines(5, [3, 4])),
      { "src/guarded.ts": GUARDED },
      {
        accepted: [
          entry("src/guarded.ts", ["throw new Error(", "`no value: a host defect.`,"]),
          entry("src/guarded.ts", ["`no value: a host defect.`,"]),
        ],
      },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("line 4 is named by two entries");
  });

  test.each([
    ["no reason", { file: "src/a.ts", lines: ["x"], until: "#1" }],
    ["an empty block", { file: "src/a.ts", lines: [], reason: "r", until: "#1" }],
    ["a file outside src/", { file: "tests/a.ts", lines: ["x"], reason: "r", until: "#1" }],
    ["an untrimmed line", { file: "src/a.ts", lines: [" x"], reason: "r", until: "#1" }],
    ["an unknown member", { file: "src/a.ts", lines: ["x"], reason: "r", until: "#1", line: 3 }],
  ])("refuses a list entry with %s", (_, bad) => {
    const { exitCode, stderr } = runEveryLine(
      "malformed",
      lcov("src/a.ts", lines(1)),
      { "src/a.ts": "x\n" },
      {
        accepted: [bad],
      },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("check-coverage: malformed accepted list");
  });

  test("refuses a list that is not JSON or names no accepted array", () => {
    for (const [name, list] of [
      ["not-json", "{"],
      ["no-array", { accepted: "none" }],
    ] as const) {
      const { exitCode, stderr } = runEveryLine(name, lcov("src/a.ts", lines(1)), { "src/a.ts": "x\n" }, list);
      expect(exitCode).toBe(1);
      expect(stderr).toContain("check-coverage: malformed accepted list");
    }
  });

  test("fails when the accepted list cannot be read", () => {
    const { exitCode, stderr } = runEveryLine("no-list", lcov("src/a.ts", lines(1)), { "src/a.ts": "x\n" }, null);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("check-coverage: cannot read the accepted list");
  });

  test("refuses an option it does not know", () => {
    const { exitCode, stderr } = runEveryLine(
      "unknown-option",
      lcov("src/a.ts", lines(1)),
      { "src/a.ts": "x\n" },
      { accepted: [] },
      ["--floor=100"],
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("check-coverage: unknown option --floor=100");
  });

  test("still refuses a record outside src/", () => {
    const { exitCode, stderr } = runEveryLine(
      "outside",
      lcov("src/a.ts", lines(1)) + lcov("tests/x.ts", lines(1)),
      { "src/a.ts": "x\n" },
      { accepted: [] },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("are outside src/:");
  });

  test("the repository's own list names blocks that are each in their file once", () => {
    // A report in which exactly the listed lines do not run passes only where every entry is well formed and its
    // block is in the repository's source once, so a mistyped or moved entry fails here before any coverage run. One
    // line that runs keeps the report a report where the list is empty.
    const list = JSON.parse(readFileSync(path.join(REPOSITORY, ACCEPTED_LIST), "utf8")) as {
      accepted: AcceptedEntry[];
    };
    let report = lcov("src/proxy.ts", [[1, 1]]);
    for (const { file, lines: block } of list.accepted) {
      const source = readFileSync(path.join(REPOSITORY, file), "utf8").split("\n");
      const start = source.findIndex((_, index) =>
        block.every((text, offset) => source[index + offset]?.trim() === text),
      );
      expect(start, `${file}: ${block[0]}`).toBeGreaterThanOrEqual(0);
      report += lcov(
        file,
        block.map((_, offset) => [start + offset + 1, 0]),
      );
    }
    const reportPath = path.join(workDir, "own.info");
    writeFileSync(reportPath, report);
    const result = Bun.spawnSync(["node", SCRIPT, `--every-line=${ACCEPTED_LIST}`, reportPath], { cwd: REPOSITORY });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  });

  test("the repository's coverage:check runs the every-line mode over that list", () => {
    const manifest = JSON.parse(readFileSync(path.join(REPOSITORY, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["coverage:check"]).toBe(
      `node scripts/check-coverage.mjs --every-line=${ACCEPTED_LIST} coverage/lcov.info`,
    );
  });
});
