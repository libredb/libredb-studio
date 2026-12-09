/**
 * The package's build, `node build.mjs`: one entry that holds the record, the manifest, the function table and yaml
 * 2.9.1's ES module build, with yaml's notices, and nothing else from under `node_modules`.
 *
 * Each of the build's metafile checks is held here on planted metafiles, shaped as esbuild's build writes them (one
 * entry output holding the package's modules and yaml's inputs), so a check that stops refusing what it refuses fails
 * a test. The rule that picks yaml's ES module build is held by an esbuild run over a two-line entry, whose metafile
 * the checks then read. The CLI's argument refusals run `node build.mjs` itself in a child, since they end its process.
 * The package's real build, run once for this file, holds that the kubeconfig importer parses through yaml's ES module
 * build: its metafile names no other yaml input, and its entry, loaded by `node` in a child with yaml's debugging
 * variables `LOG_TOKENS` and `LOG_STREAM` set, imports a kubeconfig and writes nothing to stdout or stderr. The record's
 * own titles under Node are tests/integration/node-runtime.test.ts.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import {
  BUNDLED_PACKAGES,
  buildPackage,
  DRIVER_VERSION,
  refuseDependencies,
  refuseExternals,
  refuseRuntimeReads,
  requireDriverVersion,
  requireReadOnlyModules,
  USAGE,
  yamlModuleBuild,
} from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

/** What the package's real build wrote, built once for the titles that read it. */
let realBuild: Promise<{ entry: string; metafile: { inputs: Record<string, unknown> } }> | undefined;
function builtPackage() {
  realBuild ??= (async () => {
    const directory = scratchDirectory();
    const metafile = path.join(directory, "meta.json");
    await buildPackage({ outdir: path.join(directory, "out"), metafile });
    return {
      entry: path.join(directory, "out", "dist", "index.mjs"),
      metafile: JSON.parse(readFileSync(metafile, "utf8")),
    };
  })();
  return realBuild;
}

/**
 * The program the Node child runs: it imports the bundle, reads a kubeconfig whose token is the one it is handed through
 * the package's importer, as Studio's server calls it, and exits 3 unless the one entry carries that token. It writes
 * nothing itself, so whatever reaches stdout or stderr was written by the bundle.
 */
const IMPORT_PROGRAM = `
import { pathToFileURL } from "node:url";
const [, , entry, token] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const text = [
  "apiVersion: v1",
  "kind: Config",
  "current-context: probe",
  "clusters:",
  "  - name: probe",
  "    cluster: {server: 'https://api.example:6443'}",
  "users:",
  "  - name: reader",
  "    user:",
  "      token: " + token,
  "contexts:",
  "  - name: probe",
  "    context: {cluster: probe, user: reader, namespace: shop}",
  "",
].join("\\n");
const answer = record.functions.kubernetes.importKubeconfig(text);
if (answer.entries.length !== 1 || answer.entries[0].fields.password !== token) process.exitCode = 3;
`;

/** One input of yaml's ES module build, as the metafile names it from the package's directory. */
function yamlInput(file: string): string {
  return `../../node_modules/yaml/browser/dist/${file}`;
}

type Edge = { path: string; kind: string; external?: boolean };
type Planted = {
  inputs: Record<string, { imports: Edge[] }>;
  outputs: Record<string, { imports: Edge[]; inputs: Record<string, object>; entryPoint?: string }>;
};

const ENTRY = "dist/index.mjs";

/** Real files of yaml's ES module build, so a check that reads an input's text reads yaml's own. */
const YAML_INPUTS = [
  yamlInput("index.js"),
  yamlInput("public-api.js"),
  yamlInput("parse/parser.js"),
  yamlInput("compose/composer.js"),
];

/**
 * A metafile with the build's shape: one entry output holding the package's modules and yaml's inputs, importing the
 * Node built-ins it names. `entryInputs`, `extraInputs`, `inputImports` and `external` change one side.
 */
function planted(
  options: {
    entryInputs?: string[];
    extraInputs?: string[];
    inputImports?: Record<string, Edge[]>;
    external?: string[];
  } = {},
): Planted {
  const entryInputs = options.entryInputs ?? [
    "src/index.ts",
    "src/provider.ts",
    "src/request-policy.ts",
    "src/client.ts",
    "src/commands.ts",
    "../provider-sdk/src/net/text-transport.ts",
  ];
  const inputs = [...entryInputs, ...YAML_INPUTS, ...(options.extraInputs ?? [])];
  return {
    inputs: Object.fromEntries(inputs.map((input) => [input, { imports: options.inputImports?.[input] ?? [] }])),
    outputs: {
      [ENTRY]: {
        entryPoint: "src/index.ts",
        imports: [
          { path: "node:crypto", kind: "import-statement", external: true },
          { path: "node:https", kind: "import-statement", external: true },
          ...(options.external ?? []).map((name) => ({ path: name, kind: "import-statement", external: true })),
        ],
        inputs: Object.fromEntries(inputs.map((input) => [input, {}])),
      },
    },
  };
}

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A fresh directory under the system's temporary directory, removed after the file's tests. */
function scratchDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "kubernetes-build-"));
  scratch.push(directory);
  return directory;
}

