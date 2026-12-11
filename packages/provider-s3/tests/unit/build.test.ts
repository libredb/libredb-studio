/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and the Parquet driver in chunks only the first Parquet preview imports, hyparquet 1.34.3 in one and
 * hyparquet-compressors 1.1.4 with fzstd and hysnappy in the other, with the notices of every bundled package, and no
 * output that imports the file system.
 *
 * Each of the build's five metafile checks is held here on planted metafiles, shaped as esbuild's split build writes
 * them (an entry output, a shared chunk it imports, and the two driver chunks it imports dynamically), so a check that
 * stops refusing what it refuses fails a test. The CLI's argument refusals run `node build.mjs` itself in a child,
 * since they end its process. The real build's titles build src/index.ts, the record, once, and read its metafile and
 * its outputs.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildPackage,
  DRIVER_PACKAGES,
  DRIVER_VERSIONS,
  refuseDependencies,
  refuseEntryClosure,
  refuseFileReads,
  requireDriverChunks,
  requireReadOnlyModules,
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
const PARQUET = "dist/chunks/src-PARQUET.mjs";
const CODECS = "dist/chunks/hyparquet-compressors-CODECS.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules, imports the shared chunk statically and the
 * two driver chunks dynamically; the Parquet chunk holds hyparquet, the codec chunk hyparquet-compressors, fzstd and
 * hysnappy. `entryInputs`, `parquetPackages`, `codecPackages` and `external` change one side.
 */
function planted(
  options: {
    entryInputs?: string[];
    parquetPackages?: readonly string[];
    codecPackages?: readonly string[];
    external?: string[];
  } = {},
): Planted {
  const entryInputs = options.entryInputs ?? [
    "src/index.ts",
    "src/provider.ts",
    "src/console/commands.ts",
    "src/client.ts",
    "src/agent-statement.ts",
    "src/preview-parquet.ts",
    "../provider-sdk/src/net/byte-transport.ts",
  ];
  const parquet = (options.parquetPackages ?? ["hyparquet"]).map((name) => packageInput(name, "src/index.js"));
  const codecs = (options.codecPackages ?? ["hyparquet-compressors", "fzstd", "hysnappy"]).map((name) =>
    packageInput(name),
  );
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, {}]));
  return {
    inputs: record([...entryInputs, ...parquet, ...codecs]),
    outputs: {
      [ENTRY]: {
        entryPoint: "src/index.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: PARQUET, kind: "dynamic-import" },
          { path: CODECS, kind: "dynamic-import" },
          { path: "node:crypto", kind: "import-statement", external: true },
          ...(options.external ?? []).map((name) => ({
            path: name,
            kind: "import-statement" as const,
            external: true,
          })),
        ],
        inputs: record(entryInputs),
      },
      [SHARED]: { imports: [], inputs: {} },
      [PARQUET]: { imports: [{ path: SHARED, kind: "import-statement" }], inputs: record(parquet) },
      [CODECS]: { imports: [{ path: SHARED, kind: "import-statement" }], inputs: record(codecs) },
    },
  };
}

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

