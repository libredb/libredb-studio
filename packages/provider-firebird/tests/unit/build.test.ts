/**
 * The package's build, `node build.mjs`: an entry that holds the record, the manifest and the function table and loads
 * no driver, and one chunk the record's open imports that holds the session and `node-firebird` 2.21.0 exactly, which
 * the pack step, the lock and admission take with no exception to the rule that an artifact loads nothing it does not
 * hold: the driver's native loader is left out, the script directory is never read, and the notices say where the
 * driver's source is, as its licence asks.
 *
 * The metafile checks of the split are held on planted metafiles, shaped as esbuild's split build writes them (an entry
 * output, a shared chunk it imports, and a chunk it imports dynamically), and the text checks on planted outputs, so a
 * check that stops refusing what it refuses fails a test. The bundle is built once, into a temporary directory, by the
 * same function the CLI runs; the CLI's argument refusals run `node build.mjs` itself in a child, since they end its
 * process, and the built record is opened under Node.js and under Bun in a child each. The real build takes seconds,
 * so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import {
  buildPackage,
  CODE_LOAD_TEXTS,
  EXACT_REWRITES,
  NODE_FIREBIRD_VERSION,
  refuseCodeLoads,
  refuseDirname,
  refuseEntryClosure,
  requireDriverChunk,
  rewriteExactly,
  USAGE,
} from "../../build-steps.mjs";
import { isSdkInput, renderNotices, sourceOf } from "../../notices.mjs";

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
  scratch = mkdtempSync(path.join(tmpdir(), "firebird-build-"));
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
const DRIVER = "dist/chunks/session-DRIVER.mjs";

/**
 * A metafile with the build's shape: the entry holds the record's modules and imports the shared chunk statically and
 * the driver chunk dynamically; the driver chunk holds `driverInputs`, by default the session, the driver's entry and
 * its package.json, and the entry `entryInputs`.
 */
