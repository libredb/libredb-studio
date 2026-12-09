/**
 * The package's build, `node build.mjs`: one ES module with the driver `pg` 8.23.1 bundled with exactly the thirteen
 * packages it brings, its optional native client stubbed, every import a Node.js built-in, and the notices of every
 * bundled package beside it, which the pack step, the lock and admission take with no exception to the rule that an
 * artifact loads nothing it does not hold.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the build's metafile checks
 * are held besides on planted metafiles, so a check that stops refusing what it refuses fails a test; the CLI's
 * argument refusals run `node build.mjs` itself in a child, since they end its process. The real build takes seconds,
 * so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  buildPackage,
  DRIVER_PACKAGES,
  NATIVE_STUB_NAMESPACE,
  NATIVE_STUB_SOURCE,
  OPTIONAL_NATIVE_LOAD,
  PG_VERSION,
  refuseBareImports,
  refuseDependencies,
  refuseNativeBindings,
  requireDriverVersion,
  USAGE,
} from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;

type Edge = { path: string; kind: string; external?: boolean; original?: string };
type Metafile = {
  inputs: Record<string, { imports?: Edge[] }>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, object>; entryPoint?: string }>;
};

let scratch = "";
let bundle = "";
let written: Metafile;
let inputs: string[] = [];
/** The bundle's static imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: string[] = [];
let notices = "";
const planted: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "postgres-build-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  bundle = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
  written = JSON.parse(readFileSync(metafile, "utf8")) as Metafile;
  inputs = Object.keys(written.inputs);
  imported = Object.values(written.outputs).flatMap((output) =>
    output.imports
      .filter((edge) => edge.external === true && edge.kind === "import-statement")
      .map((edge) => edge.path),
  );
  notices = readFileSync(path.join(scratch, "out", "THIRD_PARTY_NOTICES.txt"), "utf8");
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  for (const directory of planted) rmSync(directory, { recursive: true, force: true });
});

/** Every file under `directory`, as POSIX paths relative to it. */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

/** The stub's input and pg's native client's edge to it, as the build's metafile records them. */
function nativeEdge(): Metafile["inputs"] {
  return {
    [packageInput("pg", OPTIONAL_NATIVE_LOAD.importer)]: {
      imports: [
        {
          path: `${NATIVE_STUB_NAMESPACE}:${OPTIONAL_NATIVE_LOAD.specifier}`,
          kind: "require-call",
          original: OPTIONAL_NATIVE_LOAD.specifier,
        },
      ],
    },
    [`${NATIVE_STUB_NAMESPACE}:${OPTIONAL_NATIVE_LOAD.specifier}`]: {},
  };
}

/** A metafile with the build's shape: one output holding the package's entry, every driver package and the stub. */
function plantedMetafile(packages: readonly string[] = DRIVER_PACKAGES): Metafile {
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, {}]));
  const all = [
    "src/index.ts",
    ...packages.map((name) => packageInput(name)),
    ...(packages.includes("pg") ? [packageInput("pg", "package.json")] : []),
  ];
  return {
    inputs: { ...record(all), ...(packages.includes("pg") ? nativeEdge() : {}) },
    outputs: {
      "dist/index.mjs": {
        entryPoint: "src/index.ts",
        imports: [
          { path: "node:net", kind: "import-statement", external: true },
          { path: "crypto", kind: "import-statement", external: true },
        ],
        inputs: record(all),
      },
    },
  };
}

