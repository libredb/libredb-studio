/**
 * Core (`src/`, `bin/`, `scripts/`, `tests/`, `e2e/` and `vscode-extension/src/`) never imports a provider package by
 * name, so a provider's code reaches Studio only through admission: a name starting `@libredb/provider-` is refused but
 * `@libredb/provider-sdk` and `@libredb/provider-loader`, the two such names core imports.
 *
 * Core imports no driver a bundled provider package declares (the names of its `dependencies`,
 * `optionalDependencies` and `peerDependencies`, the build output check's `DRIVER_FIELDS`, each bundled package read
 * through scripts/bundled-set.mjs), so a driver leaves Studio with its engine. The one exception is an entry of
 * `CORE_IMPORTED_DRIVERS` in scripts/check-build-output.ts naming the driver and its importer, the closed list the
 * build output check reads too; an entry excuses only while the check's own `exceptionProblem` passes it and a
 * bundled package declares its driver, and a stale entry fails by name.
 *
 * The grant register (`src/lib/grant-register/`) imports only its own files, its JSON included, and Node.js built-ins:
 * no `@/` path, no other module of Studio's and no package. The lock command shipped to operators bundles its reader
 * and schema alone (scripts/build-lock-module.mjs), and its reader states that it imports nothing else of Studio's.
 *
 * Specifiers are read with the scanner of `tests/unit/lib/db/provider-imports/scan.ts` (each file's syntax tree, read
 * by TypeScript 7's API), so a path in a comment or a string is never one.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isNodeBuiltin } from "@/lib/provider-host/node-builtins";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import {
  CORE_IMPORTED_DRIVERS,
  type CoreImportedDriver,
  DRIVER_FIELDS,
  exceptionProblem,
} from "../../scripts/check-build-output";
import { PLANTED_VERSION, plantedBundledList, plantedInstalledPackage } from "../helpers/planted-bundled-list";
import { plantedRoot, REPOSITORY_ROOT, removePlantedRoot } from "../helpers/planted-package";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { isSourcePath, moduleSpecifiers, type SourceText } from "./lib/db/provider-imports/scan";

const SDK = "@libredb/provider-sdk";
/** The npm scope prefix of the SDK and the provider packages, the plugins repository's packages. */
const PROVIDER_PACKAGE_PREFIX = "@libredb/provider-";
const CORE_ROOTS = ["src", "bin", "scripts", "tests", "e2e", "vscode-extension/src"];
/** Studio's runtime source, which never imports the SDK's testing entry. */
const RUNTIME_ROOTS = ["src", "bin", "vscode-extension/src"];
const SDK_TESTING = `${SDK}/testing`;
/** The grant register's directory, whose modules import only each other and Node.js built-ins. */
const GRANT_REGISTER = "src/lib/grant-register";

/** Every source file under `directory` of `root`, as sorted repository-relative POSIX paths; none when it is absent. */
function sourceFilesUnder(root: string, directory: string): string[] {
  if (!existsSync(path.join(root, directory))) return [];
  return readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && isSourcePath(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.split("/").includes("node_modules"))
    .sort();
}

/** Each of `files` under `root` read with its text, and its specifiers, in one parse. */
async function readSpecifiers(root: string, files: readonly string[], keep: (text: string) => boolean) {
  const read: SourceText[] = files
    .map((file) => ({ path: file, text: readFileSync(path.join(root, file), "utf8") }))
    .filter((file) => keep(file.text));
  const specifiers = await moduleSpecifiers(read);
  return read.map((file, at) => ({ file: file.path, specifiers: specifiers[at] as string[] }));
}

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] as string);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The `@libredb/provider-` names core imports: the SDK, and Studio's own loader, neither of them a provider package. */
const CORE_PROVIDER_NAMES: ReadonlySet<string> = new Set([SDK, "@libredb/provider-loader"]);

