/**
 * The package's build, `node build.mjs`: an entry that holds the record and the manifest and loads no driver, and one
 * chunk the session's open imports that holds grpc-js 1.14.7 exactly, proto-loader, protobufjs, apache-arrow, the gRPC
 * client, the connection reader, the generated descriptor and the Arrow decoder, with the notices of every bundled
 * package and of Spark's vendored Spark Connect protos.
 *
 * Each of the build's four metafile checks is held here on planted metafiles, shaped as esbuild's split build writes
 * them (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing
 * what it refuses fails a test. The CLI's argument refusals run `node build.mjs` itself in a child, since they end its
 * process. The real build runs `buildPackage` once into a temporary directory and holds its metafile and its files.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildPackage,
  DRIVER_PACKAGES,
  GRPC_JS_VERSION,
  refuseDependencies,
  refuseEntryClosure,
  requireDriverChunk,
  requireGateModules,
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
 * the wire chunk dynamically; the wire chunk holds the gRPC client, the connection reader, the descriptor, the Arrow
 * decoder and every driver package. `entryInputs`, `wireInputs` and `wirePackages` change one side.
 */
function planted(
  options: {
    entryInputs?: string[];
    wireInputs?: string[];
    wirePackages?: readonly string[];
    grpcJsManifest?: boolean;
  } = {},
): Planted {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/provider.ts"];
  const wireInputs = options.wireInputs ?? [
    "src/wire.ts",
    "src/client.ts",
    "src/grpc-client.ts",
    "src/connection-options.ts",
    "src/proto/descriptor.ts",
    "src/arrow.ts",
    "../provider-sdk/src/grpc/channel.ts",
  ];
  const packages = (options.wirePackages ?? DRIVER_PACKAGES).map((name) => packageInput(name));
  const manifest = options.grpcJsManifest === false ? [] : [packageInput("@grpc/grpc-js", "package.json")];
  const all = [...entryInputs, ...wireInputs, ...packages, ...manifest];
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
        imports: [{ path: SHARED, kind: "import-statement" }],
        inputs: record([...wireInputs, ...packages, ...manifest]),
      },
    },
  };
}

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

