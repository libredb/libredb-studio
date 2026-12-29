/**
 * The root of a standalone payload holds its listed entries and nothing else.
 * `scripts/lib/check-standalone-payload-root.sh` reads the names directly
 * under an assembled payload and fails naming every name that is not a payload
 * entry and every payload entry that is missing; `scripts/build-standalone-payload.sh`
 * runs it before it packs, so the release tarballs, the zip and the payload of
 * the required engine smoke check are all held to it. A stray came in with
 * `.next/standalone` when Next.js output file tracing copied project files in:
 * on 2026-12-09 a payload built from main carried `.git`, `.github`, `.claude`,
 * `operator/` and every translated README that way.
 * The tests run the real script as a subprocess over a fixture directory, as
 * tests/unit/packaging-payload-prune.test.ts does for the prune step.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describeIfPosixShell, posixShell } from "../helpers/posix-tools";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "scripts/lib/check-standalone-payload-root.sh");
const PAYLOAD_SCRIPT = join(ROOT, "scripts/build-standalone-payload.sh");
// Resolved rather than spawned by bare name, for the reasons the prune test's SHELL states.
const SHELL = posixShell("bash");

/** The payload root's entries: each one a file the fixture plants inside it, or the file itself. */
const PAYLOAD_ENTRIES: Record<string, string> = {
  ".next": ".next/BUILD_ID",
  data: "data/.gitkeep",
  LICENSE: "LICENSE",
  node_modules: "node_modules/better-sqlite3/package.json",
  "package.json": "package.json",
  providers: "providers/providers.lock.json",
  public: "public/logo.svg",
  "README.md": "README.md",
  "server.js": "server.js",
  "THIRD_PARTY_NOTICES.txt": "THIRD_PARTY_NOTICES.txt",
};
const ENTRY_NAMES = Object.keys(PAYLOAD_ENTRIES);

const NOT_A_PAYLOAD_ENTRY = "Not a payload entry: ";
const MISSING_PAYLOAD_ENTRY = "Missing payload entry: ";

/** The lines of a child's output that start with a prefix, without it, sorted: a child on Windows ends lines with CRLF, and glob order follows the locale. */
function named(output: Uint8Array, prefix: string): string[] {
  return new TextDecoder()
    .decode(output)
    .split(/\r?\n/)
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))
    .sort();
}

/** The comment block at the head of the payload script: every line before `set -euo pipefail`. */
function payloadScriptHeader(): string {
  const text = readFileSync(PAYLOAD_SCRIPT, "utf8");
  return text.slice(0, text.indexOf("set -euo pipefail"));
}

describeIfPosixShell("bash", "scripts/lib/check-standalone-payload-root.sh", () => {
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function makePayload(files: string[], emptyDirs: string[] = []): string {
    const root = mkdtempSync(join(tmpdir(), "payload-root-"));
    fixtureRoots.push(root);
    const payloadDir = join(root, "payload");
    mkdirSync(payloadDir);
    for (const file of files) {
      mkdirSync(dirname(join(payloadDir, file)), { recursive: true });
      writeFileSync(join(payloadDir, file), "// fixture");
    }
    for (const dir of emptyDirs) mkdirSync(join(payloadDir, dir), { recursive: true });
    return payloadDir;
  }

  function payloadFiles(except: string[] = []): string[] {
    return ENTRY_NAMES.filter((name) => !except.includes(name)).map((name) => PAYLOAD_ENTRIES[name]!);
  }

  function runCheck(...args: string[]) {
    return Bun.spawnSync([SHELL!, SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  }

  test("accepts a root that holds the payload's entries and nothing else", () => {
    const run = runCheck(makePayload(payloadFiles()));

    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });

  test("names every root entry that is not a payload entry", () => {
    const strays = [
      ".git/HEAD",
      ".github/workflows/ci.yml",
      ".claude/settings.json",
      ".gitignore",
      "operator/Makefile",
      "plugins/x",
      "patches/x.patch",
      "README_es.md",
      "portainer-template.json",
      "CONTRIBUTORS.md",
      "src/lib/x.ts",
    ];
    const run = runCheck(makePayload([...payloadFiles(), ...strays]));

    expect(run.exitCode).toBe(1);
    expect(named(run.stderr, NOT_A_PAYLOAD_ENTRY)).toEqual(strays.map((stray) => stray.split("/")[0]!).sort());
    expect(named(run.stderr, MISSING_PAYLOAD_ENTRY)).toEqual([]);
  });

  test("names a payload entry that is missing", () => {
    const run = runCheck(makePayload(payloadFiles(["providers", "LICENSE"])));

    expect(run.exitCode).toBe(1);
    expect(named(run.stderr, MISSING_PAYLOAD_ENTRY)).toEqual(["LICENSE", "providers"]);
    expect(named(run.stderr, NOT_A_PAYLOAD_ENTRY)).toEqual([]);
  });

  test("reads the root only", () => {
    const nested = ["node_modules/pkg/.git/config", "public/README_es.md", "providers/@x/y/src/index.js"];
    const run = runCheck(makePayload([...payloadFiles(), ...nested]));

    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });

  test("reports a name with a space and a name that starts with two dots whole", () => {
    const run = runCheck(makePayload([...payloadFiles(), "My Notes.txt", "..cache/x"]));

    expect(run.exitCode).toBe(1);
    expect(named(run.stderr, NOT_A_PAYLOAD_ENTRY)).toEqual(["..cache", "My Notes.txt"].sort());
  });

  test("names an empty stray directory", () => {
    const run = runCheck(makePayload(payloadFiles(), ["operator"]));

    expect(run.exitCode).toBe(1);
    expect(named(run.stderr, NOT_A_PAYLOAD_ENTRY)).toEqual(["operator"]);
  });

  test("removes nothing", () => {
    const planted = [...payloadFiles(["LICENSE"]), ".git/HEAD", "operator/Makefile", "README_es.md"];
    const payloadDir = makePayload(planted);

    const run = runCheck(payloadDir);

    expect(run.exitCode).toBe(1);
    for (const file of planted) expect(existsSync(join(payloadDir, file))).toBe(true);
  });

  test("rejects a wrong number of arguments", () => {
    const run = runCheck();

    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("Usage:");
  });

  test("fails on a directory that does not exist", () => {
    const missing = join(tmpdir(), `payload-root-missing-${crypto.randomUUID()}`);
    const run = runCheck(missing);

    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain(`Payload dir not found: ${missing}`);
  });
});

test("the payload script checks the staged payload's root before it packs", () => {
  const lines = readFileSync(PAYLOAD_SCRIPT, "utf8").split(/\r?\n/);
  const commit = lines.findIndex((line) => line.includes("SOURCE_COMMIT") && !line.trimStart().startsWith("#"));
  const check = lines.findIndex((line) => line.includes('check-standalone-payload-root.sh" "$PAYLOAD_DIR"'));
  const pack = lines.findIndex((line) => line.trim() === 'echo "==> Packing $ARCHIVE"');

  expect(commit).toBeGreaterThan(-1);
  expect(pack).toBeGreaterThan(-1);
  expect(check).toBeGreaterThan(commit);
  expect(check).toBeLessThan(pack);
});

test("the payload script copies LICENSE and README.md into the payload by name", () => {
  const lines = readFileSync(PAYLOAD_SCRIPT, "utf8").split(/\r?\n/);

  expect(lines).toContain('cp LICENSE README.md "$PAYLOAD_DIR/"');
});

test("the payload script's header names every root entry the check requires", () => {
  const header = payloadScriptHeader();

  for (const name of ENTRY_NAMES) expect(header).toContain(name);
});
