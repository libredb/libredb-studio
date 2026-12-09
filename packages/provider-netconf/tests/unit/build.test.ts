/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the session's open imports that holds ssh2 1.17.0 exactly with the four packages it brings,
 * the dial and the node port, with no native binding and with the notices of every bundled package.
 *
 * Each of the build's metafile checks is held here on planted metafiles, shaped as esbuild's split build writes them
 * (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what
 * it refuses fails a test. The runtime load rule reads the outputs' text, so its test writes planted outputs beside its
 * metafile. The exact rewrites of driver text are held on planted text. The CLI's argument refusals run
 * `node build.mjs` itself in a child, since they end its process.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { transformSync } from "esbuild";
import {
  DRIVER_PACKAGES,
  EXACT_REWRITES,
  NATIVE_STUB_NAMESPACE,
  OPTIONAL_NATIVE_LOADS,
  refuseBareImports,
  refuseDependencies,
  refuseEntryClosure,
  refuseNativeBindings,
  refuseRuntimeLoads,
  refuseUnusedDriverModules,
  requireDriverChunk,
  requireReadOnlyModules,
  requireRewrittenInputs,
  rewriteExactly,
  SSH2_VERSION,
  USAGE,
} from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

type Edge = { path: string; kind: string; external?: boolean; original?: string };
type Planted = {
  inputs: Record<string, { imports?: Edge[] }>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, object>; entryPoint?: string }>;
};

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const WIRE = "dist/chunks/wire-WIRE.mjs";

/** The ssh2 modules a client-only bundle carries, as the metafile names them. */
const SSH2_INPUTS = [
  "lib/client.js",
  "lib/agent.js",
  "lib/Channel.js",
  "lib/utils.js",
  "lib/protocol/Protocol.js",
  "lib/protocol/constants.js",
  "lib/protocol/crypto.js",
  "lib/protocol/crypto/poly1305.js",
  "package.json",
];

/** Each optional native load of ssh2, from the module that makes it, resolved to the build's stub. */
function nativeEdges(): Record<string, { imports: Edge[] }> {
  return Object.fromEntries(
    OPTIONAL_NATIVE_LOADS.map(({ importer, specifier }) => [
      packageInput("ssh2", importer),
      { imports: [{ path: `${NATIVE_STUB_NAMESPACE}:${specifier}`, kind: "require-call", original: specifier }] },
    ]),
  );
}

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the wire chunk dynamically; the wire chunk holds the wire, the dial, the node port and every driver package, and the
 * two native stubs. `entryInputs`, `wireInputs` and `wirePackages` change one side.
 */
