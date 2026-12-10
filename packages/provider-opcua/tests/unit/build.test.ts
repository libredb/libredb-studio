/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the session's open imports that holds node-opcua-client and node-opcua-certificate-manager
 * 2.187.26 and node-opcua-transport 2.187.19 exactly, the hostname guard, the library bridge and the egress transport,
 * with the notices of every bundled package.
 *
 * Each of the build's five metafile checks is held here on planted metafiles, shaped as esbuild's split build writes
 * them (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing
 * what it refuses fails a test. The sixth check, the runtime load rule, reads the outputs' text, so its test writes
 * planted outputs beside its metafile. The CLI's argument refusals run `node build.mjs` itself in a child, since they
 * end its process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build, transformSync } from "esbuild";
import {
  buildPackage,
  DRIVER_PACKAGES,
  OPCUA_VERSION,
  GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT,
  PROPER_LOCKFILE_REFUSAL,
  properLockfileImportRefused,
  refuseBareImports,
  refuseDependencies,
  refuseEntryClosure,
  refuseRuntimeLoads,
  requireDriverChunk,
  requireReadOnlyModules,
  TRANSPORT_VERSION,
  TWEETNACL_REQUIRE_TEST,
  tweetnaclRequireTest,
  USAGE,
} from "../../build-steps.mjs";
import { isSdkInput, renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

type Edge = { path: string; kind: "import-statement" | "dynamic-import"; external?: boolean };
type Planted = {
  inputs: Record<string, object>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, object>; entryPoint?: string }>;
};

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const WIRE = "dist/chunks/wire-WIRE.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the wire chunk dynamically; the wire chunk holds the guard, the bridge, the transport and every driver package.
 * `entryInputs`, `wireInputs` and `wirePackages` change one side.
 */
function planted(
  options: { entryInputs?: string[]; wireInputs?: string[]; wirePackages?: readonly string[] } = {},
): Planted {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/provider.ts", "src/read-request.ts"];
  const wireInputs = options.wireInputs ?? [
    "src/wire.ts",
    "src/hostname-guard.ts",
    "src/library.ts",
    "src/transport.ts",
    "src/session.ts",
  ];
  const packages = (options.wirePackages ?? DRIVER_PACKAGES).map((name) => packageInput(name));
  const all = [...entryInputs, ...wireInputs, ...packages];
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, {}]));
  return {
    inputs: record(all),
    outputs: {
      [ENTRY]: {
        entryPoint: "src/index.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: WIRE, kind: "dynamic-import" },
          { path: "node:fs", kind: "import-statement", external: true },
        ],
        inputs: record(entryInputs),
      },
      [SHARED]: { imports: [], inputs: {} },
      [WIRE]: {
        entryPoint: "src/wire.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: "events", kind: "import-statement", external: true },
        ],
        inputs: record([...wireInputs, ...packages]),
      },
    },
  };
}

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A working directory whose `pkg` reads `node_modules/<name>/package.json` at each version given. */
function installWith(versions: Record<string, string>): string {
  const working = mkdtempSync(path.join(tmpdir(), "opcua-build-"));
  scratch.push(working);
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  for (const [name, version] of Object.entries(versions)) {
    mkdirSync(path.join(working, "node_modules", name), { recursive: true });
    writeFileSync(path.join(working, "node_modules", name, "package.json"), JSON.stringify({ name, version }));
  }
  return path.join(working, "pkg");
}

/** `planted()` with its package inputs one directory up, as `installWith`'s `pkg` reads them. */
function relocated(): Planted {
  const metafile = planted();
  const move = (inputs: Record<string, object>) =>
    Object.fromEntries(Object.entries(inputs).map(([input, value]) => [input.replace("../../", "../"), value]));
  metafile.inputs = move(metafile.inputs);
  for (const output of Object.values(metafile.outputs)) output.inputs = move(output.inputs);
  return metafile;
}

