/**
 * The package's build, `node build.mjs`: one ES module with the SDK bundled; beside it the driver `@duckdb/node-api`
 * bundled into one CommonJS module whose bindings are the package's own loader (native/bindings.cjs); and, for each
 * target the manifest's `runtime.native` declares whose bindings package the install holds, the target's addon and the
 * library it links, at the `file` and `libraries` the target names.
 *
 * The package is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. Every load of the built driver runs in
 * a Node.js child bounded in memory and time, so no native addon is ever loaded into this test process; the real load
 * runs where this host's target is declared and its bindings package installed, and is skipped by name elsewhere. The
 * real build takes seconds, so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import {
  bindingsPackagesToCopy,
  buildPackage,
  DRIVER_SPECIFIER,
  installedBindingsPackages,
  USAGE,
} from "../../build-steps.mjs";
import { isSdkInput } from "../../notices.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 180_000;
const NATIVE = manifest.runtime.native;
const TARGETS = NATIVE.flatMap((entry) => entry.targets.map((target) => ({ ...target, package: entry.package })));
/** The loader's sentence for a platform the package carries no addon for, as native/bindings.cjs words it. */
const NO_TARGET = "The DuckDB provider package carries no native addon for ";

let scratch = "";
let out = "";
let entry = "";
let api = "";
let entryInputs: string[] = [];
let apiInputs: string[] = [];
/** The entry's imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: { path: string; kind: string }[] = [];
let notices = "";
/** The bindings packages this install holds, by name. */
let installed: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "duckdb-build-"));
  out = path.join(scratch, "out");
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: out, metafile });
  entry = readFileSync(path.join(out, "dist", "index.mjs"), "utf8");
  api = readFileSync(path.join(out, "dist", "duckdb", "api.cjs"), "utf8");
  const written = JSON.parse(readFileSync(metafile, "utf8")) as {
    entry: {
      inputs: Record<string, unknown>;
      outputs: Record<string, { imports: { path: string; kind: string; external?: boolean }[] }>;
    };
    driver: { inputs: Record<string, unknown> };
  };
  entryInputs = Object.keys(written.entry.inputs);
  apiInputs = Object.keys(written.driver.inputs);
  imported = Object.values(written.entry.outputs).flatMap((output) =>
    output.imports.filter((edge) => edge.external === true).map(({ path, kind }) => ({ path, kind })),
  );
  notices = readFileSync(path.join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
  installed = installedBindingsPackages(PACKAGE).map((pkg: { name: string }) => pkg.name);
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Every file under `directory`, as POSIX paths relative to it. */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => path.relative(directory, path.join(item.parentPath, item.name)).split(path.sep).join("/"))
    .sort();
}

/** Every `require()` call of the CommonJS text `source`, by the specifier esbuild reads, and whether one is computed. */
async function requireCalls(source: string): Promise<{ calls: string[]; shim: boolean }> {
  const calls: string[] = [];
  const reread = await build({
    stdin: { contents: source, loader: "js", sourcefile: "module.cjs" },
    bundle: true,
    format: "cjs",
    platform: "node",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "record-require-calls",
        setup(esbuild) {
          esbuild.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === "require-call") calls.push(args.path);
            return { path: args.path, namespace: "recorded" };
          });
          esbuild.onLoad({ filter: /.*/, namespace: "recorded" }, () => ({ contents: "", loader: "js" }));
        },
      },
    ],
  });
  return { calls, shim: (reread.outputFiles?.[0]?.text ?? "").includes("typeof require") };
}

/** The declared target of this host's platform, by the loader's own reading of its libc, or undefined. */
function hostTarget(): (typeof TARGETS)[number] | undefined {
  const glibc = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
    ?.glibcVersionRuntime;
  const libc = process.platform === "linux" ? (glibc ? "glibc" : "musl") : undefined;
  return TARGETS.find(
    (target) =>
      target.os === process.platform &&
      target.cpu === process.arch &&
      ("libc" in target ? target.libc : undefined) === libc,
  );
}

/** Whether this host's target is declared and its bindings package installed, so the built driver can load here. */
function hostLoads(): boolean {
  const target = hostTarget();
  return (
    target !== undefined &&
    installedBindingsPackages(PACKAGE).some((pkg: { name: string }) => pkg.name === target.package)
  );
}

