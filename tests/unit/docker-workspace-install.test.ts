/**
 * Every image installs its dependencies the way a checkout does (packages/README.md, "Docker").
 *
 * Each Dockerfile's deps stage installs from a partial file set, and two files decide what
 * that install does without failing when they are absent (measured on bun 1.4.4):
 * without `bunfig.toml` a workspace root installs with bun's isolated linker, a different
 * node_modules layout from the hoisted one the repository builds and tests with; without
 * a package's `package.json` a frozen install skips the package and still exits 0. So the
 * stage copies `bunfig.toml` beside `package.json` and `bun.lock`, and takes every
 * workspace package's `package.json` from a first stage, `workspace-manifests`, whose one
 * command copies the package.json of each directory right under packages/ (the root's
 * `workspaces` glob) into a tree of its own, since Docker's wildcard COPY flattens
 * directories. No Dockerfile lists a package, and the stage's command is run here, over the
 * repository and over a planted tree, with the POSIX shell on PATH, as Docker runs a RUN
 * line with `/bin/sh -c`: dash or bash on Linux, bash as sh on macOS, Git's sh on the
 * Windows runners. Each path the test compares is POSIX.
 *
 * A `file:` dependency of the root is different: a frozen install whose directory is absent fails by name, and one
 * whose directory holds only its `package.json` installs a package without code and still exits 0. So the stage copies
 * each such directory whole, read here from the root `package.json` rather than from a hand list.
 *
 * A patched dependency is different again: a frozen install whose patch file is absent fails with `patch file not
 * found`, so the stage copies the directory of every patch the root's `patchedDependencies` names.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PACKAGES_DIRECTORY, workspacePackageDirectories } from "../../scripts/workspace-packages.mjs";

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

/** The stage that copies every workspace package's manifest, and the deps stage's line that takes them. */
const MANIFEST_STAGE = "workspace-manifests";

/** A Dockerfile's stages in order: each `FROM <base> AS <name>` and its lines after it, comments and blanks left out. */
function stages(text: string): { base: string; name: string; lines: string[] }[] {
  const found: { base: string; name: string; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const from = /^FROM\s+(\S+)\s+AS\s+(\S+)$/.exec(line);
    if (from) found.push({ base: from[1] as string, name: from[2] as string, lines: [] });
    else if (line.trim() !== "" && !line.startsWith("#")) found.at(-1)?.lines.push(line);
  }
  return found;
}

/** The command of the manifest stage's one RUN line in `text`. */
function manifestCommand(text: string): string {
  const stage = stages(text).find((candidate) => candidate.name === MANIFEST_STAGE);
  const runs = (stage?.lines ?? []).filter((line) => line.startsWith("RUN "));
  if (runs.length !== 1) throw new Error(`the ${MANIFEST_STAGE} stage holds ${runs.length} RUN lines, not one`);
  return (runs[0] as string).slice("RUN ".length);
}

const scratch = mkdtempSync(path.join(tmpdir(), "docker-workspace-install-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let runs = 0;

/**
 * Runs `command` with the POSIX shell on PATH in a new directory holding `files` (POSIX relative paths to their text) and
 * the empty `directories`, and answers every file it wrote under `manifests/`, by POSIX relative path, with its text.
 */
function runInTree(
  command: string,
  files: Readonly<Record<string, string>>,
  directories: readonly string[] = [],
): [string, string][] {
  runs += 1;
  const directory = path.join(scratch, `tree-${runs}`);
  for (const entry of directories) mkdirSync(path.join(directory, ...entry.split("/")), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, ...file.split("/"))), { recursive: true });
    writeFileSync(path.join(directory, ...file.split("/")), text);
  }
  const child = Bun.spawnSync(["sh", "-c", command], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`the stage's command exited ${child.exitCode}: ${child.stderr.toString()}`);
  const manifests = path.join(directory, "manifests");
  return (readdirSync(manifests, { recursive: true }) as string[])
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((entry) => statSync(path.join(manifests, ...entry.split("/"))).isFile())
    .sort()
    .map((entry) => [entry, readFileSync(path.join(manifests, ...entry.split("/")), "utf8")]);
}

/** The directory of every `file:` dependency of a manifest, relative to the root and without a leading `./`. */
function fileDependencyDirectories(manifest: Record<string, unknown>): string[] {
  return DEPENDENCY_FIELDS.flatMap((field) => Object.values((manifest[field] ?? {}) as Record<string, string>))
    .filter((specifier) => specifier.startsWith("file:"))
    .map((specifier) => path.posix.normalize(specifier.slice("file:".length)));
}

/** The COPY line each `file:` dependency's directory needs before the install, for every one the text lacks. */
function missingDirectoryCopies(text: string, directories: readonly string[]): string[] {
  const before = linesBeforeInstall(text);
  return directories.map((directory) => `COPY ${directory}/ ./${directory}/`).filter((line) => !before.includes(line));
}