describe("the build's checks", () => {
  test("a node-opcua module in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const client = packageInput("node-opcua-client", "dist/index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", client] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${client} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("node-opcua-types")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("node-opcua-types")} (in ${SHARED})`);
  });

  test("a driver chunk holding another node-opcua-client, certificate manager or transport version fails the build, naming the version", () => {
    // The real package.json of each pinned package, read from the repository's node_modules beside the package.
    expect(OPCUA_VERSION).toBe("2.187.26");
    expect(TRANSPORT_VERSION).toBe("2.187.19");
    expect(() => requireDriverChunk(planted(), ENTRY)).not.toThrow();
    const pinned = {
      "node-opcua-client": OPCUA_VERSION,
      "node-opcua-certificate-manager": OPCUA_VERSION,
      "node-opcua-transport": TRANSPORT_VERSION,
    };
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith(pinned))).not.toThrow();
    expect(() =>
      requireDriverChunk(relocated(), ENTRY, installWith({ ...pinned, "node-opcua-client": "2.187.25" })),
    ).toThrow(
      `The driver chunk ${WIRE} holds node-opcua-client 2.187.25, where the package is measured against 2.187.26 exactly.`,
    );
    expect(() =>
      requireDriverChunk(relocated(), ENTRY, installWith({ ...pinned, "node-opcua-certificate-manager": "2.188.0" })),
    ).toThrow(`holds node-opcua-certificate-manager 2.188.0, where the package is measured against 2.187.26 exactly.`);
    expect(() =>
      requireDriverChunk(relocated(), ENTRY, installWith({ ...pinned, "node-opcua-transport": "2.187.20" })),
    ).toThrow(`holds node-opcua-transport 2.187.20, where the package is measured against 2.187.19 exactly.`);
    // Two copies of a pinned package is no version at all.
    const twice = planted();
    twice.outputs[WIRE].inputs[`../../node_modules/x/node_modules/node-opcua-transport/index.js`] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${WIRE} holds 2 copies of node-opcua-transport, where it must hold exactly one.`,
    );
  });

  test("a driver chunk without the hostname guard, the library bridge or the egress transport fails the build, naming the module", () => {
    expect(() =>
      requireDriverChunk(planted({ wireInputs: ["src/wire.ts", "src/hostname-guard.ts", "src/library.ts"] }), ENTRY),
    ).toThrow(
      `The driver chunk ${WIRE} would not hold src/transport.ts: the hostname guard, the library bridge and the egress transport load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/wire.ts", "src/transport.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/hostname-guard.ts and src/library.ts:`,
    );
    // node-opcua-client reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: WIRE, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold node-opcua-client; it is held by ${WIRE}.`,
    );
    expect(() => requireDriverChunk(planted({ wirePackages: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("a package outside the driver's set, or one of it missing, fails the build, naming it", () => {
    expect(DRIVER_PACKAGES).toHaveLength(102);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    expect(() =>
      refuseDependencies({ inputs: { ...planted().inputs, [packageInput("proper-lockfile")]: {} } }),
    ).toThrow(
      "The bundle would carry proper-lockfile, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() =>
      refuseDependencies(planted({ wirePackages: DRIVER_PACKAGES.filter((name) => name !== "node-opcua-pki") })),
    ).toThrow("The bundle would no longer carry node-opcua-pki.");
  });

  test("the packages outside the reviewed set are named in UTF-16 code unit order, whatever order the bundle holds them in", () => {
    // Held out of order. Code unit order puts "@" and capitals before lower case and "\u00e9" after "z", where a
    // locale-aware order would not.
    const inputs = { ...planted().inputs };
    for (const name of ["zod", "\u00e9lan", "JSONStream", "@scope/kit"]) inputs[packageInput(name)] = {};
    expect(() => refuseDependencies({ inputs })).toThrow(
      "The bundle would carry @scope/kit, JSONStream, zod, \u00e9lan, outside",
    );
  });

  test("a bare import left in any output fails the build, naming it", () => {
    // `node:fs` and `events` are built-ins, bare and under `node:`, and every other edge is an output of the bundle.
    expect(() => refuseBareImports(planted())).not.toThrow();
    const bare = planted();
    bare.outputs[WIRE].imports.push({ path: "proper-lockfile", kind: "dynamic-import", external: true });
    expect(() => refuseBareImports(bare)).toThrow(
      `The bundle would import proper-lockfile (in ${WIRE}), which is neither one of its own chunks nor a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
    const scoped = planted();
    scoped.outputs[ENTRY].imports.push({ path: "@grpc/grpc-js", kind: "import-statement", external: true });
    expect(() => refuseBareImports(scoped)).toThrow(`@grpc/grpc-js (in ${ENTRY})`);
  });

  /**
   * The eight-service seam (src/client.ts) states types alone, which a bundle never carries: it is held on the sources
   * by the seam guard, and in the bundle by the bridge, the one module that reaches the library.
   */
  test("a bundle without the library bridge or the read request proof fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() => requireReadOnlyModules(planted({ entryInputs: ["src/index.ts"] }))).toThrow(
      "The bundle would not carry src/read-request.ts: the only bridge to the library, whose client offers eight read services, and the console's read request keep every request a read, so the bundle must carry both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/library.ts and src/read-request.ts:",
    );
  });

  test("the certificate manager's lock reads each import of proper-lockfile as a rejection, so it takes its native provider and the bundle holds no module for the name, and a lock whose imports moved fails the build, naming the file", async () => {
    // The certificate manager's lock (@ster5/global-mutex) imports proper-lockfile in a try and takes its native lock
    // when the import rejects. The planted lock keeps its three imports of the name, one in that try, and answers which
    // provider it took.
    const working = mkdtempSync(path.join(tmpdir(), "opcua-lockfile-"));
    scratch.push(working);
    const directory = path.join(working, "node_modules", "@ster5", "global-mutex", "dist");
    mkdirSync(directory, { recursive: true });
    const lock = path.join(directory, "index.mjs");
    writeFileSync(
      lock,
      `export async function acquire() {\n  return (await ${GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT}).lock;\n}\nexport async function check() {\n  return (await ${GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT}).check;\n}\nexport async function provider() {\n  try {\n    await ${GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT};\n    return "proper-lockfile";\n  } catch (error) {\n    return \`native: \${error.message}\`;\n  }\n}\n`,
    );
    writeFileSync(
      path.join(working, "entry.mjs"),
      'export { provider } from "./node_modules/@ster5/global-mutex/dist/index.mjs";\n',
    );
    const bundle = (outdir: string) =>
      build({
        absWorkingDir: working,
        entryPoints: ["entry.mjs"],
        bundle: true,
        format: "esm",
        platform: "node",
        splitting: true,
        outdir: path.join(working, outdir),
        outExtension: { ".js": ".mjs" },
        plugins: [properLockfileImportRefused],
        metafile: true,
        logLevel: "silent",
      });
    const result = await bundle("out");
    expect(() => refuseBareImports(result.metafile)).not.toThrow();
    // One output: no chunk stands in for proper-lockfile, so every module of the closure evaluates.
    expect(Object.keys(result.metafile.outputs).filter((output) => output.endsWith(".mjs"))).toHaveLength(1);
    expect(Object.keys(result.metafile.inputs).filter((input) => input.includes("proper-lockfile"))).toEqual([]);
    const built = (await import(pathToFileURL(path.join(working, "out", "entry.mjs")).href)) as {
      provider(): Promise<string>;
    };
    expect(await built.provider()).toBe(`native: ${PROPER_LOCKFILE_REFUSAL}`);
    // A lock whose imports of the name are not there exactly three times fails the build, naming the file and count.
    writeFileSync(
      lock,
      `export async function check() {\n  return (await ${GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT}).check;\n}\n`,
    );
    let refusal: unknown;
    try {
      await bundle("moved");
    } catch (error) {
      refusal = error;
    }
    expect(String(refusal)).toContain(
      `${lock}: ${JSON.stringify(GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT)} must be found exactly 3 times, and is found 1 time`,
    );
  }, 30_000);

  test("an output that names createRequire, reads require other than to call it with a string, calls a member named require, or calls require() or import() with anything but a string fails the build, naming its line", () => {
    const working = mkdtempSync(path.join(tmpdir(), "opcua-loads-"));
    scratch.push(working);
    mkdirSync(path.join(working, "dist", "chunks"), { recursive: true });
    const clean = "dist/index.mjs";
    const loading = "dist/chunks/loading.mjs";
    writeFileSync(
      path.join(working, clean),
      [
        'import a from "node:fs";',
        'const b = require("node:path");',
        "const c = require(`node:os`);",
        "const d = { require: 1 }, e = a.require;",
        'const f = await import("./chunks/loading.mjs");',
        "export { b, c, d, e, f };",
      ].join("\n"),
    );
    const loadingText = [
      'import a from "node:fs";',
      "const b = typeof require;",
      "const { createRequire: c } = a;",
      'module.require("x");',
      "require(b);",
      "await import(b);",
      'a["require"]("y");',
      "export { c };",
    ].join("\n");
    writeFileSync(path.join(working, loading), loadingText);
    const metafile = { outputs: { [clean]: { imports: [], inputs: {} }, [loading]: { imports: [], inputs: {} } } };
    expect(() => refuseRuntimeLoads({ outputs: { [clean]: metafile.outputs[clean] } }, working)).not.toThrow();
    expect(() => refuseRuntimeLoads(metafile, working)).toThrow(
      `The bundle would load at run time what Studio's lock cannot record, which the pack step refuses: ${[
        "line 2 reads require other than to call it with a string",
        "line 3 names createRequire",
        "line 4 calls a member named require",
        "line 5 calls require() with something other than a string",
        "line 6 calls import() with something other than a string",
        "line 7 calls a member named require",
      ]
        .map((load) => `${loading} ${load}`)
        .join(", ")}.`,
    );
    // The same module as the package's build writes it, minified with names kept: minification renames local
    // bindings only, so every form is still found, all on the minified text's one line and so in the forms' order.
    const minified = transformSync(loadingText, { format: "esm", minify: true, keepNames: true }).code;
    writeFileSync(path.join(working, loading), minified);
    expect(() => refuseRuntimeLoads(metafile, working)).toThrow(
      `The bundle would load at run time what Studio's lock cannot record, which the pack step refuses: ${[
        "line 1 names createRequire",
        "line 1 reads require other than to call it with a string",
        "line 1 calls require() with something other than a string",
        "line 1 calls import() with something other than a string",
        "line 1 calls a member named require",
      ]
        .map((load) => `${loading} ${load}`)
        .join(", ")}.`,
    );
  });

  test("tweetnacl's test for a CommonJS require reads as Node.js answers it, so the bundle keeps no require shim, and a tweetnacl whose test moved fails the build, naming the file", async () => {
    const working = mkdtempSync(path.join(tmpdir(), "opcua-tweetnacl-"));
    scratch.push(working);
    mkdirSync(path.join(working, "node_modules", "tweetnacl"), { recursive: true });
    const nacl = path.join(working, "node_modules", "tweetnacl", "nacl-fast.js");
    // tweetnacl picks its random source in nacl-fast.js: a browser's crypto when `self` has one, Node.js's crypto when
    // a CommonJS `require` exists. The planted module keeps that one test and answers which branch it took.
    writeFileSync(
      nacl,
      `var picked = "none";\nif (false) {\n${TWEETNACL_REQUIRE_TEST}\n  picked = "node";\n}\nmodule.exports = picked;\n`,
    );
    writeFileSync(
      path.join(working, "entry.mjs"),
      'import picked from "tweetnacl/nacl-fast.js";\nexport { picked };\n',
    );
    const bundle = (plugins: (typeof tweetnaclRequireTest)[], outdir: string) =>
      build({
        absWorkingDir: working,
        entryPoints: ["entry.mjs"],
        bundle: true,
        format: "esm",
        platform: "node",
        outdir: path.join(working, outdir),
        outExtension: { ".js": ".mjs" },
        plugins,
        metafile: true,
        logLevel: "silent",
      });
    // Without the plugin esbuild answers the test with its `__require` shim, which the pack step refuses.
    const shimmed = await bundle([], "shimmed");
    expect(() => refuseRuntimeLoads(shimmed.metafile, working)).toThrow("reads require other than to call it");
    const result = await bundle([tweetnaclRequireTest], "out");
    expect(() => refuseRuntimeLoads(result.metafile, working)).not.toThrow();
    const built = (await import(pathToFileURL(path.join(working, "out", "entry.mjs")).href)) as { picked: string };
    expect(built.picked).toBe("node");
    // A tweetnacl whose test is not there exactly once fails the build, naming the file and the count.
    writeFileSync(nacl, `module.exports = ${JSON.stringify(TWEETNACL_REQUIRE_TEST.repeat(2))};\n`);
    let refusal: unknown;
    try {
      await bundle([tweetnaclRequireTest], "moved");
    } catch (error) {
      refusal = error;
    }
    expect(String(refusal)).toContain(
      `${nacl}: ${JSON.stringify(TWEETNACL_REQUIRE_TEST)} must be found exactly once, and is found 2 times`,
    );
  }, 30_000);
});

describe("the notices", () => {
  test("the notices name each bundled package, the overridden and the vendored licences", () => {
    // Four of the driver's packages as the build reads them, each from the install beside the package: one that
    // publishes a licence file, one whose package.json names no licence (its reviewed licence and its vendored text),
    // one that publishes no licence file (its vendored text), and the one 0BSD package.
    const names = ["node-opcua-client", "precond", "assert-plus", "tslib"];
    const metafile = { inputs: Object.fromEntries(names.map((name) => [packageInput(name), {}])) };
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-opcua", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-opcua\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    expect(titles).toEqual([
      "assert-plus@1.0.0 (MIT)",
      "node-opcua-client@2.187.26 (MIT)",
      "precond@0.2.3 (MIT)",
      "tslib@2.8.1 (0BSD)",
    ]);
    for (const vendored of ["assert-plus@1.0.0.txt", "precond@0.2.3.txt"]) {
      const body = readFileSync(path.join(PACKAGE, "third-party-licenses", vendored), "utf8").trimEnd();
      expect(body).toStartWith("Source: https://");
      expect(text).toContain(`\nthird-party-licenses/${vendored}:\n\n${body}\n`);
    }
    // A package outside the allowlist is refused by name.
    const working = mkdtempSync(path.join(tmpdir(), "opcua-notices-"));
    scratch.push(working);
    mkdirSync(path.join(working, "node_modules", "copyleft"), { recursive: true });
    writeFileSync(
      path.join(working, "node_modules", "copyleft", "package.json"),
      JSON.stringify({ name: "copyleft", version: "1.0.0", license: "GPL-3.0-only" }),
    );
    expect(() =>
      renderNotices({ inputs: { "node_modules/copyleft/index.js": {} } }, working, { name: "x", license: "MIT" }),
    ).toThrow('copyleft@1.0.0 is licensed "GPL-3.0-only", which is not on LICENSE_ALLOWLIST in notices.mjs.');
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "opcua-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "opcua-build-unused"), "--minify"],
    ],
  ])(
    "a relative output directory prints the usage and exits 2: %s",
    (_label, args) => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const run = Bun.spawnSync([node, "build.mjs", ...args], { cwd: PACKAGE, stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(2);
      // The usage line, read CRLF-tolerant: on Windows a child's stderr ends its lines with CRLF.
      expect(run.stderr.toString().trim()).toBe(USAGE);
      expect(run.stdout.toString()).toBe("");
    },
    30_000,
  );
});

/** The real build takes a few seconds; each test that waits on it carries an explicit bound. */
const BUILD_BOUND_MS = 120_000;

describe("the real build", () => {
  let out = "";
  let built: Planted = { inputs: {}, outputs: {} };

  beforeAll(async () => {
    const working = mkdtempSync(path.join(tmpdir(), "opcua-real-build-"));
    scratch.push(working);
    out = path.join(working, "out");
    await buildPackage({ outdir: out, metafile: path.join(working, "meta.json") });
    built = JSON.parse(readFileSync(path.join(working, "meta.json"), "utf8")) as Planted;
  }, BUILD_BOUND_MS);

  /** The outputs `starts` reach by edges of `kind`, `starts` among them. */
  function reached(starts: readonly string[], kind: Edge["kind"]): Set<string> {
    const seen = new Set<string>();
    const pending = [...starts];
    while (pending.length > 0) {
      const output = pending.pop() as string;
      if (seen.has(output)) continue;
      seen.add(output);
      for (const edge of built.outputs[output]?.imports ?? []) {
        if (edge.kind === kind && edge.external !== true) pending.push(edge.path);
      }
    }
    return seen;
  }

  test(
    "the entry's static graph holds no node-opcua module",
    () => {
      const entry = Object.keys(built.outputs).find((output) => built.outputs[output]?.entryPoint === "src/index.ts");
      if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
      const statics = reached([entry], "import-statement");
      const entryInputs = [...statics].flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(
        entryInputs.filter((input) => /src\/(wire|hostname-guard|library|transport|session)\.ts$/.test(input)),
      ).toEqual([]);
      // The one chunk the entry's closure imports dynamically holds the guard, the bridge, the transport and the driver
      // at its pinned versions.
      const dynamics = [...statics].flatMap((output) =>
        (built.outputs[output]?.imports ?? [])
          .filter((edge) => edge.kind === "dynamic-import")
          .map((edge) => edge.path),
      );
      expect(dynamics).toHaveLength(1);
      const lazy = [...reached(dynamics, "import-statement")].filter((output) => !statics.has(output));
      const lazyInputs = lazy.flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      for (const held of [
        "src/wire.ts",
        "src/hostname-guard.ts",
        "src/library.ts",
        "src/transport.ts",
        "src/session.ts",
      ]) {
        expect(lazyInputs).toContain(held);
      }
      const versionOf = (name: string): string => {
        const input = lazyInputs.find((candidate) => candidate.includes(`node_modules/${name}/`));
        if (input === undefined) throw new Error(`the driver chunk holds no ${name}`);
        const directory = input.slice(0, input.indexOf(`node_modules/${name}/`) + `node_modules/${name}`.length);
        return (JSON.parse(readFileSync(path.join(PACKAGE, directory, "package.json"), "utf8")) as { version: string })
          .version;
      };
      expect([versionOf("node-opcua-client"), versionOf("node-opcua-certificate-manager")]).toEqual([
        OPCUA_VERSION,
        OPCUA_VERSION,
      ]);
      expect(versionOf("node-opcua-transport")).toBe(TRANSPORT_VERSION);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the entry, its chunks and the notices and nothing else",
    () => {
      const written = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(out, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .sort();
      const chunks = written.filter((file) => /^dist\/chunks\/[^/]+\.mjs$/.test(file));
      expect(chunks.length).toBeGreaterThan(0);
      expect(written.filter((file) => !chunks.includes(file))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      // The entry reaches the driver's chunk by one literal relative import(), and loads no module by a computed name.
      const entryText = readFileSync(path.join(out, "dist", "index.mjs"), "utf8");
      expect(entryText.match(/\bimport\(\s*"\.\/chunks\/wire-[^"]+\.mjs"\s*\)/g)).toHaveLength(1);
      expect(entryText.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
    },
    BUILD_BOUND_MS,
  );

  test(
    "the real build holds no module standing in for proper-lockfile, so every module of its closure evaluates",
    () => {
      expect(Object.keys(built.inputs).filter((input) => input.includes("proper-lockfile"))).toEqual([]);
      expect(Object.keys(built.outputs).filter((output) => output.includes("proper-lockfile"))).toEqual([]);
      expect(Object.keys(built.inputs)).toContain("../../node_modules/@ster5/global-mutex/dist/index.mjs");
    },
    BUILD_BOUND_MS,
  );

  test(
    "no output of the real build loads at run time what Studio's lock cannot record",
    () => {
      expect(() => refuseRuntimeLoads(built, PACKAGE)).not.toThrow();
      const chunks = Object.keys(built.outputs).filter((output) => output.endsWith(".mjs"));
      expect(chunks.length).toBeGreaterThan(1);
      for (const output of chunks) {
        expect(readFileSync(path.resolve(PACKAGE, output), "utf8")).not.toContain("typeof require");
      }
    },
    BUILD_BOUND_MS,
  );

  test(
    "the real build's notices name every package the bundle carries, and those are the driver's set",
    () => {
      const text = readFileSync(path.join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
      const named = text
        .split(`\n${"-".repeat(80)}\n`)
        .slice(1)
        .map((entry) => (entry.split("\n")[0] ?? "").replace(/@[^@]+ \([^)]*\)$/, ""));
      // A package the install holds at several versions is named once per version the bundle carries.
      expect([...new Set(named)]).toEqual([...DRIVER_PACKAGES].sort());
    },
    BUILD_BOUND_MS,
  );
});