/**
 * Every core file under `root` that imports a provider package by name, in any form the scanner reads (static,
 * `import type`, `export from`, `import()` and `require()`), sorted: a name starting with `@libredb/provider-` that is
 * neither the SDK nor the loader, so a provider package's name is refused whether or not the package is installed.
 * Only files whose text holds `@libredb/provider-` are parsed.
 */
async function providerPackageImportFailures(root: string): Promise<string[]> {
  const failures: string[] = [];
  const files = CORE_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory));
  for (const { file, specifiers } of await readSpecifiers(root, files, (text) =>
    text.includes(PROVIDER_PACKAGE_PREFIX),
  )) {
    for (const specifier of specifiers) {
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
async function providerDriverImportFailures(
  root: string,
  exceptions: readonly CoreImportedDriver[],
): Promise<string[]> {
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
  const problems = await Promise.all(exceptions.map((entry) => exceptionProblem(entry, root)));
  for (const [at, entry] of exceptions.entries()) {
    const problem =
      problems[at] ??
      (declaredBy.has(entry.driver)
        ? null
        : `check-build-output: the exception for ${entry.driver} imported by ${entry.importer}: no provider package declares ${entry.driver}`);
    if (problem === null) excused.push(entry);
    else failures.push(problem);
  }
  const drivers = [...declaredBy.keys()];
  const files = drivers.length === 0 ? [] : CORE_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory));
  for (const { file, specifiers } of await readSpecifiers(root, files, (text) =>
    drivers.some((driver) => text.includes(driver)),
  )) {
    for (const specifier of specifiers) {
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
async function testingEntryFailures(root: string): Promise<string[]> {
  const failures: string[] = [];
  const files = RUNTIME_ROOTS.flatMap((directory) => sourceFilesUnder(root, directory));
  for (const { file, specifiers } of await readSpecifiers(root, files, (text) => text.includes(SDK_TESTING))) {
    for (const specifier of specifiers) {
      if (specifier === SDK_TESTING || specifier.startsWith(`${SDK_TESTING}/`)) {
        failures.push(`${file} imports "${specifier}", the SDK's testing entry, which only tests import`);
      }
    }
  }
  return failures.sort();
}

/**
 * Every import of a module under the grant register's directory that is not a relative path to a file inside that
 * directory or a Node.js built-in, sorted.
 */
async function grantRegisterImportFailures(root: string): Promise<string[]> {
  const failures: string[] = [];
  for (const { file, specifiers } of await readSpecifiers(root, sourceFilesUnder(root, GRANT_REGISTER), () => true)) {
    for (const specifier of specifiers) {
      if (isNodeBuiltin(specifier)) continue;
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
        if (target.startsWith(`${GRANT_REGISTER}/`)) continue;
      }
      failures.push(
        `${file} imports "${specifier}": the grant register imports only its own files and Node.js built-ins`,
      );
    }
  }
  return failures.sort();
}

describe("the grant register's import rule", () => {
  test("the grant register imports only its own files, its JSON included, and Node.js built-ins", async () => {
    // Vacuity: the reader and the committed register's module are scanned.
    expect(sourceFilesUnder(REPOSITORY_ROOT, GRANT_REGISTER)).toEqual(
      expect.arrayContaining([`${GRANT_REGISTER}/index.ts`, `${GRANT_REGISTER}/parse.ts`]),
    );
    expect(await grantRegisterImportFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("a planted register module importing an @/ path, a relative path outside it or a package fails by file and specifier", async () => {
    const root = plantedRoot({
      copy: [],
      linkNodeModules: false,
      files: {
        [`${GRANT_REGISTER}/parse.ts`]: [
          'import schema from "./register.schema.json";',
          'import { where } from "./schema-subset";',
          'import { readFileSync } from "node:fs";',
          'import path from "path";',
          'import { DatabaseError } from "@/lib/db/errors";',
          'import { other } from "../db/other";',
          'import Ajv from "ajv";',
          "",
        ].join("\n"),
        [`${GRANT_REGISTER}/schema-subset.ts`]: "export const where = 1;\n",
        [`${GRANT_REGISTER}/register.schema.json`]: "{}\n",
      },
    });
    try {
      expect(await grantRegisterImportFailures(root)).toEqual([
        `${GRANT_REGISTER}/parse.ts imports "../db/other": the grant register imports only its own files and Node.js built-ins`,
        `${GRANT_REGISTER}/parse.ts imports "@/lib/db/errors": the grant register imports only its own files and Node.js built-ins`,
        `${GRANT_REGISTER}/parse.ts imports "ajv": the grant register imports only its own files and Node.js built-ins`,
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });
});

describe("the core import rule", () => {
  test("Studio's runtime source never imports the SDK's testing entry", async () => {
    expect(sourceFilesUnder(REPOSITORY_ROOT, "bin").length).toBeGreaterThan(0);
    expect(await testingEntryFailures(REPOSITORY_ROOT)).toEqual([]);
  });

  test("a planted runtime file that imports the testing entry fails by file and specifier", async () => {
    const root = plantedRoot({
      copy: [],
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
      expect(await testingEntryFailures(root)).toEqual([
        `bin/c.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
        `src/lib/a.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
        `src/lib/b.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
        `vscode-extension/src/d.ts imports "${SDK_TESTING}", the SDK's testing entry, which only tests import`,
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  // Parses every core file that names a provider package: past bun's 5 s default under CI's coverage run, and 7.8 s to
  // 8.3 s as one of four copies of this file on one core with coverage.
  test(
    "core imports no provider package by name",
    async () => {
      expect(await providerPackageImportFailures(REPOSITORY_ROOT)).toEqual([]);
    },
    platformTimeoutMs(40_000),
  );

  test("a planted core file importing a provider package by name fails by file and specifier, installed or not", async () => {
    const ALPHA = "@libredb/provider-alpha";
    const root = plantedRoot({
      copy: [],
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
          "export const value = [defineProvider, load, manifest];",
        ].join("\n"),
      },
    });
    try {
      expect(await providerPackageImportFailures(root)).toEqual([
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

  /** The refusal of `file`'s import of `specifier`, a module of `driver` that the packages `names` declare. */
  const driverImport = (file: string, specifier: string, driver: string, names: string): string =>
    `${file} imports "${specifier}", ${driver}, a driver ${names} declares: core imports none unless CORE_IMPORTED_DRIVERS in scripts/check-build-output.ts lists its importer`;

  test("core imports no driver a bundled provider package declares, but a listed exception by its importer", async () => {
    const root = plantedRoot({
      copy: [],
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
      expect(
        await providerDriverImportFailures(root, [{ driver: "alpha-driver", importer: "src/lib/excepted.ts" }]),
      ).toEqual(failures);
      expect(await providerDriverImportFailures(root, [])).toEqual(
        [...failures, driverImport("src/lib/excepted.ts", "alpha-driver", "alpha-driver", both)].sort(),
      );
    } finally {
      removePlantedRoot(root);
    }
  });

  test("a listed exception whose importer no longer imports the driver fails by name", async () => {
    const root = plantedRoot({
      copy: [],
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
        await providerDriverImportFailures(root, [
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

  test("a core import that names a Node built-in is never a driver import, though a provider package declares that name", async () => {
    const root = plantedRoot({
      copy: [],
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
      expect(await providerDriverImportFailures(root, [])).toEqual([
        driverImport("src/lib/d.ts", "events/sub", "events", "@libredb/provider-alpha"),
      ]);
    } finally {
      removePlantedRoot(root);
    }
  });

  test("core imports no driver a bundled provider package declares", async () => {
    expect(await providerDriverImportFailures(REPOSITORY_ROOT, CORE_IMPORTED_DRIVERS)).toEqual([]);
  });
});
