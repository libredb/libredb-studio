/**
 * Unit tests for scripts/lib/read-idle-memory.sh, the idle memory reading the engine smoke takes after
 * boot, and for the engine smoke's use of it.
 *
 * The owner's boot budget (OQ-3, 2026-12-01): the standalone server's idle resident memory stays under
 * 90% of the chart's `resources.requests.memory`, with every bundled package admitted. The helper finds
 * the one process listening on a port, reads its resident set every 5 s for 50 s, and fails when the
 * last reading is above `BOOT_BUDGET_KIB`. After the last reading it prints the composition of that resident set
 * from /proc/<pid>/status, which it reads with `cat`. It is driven here as a subprocess against stub `ss`, `ps`,
 * `sleep` and `cat` on a replaced PATH, so no test waits, no server runs and no /proc is read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { logAdmitted } from "@/lib/provider-host/admission-log";
import {
  MISSING_POSIX_FILE_MODES,
  describeIf,
  describeIfPosixShell,
  missingPosixShell,
  posixShell,
} from "../../helpers/posix-tools";
import { BUNDLED_LIST, BUNDLED_VARIANTS, bundledList } from "../../../scripts/bundled-set.mjs";

const ROOT = join(import.meta.dir, "../../..");
const SCRIPT = join(ROOT, "scripts/lib/read-idle-memory.sh");
/*
  The fixture is POSIX-only: it replaces PATH with `<stub dir>:/usr/bin:/bin` and puts four
  `#!/usr/bin/env bash` stubs there, made runnable with chmod 0755. Linux and macOS run it (macOS has no
  `ss`, the stub provides it, and /usr/bin supplies `sed`, `sort`, `tr` and the rest). Windows has no exec
  bit and no shebang dispatch for an extension-less file, so the skip says so by name.
*/
const SHELL = posixShell("bash");
const CANNOT_RUN = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;
const PORT = "3105";
const LISTEN_LINE = `LISTEN 0 511 127.0.0.1:${PORT} 0.0.0.0:* users:(("next-server (v1",pid=4242,fd=21))`;
const STATUS_FILE = "/proc/4242/status";
/** A status file of the planted pid, as Linux writes one: the three fields the helper reads among others. */
const STATUS = [
  "Name:\tnext-server (v1",
  "VmRSS:\t  174437 kB",
  "RssAnon:\t  120112 kB",
  "RssFile:\t   52301 kB",
  "RssShmem:\t    2024 kB",
  "VmData:\t  402112 kB",
].join("\n");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Stub `ss`, `ps`, `sleep` and `cat`. `ss` prints `listening` and logs its arguments; `ps` prints line N of
 * `readings` on its Nth call, or prints nothing and exits 1 when that line is `gone`; `sleep` logs its
 * argument and returns at once; `cat` logs its arguments and, for /proc/4242/status, prints `status`, or
 * names the file on stderr and exits 1 when `status` is null, as cat does for a missing file; any other
 * file it hands to /bin/cat, which the `ss` stub reads its output with.
 */
