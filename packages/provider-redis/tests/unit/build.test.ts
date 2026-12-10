/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the session's open imports that holds ioredis 5.11.1 exactly, with Studio's patch, and the
 * eight packages it brings, the wire and the client, with the notices of every bundled package.
 *
 * Each of the build's metafile checks is held here on planted metafiles, shaped as esbuild's split build writes them
 * (an entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what
 * it refuses fails a test. The rules that read the outputs' text write planted outputs beside their metafile. The exact
 * rewrites of driver text and the patch's lines are held on planted text and on the installed driver's own files. The
 * CLI's argument refusals run `node build.mjs` itself in a child, since they end its process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildPackage,
  DRIVER_PACKAGES,
  exactRewrites,
  IOREDIS_VERSION,
  PATCH_FILE,
  parsePatch,
  readPatch,
  refuseBareImports,
  refuseDependencies,
  refuseDirname,
  refuseEntryClosure,
  refuseRuntimeLoads,
  requireDriverChunk,
  requirePatchedInputs,
  requirePatchedText,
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

/** The three files of ioredis Studio's patch changes, as the metafile names them. */
const PATCHED_INPUTS = ["built/DataHandler.js", "built/Redis.js", "built/redis/event_handler.js"];

/** The ioredis modules a planted bundle carries: the patched three, the two rewritten and the package.json. */
const IOREDIS_INPUTS = [
  ...PATCHED_INPUTS,
  "built/utils/index.js",
  "built/Command.js",
  "built/index.js",
  "package.json",
];

/** Each package's inputs in a planted bundle: ioredis's modules, debug's rewritten module, one module of the others. */
function inputsOfPackage(name: string): string[] {
  if (name === "ioredis") return IOREDIS_INPUTS.map((file) => packageInput(name, file));
  if (name === "debug") return [packageInput(name, "src/node.js"), packageInput(name, "src/index.js")];
  return [packageInput(name)];
}

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the wire chunk dynamically; the wire chunk holds the wire, the client and every driver package, each input with
 * bytes in the output. `entryInputs`, `wireInputs` and `wirePackages` change one side.
 */
function planted(
  options: { entryInputs?: string[]; wireInputs?: string[]; wirePackages?: readonly string[] } = {},
): Planted {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/agent-statement.ts", "src/read-only-proof.ts"];
  const wireInputs = options.wireInputs ?? ["src/wire.ts", "src/client.ts"];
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

/** A working directory whose `pkg` reads `node_modules/ioredis/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "redis-build-"));
  scratch.push(working);
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(path.join(working, "node_modules", "ioredis"), { recursive: true });
  writeFileSync(
    path.join(working, "node_modules", "ioredis", "package.json"),
    JSON.stringify({ name: "ioredis", version }),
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

/** The directory of the ioredis the workspace installs, which the package's build bundles. */
const IOREDIS = path.dirname(Bun.resolveSync("ioredis/package.json", PACKAGE));

/** The installed file `relative` names under `node_modules`, its package resolved from the package's directory. */
function installedFile(relative: string): string {
  const [name, ...rest] = relative.split("/");
  return path.join(path.dirname(Bun.resolveSync(`${name}/package.json`, PACKAGE)), ...rest);
}

/** A hunk's text before the patch (its context and removed lines) and after it (its context and added lines). */
function images(hunk: { lines: readonly { op: string; text: string }[] }): { before: string; after: string } {
  const side = (keep: string) =>
    hunk.lines
      .filter((line) => line.op === " " || line.op === keep)
      .map((line) => line.text)
      .join("\n");
  return { before: side("-"), after: side("+") };
}

describe("Studio's patch of ioredis", () => {
  test("the package's patch is a byte copy of what the build checks, three files, every hunk", () => {
    // The build reads the package's own copy of Studio's root patch; Studio's core test holds the two copies equal
    // while the root's entry stays, so a change of either is a change of both, and this digest moves with it.
    expect(PATCH_FILE).toBe("patches/ioredis@5.11.1.patch");
    const text = readFileSync(path.join(PACKAGE, PATCH_FILE), "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(
      "e16f50a1ea9ab63ce32b548e8381bc2f5f1a913a5e67bbffd4ec0b9971bb2c30",
    );
    const patch = readPatch();
    expect(patch).toEqual(parsePatch(text));
    expect(patch.map(({ file }) => file)).toEqual(PATCHED_INPUTS);
    // One hunk per file, each replacing one line: 8, 14 and 8 added lines, the patch's 30.
    expect(
      patch.map(({ hunks }) =>
        hunks.map(({ lines }) => [
          lines.filter((line) => line.op === "+").length,
          lines.filter((line) => line.op === "-").length,
        ]),
      ),
    ).toEqual([[[8, 1]], [[14, 1]], [[8, 1]]]);
    // Every line of the patch's hunks is read: a context, an added or a removed line.
    const hunkLines = text.split("\n").filter((line) => /^[ +-]/.test(line) && !/^(\+\+\+|---) /.test(line));
    expect(patch.flatMap(({ hunks }) => hunks.flatMap(({ lines }) => lines)).length).toBe(hunkLines.length);
  });

  test("the bundle carries every line of patches/ioredis@5.11.1.patch", () => {
    const patch = readPatch();
    for (const entry of patch) {
      const file = path.join(IOREDIS, entry.file);
      const installed = readFileSync(file, "utf8");
      // The installed driver is the patched one: the check passes over its text.
      expect(() => requirePatchedText(installed, entry, file)).not.toThrow();
      for (const hunk of entry.hunks) {
        // The hunk reverted, computed from the patch itself: the text the unpatched driver holds there.
        const { before, after } = images(hunk);
        expect(installed.split(after).length - 1).toBe(1);
        const reverted = installed.replace(after, () => before);
        const missing = hunk.lines.find((line) => line.op === "+" && !reverted.split("\n").includes(line.text));
        if (missing === undefined) throw new Error(`${entry.file}: every added line is still in the reverted text`);
        expect(() => requirePatchedText(reverted, entry, file)).toThrow(
          `${file}: the line ${JSON.stringify(missing.text)} of ${PATCH_FILE} is not in the text the build bundles.`,
        );
      }
    }
    // Each added line on its own: the text without that one line fails the check, naming it, for every added line the
    // installed text holds once (a line such as a lone `}` is held by other lines of the file too).
    let alone = 0;
    for (const entry of patch) {
      const installedLines = readFileSync(path.join(IOREDIS, entry.file), "utf8").split("\n");
      for (const line of entry.hunks.flatMap(({ lines }) => lines.filter(({ op }) => op === "+"))) {
        if (installedLines.filter((candidate) => candidate === line.text).length !== 1) continue;
        alone += 1;
        const without = installedLines.filter((candidate) => candidate !== line.text).join("\n");
        expect(() => requirePatchedText(without, entry, entry.file)).toThrow(
          `${entry.file}: the line ${JSON.stringify(line.text)} of ${PATCH_FILE} is not in the text the build bundles.`,
        );
      }
    }
    expect(alone).toBeGreaterThan(20);
    // A removed line the text still holds fails the check too, naming it, though every added line is there.
    const [first] = patch;
    if (first === undefined) throw new Error("the patch names no file");
    const installed = readFileSync(path.join(IOREDIS, first.file), "utf8");
    const removed = first.hunks[0]?.lines.find((line) => line.op === "-");
    if (removed === undefined) throw new Error("the first hunk removes no line");
    expect(() => requirePatchedText(`${installed}\n${removed.text}\n`, first, first.file)).toThrow(
      `${first.file}: the line ${JSON.stringify(removed.text)}, which ${PATCH_FILE} removes, is in the text the build bundles.`,
    );
  });

  test("a patched file missing from the driver chunk fails the build, naming it", () => {
    expect(() => requirePatchedInputs(planted(), WIRE)).not.toThrow();
    for (const file of PATCHED_INPUTS) {
      const absent = planted();
      delete absent.outputs[WIRE].inputs[packageInput("ioredis", file)];
      expect(() => requirePatchedInputs(absent, WIRE)).toThrow(
        `The driver chunk ${WIRE} would not carry ioredis/${file}, which ${PATCH_FILE} changes: the patched driver is the one the package runs.`,
      );
      // An input esbuild took but wrote nothing of is no patched code in the bundle.
      const empty = planted();
      empty.outputs[WIRE].inputs[packageInput("ioredis", file)] = { bytesInOutput: 0 };
      expect(() => requirePatchedInputs(empty, WIRE)).toThrow(`would not carry ioredis/${file},`);
    }
  });
});

describe("the build's checks", () => {
  test("ioredis in the entry's static closure fails the build, naming it", () => {
    expect(() => refuseEntryClosure(planted(), ENTRY)).not.toThrow();
    const redis = packageInput("ioredis", "built/Redis.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", redis] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${redis} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("denque")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("denque")} (in ${SHARED})`);
  });

  test("a driver chunk without ioredis 5.11.1 exactly, or without the wire and the client, fails the build", () => {
    // The real package.json of ioredis, read from the repository's node_modules beside the package.
    expect(IOREDIS_VERSION).toBe("5.11.1");
    expect(requireDriverChunk(planted(), ENTRY)).toBe(WIRE);
    expect(requireDriverChunk(relocated(), ENTRY, installWith(IOREDIS_VERSION))).toBe(WIRE);
    expect(() => requireDriverChunk(relocated(), ENTRY, installWith("5.11.0"))).toThrow(
      `The driver chunk ${WIRE} holds ioredis 5.11.0, where the package is measured against 5.11.1 exactly.`,
    );
    // Two copies of ioredis is no version at all.
    const twice = planted();
    twice.outputs[WIRE].inputs["../../node_modules/x/node_modules/ioredis/built/index.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${WIRE} holds 2 copies of ioredis, where it must hold exactly one.`,
    );
    // The wire and the client load only with the driver.
    expect(() => requireDriverChunk(planted({ wireInputs: ["src/wire.ts"] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/client.ts: the wire and the client load only with the driver.`,
    );
    expect(() => requireDriverChunk(planted({ wireInputs: [] }), ENTRY)).toThrow(
      `The driver chunk ${WIRE} would not hold src/wire.ts and src/client.ts:`,
    );
    // ioredis reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: WIRE, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold ioredis; it is held by ${WIRE}.`,
    );
    expect(() => requireDriverChunk(planted({ wirePackages: [] }), ENTRY)).toThrow("it is held by no output.");
  });

  test("a package outside the bundled nine fails the build, naming it", () => {
    expect(DRIVER_PACKAGES).toEqual([
      "@ioredis/commands",
      "cluster-key-slot",
      "debug",
      "denque",
      "ioredis",
      "ms",
      "redis-errors",
      "redis-parser",
      "standard-as-callback",
    ]);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies({
        inputs: { ...planted().inputs, [packageInput("@libredb/provider-sdk", "src/index.ts")]: {} },
      }),
    ).not.toThrow();
    // debug's optional supports-color, which the build removes by exact text, and the has-flag it reads through.
    for (const name of ["supports-color", "has-flag"]) {
      expect(() => refuseDependencies({ inputs: { ...planted().inputs, [packageInput(name)]: {} } })).toThrow(
        `The bundle would carry ${name}, outside the driver's reviewed set. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.`,
      );
    }
    expect(() =>
      refuseDependencies(planted({ wirePackages: DRIVER_PACKAGES.filter((name) => name !== "ms") })),
    ).toThrow("The bundle would no longer carry ms.");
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
    bare.outputs[WIRE].imports.push({ path: "supports-color", kind: "require-call", external: true });
    expect(() => refuseBareImports(bare)).toThrow(
      `The bundle would import supports-color (in ${WIRE}), which is neither one of its own chunks nor a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
  });

  test("a bundle without the agent's closed table or the read-only proof fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() => requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/agent-statement.ts"] }))).toThrow(
      "The bundle would not carry src/read-only-proof.ts: the agent's closed command table and the read-only ACL proof keep the agent's every command a read on a user the server refuses every write, so the bundle must carry both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/agent-statement.ts and src/read-only-proof.ts:",
    );
  });

  test("an exact rewrite whose text is absent or repeated fails the build, naming the file", () => {
    // The three rewrites, each of one file: debug's optional load of supports-color, and ioredis's two reads of the
    // script directory, which an ES module has no `__dirname` for.
    expect(exactRewrites("5.11.1").map(({ file, from, to }) => ({ file, from, to }))).toEqual([
      {
        file: "debug/src/node.js",
        from: "const supportsColor = require('supports-color');",
        to: "const supportsColor = null;",
      },
      {
        file: "ioredis/built/utils/index.js",
        from: [
          '        const filePath = (0, path_1.resolve)(__dirname, "..", "..", "package.json");',
          '        const data = await fs_1.promises.readFile(filePath, "utf8");',
          "        const parsed = JSON.parse(data);",
        ].join("\n"),
        to: '        const parsed = { version: "5.11.1" };',
      },
      {
        file: "ioredis/built/Command.js",
        from: "reject((0, utils_1.optimizeErrorStack)(err, this.errorStack.stack, __dirname));",
        to: 'reject((0, utils_1.optimizeErrorStack)(err, this.errorStack.stack, ""));',
      },
    ]);
    // The version getPackageMeta answers is the one the build was handed, read from the ioredis it bundles.
    expect(exactRewrites("9.9.9")[1]?.to).toBe('        const parsed = { version: "9.9.9" };');
    for (const rewrite of exactRewrites(IOREDIS_VERSION)) {
      const file = `/somewhere/node_modules/${rewrite.file}`;
      expect(rewriteExactly(`a;\n${rewrite.from}\nb;\n`, rewrite, file)).toBe(`a;\n${rewrite.to}\nb;\n`);
      expect(() => rewriteExactly("a;\nb;\n", rewrite, file)).toThrow(
        `${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 0 times`,
      );
      expect(() => rewriteExactly(`${rewrite.from}${rewrite.from}`, rewrite, file)).toThrow(
        `${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 2 times`,
      );
      // The installed driver holds each text exactly once, so the build's rewrite applies to it.
      const installed = readFileSync(installedFile(rewrite.file), "utf8");
      expect({ file: rewrite.file, found: installed.split(rewrite.from).length - 1 }).toEqual({
        file: rewrite.file,
        found: 1,
      });
    }
    // A rewrite whose file the bundle no longer takes was applied nowhere, which fails the build too.
    expect(() => requireRewrittenInputs(planted())).not.toThrow();
    const withoutCommand = planted();
    delete withoutCommand.inputs[packageInput("ioredis", "built/Command.js")];
    expect(() => requireRewrittenInputs(withoutCommand)).toThrow(
      "The rewrite of ioredis/built/Command.js must apply to exactly one input of the bundle, and applies to 0.",
    );
  });

  test("a __dirname left in any output fails the build", () => {
    const working = mkdtempSync(path.join(tmpdir(), "redis-dirname-"));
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
    const working = mkdtempSync(path.join(tmpdir(), "redis-loads-"));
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
  test("the notices name the nine bundled packages with their licences", () => {
    // The nine as the build reads them, each from the install beside the package.
    const metafile = { inputs: Object.fromEntries(DRIVER_PACKAGES.map((name) => [packageInput(name), {}])) };
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-redis", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-redis\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    expect(titles).toEqual([
      "@ioredis/commands@1.10.0 (MIT)",
      "cluster-key-slot@1.1.1 (Apache-2.0)",
      "debug@4.4.3 (MIT)",
      "denque@2.1.0 (Apache-2.0)",
      "ioredis@5.11.1 (MIT)",
      "ms@2.1.3 (MIT)",
      "redis-errors@1.2.0 (MIT)",
      "redis-parser@3.0.0 (MIT)",
      "standard-as-callback@2.1.0 (MIT)",
    ]);
    expect(text).toContain("\nLICENSE:\n\nThe MIT License (MIT)");
    // A package outside the allowlist is refused by name.
    const working = mkdtempSync(path.join(tmpdir(), "redis-notices-"));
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
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "redis-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "redis-build-unused"), "--minify"],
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
    working = mkdtempSync(path.join(tmpdir(), "redis-real-build-"));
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

  test(
    "the entry's static closure holds the record and no driver, and the one lazy chunk holds ioredis 5.11.1 with the wire, the client and the session",
    () => {
      const entry = Object.keys(built.outputs).find((output) => built.outputs[output]?.entryPoint === "src/index.ts");
      if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
      const statics = reached([entry], "import-statement");
      const entryInputs = [...statics].flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(
        entryInputs.filter((input) =>
          /src\/(wire|client|connection-options|session|objects|monitoring|agent-read)\.ts$/.test(input),
        ),
      ).toEqual([]);
      const dynamics = [...statics].flatMap((output) =>
        (built.outputs[output]?.imports ?? [])
          .filter((edge) => edge.kind === "dynamic-import")
          .map((edge) => edge.path),
      );
      expect(new Set(dynamics).size).toBe(1);
      const lazy = [...reached(dynamics, "import-statement")].filter((output) => !statics.has(output));
      const lazyInputs = lazy.flatMap((output) => Object.keys(built.outputs[output]?.inputs ?? {}));
      for (const held of ["src/wire.ts", "src/client.ts", "src/session.ts", "src/agent-read.ts"]) {
        expect(lazyInputs).toContain(held);
      }
      // The ioredis the chunk holds, read from the package.json of the directory its inputs name.
      const driverInput = lazyInputs.find((input) => input.includes("node_modules/ioredis/"));
      if (driverInput === undefined) throw new Error("the driver chunk holds no ioredis module");
      const directory = driverInput.slice(
        0,
        driverInput.indexOf("node_modules/ioredis/") + "node_modules/ioredis".length,
      );
      const ioredis = JSON.parse(readFileSync(path.join(PACKAGE, directory, "package.json"), "utf8")) as {
        version: string;
      };
      expect(ioredis.version).toBe(IOREDIS_VERSION);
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
});
