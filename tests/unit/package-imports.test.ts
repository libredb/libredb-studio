/**
 * Studio's own workspace packages import only what they declare, and core reaches a package only by its name
 * (packages/README.md, "Imports").
 *
 * Every module one of Studio's own workspace packages holds (every workspace package but a copy of the plugins
 * repository's, named `@libredb/provider-<name>`), outside `node_modules` (its source, its tests and any build module),
 * imports its own files, Node built-ins, the names its `package.json` declares and `@libredb/provider-sdk`; a module of
 * its tests may also import a `bun:` module such as `bun:test`. A module outside the package's `src/` and `tests/`
 * imports no `child_process`, so a build module starts no program by a specifier the rule reads. Such a package has no
 * `prebuild` or `postbuild` script and no `bunfig.toml`, and neither imports nor declares a provider package but the
 * SDK. A built-in is a name of Node.js's list as Studio commits it (src/lib/provider-host/node-builtins.ts), never
 * what the running runtime serves, so `bun`, `ws` and `undici`, which Bun serves as built-ins, are undeclared names.
 * Nothing in a package imports an `@/` path or climbs out of its directory. The plugins repository's packages are held
 * to the same rule, and to their build, dependency and kit rules, by that repository's own package import guard.
 *
 * Core (`src/`, `bin/`, `scripts/`, `tests/`, `e2e/` and `vscode-extension/src/`) never reaches into `packages/` by
 * path, so what core sees of a package is what its `exports` publish. Core never imports a provider package by name,
 * so a provider's code reaches Studio only through admission: a name starting `@libredb/provider-` is refused but
 * `@libredb/provider-sdk` and `@libredb/provider-loader`, the two such names core imports.
 *
 * Core imports no driver a bundled provider package declares (the names of its `dependencies`,
 * `optionalDependencies` and `peerDependencies`, the build output check's `DRIVER_FIELDS`, each bundled package read
 * through scripts/bundled-set.mjs), so a driver leaves Studio with its engine. The one exception is an entry of
 * `CORE_IMPORTED_DRIVERS` in scripts/check-build-output.ts naming the driver and its importer, the closed list the
 * build output check reads too; an entry excuses only while the check's own `exceptionProblem` passes it and a
 * bundled package declares its driver, and a stale entry fails by name.
 *
 * Specifiers are read with the scanner of `tests/unit/lib/db/provider-imports/scan.ts` (the TypeScript compiler's
 * `preProcessFile`), so a path in a comment or a string is never one. Inward, only core files whose text contains
 * `packages/` are parsed: a relative, `@/`, absolute or `file:` specifier that reaches the directory names it, written
 * with forward slashes.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isNodeBuiltin } from "@/lib/provider-host/node-builtins";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import {
  CORE_IMPORTED_DRIVERS,
  type CoreImportedDriver,
  DRIVER_FIELDS,
  exceptionProblem,
} from "../../scripts/check-build-output";
import { workspacePackageManifests } from "../../scripts/workspace-packages.mjs";
import { PLANTED_VERSION, plantedBundledList, plantedInstalledPackage } from "../helpers/planted-bundled-list";
import { plantedRoot, REPOSITORY_ROOT, removePlantedRoot } from "../helpers/planted-package";
import { isSourcePath, moduleSpecifiers } from "./lib/db/provider-imports/scan";

const SDK = "@libredb/provider-sdk";
/** The npm scope prefix of the SDK and the provider packages, the plugins repository's packages. */
const PROVIDER_PACKAGE_PREFIX = "@libredb/provider-";
const CORE_ROOTS = ["src", "bin", "scripts", "tests", "e2e", "vscode-extension/src"];
/** Studio's runtime source, which never imports the SDK's testing entry. */
const RUNTIME_ROOTS = ["src", "bin", "vscode-extension/src"];
const SDK_TESTING = `${SDK}/testing`;

/** Every source file under `directory` of `root`, as sorted repository-relative POSIX paths; none when it is absent. */
function sourceFilesUnder(root: string, directory: string): string[] {
  if (!existsSync(path.join(root, directory))) return [];
  return readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && isSourcePath(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.split("/").includes("node_modules"))
    .sort();
}

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] as string);
}

/**
 * The built-in that starts another program. A build module outside a package's `src/` and `tests/` imports none, since
 * a program it started would be found on the workspace's `PATH`, which no import declares; a provider's own source may
 * (a driver run in a child process).
 */