describe("the build's checks", () => {
  test("a bundle carrying a package other than yaml fails the build, naming it", () => {
    expect(BUNDLED_PACKAGES).toEqual(["yaml"]);
    expect(() => refuseDependencies(planted())).not.toThrow();
    // The SDK's inputs are the package's own vendor's, whichever path they come by.
    expect(() =>
      refuseDependencies(planted({ extraInputs: ["../../node_modules/@libredb/provider-sdk/src/index.ts"] })),
    ).not.toThrow();
    expect(() => refuseDependencies(planted({ extraInputs: ["../../node_modules/js-yaml/index.js"] }))).toThrow(
      "The bundle would carry js-yaml, outside its reviewed set, yaml alone. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    expect(() => refuseDependencies({ inputs: { "src/index.ts": { imports: [] } } })).toThrow(
      "The bundle would no longer carry yaml.",
    );
  });

  test("the packages outside the reviewed set are named in UTF-16 code unit order, whatever order the bundle holds them in", () => {
    // Held out of order. Code unit order puts "@" and capitals before lower case and "\u00e9" after "z", where a
    // locale-aware order would not.
    const extraInputs = ["zod", "\u00e9lan", "JSONStream", "@scope/kit"].map(
      (name) => `../../node_modules/${name}/index.js`,
    );
    expect(() => refuseDependencies(planted({ extraInputs }))).toThrow(
      "The bundle would carry @scope/kit, JSONStream, zod, \u00e9lan, outside",
    );
  });

  test("a yaml at another version than 2.9.1 fails the build, naming the version", () => {
    expect(DRIVER_VERSION).toBe("2.9.1");
    expect(() => requireDriverVersion(planted(), PACKAGE)).not.toThrow();
    // A working directory whose node_modules holds yaml 2.8.0; the metafile's paths are read relative to it, here
    // `pkg`, as the build reads them from the package.
    const working = scratchDirectory();
    const packageDirectory = path.join(working, "pkg");
    mkdirSync(packageDirectory, { recursive: true });
    mkdirSync(path.join(working, "node_modules", "yaml"), { recursive: true });
    writeFileSync(
      path.join(working, "node_modules", "yaml", "package.json"),
      JSON.stringify({ name: "yaml", version: "2.8.0" }),
    );
    const relocated = JSON.parse(JSON.stringify(planted()).replaceAll("../../node_modules/", "../node_modules/"));
    expect(() => requireDriverVersion(relocated, packageDirectory)).toThrow(
      `The bundle holds yaml 2.8.0 in ${ENTRY}, where the package is measured against 2.9.1 exactly.`,
    );
    // Two copies of yaml are refused by count, whatever their versions.
    const twice = planted({ extraInputs: ["../../node_modules/other/node_modules/yaml/browser/dist/index.js"] });
    expect(() => requireDriverVersion(twice, PACKAGE)).toThrow(
      "The bundle holds 2 copies of yaml, where it must hold exactly one.",
    );
    expect(() => requireDriverVersion({ inputs: { "src/index.ts": { imports: [] } }, outputs: {} }, PACKAGE)).toThrow(
      "The bundle holds no yaml, which the YAML view and the kubeconfig importer read with.",
    );
  });

  test.each(["process", "node:process", "buffer", "fs"])(
    "an output importing a Node built-in from yaml's inputs fails the build, naming it: %s",
    (builtin) => {
      expect(() => refuseRuntimeReads(planted(), PACKAGE)).not.toThrow();
      const parser = yamlInput("parse/parser.js");
      const reading = planted({
        inputImports: { [parser]: [{ path: builtin, kind: "require-call", external: true }] },
      });
      expect(() => refuseRuntimeReads(reading, PACKAGE)).toThrow(
        `The bundle would read the process from yaml: ${parser} imports ${builtin}. Only yaml's ES module build, which reads nothing of the process, may be bundled.`,
      );
      // A package's own module may import a built-in: the rule is yaml's.
      const own = planted({ inputImports: { "src/client.ts": [{ path: builtin, kind: "import-statement" }] } });
      expect(() => refuseRuntimeReads(own, PACKAGE)).not.toThrow();
    },
  );

  test("a yaml input that names process fails the build, naming the input", () => {
    // A working directory whose yaml input reads an environment variable, as yaml's Node.js build does.
    const working = scratchDirectory();
    const packageDirectory = path.join(working, "pkg");
    const parser = path.join(working, "node_modules", "yaml", "browser", "dist", "parse");
    mkdirSync(packageDirectory, { recursive: true });
    mkdirSync(parser, { recursive: true });
    writeFileSync(path.join(parser, "parser.js"), "export const debug = process.env.SOME_SWITCH;\n");
    const input = "../node_modules/yaml/browser/dist/parse/parser.js";
    const metafile = { inputs: { "src/index.ts": { imports: [] }, [input]: { imports: [] } }, outputs: {} };
    expect(() => refuseRuntimeReads(metafile, packageDirectory)).toThrow(
      `The bundle would read the process from yaml: ${input} names process. Only yaml's ES module build, which reads nothing of the process, may be bundled.`,
    );
    // The package's own modules are not read for the word.
    writeFileSync(path.join(parser, "parser.js"), "export const text = 1;\n");
    expect(() => refuseRuntimeReads(metafile, packageDirectory)).not.toThrow();
  });

  test.each(["yaml", "js-yaml", "./chunk.mjs", "https://example.invalid/x.mjs"])(
    "an external import that is no Node built-in fails the build, naming it: %s",
    (specifier) => {
      expect(() => refuseExternals(planted())).not.toThrow();
      expect(() => refuseExternals(planted({ external: ["node:tls", "net"] }))).not.toThrow();
      expect(() => refuseExternals(planted({ external: [specifier] }))).toThrow(
        `The bundle would import ${specifier} (in ${ENTRY}), which is no Node.js built-in: Studio's admission refuses every bare specifier a package imports, and the package's one output imports nothing else.`,
      );
    },
  );

  test("a bundle without the request policy, the client or the command table fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted())).not.toThrow();
    expect(() =>
      requireReadOnlyModules(planted({ entryInputs: ["src/index.ts", "src/request-policy.ts", "src/client.ts"] })),
    ).toThrow(
      "The bundle would not carry src/commands.ts: the request policy admits only reads, the client sends every request through it, and the command table holds only read commands, so the entry must reach all three.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": { imports: [] } } })).toThrow(
      "The bundle would not carry src/request-policy.ts and src/client.ts and src/commands.ts:",
    );
  });
});

