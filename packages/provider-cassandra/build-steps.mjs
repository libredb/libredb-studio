/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `cassandra-driver` 4.10.0 with the packages it brings (long and adm-zip) and the SDK included, bundled by esbuild's
 * JS API with code splitting into the manifest's `runtime.entry` under the output directory and the chunks it imports
 * under `chunks/` beside it, and at the directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of
 * every package the bundle includes (notices.mjs says how), and nothing else written there. esbuild's default for legal
 * comments is kept, so a licence banner an input carries stays in the bundle too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. So the record reaches src/session.ts, through which alone the driver adapter
 * (src/driver-transport.ts) and so cassandra-driver are reached, by one literal relative `import("./session")` in its
 * open, and esbuild writes the session and everything only it reaches into a chunk of its own. Two checks read the
 * metafile once esbuild has written the bundle and before the notices are written, each throwing with what it found,
 * so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds cassandra-driver, at
 *   `CASSANDRA_DRIVER_VERSION` exactly, read from the package.json in the directory its inputs name, and src/session.ts
 *   beside it.
 *
 * THE DRIVER. The package speaks to Cassandra through cassandra-driver, declared at 4.10.0 exactly in the package's
 * dependencies, and the build holds the version it bundles to `CASSANDRA_DRIVER_VERSION`. The driver and the packages
 * it reaches are CommonJS, and a CommonJS `require()` of a Node built-in becomes a static ES import of it, through two
 * virtual modules, so esbuild writes no `__require` shim that would need `createRequire` at run time.
 *
 * STUDIO'S PATCH. The workspace installs cassandra-driver 4.10.0 with Studio's patch
 * (patches/cassandra-driver@4.10.0.patch, a byte copy of the repository's root patch, which the install applies by its
 * `cassandra-driver@4.10.0` key): a frame the driver cannot read fails its connection by name instead of leaving the
 * stream's error unheard, and a connection whose open already failed is not opened again. The build bundles the
 * installed text, so it holds that the text is the patched one, in two steps:
 * - `requirePatchedText`, as esbuild loads each file the patch names: the text holds every added line of each of the
 *   file's hunks, comments included, as a whole line, and each hunk's patched lines (its context and added lines, in
 *   order) and not its unpatched lines (its context and removed lines, in order); otherwise the build throws naming the
 *   file and the line or the hunk. A removed line is judged with its hunk, not alone, since a line such as `try {` is
 *   held by other lines of the file too. esbuild drops comments and renames identifiers when it writes the bundle, so
 *   the check reads the text it is handed, not the text it writes.
 * - `requirePatchedInputs`, over the metafile: each file the patch names is an input of the bundle with bytes in the
 *   output, so the patched code is code the bundle carries.
 *
 * THREE EXACT REWRITES of driver text (`exactRewrites`), each found exactly once in its file or the build throws naming
 * the file, so a driver upgrade that moves the text fails the build by name instead of shipping a bundle that loads
 * what it cannot:
 * - The driver loads its one optional peer dependency, kerberos, by a `require('kerberos')` inside a try at two sites:
 *   lib/insights-client.js, whose catch leaves the module unset (the insights report then names no kerberos version),
 *   and lib/auth/dse-gssapi-auth-provider.js, whose catch answers a load that throws with code `MODULE_NOT_FOUND` with
 *   the driver's own missing-module error, 'You must install module "kerberos" to use GSSAPI auth provider'. A bundle
 *   has no `node_modules` to load a peer from, and Studio's admission refuses every bare specifier a package imports,
 *   so each `require` becomes `OPTIONAL_PEER_ABSENT`, an expression that throws an Error with that code saying the
 *   peer is not bundled, and both sites answer it as they answer a peer an install lacks. Studio's own install holds no
 *   kerberos either.
 * - lib/insights-client.js's `_getAppInfo` reads `require.main` to find the application's package.json when the client
 *   names no application, for the insights report a DSE server is sent. An ES module has no `require`, so esbuild would
 *   keep the read through its `__require` shim, which reads `require` other than to call it, a load Studio's lock
 *   refuses; the shim answers undefined under an ES module anyway, so the read becomes `undefined`, and the report names
 *   the driver's default application, 'Default Node.js Application'.
 * `requireRewrittenInputs` holds that each rewritten file is an input of the bundle exactly once, so a rewrite applied
 * nowhere fails the build too.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { isSdkInput, renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

const here = path.dirname(fileURLToPath(import.meta.url));
const builtins = new Set(builtinModules);

/**
 * The CLI's arguments: `--outdir`, an absolute directory, and optionally `--metafile`, an absolute file outside the
 * artifact that receives esbuild's metafile. Anything else answers undefined.
 */
export function parseBuildArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { outdir: { type: "string" }, metafile: { type: "string" } },
      strict: true,
    }));
  } catch {
    return undefined;
  }
  if (values.outdir === undefined || !path.isAbsolute(values.outdir)) return undefined;
  if (values.metafile !== undefined && !path.isAbsolute(values.metafile)) return undefined;
  return { outdir: values.outdir, ...(values.metafile === undefined ? {} : { metafile: values.metafile }) };
}

