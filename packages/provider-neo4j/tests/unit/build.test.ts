/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the session's open imports that holds neo4j-driver-lite 6.2.0 exactly with the two packages
 * it brings, the wire and the Bolt client, with the notices of every bundled package.
 *
 * Each of the build's metafile checks is held here on planted metafiles, shaped as esbuild's split build writes them
 * (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what
 * it refuses fails a test. The runtime load rule reads the outputs' text, so its test writes planted outputs beside its
 * metafile. The CLI's argument refusals run `node build.mjs` itself in a child, since they end its process. The real
 * build runs once, and its titles hold the entry's closure and what the build writes.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { transformSync } from "esbuild";
import {
  buildPackage,
  DRIVER_PACKAGES,
  NEO4J_DRIVER_VERSION,
  refuseBareImports,
  refuseDependencies,
  refuseEntryClosure,
  refuseRuntimeLoads,
  requireDriverChunk,
  requireReadOnlyModules,
  USAGE,
} from "../../build-steps.mjs";
import { isSdkInput, renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "lib/index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

type Edge = { path: string; kind: string; external?: boolean };
type Planted = {
  inputs: Record<string, object>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, object>; entryPoint?: string }>;
};

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const WIRE = "dist/chunks/wire-WIRE.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules, the read policy and the statement gate,
 * and imports the shared chunk statically and the wire chunk dynamically; the wire chunk holds the wire, the Bolt
 * client and every driver package. `entryInputs`, `wireInputs` and `wirePackages` change one side.
 */
function planted(
  options: { entryInputs?: string[]; wireInputs?: string[]; wirePackages?: readonly string[] } = {},
): Planted {
  const entryInputs = options.entryInputs ?? [
    "src/index.ts",
    "src/provider.ts",
    "src/read-policy.ts",
    "src/statement-gate.ts",
  ];
  const wireInputs = options.wireInputs ?? ["src/wire.ts", "src/bolt-client.ts", "src/record-values.ts"];
  const packages = (options.wirePackages ?? DRIVER_PACKAGES).map((name) => packageInput(name));
  const wireAll = [...wireInputs, ...packages];
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, {}]));
  return {
    inputs: record([...entryInputs, ...wireAll]),
    outputs: {
      [ENTRY]: {
        entryPoint: "src/index.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: WIRE, kind: "dynamic-import" },
          { path: "node:crypto", kind: "import-statement", external: true },
        ],
        inputs: record(entryInputs),
      },
      [SHARED]: { imports: [], inputs: {} },
      [WIRE]: {
        entryPoint: "src/wire.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: "net", kind: "import-statement", external: true },
        ],
        inputs: record(wireAll),
      },
    },
  };
}

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A working directory whose `pkg` reads `node_modules/neo4j-driver-lite/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "neo4j-build-"));
  scratch.push(working);
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  const driver = path.join(working, "node_modules", "neo4j-driver-lite");
  mkdirSync(driver, { recursive: true });
  writeFileSync(path.join(driver, "package.json"), JSON.stringify({ name: "neo4j-driver-lite", version }));
  return path.join(working, "pkg");
}

/** `planted()` with its package inputs one directory up, as `installWith`'s `pkg` reads them. */
function relocated(): Planted {
  const metafile = planted();
  const move = <T>(inputs: Record<string, T>) =>
    Object.fromEntries(Object.entries(inputs).map(([input, value]) => [input.replace("../../", "../"), value]));
  metafile.inputs = move(metafile.inputs);
  for (const output of Object.values(metafile.outputs)) output.inputs = move(output.inputs);
  return metafile;
}

describe("the build's checks", () => {
  test("the driver in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const driver = packageInput("neo4j-driver-lite");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", driver] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${driver} (in ${ENTRY}). Only the chunk the session's open imports may hold the driver.`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("neo4j-driver-core")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("neo4j-driver-core")} (in ${SHARED})`);
  });

  test("a driver chunk without neo4j-driver-lite 6.2.0 exactly, or without the Bolt client, fails the build", () => {
    // The real package.json of neo4j-driver-lite, read from the repository's node_modules beside the package.
    expect(NEO4J_DRIVER_VERSION).toBe("6.2.0");
    expect(() => requireDriverChunk(planted(), ENTRY)).not.toThrow();
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith(NEO4J_DRIVER_VERSION))).not.toThrow();
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith("6.2.1"))).toThrow(
      `The driver chunk ${WIRE} holds neo4j-driver-lite 6.2.1, where the package is measured against 6.2.0 exactly.`,
    );
    // Two copies of the driver is no version at all.
    const twice = planted();
    twice.outputs[WIRE].inputs["../../node_modules/x/node_modules/neo4j-driver-lite/lib/index.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${WIRE} holds 2 copies of neo4j-driver-lite, where it must hold exactly one.`,
    );
    // The wire and the Bolt client load only with the driver.
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/wire.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/bolt-client.ts: the wire and the Bolt client load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/record-values.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/wire.ts and src/bolt-client.ts:`,
    );
    // The driver reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: WIRE, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold neo4j-driver-lite; it is held by ${WIRE}.`,
    );
    expect(() => requireDriverChunk(planted({ wirePackages: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("a package outside the reviewed three fails the build, naming it", () => {
    expect(DRIVER_PACKAGES).toEqual(["neo4j-driver-bolt-connection", "neo4j-driver-core", "neo4j-driver-lite"]);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    expect(() => refuseDependencies({ inputs: { ...planted().inputs, [packageInput("rxjs")]: {} } })).toThrow(
      "The bundle would carry rxjs, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() =>
      refuseDependencies(planted({ wirePackages: DRIVER_PACKAGES.filter((name) => name !== "neo4j-driver-core") })),
    ).toThrow("The bundle would no longer carry neo4j-driver-core.");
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

  test("an import of a bare specifier left in any output fails the build, naming it", () => {
    // `node:crypto` and `net` are built-ins, under `node:` and bare, and every other edge is an output of the bundle.
    expect(() => refuseBareImports(planted())).not.toThrow();
    const bare = planted();
    bare.outputs[WIRE].imports.push({ path: "neo4j-driver-lite", kind: "import-statement", external: true });
    expect(() => refuseBareImports(bare)).toThrow(
      `The bundle would import neo4j-driver-lite (in ${WIRE}), which is neither one of its own chunks nor a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
  });

  test("a bundle without the read policy or the statement gate fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() => requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/read-policy.ts"] }))).toThrow(
      "The bundle would not carry src/statement-gate.ts: the read policy, which refuses every statement that is not a read before anything is sent, and the statement gate, which runs it before every run, keep every statement a read, so the bundle must carry both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/read-policy.ts and src/statement-gate.ts:",
    );
  });

  test("a read of require other than a call with a string fails the build", () => {
    const working = mkdtempSync(path.join(tmpdir(), "neo4j-loads-"));
    scratch.push(working);
    mkdirSync(path.join(working, "dist", "chunks"), { recursive: true });
    const clean = "dist/index.mjs";
    const loading = "dist/chunks/loading.mjs";
    writeFileSync(
      path.join(working, clean),
      [
        'import a from "node:fs";',
        'const b = require("node:path");',
        "const d = { require: 1 };",
        "export { a, b, d };",
      ].join("\n"),
    );
    const loadingText = [
      'import a from "node:fs";',
      "const b = typeof require;",
      "const { createRequire: c } = a;",
      'module.require("x");',
      "require(b);",
      "await import(b);",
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
});

describe("the notices", () => {
  test("the notices name the three bundled packages with their licences", () => {
    // The three as the build reads them, each from the install beside the package.
    const metafile = { inputs: Object.fromEntries(DRIVER_PACKAGES.map((name) => [packageInput(name), {}])) };
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-neo4j", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-neo4j\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    expect(titles).toEqual([
      "neo4j-driver-bolt-connection@6.2.0 (Apache-2.0)",
      "neo4j-driver-core@6.2.0 (Apache-2.0)",
      "neo4j-driver-lite@6.2.0 (Apache-2.0)",
    ]);
    expect(text).toContain("\nLICENSE:\n\n");
    expect(text).toContain("Apache License");
    // A package outside the allowlist is refused by name.
    const working = mkdtempSync(path.join(tmpdir(), "neo4j-notices-"));
    scratch.push(working);
    mkdirSync(path.join(working, "node_modules", "permissive"), { recursive: true });
    writeFileSync(
      path.join(working, "node_modules", "permissive", "package.json"),
      JSON.stringify({ name: "permissive", version: "1.0.0", license: "MIT" }),
    );
    expect(() =>
      renderNotices({ inputs: { "node_modules/permissive/index.js": {} } }, working, { name: "x", license: "MIT" }),
    ).toThrow('permissive@1.0.0 is licensed "MIT", which is not on LICENSE_ALLOWLIST in notices.mjs.');
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "neo4j-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "neo4j-build-unused"), "--minify"],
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
    const working = mkdtempSync(path.join(tmpdir(), "neo4j-real-build-"));
    scratch.push(working);
    out = path.join(working, "out");
    await buildPackage({ outdir: out, metafile: path.join(working, "meta.json") });
    built = JSON.parse(readFileSync(path.join(working, "meta.json"), "utf8")) as Planted;
  }, BUILD_BOUND_MS);

  /** The outputs `starts` reach by edges of `kind`, `starts` among them. */
  function reached(starts: readonly string[], kind: string): Set<string> {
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
    "the entry's static closure holds no driver module and the chunk holds neo4j-driver-lite 6.2.0",
    () => {
      const entry = Object.keys(built.outputs).find((output) => built.outputs[output]?.entryPoint === "src/index.ts");
      if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
      const statics = reached([entry], "import-statement");
      const entryInputs = [...statics].flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(entryInputs.filter((input) => /src\/(wire|bolt-client|record-values|session)\.ts$/.test(input))).toEqual(
        [],
      );
      // The one chunk the entry's closure imports dynamically holds the driver, the wire and the Bolt client.
      const dynamics = [...statics].flatMap((output) =>
        (built.outputs[output]?.imports ?? [])
          .filter((edge) => edge.kind === "dynamic-import")
          .map((edge) => edge.path),
      );
      expect(dynamics).toHaveLength(1);
      const lazy = [...reached(dynamics, "import-statement")].filter((output) => !statics.has(output));
      const lazyInputs = lazy.flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      for (const held of ["src/wire.ts", "src/bolt-client.ts", "src/record-values.ts", "src/session.ts"]) {
        expect(lazyInputs).toContain(held);
      }
      // The driver's version is read from the package.json of the directory its bundled inputs name.
      const marker = "node_modules/neo4j-driver-lite/";
      const driverInput = lazyInputs.find((input) => input.includes(marker));
      if (driverInput === undefined) throw new Error("the driver chunk holds no neo4j-driver-lite module");
      const directory = driverInput.slice(0, driverInput.indexOf(marker) + marker.length);
      const driver = JSON.parse(readFileSync(path.join(PACKAGE, directory, "package.json"), "utf8")) as {
        version: string;
      };
      expect(driver.version).toBe("6.2.0");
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
      expect(entryText.match(/\bimport\(\s*"\.\/chunks\/[^"]+\.mjs"\s*\)/g)).toHaveLength(1);
      expect(entryText.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
    },
    BUILD_BOUND_MS,
  );
});