function planted(options: { entryInputs?: string[]; driverInputs?: string[] } = {}): Metafile {
  const entryInputs = options.entryInputs ?? ["src/index.ts", "src/provider.ts"];
  const driverInputs = options.driverInputs ?? [
    "src/session.ts",
    packageInput("node-firebird", "lib/index.js"),
    packageInput("node-firebird", "package.json"),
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

/** A working directory whose `pkg` reads `node_modules/node-firebird/package.json` at `version`. */
function installWith(version: string): string {
  const working = mkdtempSync(path.join(tmpdir(), "firebird-version-"));
  const installed = path.join(working, "node_modules", "node-firebird");
  mkdirSync(path.join(working, "pkg"), { recursive: true });
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "node-firebird", version }));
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
    const driver = packageInput("node-firebird", "lib/index.js");
    expect(() => refuseEntryClosure(planted({ entryInputs: ["src/index.ts", driver] }), ENTRY)).toThrow(
      `The entry's static closure would load a package on import: ${driver} (in ${ENTRY}).`,
    );
    // A shared chunk the entry imports statically is part of its closure.
    const shared = planted();
    shared.outputs[SHARED] = { imports: [], inputs: { [packageInput("node-firebird", "lib/utils.js")]: {} } };
    expect(() => refuseEntryClosure(shared, ENTRY)).toThrow(
      `${packageInput("node-firebird", "lib/utils.js")} (in ${SHARED})`,
    );
  });

  test("a driver chunk without node-firebird at 2.21.0 exactly, or without the session, fails the build", () => {
    expect(NODE_FIREBIRD_VERSION).toBe("2.21.0");
    // The real package.json of node-firebird, read from the repository's node_modules beside the package.
    expect(requireDriverChunk(planted(), ENTRY)).toBe(DRIVER);
    const scratchInstalls: string[] = [];
    try {
      const matching = installWith(NODE_FIREBIRD_VERSION);
      const older = installWith("2.20.1");
      scratchInstalls.push(path.dirname(matching), path.dirname(older));
      expect(requireDriverChunk(relocated(), ENTRY, matching)).toBe(DRIVER);
      expect(() => requireDriverChunk(relocated(), ENTRY, older)).toThrow(
        `The driver chunk ${DRIVER} holds node-firebird 2.20.1, where the package is measured against 2.21.0 exactly.`,
      );
    } finally {
      for (const directory of scratchInstalls) rmSync(directory, { recursive: true, force: true });
    }
    // Two copies of the driver is no version at all.
    const twice = planted();
    twice.outputs[DRIVER].inputs["../../node_modules/x/node_modules/node-firebird/lib/index.js"] = {};
    expect(() => requireDriverChunk(twice, ENTRY)).toThrow(
      `The driver chunk ${DRIVER} holds 2 copies of node-firebird, where it must hold exactly one.`,
    );
    // The session loads only with the driver.
    expect(() =>
      requireDriverChunk(planted({ driverInputs: [packageInput("node-firebird", "lib/index.js")] }), ENTRY),
    ).toThrow(`The driver chunk ${DRIVER} would not hold src/session.ts: the session loads only with the driver.`);
    // The driver reached by the entry's static closure is no driver chunk at all.
    const eager = planted();
    eager.outputs[ENTRY].imports = [{ path: DRIVER, kind: "import-statement" }];
    expect(() => requireDriverChunk(eager, ENTRY)).toThrow(
      `Exactly one chunk the entry reaches only through a dynamic import must hold node-firebird; it is held by ${DRIVER}.`,
    );
    expect(() => requireDriverChunk(planted({ driverInputs: [] }), ENTRY)).toThrow("it is held by no output.");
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
      expect(entryInputs).toContain("src/functions.ts");
      expect(entryInputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      expect(entryInputs).not.toContain("src/session.ts");
      const lazyInputs = lazy.flatMap((output) => Object.keys(written.outputs[output]?.inputs ?? {}));
      expect(lazyInputs).toContain("src/session.ts");
      expect(lazyInputs.some((input) => input.includes("node_modules/node-firebird/"))).toBe(true);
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
      // The entry reaches the driver's chunk by one literal relative import().
      const entryText = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
      expect(new Set(entryText.match(/\bimport\(\s*"\.\/chunks\/[^"]+\.mjs"\s*\)/g)).size).toBe(1);
    },
    BUILD_BOUND_MS,
  );

  test(
    "importing the built entry in a fresh process loads only its static closure, and the driver chunk loads on its import",
    () => {
      const { entry, statics, lazy } = closures();
      const driverChunk = requireDriverChunk(written, entry);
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
});

describe("the build", () => {
  test(
    "the build's outputs hold no createRequire, and their every static import is a Node built-in",
    () => {
      expect(bundle).not.toContain("createRequire");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      // The driver is in the bundle's chunks, never loaded beside it.
      expect(inputs.some((input) => /(^|\/)node_modules\/node-firebird\//.test(input))).toBe(true);
      expect(imported).toContain("node:net");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle reads no import.meta, so it finds nothing beside itself",
    () => {
      expect(bundle).not.toContain("import.meta");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle reads require only as the callee of a call with a string naming a built-in",
    async () => {
      // esbuild's `__require` shim is the arrow that tests `typeof require`; the bundle holds none.
      expect(bundle).not.toContain("typeof require");
      // The scan: esbuild parses the bundle again as an entry point, each require call with a string resolved to an
      // empty module. Any other read of `require` (a computed argument, `require.resolve`, `require` passed as a
      // value) is one esbuild can only meet with its shim, so the shim's text in that output is the finding.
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
      // FirebirdError declares `kind` and `engineCode` as parameter properties: class fields under the package's own
      // setting (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with
      // names kept, the class body declares both, then the block keepNames writes.
      expect(bundle).toMatch(/\}kind;engineCode;static\{[\w$]+\(this,"FirebirdError"\)\}/);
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
      expect(notices).toStartWith("Third-party notices for @libredb/provider-firebird\n");
      expect(notices).toContain("@libredb/provider-sdk");
      // The driver alone, under the Mozilla Public License, with where its source is.
      expect(directories.size).toBe(1);
      expect(notices).toContain(
        "\nnode-firebird@2.21.0 (MPL-2.0)\nSource: https://github.com/hgourvest/node-firebird\n",
      );
    },
    BUILD_BOUND_MS,
  );

  test("MPL-2.0 is admitted for node-firebird by name, never as a licence class, and a package off the list or with no licence file fails the build naming it", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "firebird-notices-"));
    try {
      // Each package is planted under its own directory, so node-firebird can be planted under several licences; the
      // input is the path renderNotices reads, relative to the planted directory.
      const plant = (
        under: string,
        name: string,
        license: string,
        licenceFile: string | undefined,
        repository: string | null = "https://example.invalid/probe",
      ) => {
        const directory = path.join(planted, under, "node_modules", ...name.split("/"));
        mkdirSync(directory, { recursive: true });
        writeFileSync(
          path.join(directory, "package.json"),
          JSON.stringify({ name, version: "1.0.0", license, ...(repository === null ? {} : { repository }) }),
        );
        writeFileSync(path.join(directory, "index.js"), "module.exports = 1;\n");
        if (licenceFile !== undefined) writeFileSync(path.join(directory, licenceFile), `${name} licence text\n`);
        return `${under}/node_modules/${name}/index.js`;
      };
      const metafileOf = (...inputs: string[]) => ({
        inputs: Object.fromEntries([["src/index.ts", {}], ...inputs.map((input) => [input, {}])]),
      });
      const owner = { name: "@libredb/provider-firebird", license: "MIT" };
      const driver = plant("driver", "node-firebird", "MPL-2.0", "LICENSE", "git+https://example.invalid/driver.git");
      const driverEither = plant(
        "driver-either",
        "node-firebird",
        "(GPL-3.0-only OR MPL-2.0)",
        "LICENCE.md",
        "https://example.invalid/driver-either",
      );
      const driverPermissive = plant("driver-permissive", "node-firebird", "MIT", "LICENSE");
      const driverCopyleft = plant("driver-copyleft", "node-firebird", "GPL-3.0-only", "LICENSE");
      const driverAnd = plant("driver-and", "node-firebird", "(GPL-3.0-only AND MPL-2.0)", "LICENSE");
      const sourceless = plant("sourceless", "node-firebird", "MPL-2.0", "LICENSE", null);
      const unlicensedFile = plant("unlicensed-file", "node-firebird", "MPL-2.0", undefined);
      const other = plant("other", "allowed", "MPL-2.0", "LICENSE", "git+https://example.invalid/allowed.git");
      const otherEither = plant("other", "@scope/either", "(GPL-3.0-only OR MPL-2.0)", "LICENCE.md");
      const permissive = plant("other", "@scope/permissive", "MIT", "LICENSE");
      const copyleft = plant("other", "@scope/copyleft", "GPL-3.0-only", "LICENSE");

      // node-firebird under MPL-2.0, alone or as an OR alternative: its licence text and where its source is.
      const rendered = renderNotices(metafileOf(driver), planted, owner);
      expect(rendered).toContain("\nnode-firebird@1.0.0 (MPL-2.0)\nSource: https://example.invalid/driver\n");
      expect(rendered).toContain("node-firebird licence text");
      expect(renderNotices(metafileOf(driverEither), planted, owner)).toContain(
        "\nnode-firebird@1.0.0 ((GPL-3.0-only OR MPL-2.0))\nSource: https://example.invalid/driver-either\n",
      );

      // A package of any other name under MPL-2.0, alone or as an OR alternative, is refused by name.
      expect(() => renderNotices(metafileOf(other), planted, owner)).toThrow(
        'allowed@1.0.0 is licensed "MPL-2.0", which LICENSE_ALLOWLIST in notices.mjs does not admit for allowed.',
      );
      expect(() => renderNotices(metafileOf(driver, otherEither), planted, owner)).toThrow(
        '@scope/either@1.0.0 is licensed "(GPL-3.0-only OR MPL-2.0)", which LICENSE_ALLOWLIST in notices.mjs does not admit for @scope/either.',
      );
      expect(() => renderNotices(metafileOf(permissive), planted, owner)).toThrow(
        '@scope/permissive@1.0.0 is licensed "MIT", which LICENSE_ALLOWLIST in notices.mjs does not admit for @scope/permissive.',
      );
      expect(() => renderNotices(metafileOf(driver, copyleft), planted, owner)).toThrow(
        '@scope/copyleft@1.0.0 is licensed "GPL-3.0-only"',
      );

      // node-firebird under a licence other than MPL-2.0, or under an AND expression, is refused.
      expect(() => renderNotices(metafileOf(driverPermissive), planted, owner)).toThrow(
        'node-firebird@1.0.0 is licensed "MIT", which LICENSE_ALLOWLIST in notices.mjs does not admit for node-firebird.',
      );
      expect(() => renderNotices(metafileOf(driverCopyleft), planted, owner)).toThrow(
        'node-firebird@1.0.0 is licensed "GPL-3.0-only"',
      );
      expect(() => renderNotices(metafileOf(driverAnd), planted, owner)).toThrow(
        'node-firebird@1.0.0 is licensed "(GPL-3.0-only AND MPL-2.0)"',
      );

      expect(() => renderNotices(metafileOf(sourceless), planted, owner)).toThrow(
        "node-firebird@1.0.0 is licensed MPL-2.0, and its package.json names no repository to say where its source is.",
      );
      expect(() => renderNotices(metafileOf(unlicensedFile), planted, owner)).toThrow(
        path.join(planted, "unlicensed-file", "node_modules", "node-firebird"),
      );
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "firebird-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "firebird-build-unused"), "--minify"],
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

/** A metafile of one output, `ENTRY`, whose text the planted directory holds. */
function textOutput(text: string): { readonly working: string; readonly metafile: Metafile } {
  const working = mkdtempSync(path.join(tmpdir(), "firebird-text-"));
  mkdirSync(path.join(working, "dist"), { recursive: true });
  writeFileSync(path.join(working, ENTRY), text);
  return { working, metafile: { inputs: {}, outputs: { [ENTRY]: { imports: [], inputs: {} } } } };
}

describe("the driver's code loads and script paths", () => {
  test("a rewrite of driver text must find its text exactly once, or the build throws naming the file", () => {
    const rewrite = { from: "load()", to: "none" };
    expect(rewriteExactly("a load() b", rewrite, "x.js")).toBe("a none b");
    expect(() => rewriteExactly("a b", rewrite, "x.js")).toThrow(
      'x.js: "load()" must be found exactly once, and is found 0 times',
    );
    expect(() => rewriteExactly("load() load()", rewrite, "x.js")).toThrow(
      'x.js: "load()" must be found exactly once, and is found 2 times',
    );
    // The one rewrite finds its text in the installed driver exactly once.
    expect(EXACT_REWRITES.map((entry) => entry.file)).toEqual(["node-firebird/lib/wire/connection.js"]);
    for (const entry of EXACT_REWRITES) {
      const file = path.resolve(PACKAGE, "../../node_modules", entry.file);
      expect(rewriteExactly(readFileSync(file, "utf8"), entry, file)).not.toContain(entry.from);
    }
  });

  test("an output that reads __dirname or __filename, or holds a code load text, fails the build naming it", () => {
    const outputs: string[] = [];
    try {
      for (const [text, refuse, message] of [
        ["const d=__dirname;", refuseDirname, `${ENTRY} reads __dirname`],
        ["const f=__filename;", refuseDirname, `${ENTRY} reads __filename`],
        ["process.env.FIREBIRD_NATIVE_DRIVER_PATH", refuseCodeLoads, `${ENTRY} holds "FIREBIRD_NATIVE_DRIVER_PATH"`],
        ['typeof require<"u"?require:x', refuseCodeLoads, `${ENTRY} holds "typeof require"`],
      ] as const) {
        const { working, metafile } = textOutput(text);
        outputs.push(working);
        expect(() => refuse(metafile, working)).toThrow(message);
      }
      const { working, metafile } = textOutput("export const dirnameless = 1;");
      outputs.push(working);
      expect(() => refuseDirname(metafile, working)).not.toThrow();
      expect(() => refuseCodeLoads(metafile, working)).not.toThrow();
    } finally {
      for (const directory of outputs) rmSync(directory, { recursive: true, force: true });
    }
  });

  test(
    "the real bundle reads no script path and loads no native driver: the loader is native-absent.cjs, which throws",
    () => {
      expect(bundle).not.toMatch(/\b(__dirname|__filename)\b/);
      for (const text of CODE_LOAD_TEXTS) expect(bundle).not.toContain(text);
      expect(inputs.some((input) => /node-firebird\/lib\/native\.js$/.test(input))).toBe(false);
      expect(inputs).toContain("native-absent.cjs");
      expect(bundle).toContain("The native Firebird driver is not part of this package");
      // The driver's messages come from the JSON file the bundle carries.
      expect(inputs.some((input) => input.endsWith("node-firebird/lib/firebird.msg.json"))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test("the notices read where a package's source is from its package.json's repository", () => {
    expect(sourceOf({ type: "git", url: "git+https://github.com/hgourvest/node-firebird.git" })).toBe(
      "https://github.com/hgourvest/node-firebird",
    );
    expect(sourceOf("https://example.invalid/probe")).toBe("https://example.invalid/probe");
    expect(sourceOf(undefined)).toBeUndefined();
    expect(sourceOf({ type: "git" })).toBeUndefined();
  });

  test.each([["node"], ["bun"]])(
    "the built record, opened under %s against a loopback port that refuses, answers a connection failure",
    (runtime) => {
      const executable = runtime === "bun" ? process.execPath : Bun.which("node");
      if (executable === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const entry = pathToFileURL(path.join(scratch, "out", "dist", "index.mjs")).href;
      const connection = {
        host: "firebird.invalid",
        port: REFUSED_LOOPBACK_PORT,
        database: "employee",
        user: "SYSDBA",
        password: crypto.randomUUID(),
      };
      const script = `
        const { default: record } = await import(${JSON.stringify(entry)});
        const socketEgress = { lookup: () => (_host, _options, callback) => callback(null, "127.0.0.1", 4) };
        const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
        try {
          await record.impl.open({ connection: ${JSON.stringify(connection)}, socketEgress, policy });
          console.log(JSON.stringify({ opened: true }));
        } catch (error) {
          const record = error[Symbol.for("libredb.provider-error")];
          console.log(JSON.stringify({ kind: record?.kind, engineCode: record?.engineCode }));
        }
      `;
      // Each child is bounded: Node.js by its heap, both by a timeout, so a defect that loops fails within seconds.
      const flags = runtime === "node" ? ["--max-old-space-size=256", "--input-type=module"] : ["--smol"];
      const run = Bun.spawnSync([executable, ...flags, "-e", script], {
        cwd: scratch,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 60_000,
      });
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout.toString().trim())).toEqual({ kind: "connection", engineCode: "ECONNREFUSED" });
    },
    BUILD_BOUND_MS,
  );
});
