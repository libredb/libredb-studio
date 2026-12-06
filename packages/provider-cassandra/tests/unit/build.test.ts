/**
 * The package's build, build-steps.mjs: the driver bundled with Studio's patch checked on the installed text, its one
 * optional peer rewritten to a load that throws the missing-module error the driver already answers, and the notices
 * of every package the driver brings, and the package's own build split into an entry that holds the record, the
 * manifest and the function table and loads no driver, and one chunk the record's open imports that holds the session
 * and `cassandra-driver` 4.10.0 exactly.
 *
 * The two metafile checks of the split are held on planted metafiles, shaped as esbuild's split build writes them (an
 * entry output, a shared chunk it imports, and a chunk it imports dynamically), so a check that stops refusing what it
 * refuses fails a test.
 *
 * The driver is bundled once, into a temporary directory, through the same plugins the package's build uses, from an
 * entry that imports cassandra-driver and nothing else. The bundle is then loaded by Node.js in a child, the runtime
 * Studio loads the package with, so the rewritten load runs as it would in the artifact. The package itself is built
 * once too, by the same function the CLI runs (`buildPackage`), and its artifact is read and loaded the same way. The
 * CLI's argument refusals run `node build.mjs` itself in a child, since they end its process. Each test that waits on a
 * build or a child carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Metafile } from "esbuild";
import {
  buildPackage,
  CASSANDRA_DRIVER_VERSION,
  driverPlugins,
  exactRewrites,
  OPTIONAL_PEER_ABSENT,
  PATCH_FILE,
  parsePatch,
  readPatch,
  refuseEntryClosure,
  requireDriverChunk,
  requirePatchedInputs,
  requirePatchedText,
  requireRewrittenInputs,
  rewriteExactly,
  USAGE,
} from "../../build-steps.mjs";
import driverManifest from "cassandra-driver/package.json" with { type: "json" };
import { isSdkInput, renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const DRIVER = path.dirname(Bun.resolveSync("cassandra-driver/package.json", PACKAGE));
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;

/** The two files of cassandra-driver Studio's patch changes, as the patch names them. */
const PATCHED_FILES = ["lib/connection.js", "lib/control-connection.js"];