/** A CommonJS `require` of a built-in becomes a static import of it. */
const builtinRequires = {
  name: "builtin-require-to-import",
  setup(esbuild) {
    esbuild.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind !== "require-call") return undefined;
      if (args.path.startsWith("builtin-esm:")) return { path: args.path.slice(12), namespace: "builtin-esm" };
      const bare = args.path.startsWith("node:") ? args.path.slice(5) : args.path;
      if (!builtins.has(bare)) return undefined;
      return { path: bare, namespace: "builtin-cjs" };
    });
    esbuild.onLoad({ filter: /.*/, namespace: "builtin-cjs" }, (args) => ({
      contents: `module.exports = require(${JSON.stringify(`builtin-esm:${args.path}`)}).default;`,
      loader: "js",
    }));
    esbuild.onLoad({ filter: /.*/, namespace: "builtin-esm" }, (args) => ({
      contents: `import m from ${JSON.stringify(`node:${args.path}`)};\nexport default m;\n`,
      loader: "js",
    }));
  },
};

/** The cassandra-driver version the package is measured against. */
export const CASSANDRA_DRIVER_VERSION = "4.10.0";

/** Studio's patch of cassandra-driver, the package's byte copy of the repository's root patch, relative to the package. */
export const PATCH_FILE = `patches/cassandra-driver@${CASSANDRA_DRIVER_VERSION}.patch`;

/**
 * One file a unified diff changes: its path relative to the patched package (the `b/` side of its `diff --git` line)
 * and its hunks, each line of a hunk with its operation, `" "` for context, `"+"` added and `"-"` removed.
 *
 * @typedef {{ file: string, hunks: { header: string, lines: { op: " " | "+" | "-", text: string }[] }[] }} PatchedFile
 */

/**
 * The files `text`, a unified diff as git writes it, changes, in its order.
 *
 * @returns {PatchedFile[]}
 * @throws {Error} Naming the line, when a line inside a hunk is none of context, added, removed or git's no-newline
 *   marker, or a hunk comes before any file.
 */