/** Runs `probe`, an ES module text, under Node.js in `cwd`, bounded in memory and time. */
function runNode(probe: string, cwd: string) {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
  const run = Bun.spawnSync([node, "--max-old-space-size=256", "--input-type=module", "-e", probe], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return { exitCode: run.exitCode, stdout: run.stdout.toString().trim(), stderr: run.stderr.toString() };
}

describe("the build", () => {
  test(
    "the build writes the bundle, the driver's bundle, each installed declared target's addon and library and the notices, and nothing else",
    () => {
      const copied = TARGETS.filter((target) => installed.includes(target.package));
      expect(filesUnder(out)).toEqual(
        [
          "THIRD_PARTY_NOTICES.txt",
          "dist/index.mjs",
          "dist/duckdb/api.cjs",
          ...copied.flatMap((target) => [target.file].concat(target.libraries)),
        ].sort(),
      );
      // A host whose target is declared builds with its addon: the install holds the host's bindings package.
      const host = hostTarget();
      if (host !== undefined) expect(installed).toContain(host.package);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the entry is one ES module with no createRequire, whose static imports are Node built-ins and whose one dynamic import is the driver's bundle",
    () => {
      expect(entry).not.toContain("createRequire");
      expect(entry).not.toContain("typeof require");
      expect(entry.match(/\brequire\(/g)).toBeNull();
      expect(entry.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.filter((edge) => edge.kind !== "import-statement")).toEqual([
        { path: DRIVER_SPECIFIER, kind: "dynamic-import" },
      ]);
      const statics = imported.filter((edge) => edge.kind === "import-statement").map((edge) => edge.path);
      expect(statics.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      // The driver is bundled apart, never into the entry.
      expect(entryInputs.filter((input) => /(^|\/)node_modules\//.test(input) && !isSdkInput(input))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the driver's bundle requires only Node built-ins and the addon literal of each declared target, with no createRequire and no computed require",
    async () => {
      expect(api).not.toContain("createRequire");
      const calls = await requireCalls(api);
      expect(calls.shim).toBe(false);
      const outside = calls.calls.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")));
      // The loader's literals are the manifest's addon files, relative to the driver's bundle in dist/duckdb/.
      expect([...outside].sort()).toEqual(
        TARGETS.map((target) => `./${path.posix.relative("dist/duckdb", target.file)}`).sort(),
      );
      // The driver's JavaScript is bundled; its bindings package and detect-libc are not, the package's loader stands
      // in for them.
      const packages = [
        ...new Set(apiInputs.flatMap((input) => /node_modules\/(@[^/]+\/[^/]+|[^/@][^/]*)\//.exec(input)?.[1] ?? [])),
      ];
      expect(packages).toEqual(["@duckdb/node-api"]);
      expect(apiInputs).toContain("native/bindings.cjs");
    },
    BUILD_BOUND_MS,
  );

  test.skipIf(!hostLoads())(
    "the built package imports under Node.js, and its driver loads this platform's addon and library and runs a statement",
    () => {
      const probe = [
        'const record = (await import("./dist/index.mjs")).default;',
        'const { DuckDBInstance } = (await import("./dist/duckdb/api.cjs")).default;',
        'const instance = await DuckDBInstance.create(":memory:");',
        "const connection = await instance.connect();",
        'const reader = await connection.runAndReadAll("SELECT 42 AS answer");',
        "console.log(JSON.stringify([record.manifest.engines[0].id, reader.getRowsJson()]));",
        "connection.disconnectSync();",
        "instance.closeSync();",
      ].join("\n");
      const run = runNode(probe, out);
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      expect(run.stdout).toBe('["duckdb",[[42]]]');
    },
    BUILD_BOUND_MS,
  );

  test(
    "with no addon beside it, the driver's load fails resolving this platform's addon file, which the session reports as the driver's absence",
    () => {
      const pruned = mkdtempSync(path.join(scratch, "pruned-"));
      writeFileSync(path.join(pruned, "api.cjs"), api);
      const probe =
        'import("./api.cjs").then(() => console.log("loaded"), (error) => console.log(JSON.stringify([error.code, error.message.split("\\n")[0]])));';
      const run = runNode(probe, pruned);
      expect(run.exitCode).toBe(0);
      if (hostTarget() === undefined) {
        expect(run.stdout).toStartWith(`[null,"${NO_TARGET}`);
        return;
      }
      const [code, message] = JSON.parse(run.stdout) as [string, string];
      expect(code).toBe("MODULE_NOT_FOUND");
      expect(message).toContain("duckdb.node");
    },
    BUILD_BOUND_MS,
  );

  test(
    "on a platform the manifest declares no target for, the loader refuses in its own sentence, naming the platform",
    () => {
      const other = mkdtempSync(path.join(scratch, "other-"));
      writeFileSync(path.join(other, "api.cjs"), api);
      const probe = [
        'Object.defineProperty(process, "platform", { value: "aix" });',
        'import("./api.cjs").then(() => console.log("loaded"), (error) => console.log(error.message));',
      ].join("\n");
      const run = runNode(probe, other);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe(
        `${NO_TARGET}aix-${process.arch}: it ships addons for ${TARGETS.map((target) => target.file.split("/")[2]).join(", ")}.`,
      );
    },
    BUILD_BOUND_MS,
  );

  test("the bindings packages the install holds are copied only when the manifest declares each, at its version, platform and libc", () => {
    const declared = {
      name: "@duckdb/node-bindings-linux-x64",
      version: "1.5.5-r.5",
      os: ["linux"],
      cpu: ["x64"],
      libc: ["glibc"],
    };
    expect(bindingsPackagesToCopy([declared], NATIVE).map((pkg: { name: string }) => pkg.name)).toEqual([
      declared.name,
    ]);
    expect(() => bindingsPackagesToCopy([{ ...declared, version: "1.5.4-r.1" }], NATIVE)).toThrow(
      "@duckdb/node-bindings-linux-x64@1.5.4-r.1 is installed, and the manifest's runtime.native declares 1.5.5-r.5",
    );
    expect(() => bindingsPackagesToCopy([{ ...declared, libc: ["musl"] }], NATIVE)).toThrow(
      "@duckdb/node-bindings-linux-x64 serves linux x64 musl, and the manifest's runtime.native declares linux x64 glibc",
    );
    expect(() =>
      bindingsPackagesToCopy(
        [{ name: "@duckdb/node-bindings-freebsd-x64", version: "1.5.5-r.5", os: ["freebsd"], cpu: ["x64"] }],
        NATIVE,
      ),
    ).toThrow("@duckdb/node-bindings-freebsd-x64 is installed, and the manifest's runtime.native does not declare it");
  });

  test("the installed bindings packages are read in UTF-16 code unit order of their names, whatever order the bindings package declares them in", () => {
    // A planted install: the driver, its bindings package declaring four optional dependencies out of order, and each
    // of them installed. Code unit order puts capitals before "_" and "_" before lower case, where a locale-aware
    // order would not. The names stay ASCII and differ by more than case, so the planted directories are the same on
    // the case-insensitive file systems of macOS and Windows.
    const root = mkdtempSync(path.join(scratch, "install-order-"));
    const names = [
      "@duckdb/node-bindings-linux-x64",
      "@duckdb/node-bindings-darwin-x64",
      "@duckdb/node-bindings-_musl",
      "@duckdb/node-bindings-Linux-arm64",
    ];
    const plant = (name: string, fields: object) => {
      const directory = path.join(root, "node_modules", ...name.split("/"));
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0", ...fields }));
    };
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "planted" }));
    plant("@duckdb/node-api", {});
    plant("@duckdb/node-bindings", { optionalDependencies: Object.fromEntries(names.map((name) => [name, "1.0.0"])) });
    for (const name of names) plant(name, { os: ["linux"], cpu: ["x64"] });
    expect(installedBindingsPackages(root).map((pkg: { name: string }) => pkg.name)).toEqual([
      "@duckdb/node-bindings-Linux-arm64",
      "@duckdb/node-bindings-_musl",
      "@duckdb/node-bindings-darwin-x64",
      "@duckdb/node-bindings-linux-x64",
    ]);
  });

  test(
    "the build reads the package's own compile settings, never a tsconfig.json above it",
    () => {
      // DuckDBError declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with names
      // kept, the class body ends with its field declaration and then the block keepNames writes.
      expect(entry).toMatch(/\}kind;static\{[\w$]+\(this,"DuckDBError"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt names the package, the SDK, the bundled driver and each copied bindings package with its licence",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-duckdb\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).toContain("\n@duckdb/node-api@1.5.5-r.5 (MIT)\n");
      for (const name of installed) expect(notices).toContain(`\n${name}@1.5.5-r.5 (MIT)\n`);
    },
    BUILD_BOUND_MS,
  );

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "duckdb-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "duckdb-build-unused"), "--minify"],
    ],
  ])(
    "an argument outside --outdir and --metafile, or a relative directory, prints the usage and exits 2: %s",
    (_label, args) => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const run = Bun.spawnSync([node, "build.mjs", ...args], { cwd: PACKAGE, stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(2);
      expect(run.stderr.toString().trim()).toBe(USAGE);
      expect(run.stdout.toString()).toBe("");
    },
    30_000,
  );
});
