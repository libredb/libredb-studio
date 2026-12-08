/**
 * Drift guard for the patched dependencies (docs/TOOLCHAIN.md, "Patched dependencies").
 *
 * `patchedDependencies` in package.json names a patch per exact `name@version`, and `bun install` applies it. When the
 * installed version stops matching the key, as after a version bump, Bun 1.4.4 only warns
 * ("patches/<file> no longer applies (<name> is now <version>)"), installs the package unpatched and drops the entry
 * from bun.lock, with exit code 0, `--frozen-lockfile` included (measured 2026-11-21). So this file fails instead:
 * every entry's package must be installed at the key's version with the patch applied, every patch file must belong
 * to an entry, bun.lock must record the entries, every entry must have its row in the TOOLCHAIN table, and every image
 * build that installs from a partial file set must copy the patches in first (Bun itself refuses an install whose
 * patch file is missing or does not apply).
 *
 * A provider package that ships a patched driver keeps its own copy of the patch under its patches/ directory, which
 * its build or its build test reads, while the root install applies the root's. The two must not drift, so every package copy
 * must be a byte copy of the root's patch of the same name, and that patch an entry of patchedDependencies.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const PATCHED: Record<string, string> = JSON.parse(read("package.json")).patchedDependencies ?? {};

/** `ioredis@5.11.1` -> ["ioredis", "5.11.1"]; a scoped `@scope/name@1.0.0` keeps its leading `@`. */
function splitKey(key: string): [string, string] {
  const at = key.lastIndexOf("@");
  return [key.slice(0, at), key.slice(at + 1)];
}

interface Hunk {
  readonly file: string;
  /** The hunk's lines as the patched file holds them: its context and added lines, in order. */
  readonly after: string;
}

/** Each hunk of a git-style unified diff, read from the `+++ b/<file>` header that precedes it. */
function hunks(patch: string): Hunk[] {
  const found: Hunk[] = [];
  let file = "";
  let lines: string[] | null = null;
  const close = () => {
    if (lines !== null) found.push({ file, after: lines.join("\n") });
    lines = null;
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) close();
    else if (line.startsWith("+++ b/")) file = line.slice("+++ b/".length);
    else if (line.startsWith("@@")) {
      close();
      lines = [];
    } else if (lines !== null && (line.startsWith(" ") || line.startsWith("+"))) lines.push(line.slice(1));
  }
  close();
  return found;
}

/**
 * Each provider package's copy of a patch under `root` that is not a byte copy of the root's patch of the same name, or
 * whose name no entry of the root's patchedDependencies names, in one sentence each.
 */
function patchCopyDrift(root: string): string[] {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    readonly patchedDependencies?: Record<string, string>;
  };
  const named = new Set(Object.values(manifest.patchedDependencies ?? {}));
  const drift: string[] = [];
  for (const directory of readdirSync(join(root, "packages"))
    .filter((name) => name.startsWith("provider-"))
    .sort()) {
    const patches = join(root, "packages", directory, "patches");
    if (!existsSync(patches)) continue;
    for (const file of readdirSync(patches)
      .filter((name) => name.endsWith(".patch"))
      .sort()) {
      const copy = `packages/${directory}/patches/${file}`;
      const original = `patches/${file}`;
      if (!named.has(original)) drift.push(`${copy}: patchedDependencies names no ${original}`);
      else if (!readFileSync(join(root, copy)).equals(readFileSync(join(root, original)))) {
        drift.push(`${copy} is not a byte copy of ${original}`);
      }
    }
  }
  return drift;
}

describe("patched dependencies", () => {
  const entries = Object.entries(PATCHED);

  test("the hunk reader reads a two-file patch", () => {
    const patch = [
      "diff --git a/one.js b/one.js",
      "--- a/one.js",
      "+++ b/one.js",
      "@@ -1,2 +1,2 @@",
      " keep",
      "-old",
      "+new",
      "diff --git a/two.js b/two.js",
      "--- a/two.js",
      "+++ b/two.js",
      "@@ -1 +1,2 @@",
      " a",
      "+b",
      "",
    ].join("\n");
    expect(hunks(patch)).toEqual([
      { file: "one.js", after: "keep\nnew" },
      { file: "two.js", after: "a\nb" },
    ]);
  });

  test.each(entries)("%s is installed at that version", (key) => {
    const [name] = splitKey(key);
    const installed = JSON.parse(read(join("node_modules", name, "package.json"))).version;
    expect(`${name}@${installed}`).toBe(key);
  });

  test.each(entries)("%s holds every hunk of its patch", (key, patchFile) => {
    const [name] = splitKey(key);
    const found = hunks(read(patchFile));
    expect(found.length).toBeGreaterThan(0);
    const missing = found.filter(({ file, after }) => !read(join("node_modules", name, file)).includes(after));
    expect(missing.map(({ file }) => file)).toEqual([]);
  });

  test("every provider package's copy of a patch is a byte copy of the root's patch of the same name, which patchedDependencies names", () => {
    expect(patchCopyDrift(ROOT)).toEqual([]);
  });

  test("every file in patches/ belongs to an entry", () => {
    const files = readdirSync(join(ROOT, "patches")).map((file) => `patches/${file}`);
    expect(files.sort()).toEqual(Object.values(PATCHED).sort());
  });

  test("bun.lock records the same entries", () => {
    const lock = read("bun.lock");
    const absent = entries.filter(([key, patchFile]) => !lock.includes(`"${key}": "${patchFile}",`));
    expect(absent.map(([key]) => key)).toEqual([]);
  });

  test("the TOOLCHAIN table has a row for every entry, and no row for anything else", () => {
    const toolchain = read("docs/TOOLCHAIN.md");
    const start = toolchain.indexOf("\n## Patched dependencies\n");
    expect(start).toBeGreaterThan(0);
    const end = toolchain.indexOf("\n## ", start + 1);
    const section = toolchain.slice(start, end < 0 ? undefined : end);
    const rows = section
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map((line) => line.split("|").map((cell) => cell.trim()));
    const named = rows.map(([, pkg, patchFile]) => `${pkg} ${patchFile}`);
    for (const [key, patchFile] of entries) expect(named).toContain(`\`${key}\` \`${patchFile}\``);
    for (const [, pkg] of rows) expect(Object.keys(PATCHED)).toContain(pkg.replaceAll("`", ""));
  });

  test.each(["Dockerfile", "Dockerfile.alpine", "Dockerfile.alpine-slim"])(
    "%s copies the patches in before its dependency install",
    (dockerfile) => {
      const lines = read(dockerfile).split("\n");
      const install = lines.indexOf("RUN bun install --frozen-lockfile");
      expect(install).toBeGreaterThan(0);
      // Every workspace package's manifest is taken from the workspace-manifests stage between these two lines and the
      // install (tests/unit/docker-workspace-install.test.ts), so that one line is set aside here.
      const manifests = "COPY --from=workspace-manifests /usr/src/workspace/manifests/packages ./packages";
      const copies = lines.slice(0, install).filter((line) => line.startsWith("COPY ") && line !== manifests);
      expect(copies.slice(-2)).toEqual(["COPY package.json bun.lock bunfig.toml ./", "COPY patches ./patches"]);
      expect(lines.slice(lines.indexOf("COPY patches ./patches") + 1, install)).toEqual([manifests]);
    },
  );
});