describe("yaml's ES module build", () => {
  test("yaml resolves to its ES module build, which the build's checks admit", async () => {
    // A two-line entry that parses a document, read from the package's directory and bundled for Node.js as the
    // build bundles the package: without the rule, the exports map's `node` condition picks yaml's Node.js build.
    const directory = scratchDirectory();
    const result = await build({
      absWorkingDir: PACKAGE,
      stdin: {
        contents: 'import { parseDocument } from "yaml";\nexport const read = (text: string) => parseDocument(text);\n',
        resolveDir: PACKAGE,
        sourcefile: "entry.ts",
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node24",
      write: false,
      outdir: path.join(directory, "out"),
      metafile: true,
      logLevel: "silent",
      plugins: [yamlModuleBuild],
    });
    const yamlInputs = Object.keys(result.metafile.inputs).filter((input) => input.includes("node_modules/yaml/"));
    expect(yamlInputs.length).toBeGreaterThan(0);
    expect(yamlInputs.filter((input) => !input.startsWith("../../node_modules/yaml/browser/"))).toEqual([]);
    expect(() => refuseDependencies(result.metafile)).not.toThrow();
    expect(() => requireDriverVersion(result.metafile, PACKAGE)).not.toThrow();
    expect(() => refuseRuntimeReads(result.metafile, PACKAGE)).not.toThrow();
    expect(() => refuseExternals(result.metafile)).not.toThrow();
  }, 60_000);

  test("the importer parses through yaml's ES module build", async () => {
    const { metafile } = await builtPackage();
    const inputs = Object.keys(metafile.inputs);
    expect(inputs).toContain("src/kubeconfig-import.ts");
    const yamlInputs = inputs.filter((input) => input.includes("node_modules/yaml/"));
    expect(yamlInputs.length).toBeGreaterThan(0);
    expect(yamlInputs.filter((input) => !input.startsWith("../../node_modules/yaml/browser/"))).toEqual([]);
  }, 60_000);

  test("the built importer, run under Node with LOG_TOKENS and LOG_STREAM set, writes nothing to stdout or stderr", async () => {
    const { entry } = await builtPackage();
    const node = Bun.which("node");
    if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
    const program = path.join(scratchDirectory(), "import.mjs");
    writeFileSync(program, IMPORT_PROGRAM);
    const token = crypto.randomUUID();
    const child = Bun.spawn([node, "--max-old-space-size=256", program, entry, token], {
      env: { ...process.env, LOG_TOKENS: "1", LOG_STREAM: "1" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  }, 120_000);
});

describe("the notices", () => {
  test("the notices carry yaml's licence", () => {
    const text = renderNotices(planted(), PACKAGE, { name: "@libredb/provider-kubernetes", license: "MIT" });
    expect(text).toStartWith("Third-party notices for @libredb/provider-kubernetes\n");
    const entries = text.split(`\n${"-".repeat(80)}\n`).slice(1);
    expect(entries.map((entry) => entry.split("\n")[0])).toEqual(["yaml@2.9.1 (ISC)"]);
    const license = readFileSync(path.join(PACKAGE, "../../node_modules/yaml/LICENSE"), "utf8").trimEnd();
    expect(entries[0]).toContain(`\nLICENSE:\n\n${license}\n`);
  });
});

describe("the build's command line", () => {
  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "kubernetes-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "kubernetes-build-unused"), "--minify"],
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