let scratch = "";
let bundleFile = "";
let bundle = "";
let metafile: Metafile = { inputs: {}, outputs: {} };

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "cassandra-build-"));
  bundleFile = path.join(scratch, "driver.mjs");
  const result = await build({
    absWorkingDir: PACKAGE,
    stdin: {
      contents: 'import driver from "cassandra-driver";\nexport default driver;\n',
      resolveDir: PACKAGE,
      sourcefile: "driver-entry.mjs",
      loader: "js",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outfile: bundleFile,
    plugins: driverPlugins(),
    metafile: true,
    logLevel: "warning",
  });
  metafile = result.metafile;
  bundle = readFileSync(bundleFile, "utf8");
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A hunk's text before the patch (its context and removed lines) and after it (its context and added lines). */
function images(hunk: { lines: readonly { op: string; text: string }[] }): { before: string; after: string } {
  const side = (keep: string) =>
    hunk.lines
      .filter((line) => line.op === " " || line.op === keep)
      .map((line) => line.text)
      .join("\n");
  return { before: side("-"), after: side("+") };
}

/** Runs `script`, an ES module's text, under Node.js in a child, and answers what it printed. */
function underNode(script: string): { exitCode: number; stdout: string; stderr: string } {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is not on PATH: Studio loads the package's bundle under Node.js");
  const run = Bun.spawnSync([node, "--input-type=module", "-e", script], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  return { exitCode: run.exitCode ?? -1, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

describe("Studio's patch of cassandra-driver", () => {
  test("the package's patch is a byte copy of the root patch, two files, every hunk read", () => {
    // The build reads the package's own copy of Studio's root patch (patches/cassandra-driver@4.10.0.patch at the
    // repository's root, which the install applies by its `cassandra-driver@4.10.0` key); a change of either is a
    // change of both, and this digest moves with it.
    expect(PATCH_FILE).toBe("patches/cassandra-driver@4.10.0.patch");
    const text = readFileSync(path.join(PACKAGE, PATCH_FILE), "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(
      "480d1b7d6ff9a577ccfc3a74bd53fa56463e875bc7cd04f024070bff6373d034",
    );
    const patch = readPatch();
    expect(patch).toEqual(parsePatch(text));
    expect(patch.map(({ file }) => file)).toEqual(PATCHED_FILES);
    // Every line of the patch's hunks is read: a context, an added or a removed line.
    const hunkLines = text.split("\n").filter((line) => /^[ +-]/.test(line) && !/^(\+\+\+|---) /.test(line));
    expect(patch.flatMap(({ hunks }) => hunks.flatMap(({ lines }) => lines)).length).toBe(hunkLines.length);
  });

  test("the bundle carries the root patch's added lines", () => {
    // The installed driver is the patched one, at the version the package is measured against: the check passes over
    // its text, and the bundle carries each patched file with bytes in its output.
    expect(driverManifest.version).toBe(CASSANDRA_DRIVER_VERSION);
    const patch = readPatch();
    for (const entry of patch) {
      const file = path.join(DRIVER, entry.file);
      const installed = readFileSync(file, "utf8");
      expect(() => requirePatchedText(installed, entry, file)).not.toThrow();
      for (const hunk of entry.hunks) {
        // The hunk reverted, computed from the patch itself: the text the unpatched driver holds there.
        const { before, after } = images(hunk);
        expect(installed.split(after).length - 1).toBe(1);
        const reverted = installed.replace(after, () => before);
        // An added line the file holds elsewhere too (a lone `return true;`) is no proof alone: the hunk then names it.
        const missing = hunk.lines.find((line) => line.op === "+" && !reverted.split("\n").includes(line.text));
        expect(() => requirePatchedText(reverted, entry, file)).toThrow(
          missing === undefined
            ? `${file}: the hunk ${JSON.stringify(hunk.header)} of ${PATCH_FILE} is not in the text the build bundles.`
            : `${file}: the line ${JSON.stringify(missing.text)} of ${PATCH_FILE} is not in the text the build bundles.`,
        );
        // The lines a hunk replaces, still held beside the patched ones, fail the check too, naming the hunk; a removed
        // line alone does not, since a line such as `try {` is held by other lines of the file.
        if (before === after) continue;
        expect(() => requirePatchedText(`${installed}\n${before}\n`, entry, file)).toThrow(
          `${file}: the lines the hunk ${JSON.stringify(hunk.header)} of ${PATCH_FILE} replaces are in the text the build bundles.`,
        );
      }
    }
    expect(() => requirePatchedInputs(metafile, patch, PACKAGE)).not.toThrow();
    // The patch's one new sentence, which a frame the driver cannot read fails its connection with.
    expect(bundle).toContain("failed while reading a response: ");
  });

  test("a patched file the bundle does not carry fails the build, naming it", () => {
    const patch = readPatch();
    for (const file of PATCHED_FILES) {
      const absent = structuredClone(metafile);
      for (const output of Object.values(absent.outputs)) {
        for (const input of Object.keys(output.inputs)) {
          if (input.endsWith(`node_modules/cassandra-driver/${file}`)) output.inputs[input] = { bytesInOutput: 0 };
        }
      }
      expect(() => requirePatchedInputs(absent, patch, PACKAGE)).toThrow(
        `The bundle would not carry cassandra-driver/${file}, which ${PATCH_FILE} changes: the patched driver is the one the package runs.`,
      );
    }
  });
});

describe("the driver's optional peer", () => {
  test(
    "a kerberos load answers the driver's missing-module error",
    () => {
      // The bundle loads under Node.js with no kerberos beside it: the insights client's load is caught as the driver
      // catches a missing peer, and the GSSAPI provider answers its own sentence for a module not found.
      const run = underNode(
        [
          `const { default: driver } = await import(${JSON.stringify(pathToFileURL(bundleFile).href)});`,
          "try { new driver.auth.DseGssapiAuthProvider(); console.log('constructed'); }",
          "catch (error) { console.log(JSON.stringify({ code: error.code, message: error.message })); }",
        ].join("\n"),
      );
      expect({ exitCode: run.exitCode, stderr: run.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.parse(run.stdout)).toEqual({
        code: "MODULE_NOT_FOUND",
        message:
          'You must install module "kerberos" to use GSSAPI auth provider: https://www.npmjs.com/package/kerberos',
      });
      // No load of the peer is left: every import the bundle leaves to the runtime names a Node.js built-in.
      expect(bundle).not.toContain("require('kerberos')");
      expect(bundle).not.toContain('require("kerberos")');
      const external = Object.values(metafile.outputs).flatMap((output) =>
        output.imports.filter((edge) => edge.external === true).map((edge) => edge.path),
      );
      expect(external.length).toBeGreaterThan(0);
      expect(external.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      expect(bundle).not.toContain("typeof require");
    },
    BUILD_BOUND_MS,
  );

  test("each rewrite is found exactly once in its installed file, and text found nowhere or twice fails the build", () => {
    const rewrites = exactRewrites();
    const listed: { file: string; from: string; to: string }[] = rewrites.map(({ file, from, to }) => ({
      file,
      from,
      to,
    }));
    expect(listed).toEqual([
      ...["cassandra-driver/lib/insights-client.js", "cassandra-driver/lib/auth/dse-gssapi-auth-provider.js"].map(
        (file) => ({ file, from: "require('kerberos')", to: OPTIONAL_PEER_ABSENT("kerberos") }),
      ),
      {
        file: "cassandra-driver/lib/insights-client.js",
        from: "if (require.main && require.main.filename) {",
        to: "if (undefined) {",
      },
    ]);
    expect(OPTIONAL_PEER_ABSENT("kerberos")).toBe(
      `(() => { throw Object.assign(new Error("Cannot find module 'kerberos': @libredb/provider-cassandra bundles none of the driver's optional peer dependencies."), { code: "MODULE_NOT_FOUND" }); })()`,
    );
    for (const rewrite of rewrites) {
      const installedFile = path.join(DRIVER, "..", rewrite.file);
      const installed = readFileSync(installedFile, "utf8");
      expect(rewriteExactly(installed, rewrite, installedFile).split(rewrite.to).length - 1).toBe(1);
      expect(() => rewriteExactly("a;\nb;\n", rewrite, installedFile)).toThrow(
        `${installedFile}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 0 times`,
      );
      expect(() => rewriteExactly(`${rewrite.from}${rewrite.from}`, rewrite, installedFile)).toThrow(
        `${installedFile}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found 2 times`,
      );
    }
    // The bundle takes each rewritten file once; a rewrite whose file the bundle no longer takes was applied nowhere.
    expect(() => requireRewrittenInputs(metafile)).not.toThrow();
    const without = structuredClone(metafile);
    for (const input of Object.keys(without.inputs)) {
      if (input.endsWith("node_modules/cassandra-driver/lib/insights-client.js")) delete without.inputs[input];
    }
    expect(() => requireRewrittenInputs(without)).toThrow(
      "The rewrite of cassandra-driver/lib/insights-client.js must apply to exactly one input of the bundle, and applies to 0.",
    );
  });
});

describe("the notices", () => {
  test("the notices name the driver and the two packages it brings, with their licences and licence files", () => {
    const text = renderNotices(metafile, PACKAGE, { name: "@libredb/provider-cassandra", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-cassandra\n");
    const titles = text
      .split(`\n${"-".repeat(80)}\n`)
      .slice(1)
      .map((entry) => entry.split("\n")[0]);
    expect(titles).toEqual(["adm-zip@0.6.1 (MIT)", "cassandra-driver@4.10.0 (Apache-2.0)", "long@5.2.5 (Apache-2.0)"]);
    expect(text).toContain(readFileSync(path.join(DRIVER, "NOTICE.txt"), "utf8").trimEnd());
    expect(text).toContain(readFileSync(path.join(DRIVER, "LICENSE.txt"), "utf8").trimEnd());
    // A package outside the allowlist is refused by name.
    const working = mkdtempSync(path.join(scratch, "notices-"));
    const copyleft = path.join(working, "node_modules", "copyleft");
    mkdirSync(copyleft, { recursive: true });
    writeFileSync(
      path.join(copyleft, "package.json"),
      JSON.stringify({ name: "copyleft", version: "1.0.0", license: "GPL-3.0-only" }),
    );
    expect(() =>
      renderNotices({ inputs: { "node_modules/copyleft/index.js": {} } }, working, { name: "x", license: "MIT" }),
    ).toThrow('copyleft@1.0.0 is licensed "GPL-3.0-only", which is not on LICENSE_ALLOWLIST in notices.mjs.');
  });
});

/** One input of a bundled package, as the metafile names it from the package's directory. */
function packageInput(name: string, file = "index.js"): string {
  return `../../node_modules/${name}/${file}`;
}

type Edge = { path: string; kind: string; external?: boolean };
type PlantedMetafile = {
  inputs: Record<string, unknown>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, unknown>; entryPoint?: string }>;
};

const ENTRY = "dist/index.mjs";
const SHARED = "dist/chunks/chunk-SHARED.mjs";
const DRIVER_CHUNK = "dist/chunks/session-DRIVER.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the driver chunk dynamically; the driver chunk holds `driverInputs`, by default the session, the driver's entry and
 * its package.json, and the entry `entryInputs`.
 */
function planted(options: { entryInputs?: string[]; driverInputs?: string[] } = {}): PlantedMetafile {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/provider.ts"];
  const driverInputs = options.driverInputs ?? [
    "src/session.ts",
    packageInput("cassandra-driver", "index.js"),
    packageInput("cassandra-driver", "package.json"),
  ];
  const record = (list: string[]) => Object.fromEntries(list.map((input) => [input, { bytesInOutput: 10 }]));
  return {
    inputs: Object.fromEntries([...entryInputs, ...driverInputs].map((input) => [input, {}])),
    outputs: {
      [ENTRY]: {
        entryPoint: "src/index.ts",
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: DRIVER_CHUNK, kind: "dynamic-import" },
          { path: "node:crypto", kind: "import-statement", external: true },
        ],
        inputs: record(entryInputs),
      },
      [SHARED]: { imports: [], inputs: {} },
      [DRIVER_CHUNK]: {
        imports: [
          { path: SHARED, kind: "import-statement" },
          { path: "node:net", kind: "import-statement", external: true },
        ],
        inputs: record(driverInputs),
      },
    },
  };
}

/** A working directory whose `pkg` reads `node_modules/cassandra-driver/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "cassandra-version-"));
  const installed = path.join(working, "node_modules", "cassandra-driver");
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "cassandra-driver", version }));
  return path.join(working, "pkg");
}

/** `planted()` with its package inputs one directory up, as `installWith`'s `pkg` reads them. */
function relocated(): PlantedMetafile {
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
    const driver = packageInput("cassandra-driver", "index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", driver] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${driver} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("long", "index.js")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(`${packageInput("long", "index.js")} (in ${SHARED})`);
  });

  test("a driver chunk without cassandra-driver at 4.10.0 exactly, or without the session, fails the build", () => {
    expect(CASSANDRA_DRIVER_VERSION).toBe("4.10.0");
    // The real package.json of cassandra-driver, read from the repository's node_modules beside the package.
    expect(requireDriverChunk(planted(), ENTRY)).toBe(DRIVER_CHUNK);
    const scratchInstalls: string[] = [];
    try {
      const matching = installWith(CASSANDRA_DRIVER_VERSION);
      const older = installWith("4.9.0");
      scratchInstalls.push(path.dirname(matching), path.dirname(older));
      expect(requireDriverChunk(relocated(), ENTRY, matching)).toBe(DRIVER_CHUNK);
      expect(() => requireDriverChunk(relocated(), ENTRY, older)).toThrow(
        `The driver chunk ${DRIVER_CHUNK} holds cassandra-driver 4.9.0, where the package is measured against 4.10.0 exactly.`,
      );
    } finally {
      for (const directory of scratchInstalls) rmSync(directory, { recursive: true, force: true });
    }
    // Two copies of the driver is no version at all.
    const twice = planted();
    twice.outputs[DRIVER_CHUNK].inputs["../../node_modules/x/node_modules/cassandra-driver/index.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${DRIVER_CHUNK} holds 2 copies of cassandra-driver, where it must hold exactly one.`,
    );
    // The session loads only with the driver.
    expect(() =>
      requireDriverChunk(planted({ driverInputs: [packageInput("cassandra-driver", "index.js")] }), ENTRY),
    ).toThrow(
      `The driver chunk ${DRIVER_CHUNK} would not hold src/session.ts: the session loads only with the driver.`,
    );
    // The driver reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: DRIVER_CHUNK, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold cassandra-driver; it is held by ${DRIVER_CHUNK}.`,
    );
    expect(() => requireDriverChunk(planted({ driverInputs: [] }), ENTRY)).toThrow("it is held by no output.");
  });
});

describe("the package's build", () => {
  let out = "";
  /** Every output's text, joined: the checks of text hold for the entry and its chunks alike. */
  let artifact = "";
  let meta: PlantedMetafile = { inputs: {}, outputs: {} };
  let inputs: string[] = [];
  /** The bundle's imports left to the runtime, as esbuild recorded them. */
  let external: string[] = [];
  let notices = "";

  beforeAll(async () => {
    out = path.join(scratch, "package");
    const written = path.join(scratch, "package-meta.json");
    await buildPackage({ outdir: out, metafile: written });
    artifact = filesUnder(out)
      .filter((file) => file.endsWith(".mjs"))
      .map((file) => readFileSync(path.join(out, file), "utf8"))
      .join("\n");
    meta = JSON.parse(readFileSync(written, "utf8")) as PlantedMetafile;
    inputs = Object.keys(meta.inputs);
    external = Object.values(meta.outputs).flatMap((output) =>
      output.imports.filter((edge) => edge.external === true).map((edge) => edge.path),
    );
    notices = readFileSync(path.join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
  }, BUILD_BOUND_MS);

  /** Every file under `directory`, as POSIX paths relative to it. */
  function filesUnder(directory: string): string[] {
    return readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
      .sort();
  }

  /** The outputs `starts` reach in the real build's metafile by edges of `kind`, `starts` among them. */
  function reached(starts: readonly string[], kind: string): Set<string> {
    const seen = new Set<string>();
    const pending = [...starts];
    while (pending.length > 0) {
      const output = pending.pop() as string;
      if (seen.has(output)) continue;
      seen.add(output);
      for (const edge of meta.outputs[output]?.imports ?? []) {
        if (edge.kind === kind && edge.external !== true) pending.push(edge.path);
      }
    }
    return seen;
  }

  /** An output path of the metafile, which is relative to the package, as a POSIX path relative to the output directory. */
  function underOut(output: string): string {
    return path.relative(out, path.resolve(PACKAGE, output)).split(path.sep).join("/");
  }

  /** The real build's entry output, its static closure, and the outputs only its dynamic imports reach. */
  function closures(): { readonly entry: string; readonly statics: Set<string>; readonly lazy: string[] } {
    const entry = Object.keys(meta.outputs).find((output) => meta.outputs[output]?.entryPoint === "src/index.ts");
    if (entry === undefined) throw new Error("the metafile names no output for src/index.ts");
    const statics = reached([entry], "import-statement");
    const dynamics = [...statics].flatMap((output) =>
      (meta.outputs[output]?.imports ?? []).filter((edge) => edge.kind === "dynamic-import").map((edge) => edge.path),
    );
    return {
      entry,
      statics,
      lazy: [...reached(dynamics, "import-statement")].filter((output) => !statics.has(output)),
    };
  }

  test(
    "the entry's static closure holds no input from node_modules",
    () => {
      const { statics, lazy } = closures();
      const entryInputs = [...statics].flatMap((output) => Object.keys(meta.outputs[output]?.inputs ?? {}));
      expect(entryInputs).toContain("src/provider.ts");
      expect(entryInputs).toContain("src/overlay.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(entryInputs).not.toContain("src/session.ts");
      expect(entryInputs).not.toContain("src/driver-transport.ts");
      const lazyInputs = lazy.flatMap((output) => Object.keys(meta.outputs[output]?.inputs ?? {}));
      expect(lazyInputs).toContain("src/session.ts");
      expect(lazyInputs.some((input) => input.includes("node_modules/cassandra-driver/"))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the entry and its chunks under dist and the notices at the root",
    () => {
      const files = filesUnder(out);
      const chunks = files.filter((file) => /^dist\/chunks\/[^/]+\.mjs$/.test(file));
      expect(chunks.length).toBeGreaterThan(0);
      expect(files.filter((file) => !chunks.includes(file))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      // The entry reaches the driver's chunk by one literal relative import().
      const entryText = readFileSync(path.join(out, "dist", "index.mjs"), "utf8");
      expect(new Set(entryText.match(/\bimport\(\s*"\.\/chunks\/[^"]+\.mjs"\s*\)/g)).size).toBe(1);
    },
    BUILD_BOUND_MS,
  );

  test(
    "importing the built entry in a fresh process loads only its static closure, and the driver chunk loads on its import",
    () => {
      const { entry, statics, lazy } = closures();
      const driverChunk = requireDriverChunk(meta, entry);
      // Bun's require.cache names every module the process has loaded, ES modules included, by its real path; the
      // scratch directory's own name is unique to this run, so the paths are read from it, on every platform.
      const marker = `${path.basename(scratch)}/package/`;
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

  test(
    "the build's outputs hold no createRequire, and their every import is a Node built-in",
    () => {
      expect(artifact).not.toContain("createRequire");
      expect(artifact).not.toContain("typeof require");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(artifact.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(artifact.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(external.length).toBeGreaterThan(0);
      expect(external.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries the package's own files, the SDK in one of its forms and, from under node_modules, only the driver and the two packages it brings",
    () => {
      const packages = new Set<string>();
      // The SDK's form: `../provider-sdk/src` from the workspace, `node_modules/@libredb/provider-sdk/dist` published.
      const sdk = new Set<string>();
      for (const input of inputs) {
        if (/^builtin-(esm|cjs):/.test(input)) continue;
        const segments = input.split("/");
        const at = segments.lastIndexOf("node_modules");
        if (isSdkInput(input)) sdk.add(segments.slice(at, at + 4).join("/"));
        else if (at !== -1) packages.add(segments[at + 1] as string);
        else if (input.startsWith("../")) sdk.add(segments.slice(0, 3).join("/"));
        else expect(input === "libredb-provider.json" || /^src\/[\w-]+\.ts$/.test(input)).toBe(true);
      }
      expect([...packages].sort()).toEqual(["adm-zip", "cassandra-driver", "long"]);
      expect([...sdk]).toHaveLength(1);
      expect(["../provider-sdk/src", "node_modules/@libredb/provider-sdk/dist"]).toContain([...sdk][0] as string);
      expect(inputs).toContain("src/index.ts");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries the patched driver and no load of kerberos, and loads under Node.js as the record",
    () => {
      expect(artifact).toContain("failed while reading a response: ");
      expect(artifact).not.toContain("require('kerberos')");
      expect(artifact).not.toContain('require("kerberos")');
      expect(artifact.split("bundles none of the driver's optional peer dependencies.").length - 1).toBe(2);
      const run = underNode(
        [
          `const { default: record } = await import(${JSON.stringify(pathToFileURL(path.join(out, "dist", "index.mjs")).href)});`,
          "console.log(JSON.stringify({ engine: record.manifest.engines[0].id, members: Object.keys(record).sort() }));",
        ].join("\n"),
      );
      expect({ exitCode: run.exitCode, stderr: run.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.parse(run.stdout)).toEqual({
        engine: "cassandra",
        members: ["contract", "functions", "impl", "manifest"],
      });
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build reads the package's own compile settings and keeps names, never a tsconfig.json above it",
    () => {
      // CassandraFailure declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with names
      // kept, the class body ends with its field declaration and then the block keepNames writes.
      expect(artifact).toMatch(/\}kind;static\{[\w$]+\(this,"CassandraFailure"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt names the package and the SDK as LibreDB's and the three bundled packages with their licences",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-cassandra\n");
      expect(notices).toContain("@libredb/provider-sdk");
      const titles = notices
        .split(`\n${"-".repeat(80)}\n`)
        .slice(1)
        .map((entry) => entry.split("\n")[0]);
      expect(titles).toEqual([
        "adm-zip@0.6.1 (MIT)",
        "cassandra-driver@4.10.0 (Apache-2.0)",
        "long@5.2.5 (Apache-2.0)",
      ]);
    },
    BUILD_BOUND_MS,
  );
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "cassandra-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "cassandra-build-unused"), "--minify"],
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