describe("the build's checks", () => {
  test("a gRPC module or Arrow in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const grpcJs = packageInput("@grpc/grpc-js", "build/src/index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", grpcJs] }), ENTRY)).toThrow(
      `The entry's static closure would load a gRPC module or a package on import: ${grpcJs} (in ${ENTRY}).`,
    );
    // apache-arrow is a package like the driver's, so the entry may not load it either.
    const arrow = packageInput("apache-arrow", "Arrow.node.mjs");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", arrow] }), ENTRY)).toThrow(
      `${arrow} (in ${ENTRY})`,
    );
    // The SDK's gRPC entry imports grpc-js, so an input of it in the entry's closure is refused by its own path.
    const sdkGrpc = "../provider-sdk/src/grpc/tls.ts";
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", sdkGrpc] }), ENTRY)).toThrow(sdkGrpc);
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("long")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("long")} (in ${SHARED})`);
    // So is an output the shared chunk imports statically in its turn.
    const deeper = planted();
    const nested = "dist/chunks/chunk-NESTED.mjs";
    deeper.outputs[SHARED] = { imports: [{ path: nested, kind: "import-statement" }], inputs: {} };
    deeper.outputs[nested] = { imports: [], inputs: { [packageInput("flatbuffers")]: {} } };
    expect(() => refuseEntryClosure(deeper, ENTRY)).toThrow(`${packageInput("flatbuffers")} (in ${nested})`);
  });

  test("a driver chunk holding another grpc-js version fails the build, naming the version", () => {
    // The real grpc-js package.json, read from the repository's node_modules beside the package.
    expect(GRPC_JS_VERSION).toBe("1.14.7");
    expect(() => requireDriverChunk(planted(), ENTRY)).not.toThrow();
    const working = mkdtempSync(path.join(tmpdir(), "spark-build-"));
    scratch.push(working);
    const packageDirectory = path.join(working, "pkg");
    const grpcJs = path.join(working, "node_modules", "@grpc", "grpc-js");
    mkdirSync(packageDirectory, { recursive: true });
    mkdirSync(grpcJs, { recursive: true });
    // The metafile's paths are read relative to the working directory, here `pkg`, as the build reads them from the package.
    const relocated = (version: string) => {
      writeFileSync(path.join(grpcJs, "package.json"), JSON.stringify({ name: "@grpc/grpc-js", version }));
      const metafile = planted();
      const manifest = packageInput("@grpc/grpc-js", "package.json").replace("../../", "../");
      metafile.outputs[WIRE].inputs = { ...metafile.outputs[WIRE].inputs, [manifest]: {} };
      delete metafile.outputs[WIRE].inputs[packageInput("@grpc/grpc-js", "package.json")];
      return metafile;
    };
    expect(() => requireDriverChunk(relocated("1.14.6"), ENTRY, packageDirectory)).toThrow(
      `The driver chunk ${WIRE} holds @grpc/grpc-js 1.14.6, where the package is measured against 1.14.7 exactly.`,
    );
    // A version that only begins with the measured one is another version.
    expect(() => requireDriverChunk(relocated("1.14.70"), ENTRY, packageDirectory)).toThrow(
      `The driver chunk ${WIRE} holds @grpc/grpc-js 1.14.70, where the package is measured against 1.14.7 exactly.`,
    );
    expect(() => requireDriverChunk(relocated("1.14.7"), ENTRY, packageDirectory)).not.toThrow();
    expect(() => requireDriverChunk(planted({ grpcJsManifest: false }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} holds no @grpc/grpc-js package.json, so its version cannot be read.`,
    );
  });

  test("a driver chunk without the descriptor, the connection reader or the Arrow decoder fails the build, naming the module", () => {
    expect(() =>
      requireDriverChunk(
        planted({
          wireInputs: ["src/wire.ts", "src/grpc-client.ts", "src/connection-options.ts", "src/proto/descriptor.ts"],
        }),
        ENTRY,
      ),
    ).toThrow(
      `The driver chunk ${WIRE} would not hold src/arrow.ts: the gRPC client, the connection reader, the descriptor and the Arrow decoder load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/wire.ts", "src/grpc-client.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/connection-options.ts and src/proto/descriptor.ts and src/arrow.ts:`,
    );
    // grpc-js reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: WIRE, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold @grpc/grpc-js; it is held by ${WIRE}.`,
    );
    expect(() => requireDriverChunk(planted({ wirePackages: [], grpcJsManifest: false }), ENTRY)).toThrow(
      "it is held by no output.",
    );
  });

  test("a package outside the driver's set, or one of it missing, fails the build, naming it", () => {
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The set is the gRPC driver's and apache-arrow with the two packages its decoder's imports bring.
    expect(DRIVER_PACKAGES).toContain("apache-arrow");
    expect(DRIVER_PACKAGES).toContain("flatbuffers");
    expect(DRIVER_PACKAGES).toContain("tslib");
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    expect(() => refuseDependencies({ inputs: { ...planted().inputs, [packageInput("yargs")]: {} } })).toThrow(
      "The bundle would carry yargs, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() =>
      refuseDependencies(planted({ wirePackages: DRIVER_PACKAGES.filter((name) => name !== "flatbuffers") })),
    ).toThrow("The bundle would no longer carry flatbuffers.");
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

  test("a bundle without the RPC allowlist fails the build, naming the module", () => {
    expect(() => requireGateModules(planted())).not.toThrow();
    expect(() => requireGateModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/grpc-client.ts: the gRPC client's RPC allowlist names every call the package can send, so the bundle must carry it.",
    );
  });
});