const STARTS_A_PROGRAM: ReadonlySet<string> = new Set(["child_process", "node:child_process"]);

/** Why `specifier` in package file `file` breaks the package import rule, or null when it keeps it. */
function packageSpecifierFailure(
  file: string,
  specifier: string,
  directory: string,
  declared: ReadonlySet<string>,
): string | null {
  const isTest = file.startsWith(`${directory}/tests/`);
  if (!isTest && !file.startsWith(`${directory}/src/`) && STARTS_A_PROGRAM.has(specifier)) {
    return `${file} imports "${specifier}", which starts a program, outside the package's src/ and tests/: a build module starts no program`;
  }
  if (specifier.startsWith("/")) return `${file} imports "${specifier}", a path out of ${directory}`;
  if (specifier.startsWith(".")) {
    const target = path.posix.join(path.posix.dirname(file), specifier);
    return target.startsWith(`${directory}/`) ? null : `${file} imports "${specifier}", a path out of ${directory}`;
  }
  if (specifier.startsWith("@/")) return `${file} imports "${specifier}", a path into Studio's own source`;
  if (specifier.startsWith("bun:")) {
    return isTest ? null : `${file} imports "${specifier}", a Bun runtime module, outside the package's tests`;
  }
  // Node.js's list as Studio commits it, never this runtime's own check: Bun also serves `bun`, `ws` and `undici`.
  if (isNodeBuiltin(specifier)) return null;
  const name = packageNameOf(specifier);
  if (name === SDK || declared.has(name)) return null;
  return `${file} imports "${specifier}", which ${directory}/package.json does not declare`;
}

/**
 * Studio's own workspace packages under `root`, as `{ directory, manifest }`: every workspace package but a copy of the
 * plugins repository's, a package whose `name` starts with `@libredb/provider-`.
 */
function studioWorkspacePackages(root: string): { directory: string; manifest: Record<string, unknown> }[] {
  return workspacePackageManifests(root).filter(
    ({ manifest }) => typeof manifest.name !== "string" || !manifest.name.startsWith(PROVIDER_PACKAGE_PREFIX),
  );
}

/**
 * Every breach of the package import rule under `root`, sorted. Every module of each of Studio's own workspace
 * packages is read, outside `node_modules`: its source, its tests and any build module, a module under `tests/` judged
 * as a test and every other as source.
 */
function packageImportFailures(root: string): string[] {
  const failures: string[] = [];
  for (const { directory, manifest } of studioWorkspacePackages(root)) {
    const declared = new Set(
      ["dependencies", "peerDependencies", "devDependencies"].flatMap((field) =>
        Object.keys((manifest[field] as Record<string, unknown> | undefined) ?? {}),
      ),
    );
    for (const file of sourceFilesUnder(root, directory)) {
      for (const specifier of moduleSpecifiers(readFileSync(path.join(root, file), "utf8"))) {
        const failure = packageSpecifierFailure(file, specifier, directory, declared);
        if (failure !== null) failures.push(failure);
      }
    }
  }
  return failures.sort();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const DEPENDENCY_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"];

/**
 * Every way one of Studio's own workspace packages under `root` depends on a provider package, sorted: a name starting
 * `@libredb/provider-` other than the SDK and its own name, that its `package.json` declares in a dependency field or
 * that a module of the package imports, every module outside `node_modules` read as {@link packageImportFailures}
 * reads it. A plugins package's copy is that repository's to judge.
 */
function providerDependenceFailures(root: string): string[] {
  const failures: string[] = [];
  for (const { directory, manifest } of studioWorkspacePackages(root)) {
    const foreign = (name: string): boolean =>
      name.startsWith(PROVIDER_PACKAGE_PREFIX) && name !== SDK && name !== manifest.name;
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys((manifest[field] as Record<string, unknown> | undefined) ?? {}).filter(foreign)) {
        failures.push(`${directory}/package.json declares "${name}" in ${field}, another provider package`);
      }
    }
    for (const file of sourceFilesUnder(root, directory)) {
      for (const specifier of moduleSpecifiers(readFileSync(path.join(root, file), "utf8"))) {
        if (foreign(packageNameOf(specifier)))
          failures.push(`${file} imports "${specifier}", another provider package`);
      }
    }
  }
  return failures.sort();
}

