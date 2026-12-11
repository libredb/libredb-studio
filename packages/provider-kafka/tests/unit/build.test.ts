/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and the chunks the adapter's `loadPlatformatic()` imports that hold `@platformatic/kafka` 2.21.0 exactly,
 * which the pack step, the lock and admission take with no exception to the rule that an artifact reads no file at run
 * time and loads nothing it does not hold.
 *
 * The two metafile checks of the split are held on planted metafiles, shaped as esbuild's split build writes them (an
 * entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what it
 * refuses fails a test. The bundle is built once, into a temporary directory, by the same function the CLI runs; the
 * CLI's argument refusals run `node build.mjs` itself in a child, since they end its process. The real build takes
 * seconds, so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  buildPackage,
  DRIVER_REWRITES,
  PLATFORMATIC_KAFKA_VERSION,
  refuseEntryClosure,
  removeExactlyOnce,
  requireDriverChunks,
  requireDriverRewrites,
  staticCodecLoaders,
  USAGE,
} from "../../build-steps.mjs";
import { isSdkInput, renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;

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

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "kafka-build-"));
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

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const DRIVER = "dist/chunks/kafka-DRIVER.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the driver chunk dynamically; the driver chunk holds `driverInputs`, by default the driver's entry and its
 * package.json, and the entry `entryInputs`.
 */
function planted(options: { entryInputs?: string[]; driverInputs?: string[] } = {}): Metafile {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/platformatic-client.ts"];
  const driverInputs = options.driverInputs ?? [
    packageInput("@platformatic/kafka", "dist/index.js"),
    packageInput("@platformatic/kafka", "package.json"),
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
        ],
        inputs: record(driverInputs),
      },
    },
  };
}

