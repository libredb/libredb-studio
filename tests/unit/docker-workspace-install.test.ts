/**
 * Every image installs its dependencies the way a checkout does.
 *
 * Each Dockerfile's deps stage installs from a partial file set: `package.json` and `bun.lock`, copied together before
 * the frozen install.
 *
 * A `file:` dependency of the root is different: a frozen install whose directory is absent fails by name, and one
 * whose directory holds only its `package.json` installs a package without code and still exits 0. So the stage copies
 * each such directory whole, read here from the root `package.json` rather than from a hand list.
 *
 * A patched dependency is different again: a frozen install whose patch file is absent fails with `patch file not
 * found`, so the stage copies the directory of every patch the root's `patchedDependencies` names.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const DOCKERFILES = ["Dockerfile", "Dockerfile.alpine", "Dockerfile.alpine-slim"];
const INSTALL = "RUN bun install --frozen-lockfile";

/** The deps stage's lines before its dependency install. */
function linesBeforeInstall(text: string): string[] {
  const lines = text.split("\n");
  const install = lines.indexOf(INSTALL);
  if (install < 0) throw new Error(`no "${INSTALL}" line`);
  return lines.slice(0, install);
}

/** The directory of every `file:` dependency of a manifest, relative to the root and without a leading `./`. */
function fileDependencyDirectories(manifest: Record<string, unknown>): string[] {
  return DEPENDENCY_FIELDS.flatMap((field) => Object.values((manifest[field] ?? {}) as Record<string, string>))
    .filter((specifier) => specifier.startsWith("file:"))
    .map((specifier) => path.posix.normalize(specifier.slice("file:".length)));
}

/** The directory of every patch file a manifest's `patchedDependencies` names, each once. */
function patchDirectories(manifest: { patchedDependencies?: Record<string, string> }): string[] {
  return [...new Set(Object.values(manifest.patchedDependencies ?? {}).map((patch) => path.posix.dirname(patch)))];
}

/** The COPY line each `file:` dependency's or patch's directory needs before the install, for every one the text lacks. */
function missingDirectoryCopies(text: string, directories: readonly string[]): string[] {
  const before = linesBeforeInstall(text);
  return directories.map((directory) => `COPY ${directory}/ ./${directory}/`).filter((line) => !before.includes(line));
}

describe("the image installs its dependencies as a checkout does", () => {
  test.each(DOCKERFILES)("%s copies package.json and bun.lock before its dependency install", (file) => {
    expect(linesBeforeInstall(readFileSync(path.join(ROOT, file), "utf8"))).toContain("COPY package.json bun.lock ./");
  });

  test.each(DOCKERFILES)("%s copies every file: dependency's directory before its dependency install", (file) => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as Record<string, unknown>;
    const directories = fileDependencyDirectories(manifest);
    expect(directories.length).toBeGreaterThan(0);

    expect(missingDirectoryCopies(readFileSync(path.join(ROOT, file), "utf8"), directories)).toEqual([]);
  });

  test("the file: dependency check names a planted dependency's missing COPY line", () => {
    const directories = fileDependencyDirectories({
      dependencies: { planted: "file:./src/lib/planted", registry: "1.0.0" },
      devDependencies: { workspace: "workspace:*" },
    });
    expect(directories).toEqual(["src/lib/planted"]);
    const text = ["FROM oven/bun AS deps", "COPY package.json bun.lock ./", INSTALL].join("\n");

    expect(missingDirectoryCopies(text, directories)).toEqual(["COPY src/lib/planted/ ./src/lib/planted/"]);
    // The control: the same text with the line is clean, and a line after the install does not count.
    const withLine = text.replace(INSTALL, `COPY src/lib/planted/ ./src/lib/planted/\n${INSTALL}`);
    expect(missingDirectoryCopies(withLine, directories)).toEqual([]);
    expect(missingDirectoryCopies(`${text}\nCOPY src/lib/planted/ ./src/lib/planted/`, directories)).toHaveLength(1);
  });

  // The root patches no dependency today, so the planted manifest below is what proves the check.
  test.each(DOCKERFILES)("%s copies every patch directory before its dependency install", (file) => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      patchedDependencies?: Record<string, string>;
    };

    expect(missingDirectoryCopies(readFileSync(path.join(ROOT, file), "utf8"), patchDirectories(manifest))).toEqual([]);
  });

  test("the patch check names a planted patch's missing COPY line", () => {
    const directories = patchDirectories({
      patchedDependencies: { "a@1.0.0": "patches/a@1.0.0.patch", "b@2.0.0": "patches/b@2.0.0.patch" },
    });
    expect(directories).toEqual(["patches"]);
    const text = ["FROM oven/bun AS deps", "COPY package.json bun.lock ./", INSTALL].join("\n");

    expect(missingDirectoryCopies(text, directories)).toEqual(["COPY patches/ ./patches/"]);
  });
});
