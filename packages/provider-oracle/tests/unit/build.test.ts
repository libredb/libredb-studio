/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, one chunk the record's open imports that holds the session, Thick mode and `oracledb` 26.0.0 exactly, and
 * beside the entry Thick mode's loader, which that chunk alone imports, and the driver's Thick mode addon of each
 * target the manifest's `runtime.native` declares, which the pack step, the lock and admission take with no exception
 * to the rule that an artifact loads nothing it does not hold.
 *
 * The three metafile checks of the split are held on planted metafiles, shaped as esbuild's split build writes them
 * (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what
 * it refuses fails a test. The bundle is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. Every load of an addon runs in a
 * Node.js child bounded in memory and time, so no native addon is ever loaded into this test process. The real build
 * takes seconds, so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  addonsToCopy,
  buildPackage,
  installedDriver,
  loadThickModeFromPackage,
  ORACLEDB_VERSION,
  refuseEntryClosure,
  requireDriverChunk,
  requireThickLoaderImport,
  THICK_ADDON_SPECIFIER,
  USAGE,
} from "../../build-steps.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { isSdkInput, renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;
const NATIVE = manifest.runtime.native;
const TARGETS = NATIVE.flatMap((entry) => entry.targets.map((target) => ({ ...target, package: entry.package })));
/** The loader's sentence for a platform the package carries no addon for, as native/thick-addon.cjs words it. */
const NO_TARGET = "The Oracle provider package carries no Thick mode addon for ";

type Edge = { path: string; kind: string; external?: boolean };
type Metafile = {
  inputs: Record<string, unknown>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, unknown>; entryPoint?: string }>;
};

let scratch = "";
/** Every output's text, joined: the checks of text hold for the entry and its chunks alike. */
let bundle = "";
/** Each output's text, by its path relative to the output directory. */
let outputTexts: { readonly file: string; readonly text: string }[] = [];
let written: Metafile = { inputs: {}, outputs: {} };
let inputs: string[] = [];
/** The bundle's static imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: string[] = [];
let notices = "";
/** Thick mode's loader as the build wrote it beside the bundle. */
let loader = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "oracle-build-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  outputTexts = filesUnder(path.join(scratch, "out"))
    .filter((file) => file.endsWith(".mjs"))
    .map((file) => ({ file, text: readFileSync(path.join(scratch, "out", file), "utf8") }));
  bundle = outputTexts.map((output) => output.text).join("\n");
  written = JSON.parse(readFileSync(metafile, "utf8")) as Metafile;
  inputs = Object.keys(written.inputs);
  imported = Object.values(written.outputs).flatMap((output) =>
    output.imports
      .filter((edge) => edge.external === true && edge.kind === "import-statement")
      .map((edge) => edge.path),
  );
  notices = readFileSync(path.join(scratch, "out", "THIRD_PARTY_NOTICES.txt"), "utf8");
  loader = readFileSync(path.join(scratch, "out", "dist", "oracledb", "thick-addon.cjs"), "utf8");
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Every file under `directory`, as POSIX paths relative to it. */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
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

/** The directory of node-oracledb as the install holds it, which the bundle's inputs come from. */
function driverDirectory(): string {
  const input = inputs.find((name) => /(^|\/)node_modules\/oracledb\/lib\/oracledb\.js$/.test(name));
  if (input === undefined) throw new Error("the bundle holds no node_modules/oracledb/lib/oracledb.js");
  return path.resolve(PACKAGE, input, "../..");
}

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const DRIVER = "dist/chunks/session-DRIVER.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the driver chunk dynamically; the driver chunk holds `driverInputs`, by default the session, Thick mode, the
 * driver's entry and its package.json, and imports Thick mode's loader by its literal; the entry holds `entryInputs`.
 */
function planted(options: { entryInputs?: string[]; driverInputs?: string[] } = {}): Metafile {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/provider.ts"];
  const driverInputs = options.driverInputs ?? [
    "src/session.ts",
    "src/thick-mode.ts",
    packageInput("oracledb", "index.js"),
    packageInput("oracledb", "package.json"),
  ];
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, { bytesInOutput: 10 }]));
  return {
    inputs: Object.fromEntries([...entryInputs, ...driverInputs].map((input) => [input, {}])),
    outputs: {
      [ENTRY]: {
        entryPoint: "src/index.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: DRIVER, kind: "dynamic-import" },
          { path: "node:crypto", kind: "import-statement", external: true },
        ],
        inputs: record(entryInputs),
      },
      [SHARED]: { imports: [], inputs: {} },
      [DRIVER]: {
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: "node:net", kind: "import-statement", external: true },
          { path: THICK_ADDON_SPECIFIER, kind: "import-statement", external: true },
        ],
        inputs: record(driverInputs),
      },
    },
  };
}