/** A working directory whose `pkg` reads `node_modules/pg/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "postgres-build-pg-"));
  planted.push(working);
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(path.join(working, "node_modules", "pg"), { recursive: true });
  writeFileSync(path.join(working, "node_modules", "pg", "package.json"), JSON.stringify({ name: "pg", version }));
  return path.join(working, "pkg");
}

describe("the build", () => {
  test(
    "the build writes one ES module with no createRequire, whose every static import is a Node built-in",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      expect(bundle).not.toContain("createRequire");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      // The driver is in the bundle, never loaded beside it.
      expect(inputs.some((input) => /(^|\/)node_modules\/pg\/lib\/index\.js$/.test(input))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries pg 8.23.1 and exactly the thirteen packages it brings, and pg-native as the build's stub",
    () => {
      expect(PG_VERSION).toBe("8.23.1");
      expect(DRIVER_PACKAGES).toEqual([
        "pg",
        "pg-cloudflare",
        "pg-connection-string",
        "pg-int8",
        "pg-pool",
        "pg-protocol",
        "pg-types",
        "pgpass",
        "postgres-array",
        "postgres-bytea",
        "postgres-date",
        "postgres-interval",
        "split2",
        "xtend",
      ]);
      // The build ran its checks on this metafile already; they are asserted here once more by name.
      expect(() => refuseDependencies(written)).not.toThrow();
      expect(() => requireDriverVersion(written)).not.toThrow();
      expect(() => refuseNativeBindings(written)).not.toThrow();
      expect(() => refuseBareImports(written)).not.toThrow();
      expect(inputs).toContain(`${NATIVE_STUB_NAMESPACE}:pg-native`);
      expect(inputs.some((input) => /node_modules\/pg-native\//.test(input))).toBe(false);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle reads require only as the callee of a call with a string naming a built-in",
    async () => {
      // esbuild's `__require` shim is the arrow that tests `typeof require`; the bundle holds none.
      expect(bundle).not.toContain("typeof require");
      // The scan: esbuild parses the bundle again as an entry point, each require call with a string resolved to an
      // empty module. Any other read of `require` (a computed argument, `require.resolve`, `require` passed as a
      // value) is one esbuild can only meet with its shim, so the shim's text in that output is the finding.
      const calls: string[] = [];
      const reread = await build({
        stdin: { contents: bundle, loader: "js", sourcefile: "index.mjs" },
        bundle: true,
        format: "esm",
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
      expect(reread.outputFiles?.[0]?.text).not.toContain("typeof require");
      expect(calls.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the built module loads under Node.js, and pg's native client answers null as on an install without pg-native",
    () => {
      const probe = path.join(scratch, "probe.mjs");
      writeFileSync(
        probe,
        [
          `const record = (await import(${JSON.stringify(pathToFileURL(path.join(scratch, "out", "dist", "index.mjs")).href)})).default;`,
          "console.log(JSON.stringify({ record: typeof record }));",
        ].join("\n"),
      );
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's bundle runs under Node.js");
      const run = Bun.spawnSync([node, probe], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout.toString().trim())).toEqual({ record: "object" });
      // The stub throws as a module that is not installed does, so pg's own lazy getter of `native` catches it and
      // answers null, and the bundle carries the stub's text.
      let thrown: unknown;
      try {
        new Function(NATIVE_STUB_SOURCE)();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { code?: unknown }).code).toBe("MODULE_NOT_FOUND");
      expect(bundle).toContain('"MODULE_NOT_FOUND"');
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build reads the package's own compile settings, never a tsconfig.json above it",
    () => {
      // PostgresError declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with names
      // kept, the class body ends with its field declaration and then the block keepNames writes.
      expect(bundle).toMatch(/\}kind;static\{[\w$]+\(this,"PostgresError"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the bundle and THIRD_PARTY_NOTICES.txt, which names every package the bundle includes with its licence and the text of its licence files",
    () => {
      const titles = notices
        .split(`\n${"-".repeat(80)}\n`)
        .slice(1)
        .map((entry) => entry.split("\n")[0]);
      expect(titles.map((title) => title.replace(/@[^@]+$/, ""))).toEqual([...DRIVER_PACKAGES]);
      expect(titles).toContain("pg@8.23.1 (MIT)");
      // pg-types and pgpass publish no licence file: their texts are the vendored ones beside notices.mjs.
      expect(notices).toContain("\nthird-party-licenses/pg-types@2.2.0.txt:\n\nSource: https://");
      expect(notices).toContain("\nthird-party-licenses/pgpass@1.0.5.txt:\n\nSource: https://");
      for (const name of DRIVER_PACKAGES) {
        const directory = path.join(PACKAGE, "..", "..", "node_modules", name);
        for (const file of readdirSync(directory).filter((entry) => /^(LICENSE|LICENCE|NOTICE|COPYING)/i.test(entry))) {
          expect(notices).toContain(readFileSync(path.join(directory, file), "utf8").trimEnd());
        }
      }
      expect(notices).toStartWith("Third-party notices for @libredb/provider-postgres\n");
      expect(notices).toContain("@libredb/provider-sdk");
    },
    BUILD_BOUND_MS,
  );
});

describe("the build's checks", () => {
  test("a package outside the reviewed fourteen, or one of them gone, fails the build, naming it", () => {
    expect(() => refuseDependencies(plantedMetafile())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    const withSdk = plantedMetafile();
    withSdk.inputs[packageInput("@libredb/provider-sdk", "src/index.ts")] = {};
    expect(() => refuseDependencies(withSdk)).not.toThrow();
    const wider = plantedMetafile();
    wider.inputs[packageInput("pg-native")] = {};
    expect(() => refuseDependencies(wider)).toThrow(
      "The bundle would carry pg-native, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() => refuseDependencies(plantedMetafile(DRIVER_PACKAGES.filter((name) => name !== "pgpass")))).toThrow(
      "The bundle would no longer carry pgpass.",
    );
  });

  test("the packages outside the reviewed set are named in UTF-16 code unit order, whatever order the bundle holds them in", () => {
    // Held out of order. Code unit order puts "@" and capitals before lower case and "\u00e9" after "z", where a
    // locale-aware order would not.
    const inputs = { ...plantedMetafile().inputs };
    for (const name of ["zod", "\u00e9lan", "JSONStream", "@scope/kit"]) inputs[packageInput(name)] = {};
    expect(() => refuseDependencies({ inputs })).toThrow(
      "The bundle would carry @scope/kit, JSONStream, zod, \u00e9lan, outside",
    );
  });

  test("a bundle without pg 8.23.1 exactly, or with two copies of it, fails the build", () => {
    // The real package.json of pg, read from the repository's node_modules beside the package.
    expect(() => requireDriverVersion(plantedMetafile())).not.toThrow();
    const relocated = (): Metafile => {
      const metafile = plantedMetafile();
      metafile.inputs = Object.fromEntries(
        Object.entries(metafile.inputs).map(([input, value]) => [input.replace("../../", "../"), value]),
      );
      return metafile;
    };
    expect(() => requireDriverVersion(relocated(), installWith(PG_VERSION))).not.toThrow();
    expect(() => requireDriverVersion(relocated(), installWith("8.24.0"))).toThrow(
      "The bundle holds pg 8.24.0, where the package is measured against 8.23.1 exactly.",
    );
    const twice = plantedMetafile();
    twice.inputs["../../node_modules/x/node_modules/pg/lib/index.js"] = {};
    expect(() => requireDriverVersion(twice)).toThrow(
      "The bundle holds 2 copies of pg, where it must hold exactly one.",
    );
    expect(() => requireDriverVersion(plantedMetafile([]))).toThrow(
      "The bundle holds 0 copies of pg, where it must hold exactly one.",
    );
  });

  test("pg-native resolved to anything but the build's stub, or not exactly once, fails the build", () => {
    expect(OPTIONAL_NATIVE_LOAD).toEqual({ importer: "lib/native/client.js", specifier: "pg-native" });
    expect(() => refuseNativeBindings(plantedMetafile())).not.toThrow();
    // A compiled addon taken as an input, wherever it comes from.
    const addon = packageInput("libpq", "build/Release/addon.node");
    const withAddon = plantedMetafile();
    withAddon.inputs[addon] = {};
    expect(() => refuseNativeBindings(withAddon)).toThrow(
      `The bundle would carry a native binding, which it cannot load: ${addon}.`,
    );
    // Resolved to the package itself rather than the stub.
    const toPackage = plantedMetafile();
    toPackage.inputs[packageInput("pg", OPTIONAL_NATIVE_LOAD.importer)] = {
      imports: [{ path: packageInput("pg-native"), kind: "require-call", original: "pg-native" }],
    };
    expect(() => refuseNativeBindings(toPackage)).toThrow(
      "pg's optional native load \"pg-native\" must be resolved exactly once, from lib/native/client.js, to the build's stub; it is resolved to ../../node_modules/pg-native/index.js from ../../node_modules/pg/lib/native/client.js.",
    );
    // Not resolved at all, or a second time from another module.
    expect(() => refuseNativeBindings(plantedMetafile([]))).toThrow("it is resolved 0 times.");
    const twice = plantedMetafile();
    twice.inputs[packageInput("pg", "lib/index.js")] = {
      imports: [{ path: `${NATIVE_STUB_NAMESPACE}:pg-native`, kind: "require-call", original: "pg-native" }],
    };
    expect(() => refuseNativeBindings(twice)).toThrow("it is resolved 2 times.");
  });

  test("an import of a bare specifier left in the bundle fails the build, naming it", () => {
    // `node:net` and `crypto` are built-ins, under `node:` and bare.
    expect(() => refuseBareImports(plantedMetafile())).not.toThrow();
    const bare = plantedMetafile();
    bare.outputs["dist/index.mjs"]?.imports.push({ path: "pg-native", kind: "require-call", external: true });
    expect(() => refuseBareImports(bare)).toThrow(
      "The bundle would import pg-native (in dist/index.mjs), which is not a Node.js built-in: Studio's admission refuses every bare specifier a package imports.",
    );
  });

  test("a bundled package under a licence off the list, or with no licence file and no vendored text, fails the build naming it", () => {
    const working = mkdtempSync(path.join(tmpdir(), "postgres-notices-"));
    planted.push(working);
    const plant = (name: string, license: string, licenceFile: string | undefined) => {
      const directory = path.join(working, "node_modules", name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0", license }));
      if (licenceFile !== undefined) writeFileSync(path.join(directory, licenceFile), `${name} licence text\n`);
    };
    const owner = { name: "@libredb/provider-postgres", license: "MIT" };
    const metafileOf = (...names: string[]) => ({
      inputs: Object.fromEntries(names.map((name) => [`node_modules/${name}/index.js`, {}])),
    });
    plant("allowed", "ISC", "LICENSE");
    plant("copyleft", "GPL-3.0-only", "LICENSE");
    plant("unlicensed-file", "MIT", undefined);
    expect(renderNotices(metafileOf("allowed"), working, owner)).toContain("\nallowed@1.0.0 (ISC)\n");
    expect(() => renderNotices(metafileOf("copyleft"), working, owner)).toThrow(
      'copyleft@1.0.0 is licensed "GPL-3.0-only", which is not on LICENSE_ALLOWLIST in notices.mjs.',
    );
    expect(() => renderNotices(metafileOf("unlicensed-file"), working, owner)).toThrow(
      "third-party-licenses/ holds no unlicensed-file@1.0.0.txt.",
    );
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "postgres-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "postgres-build-unused"), "--minify"],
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