/**
 * Every one of Studio's own workspace packages under `root` whose build could run what no import shows, sorted: a
 * `prebuild` or `postbuild` script, which `bun run build` runs around the build (measured with Bun 1.4.4, 2026-11-27);
 * a `scripts` that is not an object; and a `bunfig.toml` in the package's directory, which `bun run` reads there and
 * which can make a script's `node` run Bun. The name is compared in any case, since the file systems of macOS and
 * Windows find `bunfig.toml` under any case of its letters.
 */
function buildHookFailures(root: string): string[] {
  const failures: string[] = [];
  for (const { directory, manifest } of studioWorkspacePackages(root)) {
    for (const name of readdirSync(path.join(root, directory)).filter((n) => n.toLowerCase() === "bunfig.toml")) {
      failures.push(
        `${directory} holds ${name}, which bun run build reads in the package's directory: Bun is configured at the repository's root only`,
      );
    }
    const scripts: unknown = manifest.scripts;
    if (scripts === undefined) continue;
    if (!isRecord(scripts)) {
      failures.push(`${directory}/package.json scripts is not an object of named scripts`);
      continue;
    }
    for (const [hook, when] of [
      ["prebuild", "before"],
      ["postbuild", "after"],
    ] as const) {
      if (hook in scripts) {
        failures.push(`${directory}/package.json declares scripts.${hook}, which bun run build runs ${when} the build`);
      }
    }
  }
  return failures.sort();
}

/**
 * The repository-relative POSIX path a path specifier in core file `file` under `root` lands on, or null for a
 * specifier that is not a path: a relative one is read from the file's directory, an absolute one and a `file:` URL
 * from `root`, so each lands where the runtime would load it. An absolute path or URL outside `root` lands on a path
 * starting `../`, which no package directory is.
 */
function pathTarget(root: string, file: string, specifier: string): string | null {
  if (specifier.startsWith(".")) return path.posix.join(path.posix.dirname(file), specifier);
  const absolute = specifier.startsWith("file:")
    ? fileURLToPath(specifier)
    : path.isAbsolute(specifier)
      ? specifier
      : null;
  return absolute === null ? null : path.relative(root, absolute).split(path.sep).join("/");
}

/**
 * Every core file under `root` that reaches into `packages/` by path, relative, `@/` (read as `src/`), absolute or a
 * `file:` URL, sorted.
 */
function inwardPathFailures(root: string): string[] {
  const failures: string[] = [];
  for (const file of CORE_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory))) {
    const text = readFileSync(path.join(root, file), "utf8");
    if (!text.includes("packages/")) continue;
    for (const specifier of moduleSpecifiers(text)) {
      const target = specifier.startsWith("@/")
        ? path.posix.join("src", specifier.slice(2))
        : pathTarget(root, file, specifier);
      if (target !== null && (target === "packages" || target.startsWith("packages/"))) {
        failures.push(`${file} imports "${specifier}", reaching a workspace package by path: import it by its name`);
      }
    }
  }
  return failures.sort();
}

/** The `@libredb/provider-` names core imports: the SDK, and Studio's own loader, neither of them a provider package. */
const CORE_PROVIDER_NAMES: ReadonlySet<string> = new Set([SDK, "@libredb/provider-loader"]);

/**
 * Every core file under `root` that imports a provider package by name, in any form the scanner reads (static,
 * `import type`, `export from`, `import()` and `require()`), sorted: a name starting with `@libredb/provider-` that is
 * neither the SDK nor the loader, so a provider package's name is refused whether or not the package is installed.
 * A path into a package is the inward rule's. Only files whose text holds `@libredb/provider-` are parsed.
 */
function providerPackageImportFailures(root: string): string[] {
  const failures: string[] = [];
  for (const file of CORE_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory))) {
    const text = readFileSync(path.join(root, file), "utf8");
    if (!text.includes(PROVIDER_PACKAGE_PREFIX)) continue;
    for (const specifier of moduleSpecifiers(text)) {
      if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("@/")) continue;
      const name = packageNameOf(specifier);
      if (name.startsWith(PROVIDER_PACKAGE_PREFIX) && !CORE_PROVIDER_NAMES.has(name)) {
        failures.push(`${file} imports "${specifier}", a provider package: core imports none by name`);
      }
    }
  }
  return failures.sort();
}