describe("the build's checks", () => {
  test("an entry whose static closure holds a node_modules input fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const hyparquet = packageInput("hyparquet", "src/index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", hyparquet] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${hyparquet} (in ${ENTRY}). Only the chunks the first Parquet preview imports may hold the driver.`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("fzstd")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("fzstd")} (in ${SHARED})`);
  });

  test("a driver package in an output the entry reaches statically fails the build, naming the output", () => {
    expect(() => requireDriverChunks(planted(), ENTRY)).not.toThrow();
    const eager = planted();
    eager.outputs[ENTRY].imports = eager.outputs[ENTRY].imports.map((edge) =>
      edge.path === CODECS ? { path: CODECS, kind: "import-statement" } : edge,
    );
    expect(() => requireDriverChunks(eager, ENTRY)).toThrow(
      `The driver packages fzstd, hyparquet-compressors, hysnappy are held by ${CODECS}, which the entry reaches by a static import: only a chunk the first Parquet preview imports may hold the driver.`,
    );
    // A driver package the bundle does not carry at all is no chunk to load.
    expect(() => requireDriverChunks(planted({ parquetPackages: [] }), ENTRY)).toThrow(
      "The bundle holds no hyparquet, which the Parquet preview imports.",
    );
  });

  test("a driver package in an output the entry does not reach at all fails the build, naming the output", () => {
    const unreached = planted();
    unreached.outputs[ENTRY].imports = unreached.outputs[ENTRY].imports.filter((edge) => edge.path !== CODECS);
    expect(() => requireDriverChunks(unreached, ENTRY)).toThrow(
      `The driver packages fzstd, hyparquet-compressors, hysnappy are held by ${CODECS}, which the entry does not reach: only a chunk the first Parquet preview imports may hold the driver.`,
    );
  });

  test("a hyparquet chunk at another version than 1.34.3 fails the build, naming the version", () => {
    expect(DRIVER_VERSIONS).toEqual({ hyparquet: "1.34.3", "hyparquet-compressors": "1.1.4" });
    // A working directory whose node_modules holds hyparquet 1.32.0 and hyparquet-compressors 1.1.2; the metafile's
    // paths are read relative to it, here `pkg`, as the build reads them from the package.
    const working = mkdtempSync(path.join(tmpdir(), "s3-build-"));
    scratch.push(working);
    const packageDirectory = path.join(working, "pkg");
    mkdirSync(packageDirectory, { recursive: true });
    for (const [name, version] of [
      ["hyparquet", "1.32.0"],
      ["hyparquet-compressors", "1.1.2"],
    ]) {
      const directory = path.join(working, "node_modules", name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, version }));
    }
    const relocated = JSON.parse(JSON.stringify(planted()).replaceAll("../../node_modules/", "../node_modules/"));
    expect(() => requireDriverChunks(relocated, ENTRY, packageDirectory)).toThrow(
      `The driver chunk ${PARQUET} holds hyparquet 1.32.0, where the package is measured against 1.34.3 exactly.`,
    );
    // With hyparquet at its version, the codec chunk's version is read too.
    writeFileSync(
      path.join(working, "node_modules", "hyparquet", "package.json"),
      JSON.stringify({ name: "hyparquet", version: "1.34.3" }),
    );
    expect(() => requireDriverChunks(relocated, ENTRY, packageDirectory)).toThrow(
      `The driver chunk ${CODECS} holds hyparquet-compressors 1.1.2, where the package is measured against 1.1.4 exactly.`,
    );
    // Two copies of one driver package are refused by count, whatever their versions.
    const twice = planted();
    twice.outputs[PARQUET].inputs[packageInput("hyparquet-compressors/node_modules/hyparquet", "src/index.js")] = {};
    expect(() => requireDriverChunks(twice, ENTRY)).toThrow(
      "The bundle holds 2 copies of hyparquet, where it must hold exactly one.",
    );
  });

  test("a bundle carrying a package outside hyparquet, hyparquet-compressors, fzstd and hysnappy fails the build, naming it", () => {
    expect(DRIVER_PACKAGES).toEqual(["fzstd", "hyparquet", "hyparquet-compressors", "hysnappy"]);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    expect(() => refuseDependencies({ inputs: { ...planted().inputs, [packageInput("pako")]: {} } })).toThrow(
      "The bundle would carry pako, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() => refuseDependencies(planted({ codecPackages: ["hyparquet-compressors", "hysnappy"] }))).toThrow(
      "The bundle would no longer carry fzstd.",
    );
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

  test.each(["fs", "node:fs", "fs/promises", "node:fs/promises"])(
    "an output that imports fs fails the build, naming it: %s",
    (module) => {
      expect(() => refuseFileReads(planted())).not.toThrow();
      expect(() => refuseFileReads(planted({ external: [module] }))).toThrow(
        `The bundle would open local files: ${ENTRY} imports ${module}. The package opens no local file (opensLocalFile: false), so no output may import the file system.`,
      );
      // A driver chunk is held by the same rule: hyparquet's root export imports fs, its src/index.js does not.
      const chunk = planted();
      chunk.outputs[PARQUET].imports.push({ path: module, kind: "import-statement", external: true });
      expect(() => refuseFileReads(chunk)).toThrow(`${PARQUET} imports ${module}.`);
    },
  );

  test("a bundle without the command table, the client or the agent's reads fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() =>
      requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/console/commands.ts", "src/client.ts"] })),
    ).toThrow(
      "The bundle would not carry src/agent-statement.ts: the console's closed command table, the client of GET and HEAD operations and the agent's closed table of six reads keep every request a read, so the entry must reach all three.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/console/commands.ts and src/client.ts and src/agent-statement.ts:",
    );
  });
});

