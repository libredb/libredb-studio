/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the session's open imports that holds mongodb 7.10.0 exactly and the packages it brings, the
 * wire and the session, with the driver's seven optional peer loads rewritten, and the notices of every bundled
 * package.
 *
 * Each of the build's metafile checks is held here on planted metafiles, shaped as esbuild's split build writes them
 * (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what
 * it refuses fails a test. The rules that read the outputs' text write planted outputs beside their metafile. The exact
 * rewrites of driver text are held on planted text and on the installed driver's own deps.js, which is also run with
 * its rewrites applied. The CLI's argument refusals run `node build.mjs` itself in a child, since they end its process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildPackage,
  DRIVER_PACKAGES,
  exactRewrites,
  MONGODB_VERSION,
  OPTIONAL_PEER_ABSENT,
  OPTIONAL_PEERS,
  refuseBareImports,
  refuseDependencies,
  refuseDirname,
  refuseEntryClosure,
  refuseRuntimeLoads,
  requireDriverChunk,
  requireReadOnlyModules,
  requireRewrittenInputs,
  rewriteExactly,
  USAGE,
} from "../../build-steps.mjs";
import { isSdkInput, renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

type Edge = { path: string; kind: string; external?: boolean; original?: string };
type Planted = {
  inputs: Record<string, { imports?: Edge[] }>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, { bytesInOutput?: number }>; entryPoint?: string }>;
};

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const WIRE = "dist/chunks/wire-WIRE.mjs";

/** Each package's inputs in a planted bundle: the driver's entry and its rewritten deps.js, one module of the others. */
function inputsOfPackage(name: string): string[] {
  if (name === "mongodb") {
    return ["lib/index.js", "lib/deps.js", "package.json"].map((file) => packageInput(name, file));
  }
  return [packageInput(name)];
}

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the wire chunk dynamically; the wire chunk holds the wire, the session and every driver package, each input with
 * bytes in the output. `entryInputs`, `wireInputs` and `wirePackages` change one side.
 */