/**
 * Every core import of a driver a bundled provider package declares, and every stale exception, sorted. A driver is a
 * name a bundled package's `package.json` (read from the bundled set's `directory`) declares in a member of the build
 * output check's `DRIVER_FIELDS`; core is the six roots of {@link CORE_ROOTS}, and only a core file whose text holds a
 * driver's name is parsed. A specifier that is a Node built-in by Studio's committed list (`isNodeBuiltin`, the list
 * admission reads) is never a driver import, since Node.js loads the built-in for it though a package declares an npm
 * package of that name; a subpath such as `events/sub` is no built-in and loads the package, so it is read as one. An
 * import is excused only by an entry of `exceptions` naming that driver and that file, and only while the entry holds:
 * the build output check's own `exceptionProblem` passes it and a bundled package declares its driver; every other
 * entry is a failure by its own sentence.
 */
function providerDriverImportFailures(root: string, exceptions: readonly CoreImportedDriver[]): string[] {
  const declaredBy = new Map<string, string[]>();
  for (const { name, directory } of bundledPackages(root)) {
    const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as Record<string, unknown>;
    for (const field of DRIVER_FIELDS) {
      const members: unknown = manifest[field];
      for (const driver of Object.keys(isRecord(members) ? members : {})) {
        const declaring = declaredBy.get(driver) ?? [];
        if (!declaring.includes(name)) declaring.push(name);
        declaredBy.set(driver, declaring);
      }
    }
  }
  const failures: string[] = [];
  const excused: CoreImportedDriver[] = [];
  for (const entry of exceptions) {
    const problem =
      exceptionProblem(entry, root) ??
      (declaredBy.has(entry.driver)
        ? null
        : `check-build-output: the exception for ${entry.driver} imported by ${entry.importer}: no provider package declares ${entry.driver}`);
    if (problem === null) excused.push(entry);
    else failures.push(problem);
  }
  const drivers = [...declaredBy.keys()];
  for (const file of drivers.length === 0 ? [] : CORE_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory))) {
    const text = readFileSync(path.join(root, file), "utf8");
    if (!drivers.some((driver) => text.includes(driver))) continue;
    for (const specifier of moduleSpecifiers(text)) {
      // Node.js resolves a specifier of its list to the built-in, never to a package of that name.
      if (isNodeBuiltin(specifier)) continue;
      const driver = packageNameOf(specifier);
      const declaring = declaredBy.get(driver);
      if (declaring === undefined) continue;
      if (excused.some((entry) => entry.driver === driver && entry.importer === file)) continue;
      failures.push(
        `${file} imports "${specifier}", ${driver}, a driver ${declaring.join(", ")} declares: core imports none unless CORE_IMPORTED_DRIVERS in scripts/check-build-output.ts lists its importer`,
      );
    }
  }
  return failures.sort();
}

/**
 * Every runtime file under `root` that imports the SDK's testing entry, in any form the scanner reads (static, `import
 * type`, `export from`, `import()` and `require()`), sorted. Only files whose text names the entry are parsed.
 */
function testingEntryFailures(root: string): string[] {
  const failures: string[] = [];
  for (const file of RUNTIME_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory))) {
    const text = readFileSync(path.join(root, file), "utf8");
    if (!text.includes(SDK_TESTING)) continue;
    for (const specifier of moduleSpecifiers(text)) {
      if (specifier === SDK_TESTING || specifier.startsWith(`${SDK_TESTING}/`)) {
        failures.push(`${file} imports "${specifier}", the SDK's testing entry, which only tests import`);
      }
    }
  }
  return failures.sort();
}