describe("the notices", () => {
  test("the notices carry every bundled package's licence", () => {
    // The driver chunks' inputs as the build reads them, one per bundled package; each package's licence, version and
    // licence text are read from the install beside the package.
    const text = renderNotices(planted(), PACKAGE, { name: "@libredb/provider-s3", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-s3\n");
    const entries = text.split(`\n${"-".repeat(80)}\n`).slice(1);
    const installed = (name: string) =>
      JSON.parse(readFileSync(path.join(PACKAGE, "../../node_modules", name, "package.json"), "utf8")) as {
        version: string;
        license: string;
      };
    expect(entries.map((entry) => entry.split("\n")[0])).toEqual(
      DRIVER_PACKAGES.map((name) => `${name}@${installed(name).version} (${installed(name).license})`),
    );
    for (const [index, name] of DRIVER_PACKAGES.entries()) {
      const license = readFileSync(path.join(PACKAGE, "../../node_modules", name, "LICENSE"), "utf8").trimEnd();
      expect(entries[index]).toContain(`\nLICENSE:\n\n${license}\n`);
    }
    expect(entries[1]).toStartWith("hyparquet@1.34.3 (MIT)");
    expect(entries[2]).toStartWith("hyparquet-compressors@1.1.4 (MIT)");
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "s3-build-unused"), "--metafile", "meta.json"]],
    ["an argument outside --outdir and --metafile", ["--outdir", path.join(tmpdir(), "s3-build-unused"), "--minify"]],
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
    const working = mkdtempSync(path.join(tmpdir(), "s3-real-build-"));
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
    "the entry's static closure holds the record and no driver, and two chunks hold hyparquet 1.34.3 and hyparquet-compressors 1.1.4",
    () => {
      const entry = Object.keys(built.outputs).find((output) => built.outputs[output]?.entryPoint === "src/index.ts");
      if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
      const statics = reached([entry], "import-statement");
      const entryInputs = [...statics].flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      for (const held of ["src/provider.ts", "src/client.ts", "src/console/commands.ts", "src/preview-parquet.ts"])
        expect(entryInputs).toContain(held);
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      // The two chunks the entry's closure imports dynamically hold the driver, one package set each.
      const dynamics = [
        ...new Set(
          [...statics].flatMap((output) =>
            (built.outputs[output]?.imports ?? [])
              .filter((edge) => edge.kind === "dynamic-import")
              .map((edge) => edge.path),
          ),
        ),
      ];
      expect(dynamics).toHaveLength(2);
      const lazyInputs = [...reached(dynamics, "import-statement")]
        .filter((output) => !statics.has(output))
        .flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      const packages = new Set(
        lazyInputs
          .filter((input) => !isSdkInput(input))
          .flatMap((input) => {
            const match = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
            return match === null ? [] : [match[1]];
          }),
      );
      expect([...packages].sort()).toEqual([...DRIVER_PACKAGES]);
      for (const [name, version] of Object.entries(DRIVER_VERSIONS)) {
        const manifest = JSON.parse(
          readFileSync(path.join(PACKAGE, "../../node_modules", name, "package.json"), "utf8"),
        ) as { version: string };
        expect({ name, version: manifest.version }).toEqual({ name, version });
      }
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
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(written.filter((file) => !chunks.includes(file))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      // The entry loads no module by a computed name: every import() it holds names a chunk literally.
      const entryText = readFileSync(path.join(out, "dist", "index.mjs"), "utf8");
      expect(entryText.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
    },
    BUILD_BOUND_MS,
  );
});