function planted(
  options: { entryInputs?: string[]; wireInputs?: string[]; wirePackages?: readonly string[] } = {},
): Planted {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/requests.ts", "src/agent-client.ts"];
  const wireInputs = options.wireInputs ?? ["src/wire.ts", "src/dial.ts", "src/node-ports.ts"];
  const packages = (options.wirePackages ?? DRIVER_PACKAGES).flatMap((name) =>
    name === "ssh2"
      ? SSH2_INPUTS.map((file) => packageInput(name, file))
      : [packageInput(name, name === "tweetnacl" ? "nacl-fast.js" : "index.js")],
  );
  const stubs = OPTIONAL_NATIVE_LOADS.map(({ specifier }) => `${NATIVE_STUB_NAMESPACE}:${specifier}`);
  const wireAll = [...wireInputs, ...packages, ...stubs];
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, {}]));
  const edges = (options.wirePackages ?? DRIVER_PACKAGES).includes("ssh2") ? nativeEdges() : {};
  return {
    inputs: { ...record([...entryInputs, ...wireAll]), ...edges },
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

/** A working directory whose `pkg` reads `node_modules/ssh2/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "netconf-build-"));
  scratch.push(working);
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(path.join(working, "node_modules", "ssh2"), { recursive: true });
  writeFileSync(path.join(working, "node_modules", "ssh2", "package.json"), JSON.stringify({ name: "ssh2", version }));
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
  test("a native binding in the metafile fails the build, naming it", () => {
    expect(() => refuseNativeBindings(planted())).not.toThrow();
    // A compiled addon taken as an input, wherever it comes from.
    const addon = packageInput("ssh2", "lib/protocol/crypto/build/Release/sshcrypto.node");
    const withAddon = planted();
    withAddon.inputs[addon] = {};
    expect(() => refuseNativeBindings(withAddon)).toThrow(
      `The bundle would carry a native binding, which it cannot load: ${addon}. ssh2's optional native loads resolve to the build's stub, so the pure JavaScript path is the one taken.`,
    );
    // cpu-features and nan are the native half of ssh2's optional dependencies, whatever file of theirs is taken.
    for (const name of ["cpu-features", "nan"]) {
      const withNative = planted();
      withNative.inputs[packageInput(name, "lib/index.js")] = {};
      expect(() => refuseNativeBindings(withNative)).toThrow(
        `The bundle would carry a native binding, which it cannot load: ${packageInput(name, "lib/index.js")}.`,
      );
    }
  });

  test("an optional native load resolved to anything but the build's stub, or not exactly once, fails the build", () => {
    const [crypto, cpu] = OPTIONAL_NATIVE_LOADS;
    if (crypto === undefined || cpu === undefined) throw new Error("ssh2 makes two optional native loads");
    expect(OPTIONAL_NATIVE_LOADS).toEqual([
      { importer: "lib/protocol/crypto.js", specifier: "./crypto/build/Release/sshcrypto.node" },
      { importer: "lib/protocol/constants.js", specifier: "cpu-features" },
    ]);
    // Resolved to the file itself rather than the stub.
    const toFile = planted();
    toFile.inputs[packageInput("ssh2", crypto.importer)] = {
      imports: [{ path: packageInput("cpu-features", "lib/index.js"), kind: "require-call", original: cpu.specifier }],
    };
    expect(() => refuseNativeBindings(toFile)).toThrow(
      `ssh2's optional native load ${JSON.stringify(crypto.specifier)} must be resolved exactly once, from ${crypto.importer}, to the build's stub; it is resolved 0 times.`,
    );
    // Not resolved at all: the module that makes it is not in the bundle.
    const absent = planted();
    delete absent.inputs[packageInput("ssh2", cpu.importer)];
    expect(() => refuseNativeBindings(absent)).toThrow(
      `ssh2's optional native load ${JSON.stringify(cpu.specifier)} must be resolved exactly once, from ${cpu.importer}, to the build's stub; it is resolved 0 times.`,
    );
    // Resolved twice, once from another module.
    const twice = planted();
    twice.inputs[packageInput("ssh2", "lib/utils.js")] = {
      imports: [{ path: `${NATIVE_STUB_NAMESPACE}:${cpu.specifier}`, kind: "require-call", original: cpu.specifier }],
    };
    expect(() => refuseNativeBindings(twice)).toThrow("it is resolved 2 times.");
  });

  test("ssh2's server, HTTP agents or key generator in the metafile fails the build", () => {
    expect(() => refuseUnusedDriverModules(planted())).not.toThrow();
    for (const file of ["lib/index.js", "lib/server.js", "lib/http-agents.js", "lib/keygen.js"]) {
      const wide = planted();
      wide.inputs[packageInput("ssh2", file)] = {};
      expect(() => refuseUnusedDriverModules(wide)).toThrow(
        `The bundle would carry ${packageInput("ssh2", file)}, which the package never calls: it imports ssh2's client alone (ssh2/lib/client.js), so the bundle carries no SSH server, HTTP agent or key generator.`,
      );
    }
  });

  test("ssh2 in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const client = packageInput("ssh2", "lib/client.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", client] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${client} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("asn1")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("asn1")} (in ${SHARED})`);
  });

  test("a driver chunk without ssh2 1.17.0 exactly, or without the dial, fails the build", () => {
    // The real package.json of ssh2, read from the repository's node_modules beside the package.
    expect(SSH2_VERSION).toBe("1.17.0");
    expect(() => requireDriverChunk(planted(), ENTRY)).not.toThrow();
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith(SSH2_VERSION))).not.toThrow();
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith("1.17.1"))).toThrow(
      `The driver chunk ${WIRE} holds ssh2 1.17.1, where the package is measured against 1.17.0 exactly.`,
    );
    // Two copies of ssh2 is no version at all.
    const twice = planted();
    twice.outputs[WIRE].inputs["../../node_modules/x/node_modules/ssh2/lib/client.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${WIRE} holds 2 copies of ssh2, where it must hold exactly one.`,
    );
    // The dial, the node port and the wire load only with the driver.
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/wire.ts", "src/node-ports.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/dial.ts: the wire, the node port and the dial load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/dial.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/wire.ts and src/node-ports.ts:`,
    );
    // ssh2 reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: WIRE, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold ssh2; it is held by ${WIRE}.`,
    );
    expect(() => requireDriverChunk(planted({ wirePackages: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("a package outside the reviewed five fails the build, naming it", () => {
    expect(DRIVER_PACKAGES).toEqual(["asn1", "bcrypt-pbkdf", "safer-buffer", "ssh2", "tweetnacl"]);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    expect(() => refuseDependencies({ inputs: { ...planted().inputs, [packageInput("cpu-features")]: {} } })).toThrow(
      "The bundle would carry cpu-features, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() =>
      refuseDependencies(planted({ wirePackages: DRIVER_PACKAGES.filter((name) => name !== "tweetnacl") })),
    ).toThrow("The bundle would no longer carry tweetnacl.");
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
    bare.outputs[WIRE].imports.push({ path: "cpu-features", kind: "require-call", external: true });
    expect(() => refuseBareImports(bare)).toThrow(
      `The bundle would import cpu-features (in ${WIRE}), which is neither one of its own chunks nor a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
  });

  test("a bundle without the request builder or the agent's closed client fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() => requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/requests.ts"] }))).toThrow(
      "The bundle would not carry src/agent-client.ts: the request builder, which writes four reads and a close and nothing else, and the agent's closed client keep every request a read, so the bundle must carry both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/requests.ts and src/agent-client.ts:",
    );
  });

  test("an exact rewrite whose text is absent or repeated fails the build, naming the file", () => {
    // The three rewrites, each of one file: tweetnacl's test for a CommonJS require, and ssh2's two reads of the
    // script directory, which an ES module has no `__dirname` for.
    expect(EXACT_REWRITES.map(({ file, from, to }) => ({ file, from, to }))).toEqual([
      {
        file: "tweetnacl/nacl-fast.js",
        from: "} else if (typeof require !== 'undefined') {",
        to: "} else if (true) {",
      },
      { file: "ssh2/lib/protocol/crypto/poly1305.js", from: '__dirname+"/"', to: '"/"' },
      {
        file: "ssh2/lib/agent.js",
        from: "const EXEPATH = resolve(__dirname, '..', 'util/pagent.exe');",
        to: "const EXEPATH = null;",
      },
    ]);
    for (const rewrite of EXACT_REWRITES) {
      const file = `/somewhere/node_modules/${rewrite.file}`;
      expect(rewriteExactly(`a;\n${rewrite.from}\nb;\n`, rewrite, file)).toBe(`a;\n${rewrite.to}\nb;\n`);
      expect(() => rewriteExactly("a;\nb;\n", rewrite, file)).toThrow(
        `${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 0 times`,
      );
      expect(() => rewriteExactly(`${rewrite.from}${rewrite.from}`, rewrite, file)).toThrow(
        `${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 2 times`,
      );
    }
    // A rewrite whose file the bundle no longer takes was applied nowhere, which fails the build too.
    expect(() => requireRewrittenInputs(planted())).not.toThrow();
    const withoutAgent = planted();
    delete withoutAgent.inputs[packageInput("ssh2", "lib/agent.js")];
    expect(() => requireRewrittenInputs(withoutAgent)).toThrow(
      "The rewrite of ssh2/lib/agent.js must apply to exactly one input of the bundle, and applies to 0.",
    );
  });

  test("a read of require other than a call with a string fails the build", () => {
    const working = mkdtempSync(path.join(tmpdir(), "netconf-loads-"));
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
    // tweetnacl's test as esbuild's shim answers it, and the forms Studio's lock names besides.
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
  test("the notices name the five bundled packages with their licences", () => {
    // The five as the build reads them, each from the install beside the package. ssh2 states its licence in npm's
    // legacy `licenses` array, which the notices read as the VS Code extension's notices do.
    const metafile = { inputs: Object.fromEntries(DRIVER_PACKAGES.map((name) => [packageInput(name), {}])) };
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-netconf", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-netconf\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    expect(titles).toEqual([
      "asn1@0.2.6 (MIT)",
      "bcrypt-pbkdf@1.0.2 (BSD-3-Clause)",
      "safer-buffer@2.1.2 (MIT)",
      "ssh2@1.17.0 (MIT)",
      "tweetnacl@0.14.5 (Unlicense)",
    ]);
    expect(text).toContain("\nLICENSE:\n\nCopyright Brian White. All rights reserved.");
    // A package outside the allowlist is refused by name, in either licence field.
    const working = mkdtempSync(path.join(tmpdir(), "netconf-notices-"));
    scratch.push(working);
    for (const [name, field] of [
      ["copyleft", { license: "GPL-3.0-only" }],
      ["legacy", { licenses: [{ type: "GPL-2.0", url: "https://example.invalid/" }] }],
    ] as const) {
      mkdirSync(path.join(working, "node_modules", name), { recursive: true });
      writeFileSync(
        path.join(working, "node_modules", name, "package.json"),
        JSON.stringify({ name, version: "1.0.0", ...field }),
      );
    }
    expect(() =>
      renderNotices({ inputs: { "node_modules/copyleft/index.js": {} } }, working, { name: "x", license: "MIT" }),
    ).toThrow('copyleft@1.0.0 is licensed "GPL-3.0-only", which is not on LICENSE_ALLOWLIST in notices.mjs.');
    expect(() =>
      renderNotices({ inputs: { "node_modules/legacy/index.js": {} } }, working, { name: "x", license: "MIT" }),
    ).toThrow('legacy@1.0.0 is licensed "GPL-2.0", which is not on LICENSE_ALLOWLIST in notices.mjs.');
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "netconf-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "netconf-build-unused"), "--minify"],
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