describe("the package import rule", () => {
  test("Studio's own workspace packages import only what they declare", () => {
    expect(studioWorkspacePackages(REPOSITORY_ROOT).map(({ directory }) => directory)).toContain(
      "packages/grant-register",
    );
    expect(packageImportFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("core reaches no workspace package by path", () => {
    expect(inwardPathFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("Studio's runtime source never imports the SDK's testing entry", () => {
    expect(sourceFilesUnder(REPOSITORY_ROOT, "bin").length).toBeGreaterThan(0);
    expect(testingEntryFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("a planted runtime file that imports the testing entry fails by file and specifier", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: false,
      linkNodeModules: false,
      files: {
        "src/lib/a.ts": `import { serve } from "${SDK_TESTING}";\nexport const a = serve;\n`,
        "src/lib/b.ts": `export const b = () => require("${SDK_TESTING}");\n`,
        "bin/c.ts": `import type { FrameRefusal } from "${SDK_TESTING}";\nexport type C = FrameRefusal;\n`,
        "vscode-extension/src/d.ts": `export const d = () => import("${SDK_TESTING}");\n`,
        "src/lib/e.ts": `// import "${SDK_TESTING}";\nexport const e = "${SDK_TESTING}";\n`,
        "tests/unit/f.test.ts": `import { readFrame } from "${SDK_TESTING}";\nexport const f = readFrame;\n`,
        "scripts/g.ts": `import "${SDK_TESTING}";\n`,
        "e2e/h.ts": `export * from "${SDK_TESTING}";\n`,
      },
    });
    try {
      expect(testingEntryFailures(root)).toEqual([
        `bin/c.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
        `src/lib/a.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
        `src/lib/b.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
        `vscode-extension/src/d.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("no Studio workspace package carries a build hook or a bunfig.toml, or imports or declares a provider package", () => {
    expect(buildHookFailures(REPOSITORY_ROOT)).toEqual([]);
    expect(providerDependenceFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("a planted Studio package with a build hook, a bunfig.toml or a provider package fails by file and name, a plugins package's copy passed over", () => {
    const B = "@libredb/provider-b";
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        "packages/planted/package.json": JSON.stringify({
          name: "@libredb/planted",
          scripts: { prebuild: "node a.mjs", build: "node b.mjs", postbuild: "node c.mjs" },
          dependencies: { [SDK]: "*", [B]: "*" },
          devDependencies: { [B]: "*" },
          optionalDependencies: { [B]: "*" },
          peerDependencies: { [B]: "*" },
        }),
        "packages/planted/BunFig.toml": "",
        "packages/planted/src/index.ts": [
          `import { b } from "${B}";`,
          `export const later = () => import("${B}/later");`,
          `import { defineProvider } from "${SDK}/calls";`,
          'import "@libredb/planted/self";',
          `// import "${B}/in-a-comment";`,
          "export const value = [b, defineProvider];",
        ].join("\n"),
        "packages/planted/tests/a.test.ts": `import "${B}/in-tests";\n`,
        "packages/scripted/package.json": JSON.stringify({ name: "@libredb/scripted", scripts: "node build.mjs" }),
        "packages/plugins-c/package.json": JSON.stringify({
          name: "@libredb/provider-c",
          scripts: { prebuild: "node a.mjs" },
          dependencies: { [B]: "*" },
        }),
        "packages/plugins-c/bunfig.toml": "",
        "packages/plugins-c/src/index.ts": `import "${B}";\n`,
      },
    });
    try {
      expect(buildHookFailures(root)).toEqual([
        "packages/planted holds BunFig.toml, which bun run build reads in the package's directory: Bun is configured at the repository's root only",
        "packages/planted/package.json declares scripts.postbuild, which bun run build runs after the build",
        "packages/planted/package.json declares scripts.prebuild, which bun run build runs before the build",
        "packages/scripted/package.json scripts is not an object of named scripts",
      ]);
      expect(providerDependenceFailures(root)).toEqual([
        `packages/planted/package.json declares "${B}" in dependencies, another provider package`,
        `packages/planted/package.json declares "${B}" in devDependencies, another provider package`,
        `packages/planted/package.json declares "${B}" in optionalDependencies, another provider package`,
        `packages/planted/package.json declares "${B}" in peerDependencies, another provider package`,
        `packages/planted/src/index.ts imports "${B}", another provider package`,
        `packages/planted/src/index.ts imports "${B}/later", another provider package`,
        `packages/planted/tests/a.test.ts imports "${B}/in-tests", another provider package`,
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("a planted Studio package and planted core files fail by file and specifier, a plugins package's copy passed over", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        "packages/planted/package.json": JSON.stringify({
          name: "@libredb/planted",
          dependencies: { ajv: "^8.17.1" },
          devDependencies: { typescript: "^6.0.3" },
        }),
        "packages/planted/src/index.ts": [
          'import "./local";',
          'import "../../other/src/index";',
          'import "@/lib/types";',
          'import "left-pad";',
          'import Ajv from "ajv/dist/2020";',
          'import "node:fs";',
          'import "path";',
          'import "bun:sqlite";',
          'import "ws";',
          'import "undici";',
          'import "bun";',
          'import "node:nosuch";',
          `import "${SDK}/manifest";`,
          '// import "@/lib/in-a-comment";',
          "export const value = Ajv;",
        ].join("\n"),
        "packages/planted/src/local.ts": "export {};\n",
        "packages/planted/tests/a.test.ts": [
          'import "bun:test";',
          'import "../src/index";',
          'import "typescript";',
          'import "/opt/elsewhere/module.js";',
        ].join("\n"),
        "packages/planted/build.mjs": 'import "node:child_process";\n',
        // A copy of a plugins repository's package: its own guard reads it, Studio's does not.
        "packages/acme-copy/package.json": JSON.stringify({ name: "@libredb/provider-acme" }),
        "packages/acme-copy/src/index.ts": 'import "left-pad";\nimport "@/lib/types";\n',
        "src/lib/a.ts": 'import "../../packages/planted/src/index";\nexport const note = "packages/x";\n',
        "scripts/b.ts": 'import "../packages/planted";\n',
        "vscode-extension/src/c.ts": 'import "@/../packages/planted/src";\n',
        "tests/unit/c.test.ts": 'import "@libredb/planted";\nconst where = "packages/planted";\n',
        "e2e/d.ts": 'export const where = "../packages/planted";\n',
      },
    });
    try {
      expect(packageImportFailures(root)).toEqual([
        'packages/planted/build.mjs imports "node:child_process", which starts a program, outside the package\'s src/ and tests/: a build module starts no program',
        'packages/planted/src/index.ts imports "../../other/src/index", a path out of packages/planted',
        'packages/planted/src/index.ts imports "@/lib/types", a path into Studio\'s own source',
        'packages/planted/src/index.ts imports "bun", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "bun:sqlite", a Bun runtime module, outside the package\'s tests',
        'packages/planted/src/index.ts imports "left-pad", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "node:nosuch", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "undici", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "ws", which packages/planted/package.json does not declare',
        'packages/planted/tests/a.test.ts imports "/opt/elsewhere/module.js", a path out of packages/planted',
      ]);
      expect(inwardPathFailures(root)).toEqual([
        'scripts/b.ts imports "../packages/planted", reaching a workspace package by path: import it by its name',
        'src/lib/a.ts imports "../../packages/planted/src/index", reaching a workspace package by path: import it by its name',
        'vscode-extension/src/c.ts imports "@/../packages/planted/src", reaching a workspace package by path: import it by its name',
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("a Studio package source import of a name only Bun treats as a built-in fails as undeclared", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        "packages/planted/package.json": JSON.stringify({ name: "@libredb/planted" }),
        "packages/planted/src/index.ts": [
          'import "ws";',
          'import "undici";',
          'import "bun";',
          'import "node:nosuch";',
          'import "node:fs";',
          'import "fs";',
          'import "node:test";',
        ].join("\n"),
        "packages/planted/tests/a.test.ts": ['import "bun:test";', 'import "ws";'].join("\n"),
      },
    });
    try {
      expect(packageImportFailures(root)).toEqual([
        'packages/planted/src/index.ts imports "bun", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "node:nosuch", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "undici", which packages/planted/package.json does not declare',
        'packages/planted/src/index.ts imports "ws", which packages/planted/package.json does not declare',
        'packages/planted/tests/a.test.ts imports "ws", which packages/planted/package.json does not declare',
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("core imports no provider package by name", () => {
    expect(providerPackageImportFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("a planted core file importing a provider package by name fails by file and specifier, installed or not", () => {
    const ALPHA = "@libredb/provider-alpha";
    const root = plantedRoot({
      copy: [],
      workspaces: false,
      linkNodeModules: false,
      files: {
        "src/lib/a.ts": `import { x } from "${ALPHA}";\nexport const a = x;\n`,
        "tests/unit/b.test.ts": `import type { T } from "${ALPHA}/types";\nexport type B = T;\n`,
        "bin/c.ts": `export const c = () => import("${ALPHA}");\n`,
        "e2e/e.ts": 'export const e = () => require("@libredb/provider-beta");\n',
        "scripts/f.ts": `export * from "${ALPHA}/sub";\n`,
        "src/lib/controls.ts": [
          `import { defineProvider } from "${SDK}/calls";`,
          `import { manifest } from "${SDK}";`,
          'import { load } from "@libredb/provider-loader";',
          `// import "${ALPHA}";`,
          `export const name = "${ALPHA}";`,
          'import "@libredb/grant-register";',
          "export const value = [defineProvider, load, manifest];",
        ].join("\n"),
      },
    });
    try {
      expect(providerPackageImportFailures(root)).toEqual([
        `bin/c.ts imports "${ALPHA}", a provider package: core imports none by name`,
        'e2e/e.ts imports "@libredb/provider-beta", a provider package: core imports none by name',
        `scripts/f.ts imports "${ALPHA}/sub", a provider package: core imports none by name`,
        `src/lib/a.ts imports "${ALPHA}", a provider package: core imports none by name`,
        `tests/unit/b.test.ts imports "${ALPHA}/types", a provider package: core imports none by name`,
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("a planted core file reaching a workspace package by an absolute path or a file: URL fails by file and specifier", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        "packages/alpha/package.json": JSON.stringify({ name: "@libredb/provider-alpha" }),
        "packages/alpha/src/index.ts": "export const x = 1;\n",
        "packages/beta/package.json": JSON.stringify({ name: "@libredb/beta" }),
      },
    });
    try {
      // Forward slashes on every platform: a Windows absolute path is then `C:/...`, which path.isAbsolute and
      // path.relative read as they read a POSIX one, and a file: URL is written with forward slashes on all three.
      const absolute = (relative: string): string => path.join(root, relative).split(path.sep).join("/");
      const url = (relative: string): string => pathToFileURL(path.join(root, relative)).href;
      const planted: Record<string, string> = {
        "src/lib/a.ts": `import ${JSON.stringify(absolute("packages/alpha/src/index"))};\n`,
        "bin/b.ts": `export const b = () => import(${JSON.stringify(url("packages/alpha"))});\n`,
        "tests/unit/c.test.ts": `import ${JSON.stringify(url("packages/beta/src/index.ts"))};\n`,
        "scripts/d.ts": `import ${JSON.stringify(absolute("packages/beta"))};\n`,
        "e2e/e.ts": 'import "/opt/elsewhere/packages/alpha/index.js";\n',
      };
      for (const [file, text] of Object.entries(planted)) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), text);
      }
      const inward = (file: string, specifier: string): string =>
        `${file} imports "${specifier}", reaching a workspace package by path: import it by its name`;

      expect(providerPackageImportFailures(root)).toEqual([]);
      expect(inwardPathFailures(root)).toEqual([
        inward("bin/b.ts", url("packages/alpha")),
        inward("scripts/d.ts", absolute("packages/beta")),
        inward("src/lib/a.ts", absolute("packages/alpha/src/index")),
        inward("tests/unit/c.test.ts", url("packages/beta/src/index.ts")),
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  /** The refusal of `file`'s import of `specifier`, a module of `driver` that the packages `names` declare. */
  const driverImport = (file: string, specifier: string, driver: string, names: string): string =>
    `${file} imports "${specifier}", ${driver}, a driver ${names} declares: core imports none unless CORE_IMPORTED_DRIVERS in scripts/check-build-output.ts lists its importer`;

  test("core imports no driver a bundled provider package declares, but a listed exception by its importer", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        ...plantedInstalledPackage("@libredb/provider-alpha", { engines: [] }, PLANTED_VERSION, {
          dependencies: { "alpha-driver": "*" },
          optionalDependencies: { "alpha-optional": "*" },
          peerDependencies: { "alpha-peer": "*" },
          devDependencies: { "alpha-tool": "*" },
        }),
        ...plantedInstalledPackage("@libredb/provider-beta", { engines: [] }, PLANTED_VERSION, {
          dependencies: { "alpha-driver": "*" },
        }),
        // A provider package the bundled list does not name: its drivers are no bundled package's.
        ...plantedInstalledPackage("@libredb/provider-gamma", { engines: [] }, PLANTED_VERSION, {
          dependencies: { "gamma-driver": "*" },
        }),
        ...plantedBundledList(["@libredb/provider-alpha", "@libredb/provider-beta"]),
        "src/lib/i.ts": 'import "gamma-driver";\n',
        "src/lib/a.ts": 'import { x } from "alpha-driver/sub";\nexport const a = x;\n',
        "bin/b.ts": 'export const b = () => require("alpha-optional");\n',
        "tests/unit/c.test.ts": 'import type { T } from "alpha-peer";\nexport type C = T;\n',
        "e2e/d.ts": 'export const d = () => import("alpha-driver");\n',
        "vscode-extension/src/e.ts": 'export * from "alpha-driver";\n',
        "scripts/f.ts": 'import "alpha-tool";\n',
        "src/lib/excepted.ts": 'import "alpha-driver";\n',
        "src/lib/g.ts": '// import "alpha-driver";\nexport const name = "alpha-driver";\n',
        "src/lib/h.ts": 'import Ajv from "ajv";\nexport const h = Ajv;\n',
      },
    });
    const both = "@libredb/provider-alpha, @libredb/provider-beta";
    const failures = [
      driverImport("bin/b.ts", "alpha-optional", "alpha-optional", "@libredb/provider-alpha"),
      driverImport("e2e/d.ts", "alpha-driver", "alpha-driver", both),
      driverImport("src/lib/a.ts", "alpha-driver/sub", "alpha-driver", both),
      driverImport("tests/unit/c.test.ts", "alpha-peer", "alpha-peer", "@libredb/provider-alpha"),
      driverImport("vscode-extension/src/e.ts", "alpha-driver", "alpha-driver", both),
    ];
    try {
      expect(providerDriverImportFailures(root, [{ driver: "alpha-driver", importer: "src/lib/excepted.ts" }])).toEqual(
        failures,
      );
      expect(providerDriverImportFailures(root, [])).toEqual(
        [...failures, driverImport("src/lib/excepted.ts", "alpha-driver", "alpha-driver", both)].sort(),
      );
    } finally {
      removePlantedRoot(root);
    }
  });

  test("a listed exception whose importer no longer imports the driver fails by name", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        ...plantedInstalledPackage("@libredb/provider-alpha", { engines: [] }, PLANTED_VERSION, {
          dependencies: { "alpha-driver": "*" },
        }),
        ...plantedBundledList(["@libredb/provider-alpha"]),
        "src/lib/no-longer.ts": "export const x = 1;\n",
        "tests/unit/c.test.ts": 'import "alpha-driver";\n',
        "src/lib/uses-beta.ts": 'import "beta-driver";\n',
      },
    });
    const stale = (driver: string, importer: string, why: string): string =>
      `check-build-output: the exception for ${driver} imported by ${importer}: ${why}`;
    try {
      expect(
        providerDriverImportFailures(root, [
          { driver: "alpha-driver", importer: "src/lib/no-longer.ts" },
          { driver: "alpha-driver", importer: "src/lib/missing.ts" },
          { driver: "alpha-driver", importer: "tests/unit/c.test.ts" },
          { driver: "beta-driver", importer: "src/lib/uses-beta.ts" },
        ]),
      ).toEqual(
        [
          stale("alpha-driver", "src/lib/no-longer.ts", "the importer imports no module of alpha-driver"),
          stale("alpha-driver", "src/lib/missing.ts", "the importer does not exist"),
          stale(
            "alpha-driver",
            "tests/unit/c.test.ts",
            "the importer is not under src/, bin/, scripts/ or vscode-extension/src/",
          ),
          stale("beta-driver", "src/lib/uses-beta.ts", "no provider package declares beta-driver"),
          // An exception that fails is no exception: the test's import is refused as well.
          driverImport("tests/unit/c.test.ts", "alpha-driver", "alpha-driver", "@libredb/provider-alpha"),
        ].sort(),
      );
    } finally {
      removePlantedRoot(root);
    }
  });

  test("a core import that names a Node built-in is never a driver import, though a provider package declares that name", () => {
    const root = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        ...plantedInstalledPackage("@libredb/provider-alpha", { engines: [] }, PLANTED_VERSION, {
          dependencies: { events: "*" },
          peerDependencies: { buffer: "*" },
        }),
        ...plantedBundledList(["@libredb/provider-alpha"]),
        "src/lib/a.ts": 'import { EventEmitter } from "events";\nexport const a = EventEmitter;\n',
        "src/lib/b.ts": 'import { EventEmitter } from "node:events";\nexport const b = EventEmitter;\n',
        "bin/c.ts": 'export const c = () => require("buffer");\n',
        // Node.js serves only the exact names of its list as built-ins, so a subpath loads the npm package.
        "src/lib/d.ts": 'import "events/sub";\n',
      },
    });
    try {
      expect(providerDriverImportFailures(root, [])).toEqual([
        driverImport("src/lib/d.ts", "events/sub", "events", "@libredb/provider-alpha"),
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("core imports no driver a bundled provider package declares", () => {
    expect(providerDriverImportFailures(REPOSITORY_ROOT, CORE_IMPORTED_DRIVERS)).toEqual([]);
  });
});