describe("the notices", () => {
  test("the notices name each bundled package, and no vendored protos where the bundle carries no descriptor", () => {
    // The driver chunk's inputs as the build reads them, one per bundled package; each package's licence and version
    // are read from the install beside the package.
    const metafile = planted();
    delete metafile.inputs["src/proto/descriptor.ts"];
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-spark", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-spark\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    const installed = (name: string) =>
      JSON.parse(readFileSync(path.join(PACKAGE, "../../node_modules", name, "package.json"), "utf8")) as {
        version: string;
        license: string;
      };
    expect(titles).toEqual(
      DRIVER_PACKAGES.map((name) => `${name}@${installed(name).version} (${installed(name).license})`),
    );
    expect(titles).toContain("@grpc/grpc-js@1.14.7 (Apache-2.0)");
    expect(titles).toContain("apache-arrow@21.2.0 (Apache-2.0)");
    // tslib is licensed 0BSD, which the allowlist names for it.
    expect(titles).toContain(`tslib@${installed("tslib").version} (0BSD)`);
    // apache-arrow's entry carries its licence and its notice.
    expect(text).toContain("\nLICENSE.txt:\n\n");
    expect(text).toContain("\nNOTICE.txt:\n\n");
    expect(text).not.toContain("apache/spark");
  });

  test("the notices end with Spark's vendored protos, their licence and their notice, where the bundle carries the descriptor", () => {
    const text = renderNotices(planted(), PACKAGE, { name: "@libredb/provider-spark", license: "MIT" });
    const licence = readFileSync(path.join(PACKAGE, "src/proto/LICENSE"), "utf8").trimEnd();
    const notice = readFileSync(path.join(PACKAGE, "src/proto/NOTICE"), "utf8").trimEnd();
    expect(text).toEndWith(
      `apache/spark v4.2.0 Spark Connect protos (Apache-2.0)\n\nLICENSE:\n\n${licence}\n\nNOTICE:\n\n${notice}\n`,
    );
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "spark-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "spark-build-unused"), "--minify"],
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

const BUILD_BOUND_MS = 120_000;

describe("the real build", () => {
  type Built = {
    inputs: Record<string, object>;
    outputs: Record<string, { imports: Edge[]; inputs: Record<string, object>; entryPoint?: string }>;
  };
  let out = "";
  let built: Built = { inputs: {}, outputs: {} };

  beforeAll(async () => {
    const working = mkdtempSync(path.join(tmpdir(), "spark-real-build-"));
    scratch.push(working);
    out = path.join(working, "out");
    await buildPackage({ outdir: out, metafile: path.join(working, "meta.json") });
    built = JSON.parse(readFileSync(path.join(working, "meta.json"), "utf8")) as Built;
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
    "the entry's static closure holds no gRPC module and no Arrow, and the chunk holds grpc-js 1.14.7",
    () => {
      const entry = Object.keys(built.outputs).find((output) => built.outputs[output]?.entryPoint === "src/index.ts");
      if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
      const statics = reached([entry], "import-statement");
      const entryInputs = [...statics].flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(
        entryInputs.filter(
          (input) =>
            (input.includes("node_modules/") && !isSdkInput(input)) ||
            input.includes("src/grpc/") ||
            input.includes("@libredb/provider-sdk/dist/grpc/"),
        ),
      ).toEqual([]);
      expect(
        entryInputs.filter((input) =>
          /src\/(client|grpc-client|connection-options|wire|arrow|proto\/descriptor)\.ts$/.test(input),
        ),
      ).toEqual([]);
      // The one chunk the entry's closure imports dynamically holds the driver, the descriptor, the Arrow decoder and the
      // wire's modules.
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
        "src/client.ts",
        "src/grpc-client.ts",
        "src/connection-options.ts",
        "src/proto/descriptor.ts",
        "src/arrow.ts",
      ]) {
        expect(lazyInputs).toContain(held);
      }
      const manifestInput = lazyInputs.find((input) => input.endsWith("node_modules/@grpc/grpc-js/package.json"));
      if (manifestInput === undefined) throw new Error("the driver chunk holds no grpc-js package.json");
      const grpcJs = JSON.parse(readFileSync(path.join(PACKAGE, manifestInput), "utf8")) as { version: string };
      expect(grpcJs.version).toBe("1.14.7");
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