/** A working directory whose `pkg` reads `node_modules/oracledb/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "oracle-version-"));
  const installed = path.join(working, "node_modules", "oracledb");
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "oracledb", version }));
  return path.join(working, "pkg");
}

/** `planted()` with its package inputs one directory up, as `installWith`'s `pkg` reads them. */
function relocated(): Metafile {
  const metafile = planted();
  const move = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).map(([input, value]) => [input.replace("../../", "../"), value]));
  metafile.inputs = move(metafile.inputs);
  for (const output of Object.values(metafile.outputs)) output.inputs = move(output.inputs);
  return metafile;
}

describe("the build's checks", () => {
  test("the driver in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const driver = packageInput("oracledb", "index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", driver] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${driver} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("oracledb", "lib/thin/index.js")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(
      `${packageInput("oracledb", "lib/thin/index.js")} (in ${SHARED})`,
    );
  });

  test("a driver chunk without oracledb at 26.0.0 exactly, or without the session and Thick mode, fails the build", () => {
    expect(ORACLEDB_VERSION).toBe("26.0.0");
    // The real package.json of oracledb, read from the repository's node_modules beside the package.
    expect(requireDriverChunk(planted(), ENTRY)).toBe(DRIVER);
    const scratchInstalls: string[] = [];
    try {
      const matching = installWith(ORACLEDB_VERSION);
      const older = installWith("25.9.0");
      scratchInstalls.push(path.dirname(matching), path.dirname(older));
      expect(requireDriverChunk(relocated(), ENTRY, matching)).toBe(DRIVER);
      expect(() => requireDriverChunk(relocated(), ENTRY, older)).toThrow(
        `The driver chunk ${DRIVER} holds oracledb 25.9.0, where the package is measured against 26.0.0 exactly.`,
      );
    } finally {
      for (const directory of scratchInstalls) rmSync(directory, { recursive: true, force: true });
    }
    // Two copies of the driver is no version at all.
    const twice = planted();
    twice.outputs[DRIVER].inputs["../../node_modules/x/node_modules/oracledb/index.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${DRIVER} holds 2 copies of oracledb, where it must hold exactly one.`,
    );
    // The session and Thick mode load only with the driver.
    const driverEntry = packageInput("oracledb", "index.js");
    expect(() => requireDriverChunk(planted({ driverInputs: ["src/thick-mode.ts", driverEntry] }), ENTRY)).toThrow(
      `The driver chunk ${DRIVER} would not hold src/session.ts: the session and Thick mode load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ driverInputs: ["src/session.ts", driverEntry] }), ENTRY)).toThrow(
      `The driver chunk ${DRIVER} would not hold src/thick-mode.ts: the session and Thick mode load only with the driver.`,
    );
    // The driver reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: DRIVER, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold oracledb; it is held by ${DRIVER}.`,
    );
    expect(() => requireDriverChunk(planted({ driverInputs: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("Thick mode's loader imported from anywhere but the driver chunk, or by a literal that misses it, fails the build", () => {
    const working = path.join(tmpdir(), "oracle-loader-planted", "pkg");
    const loaderTarget = path.join(working, "dist", "oracledb", "thick-addon.cjs");
    expect(THICK_ADDON_SPECIFIER).toBe("../oracledb/thick-addon.cjs");
    expect(() => requireThickLoaderImport(planted(), DRIVER, loaderTarget, working)).not.toThrow();
    // The entry importing the loader loads it at the package's import.
    const eager = planted();
    eager.outputs[ENTRY].imports.push({ path: THICK_ADDON_SPECIFIER, kind: "import-statement", external: true });
    expect(() => requireThickLoaderImport(eager, DRIVER, loaderTarget, working)).toThrow(
      `Thick mode's loader ${THICK_ADDON_SPECIFIER} must be imported by the driver chunk ${DRIVER} alone; it is imported by ${ENTRY}, ${DRIVER}.`,
    );
    const none = planted();
    none.outputs[DRIVER].imports = none.outputs[DRIVER].imports.filter((edge) => edge.path !== THICK_ADDON_SPECIFIER);
    expect(() => requireThickLoaderImport(none, DRIVER, loaderTarget, working)).toThrow("it is imported by no output.");
    // A driver chunk in another directory would resolve the literal beside itself, where the build writes no loader.
    const moved = planted();
    const elsewhere = "dist/chunks/deeper/session-DRIVER.mjs";
    moved.outputs[elsewhere] = moved.outputs[DRIVER];
    delete moved.outputs[DRIVER];
    moved.outputs[ENTRY].imports = moved.outputs[ENTRY].imports.map((edge) =>
      edge.path === DRIVER ? { ...edge, path: elsewhere } : edge,
    );
    expect(() => requireThickLoaderImport(moved, elsewhere, loaderTarget, working)).toThrow(
      `The driver chunk ${elsewhere} imports Thick mode's loader as ${THICK_ADDON_SPECIFIER}, which resolves to ${path.join(working, "dist", "chunks", "oracledb", "thick-addon.cjs")}, where the build writes it at ${loaderTarget}.`,
    );
  });
});

/** The outputs `starts` reach in the real build's metafile by edges of `kind`, `starts` among them. */
function reached(starts: readonly string[], kind: string): Set<string> {
  const seen = new Set<string>();
  const pending = [...starts];
  while (pending.length > 0) {
    const output = pending.pop() as string;
    if (seen.has(output)) continue;
    seen.add(output);
    for (const edge of written.outputs[output]?.imports ?? []) {
      if (edge.kind === kind && edge.external !== true) pending.push(edge.path);
    }
  }
  return seen;
}

/** An output path of the metafile, which is relative to the package, as a POSIX path relative to the output directory. */
function underOut(output: string): string {
  return path.relative(path.join(scratch, "out"), path.resolve(PACKAGE, output)).split(path.sep).join("/");
}

/** The real build's entry output, its static closure, and the outputs only its dynamic imports reach. */
function closures(): { readonly entry: string; readonly statics: Set<string>; readonly lazy: string[] } {
  const entry = Object.keys(written.outputs).find((output) => written.outputs[output]?.entryPoint === "src/index.ts");
  if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
  const statics = reached([entry], "import-statement");
  const dynamics = [...statics].flatMap((output) =>
    (written.outputs[output]?.imports ?? []).filter((edge) => edge.kind === "dynamic-import").map((edge) => edge.path),
  );
  return { entry, statics, lazy: [...reached(dynamics, "import-statement")].filter((output) => !statics.has(output)) };
}

describe("the real build", () => {
  test(
    "the entry's static closure holds no input from node_modules",
    () => {
      const { statics, lazy } = closures();
      const entryInputs = [...statics].flatMap((output) => Object.keys(written.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(entryInputs).toContain("src/overlay.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(entryInputs).not.toContain("src/session.ts");
      const lazyInputs = lazy.flatMap((output) => Object.keys(written.outputs[output]?.inputs ?? {}));
      expect(lazyInputs).toContain("src/session.ts");
      expect(lazyInputs.some((input) => input.includes("node_modules/oracledb/"))).toBe(true);
      expect(lazyInputs).toContain("src/thick-mode.ts");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the entry and its chunks under dist and the notices at the root",
    () => {
      const files = filesUnder(path.join(scratch, "out"));
      const chunks = files.filter((file) => /^dist\/chunks\/[^/]+\.mjs$/.test(file));
      expect(chunks.length).toBeGreaterThan(0);
      expect(files.filter((file) => !chunks.includes(file))).toEqual(
        [
          "THIRD_PARTY_NOTICES.txt",
          "dist/index.mjs",
          "dist/oracledb/thick-addon.cjs",
          ...TARGETS.map((target) => target.file),
        ].sort(),
      );
      // The entry reaches the driver's chunk by one literal relative import().
      const entryText = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
      expect(new Set(entryText.match(/\bimport\(\s*"\.\/chunks\/[^"]+\.mjs"\s*\)/g)).size).toBe(1);
    },
    BUILD_BOUND_MS,
  );

  test(
    "importing the built entry in a fresh process loads only its static closure, and the driver chunk loads on its import",
    () => {
      const { entry, statics, lazy } = closures();
      const driverChunk = requireDriverChunk(written, entry);
      // Bun's require.cache names every module the process has loaded, ES modules included, by its real path; the
      // output directory's own name is unique to this build, so the paths are read from it, on every platform.
      const marker = `${path.basename(scratch)}/out/`;
      const script = `
        const loaded = () => Object.keys(require.cache)
          .map((key) => key.split("\\\\").join("/"))
          .filter((key) => key.includes(${JSON.stringify(marker)}))
          .map((key) => key.slice(key.indexOf(${JSON.stringify(marker)}) + ${marker.length}))
          .sort();
        await import(${JSON.stringify(pathToFileURL(path.resolve(PACKAGE, entry)).href)});
        const entry = loaded();
        await import(${JSON.stringify(pathToFileURL(path.resolve(PACKAGE, driverChunk)).href)});
        console.log(JSON.stringify({ entry, driver: loaded() }));
      `;
      const run = Bun.spawnSync([process.execPath, "-e", script], { cwd: scratch, stdout: "pipe", stderr: "pipe" });
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      const seen = JSON.parse(run.stdout.toString().trim().split(/\r?\n/).at(-1) as string) as {
        entry: string[];
        driver: string[];
      };
      expect(seen.entry).toEqual([...statics].map(underOut).sort());
      expect(lazy.map(underOut)).toContain(underOut(driverChunk));
      expect(seen.driver).toContain(underOut(driverChunk));
    },
    BUILD_BOUND_MS,
  );
});

describe("the build", () => {
  test(
    "the build's outputs hold no createRequire, and their every static import is a Node built-in or Thick mode's loader beside the entry",
    () => {
      expect(bundle).not.toContain("createRequire");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([THICK_ADDON_SPECIFIER]);
      // The driver is in the bundle's chunks, never loaded beside it.
      expect(inputs.some((input) => /(^|\/)node_modules\/oracledb\/lib\/thin\//.test(input))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle loads Thick mode's addon from the package's declared native files",
    async () => {
      // `_initCLib` loaded the native binary through `require` or webpack's `__non_webpack_require__` from paths beside
      // `__dirname`; its body calls Thick mode's loader now, which the driver chunk imports from beside the entry. The minified
      // bundle renames esbuild's `__require` shim, so the shim's own `typeof require` test is its mark (measured: with
      // the replacement left out, the bundle holds that test, `__dirname` and the webpack probe).
      expect(bundle).not.toContain("__require");
      expect(bundle).not.toContain("typeof require");
      expect(bundle).not.toContain("__dirname");
      expect(bundle).not.toContain("__webpack_require__");
      expect(bundle).not.toContain("__non_webpack_require__");
      expect(imported).toContain(THICK_ADDON_SPECIFIER);
      // The literal is relative to the driver chunk under dist/chunks/, and only that chunk imports it.
      expect(THICK_ADDON_SPECIFIER).toBe(path.posix.relative("dist/chunks", "dist/oracledb/thick-addon.cjs"));
      const { entry } = closures();
      const driverChunk = requireDriverChunk(written, entry);
      expect(
        Object.keys(written.outputs).filter((output) =>
          written.outputs[output]?.imports.some((edge) => edge.path === THICK_ADDON_SPECIFIER),
        ),
      ).toEqual([driverChunk]);
      expect(underOut(driverChunk)).toStartWith("dist/chunks/");
      // The loader's literals are the manifest's addon files, relative to the loader in dist/oracledb/.
      const calls = await requireCalls(loader);
      expect(calls.shim).toBe(false);
      expect(loader).not.toContain("createRequire");
      expect([...calls.calls].sort()).toEqual(
        TARGETS.map((target) => `./${path.posix.relative("dist/oracledb", target.file)}`).sort(),
      );
      // The declared package is the installed driver, at its version, and each copy is the driver's own file.
      const driver = installedDriver(PACKAGE);
      expect(NATIVE.map((entry) => [entry.package, entry.version])).toEqual([["oracledb", driver.version]]);
      for (const target of TARGETS) {
        const copied = readFileSync(path.join(scratch, "out", ...target.file.split("/")));
        const source = readFileSync(path.join(driver.directory, "build", "Release", path.posix.basename(target.file)));
        expect(copied.equals(source)).toBe(true);
      }
      // On this host's target the loader answers the addon's exports, Thick mode's client init among them.
      const host = hostTarget();
      const probe = [
        `const load = (await import("./dist/oracledb/thick-addon.cjs")).default;`,
        "try { console.log(typeof load().initOracleClient); } catch (error) { console.log(error.message); }",
      ].join("\n");
      const run = runNode(probe, path.join(scratch, "out"));
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      expect(run.stdout).toEqual(host === undefined ? expect.stringContaining(NO_TARGET) : "function");
    },
    BUILD_BOUND_MS,
  );

  test(
    "on a platform the manifest declares no target for, the loader refuses in its own sentence, naming the platform",
    () => {
      const probe = [
        'Object.defineProperty(process, "platform", { value: "aix" });',
        `const load = (await import("./dist/oracledb/thick-addon.cjs")).default;`,
        'try { load(); console.log("loaded"); } catch (error) { console.log(error.message); }',
      ].join("\n");
      const run = runNode(probe, path.join(scratch, "out"));
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe(
        `${NO_TARGET}aix-${process.arch}: it ships addons for ${TARGETS.map((target) => [target.os, target.cpu, ...("libc" in target ? [target.libc] : [])].join("-")).join(", ")}.`,
      );
    },
    BUILD_BOUND_MS,
  );

  test("the driver's addons are copied only when the manifest declares each, at the installed version", () => {
    const files = TARGETS.map((target) => path.posix.basename(target.file));
    expect(addonsToCopy(files, "26.0.0", NATIVE).map((copy: { to: string }) => copy.to)).toEqual(
      TARGETS.map((target) => target.file),
    );
    expect(() => addonsToCopy(files, "26.1.0", NATIVE)).toThrow(
      "oracledb@26.1.0 is installed, and the manifest's runtime.native declares 26.0.0.",
    );
    expect(() => addonsToCopy([...files, "oracledb-26.0.0-linux-s390x.node"], "26.0.0", NATIVE)).toThrow(
      "oracledb-26.0.0-linux-s390x.node is an addon of the installed driver, and the manifest's runtime.native does not declare it.",
    );
    expect(() => addonsToCopy(files.slice(1), "26.0.0", NATIVE)).toThrow(
      `${files[0]} is declared in the manifest's runtime.native, and the installed driver holds no such addon.`,
    );
  });

  test(
    "the driver's source carries the repository's patch into the bundle: a packet refused is refused on the stream it came from",
    () => {
      // patches/oracledb@26.0.0.patch gives `rejectInvalidPacket` the stream as its first parameter and destroys that
      // stream, where the unpatched driver destroyed `this.stream`, which a graceful disconnect has already cleared.
      // The plain text `rejectInvalidPacket(stream, ` is the install's (lib/thin/sqlnet/ntTcp.js); the minified bundle
      // renames the parameters, so it holds the same method as two parameters with the first destroyed.
      const ntTcp = readFileSync(path.join(driverDirectory(), "lib/thin/sqlnet/ntTcp.js"), "utf8");
      expect(ntTcp).toContain("rejectInvalidPacket(stream, ");
      expect(bundle).toMatch(/rejectInvalidPacket\(([\w$]+),[\w$]+\)\{[^}]*\b\1\.destroy\(\)/);
      expect(bundle).not.toMatch(/rejectInvalidPacket\([\w$]+\)\{/);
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
      // Each output is read on its own: a chunk is a module of the bundle as the entry is.
      const rereads = await Promise.all(
        outputTexts.map((output) =>
          build({
            stdin: { contents: output.text, loader: "js", sourcefile: output.file },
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
          }),
        ),
      );
      expect(rereads.map((reread) => reread.outputFiles?.[0]?.text.includes("typeof require"))).toEqual(
        outputTexts.map(() => false),
      );
      expect(calls.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build reads the package's own compile settings, never a tsconfig.json above it",
    () => {
      // OracleError declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with names
      // kept, the class body ends with its field declarations and then the block keepNames writes.
      expect(bundle).toMatch(/kind;static\{[\w$]+\(this,"OracleError"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the bundle and THIRD_PARTY_NOTICES.txt, which names every package the bundle includes with its licence and the text of its licence files",
    () => {
      // The package set is the metafile's own: each input under node_modules belongs to the package its last
      // node_modules segment names, so a driver bump that bundles one more package is held here too.
      const directories = new Set<string>();
      for (const input of inputs) {
        const segments = input.split("/");
        const at = segments.lastIndexOf("node_modules");
        if (at === -1 || isSdkInput(input)) continue;
        const scoped = (segments[at + 1] as string).startsWith("@");
        directories.add(path.resolve(PACKAGE, ...segments.slice(0, at + (scoped ? 3 : 2))));
      }
      expect([...directories].map((directory) => path.basename(directory))).toEqual(["oracledb"]);
      for (const directory of directories) {
        const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as {
          name: string;
          version: string;
          license: string;
        };
        expect(notices).toContain(`\n${manifest.name}@${manifest.version} (${manifest.license})\n`);
        const licenceFiles = readdirSync(directory).filter((file) =>
          /^(LICENSE|LICENCE|NOTICE|COPYING|THIRD_PARTY_LICENSES)/i.test(file),
        );
        // node-oracledb's three: its own licence, its notice and the licences of the code it includes.
        expect(licenceFiles.sort()).toEqual(["LICENSE.txt", "NOTICE.txt", "THIRD_PARTY_LICENSES.txt"]);
        for (const file of licenceFiles) {
          expect(notices).toContain(`\n${file}:\n`);
          expect(notices).toContain(readFileSync(path.join(directory, file), "utf8").trimEnd());
        }
      }
      expect(notices).toStartWith("Third-party notices for @libredb/provider-oracle\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).toContain("\noracledb@26.0.0 ((Apache-2.0 OR UPL-1.0))\n");
    },
    BUILD_BOUND_MS,
  );

  test("a bundled package under a licence off the list, or with no licence file, fails the build naming it", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "oracle-notices-"));
    try {
      const plant = (name: string, license: string, licenceFile: string | undefined) => {
        const directory = path.join(planted, "node_modules", ...name.split("/"));
        mkdirSync(directory, { recursive: true });
        writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0", license }));
        writeFileSync(path.join(directory, "index.js"), "module.exports = 1;\n");
        if (licenceFile !== undefined) writeFileSync(path.join(directory, licenceFile), `${name} licence text\n`);
      };
      const metafileOf = (...names: string[]) => ({
        inputs: Object.fromEntries([
          ["src/index.ts", {}],
          ...names.map((name) => [`node_modules/${name}/index.js`, {}]),
        ]),
      });
      const owner = { name: "@libredb/provider-oracle", license: "MIT" };
      plant("allowed", "Apache-2.0", "THIRD_PARTY_LICENSES.txt");
      plant("@scope/either", "(UPL-1.0 OR Apache-2.0)", "LICENCE.md");
      plant("@scope/copyleft", "GPL-3.0-only", "LICENSE");
      plant("unlicensed-file", "Apache-2.0", undefined);
      const rendered = renderNotices(metafileOf("allowed", "@scope/either"), planted, owner);
      expect(rendered).toContain("\n@scope/either@1.0.0 ((UPL-1.0 OR Apache-2.0))\n");
      expect(rendered).toContain("allowed licence text");
      expect(() => renderNotices(metafileOf("allowed", "@scope/copyleft"), planted, owner)).toThrow(
        '@scope/copyleft@1.0.0 is licensed "GPL-3.0-only"',
      );
      expect(() => renderNotices(metafileOf("unlicensed-file"), planted, owner)).toThrow(
        path.join(planted, "node_modules", "unlicensed-file"),
      );
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  test("a driver whose _initCLib or the comment line after it moved fails the build naming the file", () => {
    const file = "node_modules/oracledb/lib/oracledb.js";
    const text = "function _initCLib(options) {\n  return load();\n}\n\n// top-level functions\n";
    const replaced = loadThickModeFromPackage(text, file);
    expect(replaced).toStartWith("function _initCLib(options) {\n");
    expect(replaced).toContain("errors.throwErr(errors.ERR_CANNOT_LOAD_BINARY");
    expect(replaced).toEndWith("}\n\n// top-level functions\n");
    expect(replaced).not.toContain("return load();");
    expect(() => loadThickModeFromPackage("function _initCLib(opts) {}\n// top-level functions\n", file)).toThrow(
      `${file}: expected exactly one "function _initCLib(options) {", found 0`,
    );
    expect(() => loadThickModeFromPackage(`${text}${text}`, file)).toThrow(`${file}: expected exactly one`);
    expect(() => loadThickModeFromPackage("\n// top-level functions\nfunction _initCLib(options) {}\n", file)).toThrow(
      "precedes _initCLib",
    );
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "oracle-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "oracle-build-unused"), "--minify"],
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

/** The package's copy of Studio's patch of the driver, relative to the package; the root install applies the root's. */
const PATCH_FILE = `patches/oracledb@${ORACLEDB_VERSION}.patch`;

/** The one file of oracledb Studio's patch changes, as the patch names it. */
const PATCHED_FILES = ["lib/thin/sqlnet/ntTcp.js"];

type PatchHunk = { header: string; lines: { op: " " | "+" | "-"; text: string }[] };

/**
 * The files `text`, a unified diff as git writes it, changes, each with its hunks, read here because the build reads
 * no patch: the package's copy is held by this test alone, against the driver the install patched.
 */
function parsePatch(text: string): { file: string; hunks: PatchHunk[] }[] {
  const files: { file: string; hunks: PatchHunk[] }[] = [];
  let hunk: PatchHunk | undefined;
  for (const [index, line] of text.split("\n").entries()) {
    const header = /^diff --git a\/\S+ b\/(\S+)$/.exec(line);
    if (header !== null) {
      files.push({ file: header[1] ?? "", hunks: [] });
      hunk = undefined;
      continue;
    }
    if (line.startsWith("@@ ")) {
      const current = files.at(-1);
      if (current === undefined) throw new Error(`${PATCH_FILE} line ${index + 1}: a hunk before any file`);
      hunk = { header: line, lines: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (hunk === undefined || line === "" || line.startsWith("\\ ")) continue;
    const op = line[0];
    if (op !== " " && op !== "+" && op !== "-") {
      throw new Error(`${PATCH_FILE} line ${index + 1} is no line of a hunk: ${JSON.stringify(line)}`);
    }
    hunk.lines.push({ op, text: line.slice(1) });
  }
  return files;
}

/** A hunk's text before the patch (its context and removed lines) and after it (its context and added lines). */
function images(hunk: PatchHunk): { before: string; after: string } {
  const side = (keep: string) =>
    hunk.lines
      .filter((line) => line.op === " " || line.op === keep)
      .map((line) => line.text)
      .join("\n");
  return { before: side("-"), after: side("+") };
}

describe("Studio's patch of oracledb", () => {
  test("the package's patch is the root patch's byte copy, one file, every hunk read", () => {
    // The package keeps its own copy of Studio's root patch (patches/oracledb@26.0.0.patch at the repository's root,
    // which the install applies by its `oracledb@26.0.0` key), so the package holds the patch its driver needs once it
    // leaves the repository; tests/unit/patched-dependencies.test.ts holds the copy byte-equal to the root's, and this
    // digest moves with both.
    expect(PATCH_FILE).toBe("patches/oracledb@26.0.0.patch");
    const text = readFileSync(path.join(PACKAGE, PATCH_FILE), "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(
      "f28fa0a4d4d7e706a7fff523b35a13c333a7f746d90a459701665a572d50a0c3",
    );
    const patch = parsePatch(text);
    expect(patch.map(({ file }) => file)).toEqual(PATCHED_FILES);
    // Every line of the patch's hunks is read: a context, an added or a removed line.
    const hunkLines = text.split("\n").filter((line) => /^[ +-]/.test(line) && !/^(\+\+\+|---) /.test(line));
    expect(patch.flatMap(({ hunks }) => hunks.flatMap(({ lines }) => lines)).length).toBe(hunkLines.length);
  });

  test(
    "the installed driver holds every hunk of the package's patch",
    () => {
      // The driver the bundle's inputs come from is the patched one: each hunk's patched text is in its file once, and
      // that text reverted, computed from the patch itself, is the unpatched driver's, which lacks an added line.
      const patch = parsePatch(readFileSync(path.join(PACKAGE, PATCH_FILE), "utf8"));
      for (const entry of patch) {
        const installed = readFileSync(path.join(driverDirectory(), entry.file), "utf8");
        for (const hunk of entry.hunks) {
          const { before, after } = images(hunk);
          expect([hunk.header, installed.split(after).length - 1]).toEqual([hunk.header, 1]);
          const reverted = installed.replace(after, () => before).split("\n");
          expect([hunk.header, hunk.lines.some((line) => line.op === "+" && !reverted.includes(line.text))]).toEqual([
            hunk.header,
            true,
          ]);
        }
      }
    },
    BUILD_BOUND_MS,
  );
});