/** A working directory whose `pkg` reads `node_modules/@platformatic/kafka/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "kafka-version-"));
  const installed = path.join(working, "node_modules", "@platformatic", "kafka");
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "@platformatic/kafka", version }));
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
    const driver = packageInput("@platformatic/kafka", "dist/index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", driver] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${driver} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("debug", "src/index.js")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("debug", "src/index.js")} (in ${SHARED})`);
  });

  test("driver chunks without @platformatic/kafka at 2.21.0 exactly fail the build", () => {
    expect(PLATFORMATIC_KAFKA_VERSION).toBe("2.21.0");
    // The real package.json of @platformatic/kafka, read from the repository's node_modules beside the package.
    expect(requireDriverChunks(planted(), ENTRY)).toEqual([DRIVER]);
    const scratchInstalls: string[] = [];
    try {
      const matching = installWith(PLATFORMATIC_KAFKA_VERSION);
      const older = installWith("2.14.0");
      scratchInstalls.push(path.dirname(matching), path.dirname(older));
      expect(requireDriverChunks(relocated(), ENTRY, matching)).toEqual([DRIVER]);
      expect(() => requireDriverChunks(relocated(), ENTRY, older)).toThrow(
        `The driver chunks ${DRIVER} hold @platformatic/kafka 2.14.0, where the package is measured against 2.21.0 exactly.`,
      );
    } finally {
      for (const directory of scratchInstalls) rmSync(directory, { recursive: true, force: true });
    }
    // Two copies of the driver is no version at all, in one chunk or across two.
    const twice = planted();
    twice.outputs[DRIVER].inputs["../../node_modules/x/node_modules/@platformatic/kafka/dist/index.js"] = {};
    expect(() => requireDriverChunks(twice, ENTRY)).toThrow(
      `The driver chunks ${DRIVER} hold 2 copies of @platformatic/kafka, where they must hold exactly one.`,
    );
    // A second lazy chunk of the same copy, the apis entry point's, is one more driver chunk.
    const apis = "dist/chunks/apis-DRIVER.mjs";
    const split = planted();
    split.outputs[ENTRY].imports.push({ path: apis, kind: "dynamic-import" });
    split.outputs[apis] = {
      imports: [{ path: SHARED, kind: "import-statement" }],
      inputs: { [packageInput("@platformatic/kafka", "dist/apis/index.js")]: { bytesInOutput: 10 } },
    };
    expect(requireDriverChunks(split, ENTRY)).toEqual([apis, DRIVER]);
    const splitTwice = structuredClone(split);
    splitTwice.outputs[apis].inputs = {
      "../../node_modules/x/node_modules/@platformatic/kafka/dist/apis/index.js": {},
    };
    expect(() => requireDriverChunks(splitTwice, ENTRY)).toThrow(
      `The driver chunks ${apis}, ${DRIVER} hold 2 copies of @platformatic/kafka, where they must hold exactly one.`,
    );
    // The driver reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: DRIVER, kind: "import-statement" }];
    expect(() => requireDriverChunks(eager, ENTRY)).toThrow(
      `Only chunks the entry reaches only through a dynamic import may hold @platformatic/kafka, and at least one must; it is held by ${DRIVER}, of which ${DRIVER} not so.`,
    );
    expect(() => requireDriverChunks(planted({ driverInputs: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("more driver chunks than the driver's two entry points and the chunk they share fail the build", () => {
    // A build whose codecs stayed dynamic imports writes a chunk per codec, hundreds of them on 2.21.0, each one the
    // driver chunks reach as they reach the chunk they share.
    const many = planted();
    const codecs = ["dist/chunks/fetch-v13-A.mjs", "dist/chunks/metadata-v12-B.mjs", "dist/chunks/apis-C.mjs"];
    for (const [index, chunk] of codecs.entries()) {
      many.outputs[DRIVER].imports.push({ path: chunk, kind: "import-statement" });
      many.outputs[chunk] = {
        imports: [],
        inputs: { [packageInput("@platformatic/kafka", `dist/apis/codec-${index}.js`)]: { bytesInOutput: 10 } },
      };
    }
    expect(() => requireDriverChunks(many, ENTRY)).toThrow(
      "@platformatic/kafka is split into 4 chunks, where the build writes at most 3: one for each of the driver's two entry points the adapter imports and one for what they share.",
    );
    delete many.outputs[codecs[2] as string];
    many.outputs[DRIVER].imports = many.outputs[DRIVER].imports.filter((edge) => edge.path !== codecs[2]);
    expect(requireDriverChunks(many, ENTRY)).toHaveLength(3);
  });

  test("a driver file the build rewrites that the build never loaded fails the build, naming it", () => {
    expect(DRIVER_REWRITES).toEqual([
      "@platformatic/kafka/dist/protocol/crc32c.js",
      "@platformatic/kafka/dist/registries/confluent-schema-registry.js",
      "@platformatic/kafka/dist/apis/loaders.js",
      "@platformatic/kafka/dist/apis/lazy.js",
      "@platformatic/kafka/dist/ajv.js",
      "@platformatic/kafka/dist/protocol/murmur2.js",
      "debug/src/node.js",
    ]);
    expect(() => requireDriverRewrites(new Set(DRIVER_REWRITES))).not.toThrow();
    const moved = new Set(DRIVER_REWRITES.filter((file) => !file.endsWith("/loaders.js") && !file.endsWith("/ajv.js")));
    expect(() => requireDriverRewrites(moved)).toThrow(
      "The build loaded no @platformatic/kafka/dist/apis/loaders.js, @platformatic/kafka/dist/ajv.js, so it rewrote none: a driver or debug upgrade moved a file facts 3 to 8 of build-steps.mjs rewrite, and the build must be measured again.",
    );
  });

  test("the codecs' dynamic imports become static imports, and a loaders file of another form fails the build", () => {
    const file = "dist/apis/loaders.js";
    const generated = (loaders: string[], paths = loaders.length) =>
      [
        "// This file is generated by scripts/generate-api-loaders.ts, do not edit it.",
        "export const apiPaths = {",
        ...Array.from(
          { length: paths },
          (_, i) => `    codec${i}V0: './admin/codec-${i}-v0'${i < paths - 1 ? "," : ""}`,
        ),
        "};",
        "// The imports are spelled out so that bundlers can follow them.",
        "export const apiLoaders = {",
        ...loaders,
        "};",
        "",
      ].join("\n");
    const two = [
      '    codec0V0: () => import("./admin/codec-0-v0.js"),',
      '    codec1V0: () => import("./admin/codec-1-v0.js")',
    ];
    const rewritten = staticCodecLoaders(generated(two), file);
    expect(rewritten).toStartWith(
      'import * as codec0 from "./admin/codec-0-v0.js";\nimport * as codec1 from "./admin/codec-1-v0.js";\n',
    );
    expect(rewritten).toContain(
      "    codec0V0: () => Promise.resolve(codec0),\n    codec1V0: () => Promise.resolve(codec1)\n};",
    );
    expect(rewritten).not.toContain("import(");
    expect(() => staticCodecLoaders(generated(two, 3), file)).toThrow(
      `${file}: apiLoaders loads 2 codecs where apiPaths names 3`,
    );
    expect(() => staticCodecLoaders(generated([]), file)).toThrow(
      `${file}: apiLoaders loads 0 codecs where apiPaths names 0`,
    );
    const computed = ["    codec0V0: () => import(`./admin/${name}.js`)"];
    expect(() => staticCodecLoaders(generated(computed), file)).toThrow(
      `${file}: an apiLoaders line of no generated form`,
    );
    expect(() => staticCodecLoaders("export const apiPaths = {};\n", file)).toThrow(
      `${file}: expected the line "export const apiLoaders = {"`,
    );
    expect(() => staticCodecLoaders("export const apiLoaders = {\n", file)).toThrow(
      `${file}: expected apiLoaders to end with a line "};"`,
    );
    expect(() => staticCodecLoaders(`${generated(two)}export const late = () => import("./x.js");\n`, file)).toThrow(
      `${file}: an import( is left after the rewrite`,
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
      expect(entryInputs).toContain("src/platformatic-client.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      const lazyInputs = lazy.flatMap((output) => Object.keys(written.outputs[output]?.inputs ?? {}));
      expect(lazyInputs.some((input) => input.includes("node_modules/@platformatic/kafka/"))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the entry and its chunks under dist and the notices at the root",
    () => {
      const files = filesUnder(path.join(scratch, "out"));
      const chunks = files.filter((file) => /^dist\/chunks\/[^/]+\.mjs$/.test(file));
      expect(chunks.length).toBeGreaterThan(0);
      expect(files.filter((file) => !chunks.includes(file))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      // The entry reaches the driver's chunks by two literal relative imports, the driver's main entry point and its apis.
      const entryText = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
      expect(new Set(entryText.match(/\bimport\(\s*"\.\/chunks\/[^"]+\.mjs"\s*\)/g)).size).toBe(2);
    },
    BUILD_BOUND_MS,
  );

  test(
    "importing the built entry in a fresh process loads only its static closure, and the driver chunks load on their import",
    () => {
      const { entry, statics, lazy } = closures();
      const driverChunks = requireDriverChunks(written, entry);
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
        for (const chunk of ${JSON.stringify(driverChunks.map((chunk) => pathToFileURL(path.resolve(PACKAGE, chunk)).href))}) {
          await import(chunk);
        }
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
      for (const chunk of driverChunks) {
        expect(lazy.map(underOut)).toContain(underOut(chunk));
        expect(seen.driver).toContain(underOut(chunk));
      }
    },
    BUILD_BOUND_MS,
  );
});

describe("the bundled driver", () => {
  test(
    "loads its codecs from the bundle: a client sends its first request, the apis codecs answer, loadPlatformatic() takes them, and a deprecated codec of the main entry point throws",
    async () => {
      const chunkOf = (entryPoint: string) => {
        const output = Object.keys(written.outputs).find((key) => written.outputs[key]?.entryPoint === entryPoint);
        if (output === undefined) throw new Error(`the metafile names no output for ${entryPoint}`);
        return pathToFileURL(path.resolve(PACKAGE, output)).href;
      };
      const main = chunkOf(packageInput("@platformatic/kafka", "dist/index.js"));
      const apis = chunkOf(packageInput("@platformatic/kafka", "dist/apis/index.js"));
      const adapter = pathToFileURL(path.join(PACKAGE, "src", "platformatic-client.ts")).href;
      // A listener that records the API key of the first request frame (after its size and before its version) and
      // hangs up: a client whose codec did not load sends no frame at all.
      const keys: number[] = [];
      const server = createServer((socket) => {
        socket.once("data", (frame: Buffer) => {
          keys.push(frame.readInt16BE(4));
          socket.destroy();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const script = `
        const lib = await import(${JSON.stringify(main)});
        const apis = await import(${JSON.stringify(apis)});
        const admin = new lib.Admin({ clientId: "probe", bootstrapBrokers: [{ host: "127.0.0.1", port: ${port} }], retries: 0 });
        await admin.listTopics().catch(() => undefined);
        await admin.close();
        let deprecated = "";
        try { void lib.fetchV13.api; } catch (error) { deprecated = error.message; }
        const { loadPlatformatic } = await import(${JSON.stringify(adapter)});
        const loaded = await loadPlatformatic(() => import(${JSON.stringify(main)}), () => import(${JSON.stringify(apis)}));
        console.log(JSON.stringify({
          codecs: [typeof apis.fetchV13.api.async, typeof apis.consumerGroupDescribeV0.api.async],
          loaded: [typeof loaded.fetchV13.api.async, typeof loaded.consumerGroupDescribeV0.api.async],
          deprecated,
        }));
      `;
      const run = Bun.spawn([process.execPath, "-e", script], { cwd: scratch, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(run.stdout).text(),
        new Response(run.stderr).text(),
        run.exited,
      ]);
      server.close();
      expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
      expect(keys).toEqual([18]);
      expect(JSON.parse(stdout.trim().split(/\r?\n/).at(-1) as string)).toEqual({
        codecs: ["function", "function"],
        loaded: ["function", "function"],
        deprecated: "./consumer/fetch-v13 is loaded by import() in this build",
      });
    },
    BUILD_BOUND_MS,
  );
});

describe("the build", () => {
  test(
    "the build's outputs hold no createRequire and read no file by URL, and the build throws when a removed text is not found exactly once",
    () => {
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("import.meta.url");
      expect(bundle).not.toContain("native.wasm");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      // Every static import is a Node built-in.
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);

      expect(removeExactlyOnce("a-b-c", "-b-", "+", "x.js")).toBe("a+c");
      expect(() => removeExactlyOnce("a-c", "-b-", "+", "dist/protocol/crc32c.js")).toThrow(
        'dist/protocol/crc32c.js: expected exactly one "-b-", found 0',
      );
      expect(() => removeExactlyOnce("-b--b-", "-b-", "+", "dist/protocol/crc32c.js")).toThrow(
        'dist/protocol/crc32c.js: expected exactly one "-b-", found 2',
      );
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries the driver's ajv 8 and no optional run-time load of @node-rs/crc32 or protobufjs",
    () => {
      const ajv = inputs.filter((input) => /(^|\/)node_modules\/ajv\//.test(input));
      expect(ajv.length).toBeGreaterThan(0);
      const roots = [...new Set(ajv.map((input) => input.slice(0, input.indexOf("node_modules/ajv/") + 17)))];
      for (const root of roots) {
        const manifest = JSON.parse(readFileSync(path.resolve(PACKAGE, root, "package.json"), "utf8")) as {
          version: string;
        };
        expect(manifest.version).toStartWith("8.");
      }
      expect(inputs.filter((input) => /@node-rs[\\/]crc32|protobufjs/.test(input))).toEqual([]);
      expect(bundle).not.toContain("@node-rs/crc32");
      expect(bundle).not.toContain("require('protobufjs')");
      // The WebAssembly CRC32C is inlined, never read from beside the bundle.
      expect(inputs.some((input) => /@platformatic[\\/]wasm-utils[\\/]/.test(input))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries no supports-color: debug's optional load is left out, and the bundle reads require only as the callee of a call with a string",
    async () => {
      expect(inputs.filter((input) => /(^|\/)node_modules\/(supports-color|has-flag)\//.test(input))).toEqual([]);
      // esbuild's `__require` shim is the arrow that tests `typeof require`; the bundle holds none.
      expect(bundle).not.toContain("typeof require");
      // The scan: esbuild parses the bundle again as an entry point, each require call with a string resolved to an
      // empty module. Any other read of `require` (a computed argument, `require.resolve`, `require` passed as a
      // value) is one esbuild can only meet with its shim, so the shim's text in that output is the finding. A
      // `require` inside a string literal or as a property name is no read and is not met.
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
      // KafkaError declares `category` and `detail` as parameter properties: class fields under the package's own
      // setting (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out.
      // Minified with names kept, the class body ends with its field declarations and then the block keepNames
      // writes, `static{<helper>(this,"<Name>")}`; without the package's setting the declarations are absent.
      expect(bundle).toMatch(/\}category;detail;static\{[\w$]+\(this,"KafkaError"\)\}/);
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
      expect(directories.size).toBeGreaterThan(0);
      for (const directory of directories) {
        const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as {
          name: string;
          version: string;
          license: string;
        };
        expect(notices).toContain(`\n${manifest.name}@${manifest.version} (${manifest.license})\n`);
        const licenceFiles = readdirSync(directory).filter((file) => /^(LICENSE|LICENCE|NOTICE|COPYING)/i.test(file));
        expect(licenceFiles.length).toBeGreaterThan(0);
        for (const file of licenceFiles) {
          expect(notices).toContain(readFileSync(path.join(directory, file), "utf8").trimEnd());
        }
      }
      expect(notices).toStartWith("Third-party notices for @libredb/provider-kafka\n");
      expect(notices).toContain("@libredb/provider-sdk");
    },
    BUILD_BOUND_MS,
  );

  test("a bundled package under a licence off the list, or with no licence file, fails the build naming it", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "kafka-notices-"));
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
      const owner = { name: "@libredb/provider-kafka", license: "MIT" };
      plant("allowed", "MIT", "LICENSE");
      plant("@scope/either", "(GPL-3.0-only OR Apache-2.0)", "LICENCE.md");
      plant("@scope/copyleft", "GPL-3.0-only", "LICENSE");
      plant("unlicensed-file", "ISC", undefined);
      const rendered = renderNotices(metafileOf("allowed", "@scope/either"), planted, owner);
      expect(rendered).toContain("\n@scope/either@1.0.0 ((GPL-3.0-only OR Apache-2.0))\n");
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

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "kafka-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "kafka-build-unused"), "--minify"],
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