export function parsePatch(text) {
  const files = [];
  let hunk;
  for (const [index, line] of text.split("\n").entries()) {
    const header = /^diff --git a\/\S+ b\/(\S+)$/.exec(line);
    if (header !== null) {
      files.push({ file: header[1], hunks: [] });
      hunk = undefined;
      continue;
    }
    if (line.startsWith("@@ ")) {
      const current = files.at(-1);
      if (current === undefined) throw new Error(`${PATCH_FILE} line ${index + 1}: a hunk before any file`);
      hunk = { header: line, lines: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (hunk === undefined || line === "" || line.startsWith("\\ ")) continue;
    const op = line[0];
    if (op !== " " && op !== "+" && op !== "-") {
      throw new Error(`${PATCH_FILE} line ${index + 1} is no line of a hunk: ${JSON.stringify(line)}`);
    }
    hunk.lines.push({ op, text: line.slice(1) });
  }
  return files;
}

/** The package's patch, read and parsed. */
export function readPatch() {
  return parsePatch(readFileSync(path.join(here, PATCH_FILE), "utf8"));
}

/** A hunk's lines before the patch (its context and removed lines) and after it (its context and added lines). */
function hunkImages(hunk) {
  const side = (kept) =>
    hunk.lines
      .filter((line) => line.op === " " || line.op === kept)
      .map((line) => line.text)
      .join("\n");
  return { before: side("-"), after: side("+") };
}

/**
 * Whether `text`, the installed text of the file `entry` names, holds every added line of each of its hunks as a whole
 * line, and each hunk's lines after the patch and not its lines before it.
 *
 * @throws {Error} Naming `file` and the first added line the text lacks, else the first hunk whose lines after the
 *   patch it lacks, else the first hunk whose lines before the patch it holds.
 */
export function requirePatchedText(text, entry, file) {
  const lines = new Set(text.split("\n"));
  const missing = entry.hunks.flatMap((hunk) => hunk.lines).find((line) => line.op === "+" && !lines.has(line.text));
  if (missing !== undefined) {
    throw new Error(
      `${file}: the line ${JSON.stringify(missing.text)} of ${PATCH_FILE} is not in the text the build bundles.`,
    );
  }
  for (const hunk of entry.hunks) {
    const { before, after } = hunkImages(hunk);
    if (!text.includes(after)) {
      throw new Error(
        `${file}: the hunk ${JSON.stringify(hunk.header)} of ${PATCH_FILE} is not in the text the build bundles.`,
      );
    }
    if (before !== after && text.includes(before)) {
      throw new Error(
        `${file}: the lines the hunk ${JSON.stringify(hunk.header)} of ${PATCH_FILE} replaces are in the text the build bundles.`,
      );
    }
  }
}

/** The esbuild filter of the file `relative` names under `node_modules`, on either separator. */
function fileFilter(relative) {
  const escaped = relative
    .split("/")
    .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\\\/]");
  return new RegExp(`[\\\\/]node_modules[\\\\/]${escaped}$`);
}

/** Each file the patch names, checked by `requirePatchedText` as esbuild loads it. */
function patchedText(patch) {
  return {
    name: "patched-text",
    setup(esbuild) {
      for (const entry of patch) {
        esbuild.onLoad({ filter: fileFilter(`cassandra-driver/${entry.file}`) }, (args) => {
          const text = readFileSync(args.path, "utf8");
          requirePatchedText(text, entry, args.path);
          return { contents: text, loader: "js" };
        });
      }
    },
  };
}

/** The driver's one optional peer dependency. */
const OPTIONAL_PEER = "kerberos";

/**
 * The expression a load of the optional peer `name` becomes: it throws an Error with code `MODULE_NOT_FOUND` saying the
 * peer is not bundled, which each site's own catch answers as it answers a peer an install lacks.
 */
export function OPTIONAL_PEER_ABSENT(name) {
  const message = `Cannot find module '${name}': @libredb/provider-cassandra bundles none of the driver's optional peer dependencies.`;
  return `(() => { throw Object.assign(new Error(${JSON.stringify(message)}), { code: "MODULE_NOT_FOUND" }); })()`;
}

/**
 * The rewrites of driver text, each of one file named under `node_modules`, `from` found there exactly once, applied in
 * this order: the optional peer's `require` at each of its two sites becomes `OPTIONAL_PEER_ABSENT` of it, and the
 * insights client's read of the main module becomes `undefined`.
 */
export function exactRewrites() {
  const peer = { from: `require('${OPTIONAL_PEER}')`, to: OPTIONAL_PEER_ABSENT(OPTIONAL_PEER) };
  return Object.freeze([
    Object.freeze({ file: "cassandra-driver/lib/insights-client.js", ...peer }),
    Object.freeze({ file: "cassandra-driver/lib/auth/dse-gssapi-auth-provider.js", ...peer }),
    Object.freeze({
      file: "cassandra-driver/lib/insights-client.js",
      from: "if (require.main && require.main.filename) {",
      to: "if (undefined) {",
    }),
  ]);
}

/**
 * `text` with `rewrite.from` replaced by `rewrite.to`.
 *
 * @throws {Error} Naming `file` and the count, when `rewrite.from` is not found in `text` exactly once.
 */
export function rewriteExactly(text, rewrite, file) {
  const found = text.split(rewrite.from).length - 1;
  if (found !== 1) {
    throw new Error(`${file}: ${JSON.stringify(rewrite.from)} must be found exactly once, and is found ${found} times`);
  }
  return text.replace(rewrite.from, () => rewrite.to);
}

/** Every rewrite of `exactRewrites`, applied in order to its file as esbuild loads it. */
const exactRewritesPlugin = {
  name: "exact-rewrites",
  setup(esbuild) {
    const byFile = Map.groupBy(exactRewrites(), (rewrite) => rewrite.file);
    for (const [file, rewrites] of byFile) {
      esbuild.onLoad({ filter: fileFilter(file) }, (args) => ({
        contents: rewrites.reduce(
          (text, rewrite) => rewriteExactly(text, rewrite, args.path),
          readFileSync(args.path, "utf8"),
        ),
        loader: "js",
      }));
    }
  },
};

/**
 * The esbuild plugins every build of the package bundles the driver with: built-in requires as static imports, the
 * patch's check of the installed text, and the exact rewrites.
 */
export function driverPlugins(patch = readPatch()) {
  return [builtinRequires, patchedText(patch), exactRewritesPlugin];
}

/** The `node_modules` package an input belongs to, by its last `node_modules/<name>` or `@scope/<name>`, or undefined. */
function packageOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  if (at === -1) return undefined;
  return segments.slice(at + 1, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/** An input's path inside the `node_modules` package it belongs to. */
function withinPackage(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  return segments.slice(at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/**
 * Whether each file the patch names is an input of the bundle with bytes in its one output, and the driver that input
 * belongs to is `CASSANDRA_DRIVER_VERSION` exactly, read from the package.json of its directory under `workingDir` (the
 * directory the metafile's input paths are relative to).
 *
 * @throws {Error} Naming the first such file the bundle does not carry, or the version it carries.
 */
export function requirePatchedInputs(metafile, patch = readPatch(), workingDir = here) {
  const carried = Object.values(metafile.outputs).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(([input, entry]) => packageOf(input) === "cassandra-driver" && (entry.bytesInOutput ?? 0) > 0)
      .map(([input]) => input),
  );
  for (const { file } of patch) {
    const input = carried.find((candidate) => withinPackage(candidate) === file);
    if (input === undefined) {
      throw new Error(
        `The bundle would not carry cassandra-driver/${file}, which ${PATCH_FILE} changes: the patched driver is the one the package runs.`,
      );
    }
    const directory = input.slice(0, input.length - file.length - 1);
    const version = JSON.parse(readFileSync(path.resolve(workingDir, directory, "package.json"), "utf8")).version;
    if (version !== CASSANDRA_DRIVER_VERSION) {
      throw new Error(
        `The bundle carries cassandra-driver ${version}, where the package is measured against ${CASSANDRA_DRIVER_VERSION} exactly.`,
      );
    }
  }
}

/** The directory, relative like the input, of the `node_modules` package the input belongs to. */
function packageDirectoryOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  return segments.slice(0, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/** The driver package the driver chunk holds. */
const DRIVER = "cassandra-driver";

/** The package's own module the driver chunk must hold: the session, through which alone the driver is reached. */
const SESSION = "src/session.ts";

/** The outputs reached from `starts` by import edges of `kind`, the starts included. */
function closure(metafile, starts, kind) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length > 0) {
    const output = stack.pop();
    if (seen.has(output)) continue;
    const entry = metafile.outputs[output];
    if (entry === undefined) throw new Error(`The metafile names an output it does not describe: ${output}.`);
    seen.add(output);
    for (const edge of entry.imports) if (!edge.external && edge.kind === kind) stack.push(edge.path);
  }
  return seen;
}

/**
 * Whether the outputs `entryOutput` reaches by static imports hold no input from under `node_modules` other than the
 * SDK's published form (`isSdkInput`).
 *
 * @throws {Error} Naming each such input and the output that holds it, when there is one.
 */
export function refuseEntryClosure(metafile, entryOutput) {
  const found = [...closure(metafile, [entryOutput], "import-statement")]
    .flatMap((output) => Object.keys(metafile.outputs[output].inputs).map((input) => ({ output, input })))
    .filter(({ input }) => input.includes("node_modules/") && !isSdkInput(input));
  if (found.length > 0) {
    throw new Error(
      `The entry's static closure would load a package on import: ${found.map(({ output, input }) => `${input} (in ${output})`).join(", ")}. Only the chunk the record's open imports may hold the driver.`,
    );
  }
}

/**
 * The one output that the entry reaches only through a dynamic import and that holds `cassandra-driver`, at
 * `CASSANDRA_DRIVER_VERSION`, read from the package.json of the directory its inputs name under `workingDir` (the
 * directory the metafile's input paths are relative to), with the session beside it.
 *
 * @returns {string} The driver chunk's output path.
 * @throws {Error} Naming the outputs that hold the driver, the session the chunk lacks, or the copies or the version
 *   it holds.
 */
export function requireDriverChunk(metafile, entryOutput, workingDir = here) {
  const statics = closure(metafile, [entryOutput], "import-statement");
  const dynamicStarts = [...statics].flatMap((output) =>
    metafile.outputs[output].imports
      .filter((edge) => !edge.external && edge.kind === "dynamic-import")
      .map((edge) => edge.path),
  );
  const lazy = [...closure(metafile, dynamicStarts, "import-statement")].filter((output) => !statics.has(output));
  const holders = Object.keys(metafile.outputs).filter((output) =>
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === DRIVER),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold ${DRIVER}; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  if (!inputs.includes(SESSION)) {
    throw new Error(`The driver chunk ${chunk} would not hold ${SESSION}: the session loads only with the driver.`);
  }
  const directories = [
    ...new Set(inputs.filter((input) => packageOf(input) === DRIVER).map((input) => packageDirectoryOf(input))),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunk ${chunk} holds ${directories.length} copies of ${DRIVER}, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== CASSANDRA_DRIVER_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds ${DRIVER} ${version}, where the package is measured against ${CASSANDRA_DRIVER_VERSION} exactly.`,
    );
  }
  return chunk;
}

/**
 * Whether the file of each of `exactRewrites` is exactly one input of the bundle.
 *
 * @throws {Error} Naming the rewrite's file and the number of inputs it applies to.
 */
export function requireRewrittenInputs(metafile) {
  for (const file of new Set(exactRewrites().map((rewrite) => rewrite.file))) {
    const filter = fileFilter(file);
    const count = Object.keys(metafile.inputs).filter((input) => filter.test(`/${input}`)).length;
    if (count !== 1) {
      throw new Error(`The rewrite of ${file} must apply to exactly one input of the bundle, and applies to ${count}.`);
    }
  }
}

/** Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given. */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const patch = readPatch();
  const entry = path.posix.parse(manifest.runtime.entry);
  if (entry.ext !== ".mjs") throw new Error(`runtime.entry must name an .mjs file: ${manifest.runtime.entry}.`);
  const result = await build({
    absWorkingDir: here,
    entryPoints: { [entry.name]: "src/index.ts" },
    bundle: true,
    // Minified with names kept, so the artifact every channel ships stays within the VS Code extension's size
    // budget, and its classes and functions keep their names.
    minify: true,
    keepNames: true,
    format: "esm",
    platform: "node",
    target: "node24",
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    splitting: true,
    outdir: path.join(outdir, entry.dir),
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    plugins: driverPlugins(patch),
    // The notices and the checks read the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  refuseEntryClosure(result.metafile, entryOutput);
  requireDriverChunk(result.metafile, entryOutput);
  requirePatchedInputs(result.metafile, patch);
  requireRewrittenInputs(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}