describe("the image installs workspace packages as a checkout does", () => {
  test.each(DOCKERFILES)("%s copies package.json, bun.lock and bunfig.toml before its dependency install", (file) => {
    expect(linesBeforeInstall(readFileSync(path.join(ROOT, file), "utf8"))).toContain(
      "COPY package.json bun.lock bunfig.toml ./",
    );
  });

  test.each(DOCKERFILES)(
    "%s takes every workspace package manifest from its workspace-manifests stage before its dependency install",
    (file) => {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      const [first, deps] = stages(text);
      // The first stage, on the deps stage's own base so one image bump moves both, copies the packages tree whole.
      expect(first?.name).toBe(MANIFEST_STAGE);
      expect(deps?.name).toBe("deps");
      expect(first?.base).toBe(deps?.base as string);
      expect(first?.lines.slice(0, 2)).toEqual(["WORKDIR /usr/src/workspace", "COPY packages ./packages"]);
      expect(first?.lines.length).toBe(3);
      // Every Dockerfile runs the same command, the one the next two tests run.
      expect(manifestCommand(text)).toBe(manifestCommand(readFileSync(path.join(ROOT, "Dockerfile"), "utf8")));
      // The deps stage takes the copied tree before its install, and copies no package's manifest by name.
      const before = linesBeforeInstall(text);
      expect(before).toContain(`COPY --from=${MANIFEST_STAGE} /usr/src/workspace/manifests/packages ./packages`);
      expect(before.filter((line) => line.startsWith(`COPY ${PACKAGES_DIRECTORY}/`))).toEqual([]);
    },
  );

  test("the stage's command, run over the repository, writes exactly the package.json of every workspace package", () => {
    const command = manifestCommand(readFileSync(path.join(ROOT, "Dockerfile"), "utf8"));
    // The glob reaches no deeper than a package's own directory, so the copy holds every file of packages/ and of each
    // package directory, and each directory below those empty.
    const files: Record<string, string> = {};
    const directories: string[] = [];
    for (const entry of readdirSync(path.join(ROOT, PACKAGES_DIRECTORY))) {
      const relative = `${PACKAGES_DIRECTORY}/${entry}`;
      if (!statSync(path.join(ROOT, relative)).isDirectory()) {
        files[relative] = readFileSync(path.join(ROOT, relative), "utf8");
        continue;
      }
      for (const inner of readdirSync(path.join(ROOT, relative))) {
        const innerPath = `${relative}/${inner}`;
        if (statSync(path.join(ROOT, innerPath)).isDirectory()) directories.push(innerPath);
        else files[innerPath] = readFileSync(path.join(ROOT, innerPath), "utf8");
      }
    }
    const packages = workspacePackageDirectories(ROOT);
    expect(packages.length).toBeGreaterThan(0);

    expect(runInTree(command, files, directories)).toEqual(
      packages.map((directory) => [
        `${directory}/package.json`,
        readFileSync(path.join(ROOT, directory, "package.json"), "utf8"),
      ]),
    );
  });

  test("run over a planted tree it copies no other file and no nested package.json", () => {
    const command = manifestCommand(readFileSync(path.join(ROOT, "Dockerfile"), "utf8"));
    const manifest = (name: string): string => `${JSON.stringify({ name, version: "1.0.0" })}\n`;

    expect(
      runInTree(command, {
        "packages/planted/package.json": manifest("planted"),
        "packages/planted/src/index.ts": "export {};\n",
        "packages/planted/node_modules/dependency/package.json": manifest("dependency"),
        "packages/planted/tests/fixtures/package.json": manifest("fixture"),
        "packages/with space/package.json": manifest("with-space"),
        "packages/no-manifest/nested/package.json": manifest("nested"),
        "packages/README.md": "# Packages\n",
        "package.json": manifest("root"),
      }),
    ).toEqual([
      ["packages/planted/package.json", manifest("planted")],
      ["packages/with space/package.json", manifest("with-space")],
    ]);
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
    const text = ["FROM oven/bun AS deps", "COPY package.json bun.lock bunfig.toml ./", INSTALL].join("\n");

    expect(missingDirectoryCopies(text, directories)).toEqual(["COPY src/lib/planted/ ./src/lib/planted/"]);
    // The control: the same text with the line is clean, and a line after the install does not count.
    const withLine = text.replace(INSTALL, `COPY src/lib/planted/ ./src/lib/planted/\n${INSTALL}`);
    expect(missingDirectoryCopies(withLine, directories)).toEqual([]);
    expect(missingDirectoryCopies(`${text}\nCOPY src/lib/planted/ ./src/lib/planted/`, directories)).toHaveLength(1);
  });

  test.each(DOCKERFILES)("%s copies every patch directory before its dependency install", (file) => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      patchedDependencies?: Record<string, string>;
    };
    const directories = [
      ...new Set(Object.values(manifest.patchedDependencies ?? {}).map((patch) => path.posix.dirname(patch))),
    ];
    expect(directories).toEqual(["patches"]);

    expect(missingDirectoryCopies(readFileSync(path.join(ROOT, file), "utf8"), directories)).toEqual([]);
  });

  test.each(DOCKERFILES)("%s asserts that its standalone output holds no packages directory", (file) => {
    const text = readFileSync(path.join(ROOT, file), "utf8");

    expect(text).toContain("test ! -e .next/standalone/src; \\\n    test ! -e .next/standalone/packages; \\");
  });
});