function planted(
  options: { entryInputs?: string[]; wireInputs?: string[]; wirePackages?: readonly string[] } = {},
): Planted {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/agent-read.ts", "src/agent-boundary.ts"];
  const wireInputs = options.wireInputs ?? ["src/wire.ts", "src/session.ts"];
  const packages = (options.wirePackages ?? DRIVER_PACKAGES).flatMap(inputsOfPackage);
  const wireAll = [...wireInputs, ...packages];
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, { bytesInOutput: 10 }]));
  return {
    inputs: Object.fromEntries([...entryInputs, ...wireAll].map((input) => [input, {}])),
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

/** A working directory whose `pkg` reads `node_modules/mongodb/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "mongodb-build-"));
  scratch.push(working);
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(path.join(working, "node_modules", "mongodb"), { recursive: true });
  writeFileSync(
    path.join(working, "node_modules", "mongodb", "package.json"),
    JSON.stringify({ name: "mongodb", version }),
  );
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

/** The directory of the mongodb the workspace installs, which the package's build bundles. */
const MONGODB = path.dirname(Bun.resolveSync("mongodb/package.json", PACKAGE));

describe("the build's checks", () => {
  test("mongodb in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const driver = packageInput("mongodb", "lib/index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", driver] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${driver} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("bson")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("bson")} (in ${SHARED})`);
  });

  test("a driver chunk without mongodb 7.10.0 exactly, or without the wire and the session, fails the build", () => {
    // The real package.json of mongodb, read from the repository's node_modules beside the package.
    expect(MONGODB_VERSION).toBe("7.10.0");
    expect(requireDriverChunk(planted(), ENTRY)).toBe(WIRE);
    expect(requireDriverChunk(relocated(), ENTRY, installWith(MONGODB_VERSION))).toBe(WIRE);
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith("7.8.0"))).toThrow(
      `The driver chunk ${WIRE} holds mongodb 7.8.0, where the package is measured against 7.10.0 exactly.`,
    );
    // Two copies of mongodb is no version at all.
    const twice = planted();
    twice.outputs[WIRE].inputs["../../node_modules/x/node_modules/mongodb/lib/index.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${WIRE} holds 2 copies of mongodb, where it must hold exactly one.`,
    );
    // The wire and the session load only with the driver.
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/wire.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/session.ts: the wire and the session load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ wireInputs: [] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/wire.ts and src/session.ts:`,
    );
    // mongodb reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: WIRE, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold mongodb; it is held by ${WIRE}.`,
    );
    expect(() => requireDriverChunk(planted({ wirePackages: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("a package outside the bundled ten fails the build, naming it", () => {
    expect(DRIVER_PACKAGES).toEqual([
      "@mongodb-js/saslprep",
      "bson",
      "memory-pager",
      "mongodb",
      "mongodb-connection-string-url",
      "punycode",
      "sparse-bitfield",
      "tr46",
      "webidl-conversions",
      "whatwg-url",
    ]);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    // An optional peer the build rewrites away, were an install to hold it and the rewrite to miss it.
    for (const name of ["kerberos", "socks"]) {
      expect(() => refuseDependencies({ inputs: { ...planted().inputs, [packageInput(name)]: {} } })).toThrow(
        `The bundle would carry ${name}, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.`,
      );
    }
    expect(() =>
      refuseDependencies(planted({ wirePackages: DRIVER_PACKAGES.filter((name) => name !== "bson") })),
    ).toThrow("The bundle would no longer carry bson.");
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
    bare.outputs[WIRE].imports.push({ path: "kerberos", kind: "require-call", external: true });
    expect(() => refuseBareImports(bare)).toThrow(
      `The bundle would import kerberos (in ${WIRE}), which is neither one of its own chunks nor a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
  });

  test("a bundle without the agent's bounded read or the read-only proof fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() => requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/agent-read.ts"] }))).toThrow(
      "The bundle would not carry src/agent-boundary.ts: the agent's bounded read of one command envelope and the read-only proof keep the agent's every command a read by a user the server proves holds no write, so the bundle must carry both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/agent-read.ts and src/agent-boundary.ts:",
    );
  });

  test("each optional peer load is rewritten exactly once, or the build fails naming the file", () => {
    // The seven optional peers of mongodb 7.10.0, each loaded once by deps.js, each load replaced by an expression that
    // throws.
    expect(OPTIONAL_PEERS).toEqual([
      "kerberos",
      "@mongodb-js/zstd",
      "@aws-sdk/credential-providers",
      "gcp-metadata",
      "snappy",
      "socks",
      "mongodb-client-encryption",
    ]);
    const rewrites = exactRewrites();
    expect(rewrites.map(({ file, from, to }) => ({ file, from, to }))).toEqual(
      OPTIONAL_PEERS.map((name) => ({
        file: "mongodb/lib/deps.js",
        from: `require('${name}')`,
        to: OPTIONAL_PEER_ABSENT(name),
      })),
    );
    expect(OPTIONAL_PEER_ABSENT("kerberos")).toBe(
      `(() => { throw new Error("Cannot find module 'kerberos': @libredb/provider-mongodb bundles none of the driver's optional peer dependencies."); })()`,
    );
    const installedFile = path.join(MONGODB, "lib", "deps.js");
    const installed = readFileSync(installedFile, "utf8");
    for (const rewrite of rewrites) {
      const file = `/somewhere/node_modules/${rewrite.file}`;
      expect(rewriteExactly(`a;\n${rewrite.from}\nb;\n`, rewrite, file)).toBe(`a;\n${rewrite.to}\nb;\n`);
      expect(() => rewriteExactly("a;\nb;\n", rewrite, file)).toThrow(
        `${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 0 times`,
      );
      expect(() => rewriteExactly(`${rewrite.from}${rewrite.from}`, rewrite, file)).toThrow(
        `${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 2 times`,
      );
      // The installed driver holds each text exactly once, so the build's rewrite applies to it.
      expect({ from: rewrite.from, found: installed.split(rewrite.from).length - 1 }).toEqual({
        from: rewrite.from,
        found: 1,
      });
    }
    // Applied in order, the rewrites leave deps.js no load of a package outside the driver: its one other require is
    // of its own error module, and its one of a built-in, zlib, which the build turns into an import.
    const rewritten = rewrites.reduce((text, rewrite) => rewriteExactly(text, rewrite, installedFile), installed);
    expect([...rewritten.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((match) => match[2])).toEqual([
      "zlib",
      "./error",
    ]);
    // A rewrite whose file the bundle no longer takes was applied nowhere, which fails the build too.
    expect(() => requireRewrittenInputs(planted())).not.toThrow();
    const withoutDeps = planted();
    delete withoutDeps.inputs[packageInput("mongodb", "lib/deps.js")];
    expect(() => requireRewrittenInputs(withoutDeps)).toThrow(
      "The rewrite of mongodb/lib/deps.js must apply to exactly one input of the bundle, and applies to 0.",
    );
  });

  test("each rewritten optional peer answers the driver's own missing-dependency error naming it", () => {
    // The installed deps.js with the build's rewrites, run as CommonJS against the installed driver's own modules: a
    // peer the bundle cannot load answers as one Studio's install lacks, a MongoMissingDependencyError naming it.
    const installedFile = path.join(MONGODB, "lib", "deps.js");
    const rewritten = exactRewrites().reduce(
      (text, rewrite) => rewriteExactly(text, rewrite, installedFile),
      readFileSync(installedFile, "utf8"),
    );
    const requireFromDriver = createRequire(installedFile);
    const loaded: Record<string, () => unknown> = {};
    new Function("exports", "require", rewritten)(loaded, requireFromDriver);
    const { MongoMissingDependencyError } = requireFromDriver("./error") as {
      MongoMissingDependencyError: new (...args: never[]) => Error;
    };
    const answers: [string, () => unknown][] = [
      ["kerberos", loaded.getKerberos as () => unknown],
      ["@aws-sdk/credential-providers", loaded.getAwsCredentialProvider as () => unknown],
      ["gcp-metadata", loaded.getGcpMetadata as () => unknown],
      ["snappy", loaded.getSnappy as () => unknown],
      ["socks", loaded.getSocks as () => unknown],
      ["mongodb-client-encryption", loaded.getMongoDBClientEncryption as () => unknown],
    ];
    for (const [name, get] of answers) {
      const { kModuleError } = get() as { kModuleError: Error & { cause?: Error } };
      expect(kModuleError).toBeInstanceOf(MongoMissingDependencyError);
      expect(kModuleError.message).toContain(`\`${name}\` not found`);
      expect(kModuleError.cause?.message).toBe(
        `Cannot find module '${name}': @libredb/provider-mongodb bundles none of the driver's optional peer dependencies.`,
      );
    }
    // zstd is Node.js's own where the runtime has it, which every runtime the package supports does; the bundled
    // peer is read only where it does not.
    expect(typeof (loaded.getZstdLibrary as () => { compress: unknown })().compress).toBe("function");
  });

  test("a __dirname left in any output fails the build", () => {
    const working = mkdtempSync(path.join(tmpdir(), "mongodb-dirname-"));
    scratch.push(working);
    mkdirSync(path.join(working, "dist", "chunks"), { recursive: true });
    const clean = "dist/index.mjs";
    const reading = "dist/chunks/reading.mjs";
    writeFileSync(path.join(working, clean), 'const dirname = "x";\nexport { dirname };\n');
    writeFileSync(
      path.join(working, reading),
      ["const a = 1;", 'const b = resolve(__dirname, "..");', "const c = __filename;", "export { a, b, c };"].join(
        "\n",
      ),
    );
    const outputs = { [clean]: { imports: [], inputs: {} }, [reading]: { imports: [], inputs: {} } };
    expect(() => refuseDirname({ outputs: { [clean]: outputs[clean] } }, working)).not.toThrow();
    expect(() => refuseDirname({ outputs }, working)).toThrow(
      `The bundle would read the script directory, which an ES module has no binding for: ${reading} line 2 reads __dirname, ${reading} line 3 reads __filename.`,
    );
  });

  test("a read of require other than a call with a string fails the build", () => {
    const working = mkdtempSync(path.join(tmpdir(), "mongodb-loads-"));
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
    writeFileSync(
      path.join(working, loading),
      [
        'import a from "node:fs";',
        "const b = typeof require;",
        "const { createRequire: c } = a;",
        'module.require("x");',
        "require(b);",
        "await import(b);",
        "export { c };",
      ].join("\n"),
    );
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
  });
});

describe("the notices", () => {
  test("the notices name the ten bundled packages with their licences", () => {
    // The ten as the build reads them, each from the install beside the package.
    const metafile = { inputs: Object.fromEntries(DRIVER_PACKAGES.map((name) => [packageInput(name), {}])) };
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-mongodb", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-mongodb\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    expect(titles).toEqual([
      "@mongodb-js/saslprep@1.5.0 (MIT)",
      "bson@7.3.4 (Apache-2.0)",
      "memory-pager@1.5.0 (MIT)",
      "mongodb@7.10.0 (Apache-2.0)",
      "mongodb-connection-string-url@7.0.2 (Apache-2.0)",
      "punycode@2.3.1 (MIT)",
      "sparse-bitfield@3.0.3 (MIT)",
      "tr46@5.1.1 (MIT)",
      "webidl-conversions@7.0.0 (BSD-2-Clause)",
      "whatwg-url@14.2.0 (MIT)",
    ]);
    expect(text).toContain("\nLICENSE.md:\n\n");
    // A package outside the allowlist is refused by name.
    const working = mkdtempSync(path.join(tmpdir(), "mongodb-notices-"));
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
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "mongodb-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "mongodb-build-unused"), "--minify"],
    ],
  ])(
    "a relative output directory prints the usage and exits 2: %s",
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

/** The real build takes a few seconds; each test that waits on it carries an explicit bound. */
const BUILD_BOUND_MS = 120_000;

describe("the real build", () => {
  let working = "";
  let out = "";
  let built: Planted = { inputs: {}, outputs: {} };

  beforeAll(async () => {
    working = mkdtempSync(path.join(tmpdir(), "mongodb-real-build-"));
    out = path.join(working, "out");
    await buildPackage({ outdir: out, metafile: path.join(working, "meta.json") });
    built = JSON.parse(readFileSync(path.join(working, "meta.json"), "utf8")) as Planted;
  }, BUILD_BOUND_MS);

  afterAll(() => rmSync(working, { recursive: true, force: true }));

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

  /** The entry's output, its static closure, and the outputs only its one dynamic import reaches. */
  function closures(): { readonly statics: Set<string>; readonly lazy: string[] } {
    const entry = Object.keys(built.outputs).find((output) => built.outputs[output]?.entryPoint === "src/index.ts");
    if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
    const statics = reached([entry], "import-statement");
    const dynamics = [...statics].flatMap((output) =>
      (built.outputs[output]?.imports ?? []).filter((edge) => edge.kind === "dynamic-import").map((edge) => edge.path),
    );
    expect(new Set(dynamics).size).toBe(1);
    return { statics, lazy: [...reached(dynamics, "import-statement")].filter((output) => !statics.has(output)) };
  }

  test(
    "the entry's static closure holds the record and no driver, and the one lazy chunk holds mongodb 7.10.0 with the wire and the session",
    () => {
      const { statics, lazy } = closures();
      const entryInputs = [...statics].flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(entryInputs).toContain("src/agent-request.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(entryInputs.filter((input) => /src\/(wire|session|extended-json|values)\.ts$/.test(input))).toEqual([]);
      const lazyInputs = lazy.flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      for (const held of ["src/wire.ts", "src/session.ts"]) expect(lazyInputs).toContain(held);
      // The bundle holds the agent's bounded read and the read-only proof the read-only open runs.
      for (const held of ["src/agent-read.ts", "src/agent-boundary.ts"]) {
        expect([...entryInputs, ...lazyInputs]).toContain(held);
      }
      // The mongodb the chunk holds, read from the package.json of the directory its inputs name.
      const driverInput = lazyInputs.find((input) => input.includes("node_modules/mongodb/"));
      if (driverInput === undefined) throw new Error("the driver chunk holds no mongodb module");
      const directory = driverInput.slice(
        0,
        driverInput.indexOf("node_modules/mongodb/") + "node_modules/mongodb".length,
      );
      const mongodb = JSON.parse(readFileSync(path.join(PACKAGE, directory, "package.json"), "utf8")) as {
        version: string;
      };
      expect(mongodb.version).toBe(MONGODB_VERSION);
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
      expect(new Set(entryText.match(/\bimport\(\s*"\.\/chunks\/[^"]+\.mjs"\s*\)/g)).size).toBe(1);
      expect(entryText.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
    },
    BUILD_BOUND_MS,
  );

  test(
    "the driver chunk carries each optional peer's load rewritten to the throw that names it, and no require of one",
    () => {
      const { lazy } = closures();
      // A metafile output path is relative to the build's working directory, the package (esbuild's absWorkingDir).
      const text = lazy.map((output) => readFileSync(path.resolve(PACKAGE, output), "utf8")).join("\n");
      for (const name of OPTIONAL_PEERS) {
        const message = `Cannot find module '${name}': @libredb/provider-mongodb bundles none of the driver's optional peer dependencies.`;
        expect([name, text.split(JSON.stringify(message)).length - 1]).toEqual([name, 1]);
        expect([name, text.includes(`require("${name}")`) || text.includes(`require('${name}')`)]).toEqual([
          name,
          false,
        ]);
      }
    },
    BUILD_BOUND_MS,
  );
});