function stubTools(listening: string, readings: string[], status: string | null = STATUS) {
  const root = mkdtempSync(join(tmpdir(), "idle-memory-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const ssOut = join(root, "ss.out");
  const readingsFile = join(root, "readings");
  const ssLog = join(root, "ss.log");
  const psLog = join(root, "ps.log");
  const sleepLog = join(root, "sleep.log");
  const catLog = join(root, "cat.log");
  const statusFile = join(root, "status");
  writeFileSync(ssOut, listening);
  if (status !== null) writeFileSync(statusFile, `${status}\n`);
  writeFileSync(readingsFile, `${readings.join("\n")}\n`);
  const stubs: Record<string, string> = {
    ss: `echo "$*" >> ${JSON.stringify(ssLog)}
cat ${JSON.stringify(ssOut)}
`,
    ps: `echo "$*" >> ${JSON.stringify(psLog)}
n=$(wc -l < ${JSON.stringify(psLog)})
line=$(sed -n "\${n}p" ${JSON.stringify(readingsFile)})
if [ "$line" = "gone" ]; then exit 1; fi
printf '  %s\\n' "$line"
`,
    sleep: `echo "$1" >> ${JSON.stringify(sleepLog)}
`,
    cat: `if [ "$*" != ${JSON.stringify(STATUS_FILE)} ]; then exec /bin/cat "$@"; fi
echo "$*" >> ${JSON.stringify(catLog)}
if [ ! -f ${JSON.stringify(statusFile)} ]; then echo "cat: $1: No such file or directory" >&2; exit 1; fi
/bin/cat ${JSON.stringify(statusFile)}
`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}`);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, ssLog, psLog, sleepLog, catLog };
}

function run(bin: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync([SHELL!, SCRIPT, ...args], {
    // PATH is replaced, not prepended: the stubs must be the only ss, ps and sleep in reach.
    env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function lines(log: string): string[] {
  try {
    return readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

const TEN = ["220852", "220852", "228964", "174436", "174436", "174436", "174436", "174436", "174436", "174437"];

function readingsEndingWith(last: string): string[] {
  return [...TEN.slice(0, 9), last];
}

describeIf(CANNOT_RUN, "scripts/lib/read-idle-memory.sh", () => {
  test("takes ten readings of the process listening on the port, one after each 5 s wait", () => {
    const { bin, ssLog, psLog, sleepLog } = stubTools(LISTEN_LINE, TEN);
    const result = run(bin, [PORT]);
    expect(result.exitCode).toBe(0);
    expect(lines(sleepLog)).toEqual(Array(10).fill("5"));
    expect(lines(psLog)).toEqual(Array(10).fill("-o rss= -p 4242"));
    const ss = readFileSync(ssLog, "utf8");
    expect(ss).toContain("-Hltnp");
    expect(ss).toContain(`sport = :${PORT}`);
    let from = 0;
    TEN.forEach((value, index) => {
      const at = result.stdout.indexOf(`at ${(index + 1) * 5} s: ${value} KiB`, from);
      expect(at).toBeGreaterThanOrEqual(from);
      from = at + 1;
    });
    expect(result.stdout).toContain("last reading: 174437 KiB");
  });

  test("after the last reading prints the RssAnon, RssFile and RssShmem of /proc/<pid>/status in KiB, read once", () => {
    const { bin, catLog } = stubTools(LISTEN_LINE, TEN);
    const result = run(bin, [PORT]);
    expect(result.exitCode).toBe(0);
    expect(lines(catLog)).toEqual([STATUS_FILE]);
    const out = result.stdout.split("\n");
    const last = out.findIndex((line) => line.includes("last reading: 174437 KiB"));
    expect(out[last + 1]).toBe(
      `  composition of the last reading (${STATUS_FILE}): RssAnon 120112 KiB, RssFile 52301 KiB, RssShmem 2024 KiB`,
    );
  });

  test("the composition is reported, never compared: the budget still reads the ps reading", () => {
    const status = STATUS.replace("RssAnon:\t  120112 kB", "RssAnon:\t  900000 kB");
    const { bin } = stubTools(LISTEN_LINE, TEN, status);
    const result = run(bin, [PORT], { BOOT_BUDGET_KIB: "235929" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("RssAnon 900000 KiB");
    const pass = result.stdout.split("\n").find((line) => line.startsWith("PASS:"));
    expect(pass).toContain("174437 KiB");
  });

  test("a status file that is missing or lacks a field fails naming the file and the pid, never a skipped line", () => {
    const cases: { status: string | null; names: string[] }[] = [
      { status: null, names: [] },
      { status: "Name:\tnext-server (v1\nVmRSS:\t  174437 kB", names: ["RssAnon", "RssFile", "RssShmem"] },
      { status: STATUS.replace("RssShmem:\t    2024 kB\n", ""), names: ["RssShmem"] },
    ];
    const envs: Record<string, string>[] = [{}, { BOOT_BUDGET_KIB: "235929" }];
    for (const { status, names } of cases) {
      for (const env of envs) {
        const { bin } = stubTools(LISTEN_LINE, TEN, status);
        const result = run(bin, [PORT], env);
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toContain("last reading: 174437 KiB");
        expect(result.stdout).not.toContain("composition of the last reading");
        expect(result.stdout).not.toContain("PASS:");
        const failures = result.stderr.split("\n").filter((line) => line.startsWith("FAIL:"));
        expect(failures).toHaveLength(1);
        expect(failures[0]).toContain(STATUS_FILE);
        expect(failures[0]).toContain("pid 4242");
        for (const name of names) expect(failures[0]).toContain(name);
      }
    }
  });

  test("the idle memory reading fails above BOOT_BUDGET_KIB and prints every reading", () => {
    const { bin } = stubTools(LISTEN_LINE, readingsEndingWith("240000"));
    const result = run(bin, [PORT], { BOOT_BUDGET_KIB: "235929" });
    expect(result.exitCode).toBe(1);
    for (let index = 0; index < 10; index++) expect(result.stdout).toContain(`at ${(index + 1) * 5} s: `);
    expect(result.stdout).toContain("at 50 s: 240000 KiB");
    const failures = result.stderr.split("\n").filter((line) => line.startsWith("FAIL:"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`port ${PORT}`);
    expect(failures[0]).toContain("240000 KiB");
    expect(failures[0]).toContain("235929 KiB");
    expect(failures[0]).toContain("BOOT_BUDGET_KIB");
  });

  test("a last reading equal to the budget passes and one KiB above it fails", () => {
    const equal = stubTools(LISTEN_LINE, readingsEndingWith("235929"));
    const passed = run(equal.bin, [PORT], { BOOT_BUDGET_KIB: "235929" });
    expect(passed.exitCode).toBe(0);
    expect(passed.stdout).toContain("PASS:");
    const above = stubTools(LISTEN_LINE, readingsEndingWith("235930"));
    const failed = run(above.bin, [PORT], { BOOT_BUDGET_KIB: "235929" });
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain("235930 KiB");
  });

  test("compares the last reading, so a server that settles under the budget passes", () => {
    const settles = ["300000", "300000", "290000", ...Array(7).fill("174436")];
    const { bin } = stubTools(LISTEN_LINE, settles);
    const result = run(bin, [PORT], { BOOT_BUDGET_KIB: "235929" });
    expect(result.exitCode).toBe(0);
    const pass = result.stdout.split("\n").find((line) => line.startsWith("PASS:"));
    expect(pass).toContain("174436 KiB");
    expect(pass).toContain("235929 KiB");
  });

  test("without BOOT_BUDGET_KIB it prints every reading and fails nothing", () => {
    const high = Array(10).fill("900000");
    const envs: Record<string, string>[] = [{}, { BOOT_BUDGET_KIB: "" }];
    for (const env of envs) {
      const { bin } = stubTools(LISTEN_LINE, high);
      const result = run(bin, [PORT], env);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.match(/ s: 900000 KiB/g)).toHaveLength(10);
      expect(result.stdout).toContain("BOOT_BUDGET_KIB is not set");
      expect(result.stderr).not.toContain("FAIL:");
    }
  });

  test("refuses a BOOT_BUDGET_KIB that is not a positive whole number of KiB, before reading", () => {
    for (const budget of ["235,930", "90%", "256Mi", "0", "-1", " 235929"]) {
      const { bin, ssLog, psLog, sleepLog } = stubTools(LISTEN_LINE, TEN);
      const result = run(bin, [PORT], { BOOT_BUDGET_KIB: budget });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`'${budget}'`);
      expect(lines(ssLog)).toEqual([]);
      expect(lines(psLog)).toEqual([]);
      expect(lines(sleepLog)).toEqual([]);
    }
  });

  test("fails naming the port when no process listens on it", () => {
    const { bin, psLog, sleepLog } = stubTools("", TEN);
    const result = run(bin, [PORT]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`port ${PORT}`);
    expect(lines(psLog)).toEqual([]);
    expect(lines(sleepLog)).toEqual([]);
  });

  test("fails naming the port and the pids when more than one process listens on it", () => {
    const second = `LISTEN 0 511 [::1]:${PORT} [::]:* users:(("node",pid=5151,fd=22))`;
    const { bin, psLog } = stubTools(`${LISTEN_LINE}\n${second}\n`, TEN);
    const result = run(bin, [PORT]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`port ${PORT}`);
    expect(result.stderr).toContain("4242");
    expect(result.stderr).toContain("5151");
    expect(lines(psLog)).toEqual([]);
  });

  test("a process that cannot be read is a failure naming the port and the pid, never a skipped reading", () => {
    const gone = stubTools(LISTEN_LINE, ["220852", "220852", "228964", "gone", ...Array(6).fill("174436")]);
    const result = run(gone.bin, [PORT], { BOOT_BUDGET_KIB: "235929" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`port ${PORT}`);
    expect(result.stderr).toContain("4242");
    expect(result.stderr).toContain("at 20 s");
    expect(lines(gone.sleepLog)).toHaveLength(4);

    const notNumber = stubTools(LISTEN_LINE, ["-", ...TEN.slice(1)]);
    const unread = run(notNumber.bin, [PORT]);
    expect(unread.exitCode).toBe(1);
    expect(unread.stderr).toContain(`port ${PORT}`);
    expect(unread.stderr).toContain("4242");
    expect(unread.stderr).toContain("at 5 s");
    expect(lines(notNumber.sleepLog)).toHaveLength(1);
  });

  test("refuses a missing, extra or non-numeric port argument", () => {
    for (const args of [[], [PORT, "3106"], ["31o5"]]) {
      const { bin, ssLog, psLog, sleepLog } = stubTools(LISTEN_LINE, TEN);
      const result = run(bin, args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Usage:");
      expect(lines(ssLog)).toEqual([]);
      expect(lines(psLog)).toEqual([]);
      expect(lines(sleepLog)).toEqual([]);
    }
  });
});

/** A Kubernetes quantity of whole mebibytes, in KiB; any other form is refused, not guessed. */
function mebibytesToKib(quantity: unknown): number {
  const match = typeof quantity === "string" ? /^([1-9][0-9]*)Mi$/.exec(quantity) : null;
  if (!match) throw new Error(`expected a memory request of the form <integer>Mi, got ${JSON.stringify(quantity)}`);
  return Number(match[1]) * 1024;
}

describe("the engine smoke", () => {
  test("expects each bundled package's admission line as the server's logger writes it", () => {
    // The smoke runs on main only, so a change to the line that its expectation missed turned main red (#3562).
    const lines: string[] = [];
    const info = console.info;
    console.info = (line: string) => lines.push(line);
    try {
      logAdmitted("provider-boot", { name: "@libredb/provider-acme", version: "1.2.3" }, ["acme", "acmecloud"], {
        directory: "bundled",
        source: "local",
      });
    } finally {
      console.info = info;
    }
    const written = (lines[0] ?? "").slice((lines[0] ?? "").indexOf("package="));
    const text = readFileSync(join(ROOT, "scripts/engine-smoke.sh"), "utf8");
    const template = /`\$\{e\.name\} \$\{e\.version\}\\t(package=[^`]*)`/.exec(text)?.[1];
    const expected = template
      ?.replaceAll("${e.name}", "@libredb/provider-acme")
      .replaceAll("${e.version}", "1.2.3")
      .replaceAll('${e.engines.join(",")}', "acme,acmecloud")
      .replaceAll("${e.source}", "local");
    expect(expected).toBe(written);
  });

  test("reads the idle memory after the admission check and before the first login", () => {
    const text = readFileSync(join(ROOT, "scripts/engine-smoke.sh"), "utf8");
    const call = '"$ROOT_DIR/scripts/lib/read-idle-memory.sh" "$PORT"';
    expect(text.split(call)).toHaveLength(2);
    const at = text.indexOf(call);
    expect(at).toBeGreaterThan(text.indexOf('check "boot admits the bundled package'));
    expect(at).toBeLessThan(text.indexOf("LOGIN_BODY=$(login"));
    const block = text.slice(text.lastIndexOf("\n", at), text.indexOf("\nfi\n", at));
    expect(block).toContain(`if ! ${call}`);
    expect(block).toContain("FAILURES=$((FAILURES + 1))");
  });

  test("the Engine Smoke step sets BOOT_BUDGET_KIB to 90% of the chart's memory request, rounded down", () => {
    const values = parseYaml(readFileSync(join(ROOT, "charts/libredb-studio/values.yaml"), "utf8"));
    const kib = mebibytesToKib(values.resources.requests.memory);
    const workflow = parseYaml(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
    const job = workflow.jobs["engine-smoke"];
    expect(job.if).toBe("github.event_name != 'pull_request'");
    const steps = (job.steps as { run?: string; env?: Record<string, string> }[]).filter((step) =>
      step.run?.includes("scripts/engine-smoke.sh"),
    );
    expect(steps).toHaveLength(1);
    expect(steps[0].env?.BOOT_BUDGET_KIB).toBe(String(Math.floor(0.9 * kib)));
  });

  describeIfPosixShell("bash", "the count of the bundled packages the providers lock is held to", () => {
    /** The script's one line that sets LIST_COUNT, run by bash under `root` as its ROOT_DIR. */
    const listCount = (root: string) => {
      const script = readFileSync(join(ROOT, "scripts/engine-smoke.sh"), "utf8");
      const lines = script.split("\n").filter((line) => line.startsWith("LIST_COUNT="));
      expect(lines).toHaveLength(1);
      return Bun.spawnSync([SHELL as string, "-c", `set -euo pipefail; ${lines[0]}; printf '%s' "$LIST_COUNT"`], {
        env: { ...process.env, ROOT_DIR: root },
        stdout: "pipe",
        stderr: "pipe",
      });
    };

    test("is the count of the bundled list's entries in the repository", () => {
      const result = listCount(ROOT);
      const listed = bundledList(ROOT);
      expect(listed.ok).toBe(true);
      expect([result.exitCode, result.stdout.toString()]).toEqual([
        0,
        String(listed.ok ? listed.packages.length : Number.NaN),
      ]);
    });

    /** A root holding the list module and a list stating `dependencies`, with no bundled install. */
    const plantedList = (dependencies: Record<string, string>): string => {
      const root = mkdtempSync(join(tmpdir(), "engine-smoke-list-"));
      mkdirSync(join(root, "scripts"));
      writeFileSync(join(root, "scripts", "bundled-set.mjs"), readFileSync(join(ROOT, "scripts", "bundled-set.mjs")));
      mkdirSync(join(root, "distribution", "bundled"), { recursive: true });
      writeFileSync(join(root, BUNDLED_LIST), JSON.stringify({ private: true, dependencies }));
      writeFileSync(join(root, BUNDLED_VARIANTS), JSON.stringify({ variants: {} }));
      return root;
    };

    test("counts the list's entries without the bundled install, which the job does not run", () => {
      const root = plantedList({ "@libredb/provider-absent": "1.0.0", "@libredb/provider-other": "2.0.0" });
      try {
        const result = listCount(root);
        expect([result.exitCode, result.stdout.toString()]).toEqual([0, "2"]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("fails on the list's refusal, never counting the list's entries as written", () => {
      const root = plantedList({ "@libredb/provider-ranged": "^1.0.0" });
      try {
        const result = listCount(root);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr.toString()).toContain(
          'the entry "@libredb/provider-ranged" states the version "^1.0.0", which is not an exact version',
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  test("drives a db2 connection through the server and expects a network failure", () => {
    const script = readFileSync(join(ROOT, "scripts/engine-smoke.sh"), "utf8");

    expect(script).toContain('"type":"db2"');
    expect(script).toContain('"host":"127.0.0.1","port":1');
    // A loaded driver refuses a closed port; a missing addon never gets that far.
    expect(script).toMatch(/check "db2[^"]*" "\$DB2_BODY" "Connection refused"/);
    expect(script).toMatch(/check_absent "[^"]*" "\$DB2_BODY" "Cannot find module"/);
    expect(script).toMatch(/check_absent "[^"]*" "\$DB2_BODY" "is not in this build"/);
  });

  test("runs a DuckDB query through the server and fails on the package's absence sentence", () => {
    const script = readFileSync(join(ROOT, "scripts/engine-smoke.sh"), "utf8");

    expect(script).toContain('\\"type\\":\\"duckdb\\"');
    expect(script).toMatch(/check "duckdb[^"]*" "\$DUCKDB_BODY" '"a":42'/);
    expect(script).toMatch(/check_absent "[^"]*" "\$DUCKDB_BODY" "is not in this build"/);
  });
});
