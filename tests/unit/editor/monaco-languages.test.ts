/**
 * The Monaco languages the installed editor registers itself (src/lib/editor/monaco-languages.generated.ts), the ids a
 * language stated as data may not take (`HeldNames.editorOwnLanguages`, src/lib/provider-host/held-names.ts). The list
 * is written by scripts/generate-monaco-languages.ts from the installed monaco-editor, never by hand.
 *
 * The generator loads Monaco, so it runs in a child process: Monaco reads browser globals at load and keeps timers
 * alive, and this file's own DOM setup is not the generator's. tests/isolated/monaco-language-ids.test.ts holds the
 * same list against the served `min/vs` bundle.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";
import { assertOwnExit } from "../../helpers/spawn-outcome";

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCRIPT = path.join(ROOT, "scripts/generate-monaco-languages.ts");
const COMMITTED = path.join(ROOT, "src/lib/editor/monaco-languages.generated.ts");

/** The generator run with `args` in a child, bounded so a load that never ends fails here. */
function run(...args: string[]) {
  const child = Bun.spawnSync([process.execPath, SCRIPT, ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  assertOwnExit(child, "generate-monaco-languages.ts");
  return child;
}

describe("the installed editor's own languages", () => {
  test("the committed list of the installed editor's own languages is what the generator reads, and --check fails on a stale file naming the command", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "monaco-languages-"));
    try {
      const current = run("--check");
      expect([current.exitCode, current.stderr.toString()]).toEqual([0, ""]);

      const out = path.join(dir, "languages.ts");
      expect(run("--write", "--out", out).exitCode).toBe(0);
      expect(readFileSync(out, "utf8")).toBe(readFileSync(COMMITTED, "utf8"));

      writeFileSync(out, "// stale\n");
      const stale = run("--check", "--out", out);
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr.toString()).toContain("bun run editor:languages");

      for (const args of [[], ["--check", "--write"], ["--write", "--out"], ["--check", "--verbose"]]) {
        const refused = run(...args);
        expect([args.join(" "), refused.exitCode]).toEqual([args.join(" "), 2]);
        expect(refused.stderr.toString()).toContain("Usage:");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("the list is frozen, sorted by code unit, each id once, and its module names the generator first", () => {
    const committed = readFileSync(COMMITTED, "utf8");

    expect(committed.startsWith("// GENERATED FILE - do not edit. Run: bun run editor:languages\n")).toBe(true);
    expect(Object.isFrozen(MONACO_OWN_LANGUAGES)).toBe(true);
    expect([...MONACO_OWN_LANGUAGES]).toEqual([...new Set(MONACO_OWN_LANGUAGES)].sort());
    // One quoted id per line, so a monaco-editor bump is a diff of the ids it changes.
    for (const id of MONACO_OWN_LANGUAGES) expect(committed).toContain(`\n  ${JSON.stringify(id)},\n`);
    // Positive controls: the editor core's own language, and a basic language of the bundle.
    expect(MONACO_OWN_LANGUAGES).toContain("plaintext");
    expect(MONACO_OWN_LANGUAGES).toContain("pgsql");
  });
});
