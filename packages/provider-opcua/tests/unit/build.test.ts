/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the session's open imports that holds node-opcua-client and node-opcua-certificate-manager
 * 2.187.26 and node-opcua-transport 2.187.19 exactly, the hostname guard, the library bridge and the egress transport,
 * with the notices of every bundled package.
 *
 * Each of the build's five metafile checks is held here on planted metafiles, shaped as esbuild's split build writes
 * them (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing
 * what it refuses fails a test. The CLI's argument refusals run `node build.mjs` itself in a child, since they end its
 * process.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  DRIVER_PACKAGES,
  OPCUA_VERSION,
  PROPER_LOCKFILE_REFUSAL,
  properLockfileRefused,
  refuseBareImports,
  refuseDependencies,
  refuseEntryClosure,
  requireDriverChunk,
  requireReadOnlyModules,
  TRANSPORT_VERSION,
  USAGE,
} from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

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
  const entryInputs = options.entryInputs ?? [
    "src/index.ts",
    "src/provider.ts",
    "src/client.ts",
    "src/read-request.ts",
  ];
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

  test("a bundle without the eight-service seam, the library bridge or the read request proof fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() => requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/client.ts"] }))).toThrow(
      "The bundle would not carry src/read-request.ts: the eight read services, the only bridge to the library and the console's read request keep every request a read, so the bundle must carry all three.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/client.ts and src/library.ts and src/read-request.ts:",
    );
  });

  test("proper-lockfile resolves to a module that refuses to load, so the certificate manager's lock takes its native provider", async () => {
    // The certificate manager's lock imports proper-lockfile in a try and takes its native lock when the import
    // rejects; a bundle of that shape, built with the plugin, rejects with the plugin's sentence and keeps no bare
    // import of the name.
    const working = mkdtempSync(path.join(tmpdir(), "opcua-lockfile-"));
    scratch.push(working);
    writeFileSync(
      path.join(working, "entry.mjs"),
      'export async function provider() {\n  try {\n    await import("proper-lockfile");\n    return "proper-lockfile";\n  } catch (error) {\n    return `native: ${error.message}`;\n  }\n}\n',
    );
    const result = await build({
      absWorkingDir: working,
      entryPoints: ["entry.mjs"],
      bundle: true,
      format: "esm",
      platform: "node",
      splitting: true,
      outdir: path.join(working, "out"),
      outExtension: { ".js": ".mjs" },
      plugins: [properLockfileRefused],
      metafile: true,
      logLevel: "silent",
    });
    expect(() => refuseBareImports(result.metafile)).not.toThrow();
    const built = (await import(pathToFileURL(path.join(working, "out", "entry.mjs")).href)) as {
      provider(): Promise<string>;
    };
    expect(await built.provider()).toBe(`native: ${PROPER_LOCKFILE_REFUSAL}`);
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
