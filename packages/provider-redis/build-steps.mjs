/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API with code splitting, minified with names kept, into the manifest's
 * `runtime.entry` under the output directory and the chunks it imports under `chunks/` beside it, and at the
 * directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes
 * (notices.mjs says how), and nothing else written there. esbuild's default for legal comments is kept, so a licence
 * banner an input carries stays in the bundle too.
 *
 * THE DRIVER. The package speaks to Redis through ioredis, declared at 5.11.1 exactly in the package's dependencies,
 * and the build holds the version it bundles to `IOREDIS_VERSION`. ioredis brings eight packages: @ioredis/commands,
 * cluster-key-slot, debug, denque, ms (debug's), redis-errors, redis-parser and standard-as-callback.
 *
 * STUDIO'S PATCH. The workspace installs ioredis 5.11.1 with Studio's patch (patches/ioredis@5.11.1.patch, a byte copy
 * of the repository's root patch, which the install applies by its `ioredis@5.11.1` key): a reply the parser cannot
 * hold fails its command instead of killing the process, an error the socket survives fails the commands in flight,
 * and a closed connection fails the commands it will not send again. The build bundles the installed text, so it holds
 * that the text is the patched one, in two steps:
 * - `requirePatchedText`, as esbuild loads each file the patch names: the text holds every added line of each of the
 *   file's hunks, comments included, as a whole line, and none of the hunk's removed lines; otherwise the build throws
 *   naming the file and the line. esbuild drops comments and renames identifiers when it writes the bundle, so the
 *   check reads the text it is handed, not the text it writes.
 * - `requirePatchedInputs`, over the metafile: each of the three files is an input of the driver chunk with bytes in
 *   the output, so the patched code is code the bundle carries.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. So the record reaches src/wire.ts, the only value importer of ioredis and the one module
 * through which the record reaches src/client.ts and every module that value-imports it, by one literal relative
 * `import("./wire")` when a call needs a connection, and esbuild writes that module and everything only it reaches into
 * a chunk of its own.
 *
 * THREE EXACT REWRITES of driver text (`exactRewrites`), each found exactly once in its file or the build throws naming
 * the file, so a driver upgrade that moves the text fails the build by name instead of shipping a bundle that reads
 * what it cannot:
 * - debug 4.4.3's src/node.js loads supports-color in a try; the constant it assigns becomes null, so debug keeps its
 *   basic colour list, which matters only with `DEBUG` set, and the bundle carries neither supports-color nor the
 *   has-flag it reads the environment and argv through, whatever the install holds (Kafka's package does the same).
 * - ioredis's `getPackageMeta` (built/utils/index.js) reads its own package.json from `__dirname` on every connect, to
 *   send the version as `CLIENT SETINFO LIB-VER`; an ES module has no `__dirname` under Node.js, so the read failed and
 *   ioredis sent `error-fetching-version`. The read becomes the version the build read from the package.json of the
 *   ioredis it bundles.
 * - ioredis's `Command` (built/Command.js) hands `__dirname` to `optimizeErrorStack` when it rejects a command under
 *   `showFriendlyErrorStack`, which the package never sets; the directory becomes `""`, which leaves the stack's
 *   first line alone, so the bundle carries no read of the script directory.
 * `requireRewrittenInputs` holds that each rewritten file is an input of the bundle exactly once, so a rewrite applied
 * nowhere fails the build too.
 *
 * The checks read the metafile once esbuild has written the bundle and before the notices are written, each throwing
 * with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds ioredis, at
 *   `IOREDIS_VERSION` exactly, read from the package.json in the directory its inputs name, and src/wire.ts and
 *   src/client.ts beside it.
 * - `requirePatchedInputs`: above.
 * - `refuseDependencies`: the packages from under `node_modules` the whole bundle carries are exactly
 *   `DRIVER_PACKAGES`; a new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `requireRewrittenInputs`: above.
 * - `refuseBareImports`: no output imports a specifier that is neither one of its own chunks nor a Node.js built-in, so
 *   the bundle meets Studio's admission rule, which refuses every bare specifier a package's modules import. The
 *   built-in list read here is the running Node.js's own; Studio's admission judges against its own committed list.
 * - `requireReadOnlyModules`: the bundle carries what keeps the agent's commands reads: src/agent-statement.ts, the
 *   agent's closed command table, and src/read-only-proof.ts, the read-only ACL proof its connection opens with.
 * - `refuseDirname`: no output reads `__dirname` or `__filename`, which an ES module has no binding for.
 * - `refuseRuntimeLoads`: no output loads at run time what Studio's lock cannot record, by the rule Studio's pack, lock
 *   and key commands apply to every module file of a package, so the bundle is one the pack step takes.
 *
 * A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so esbuild
 * writes no `__require` shim that would need `createRequire` at run time (ioredis and its packages are CommonJS).
 *
 * The package reads no environment variable, so the manifest declares none; debug reads `DEBUG` and its own
 * `DEBUG_*` variables, the driver's reads, as in Kafka's bundle.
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
import ts from "typescript";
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

/** The ioredis version the package is measured against. */
export const IOREDIS_VERSION = "5.11.1";

/** Studio's patch of ioredis, the package's byte copy of the repository's root patch, relative to the package. */
export const PATCH_FILE = `patches/ioredis@${IOREDIS_VERSION}.patch`;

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

/**
 * Whether `text`, the installed text of the file `entry` names, holds every added line of each of its hunks as a whole
 * line, and none of their removed lines.
 *
 * @throws {Error} Naming `file` and the first added line the text lacks, else the first removed line it holds.
 */
export function requirePatchedText(text, entry, file) {
  const lines = new Set(text.split("\n"));
  const all = entry.hunks.flatMap((hunk) => hunk.lines);
  const missing = all.find((line) => line.op === "+" && !lines.has(line.text));
  if (missing !== undefined) {
    throw new Error(
      `${file}: the line ${JSON.stringify(missing.text)} of ${PATCH_FILE} is not in the text the build bundles.`,
    );
  }
  const kept = all.find((line) => line.op === "-" && lines.has(line.text));
  if (kept !== undefined) {
    throw new Error(
      `${file}: the line ${JSON.stringify(kept.text)}, which ${PATCH_FILE} removes, is in the text the build bundles.`,
    );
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
        esbuild.onLoad({ filter: fileFilter(`ioredis/${entry.file}`) }, (args) => {
          const text = readFileSync(args.path, "utf8");
          requirePatchedText(text, entry, args.path);
          return { contents: text, loader: "js" };
        });
      }
    },
  };
}

/** The text of `getPackageMeta`'s read of ioredis's package.json from the script directory. */
const PACKAGE_META_READ = [
  '        const filePath = (0, path_1.resolve)(__dirname, "..", "..", "package.json");',
  '        const data = await fs_1.promises.readFile(filePath, "utf8");',
  "        const parsed = JSON.parse(data);",
].join("\n");

/**
 * The rewrites of driver text, each of one file named under `node_modules`, `from` found there exactly once:
 * `getPackageMeta`'s answer is `version`, the version of the ioredis the build bundles.
 */
export function exactRewrites(version) {
  return Object.freeze([
    Object.freeze({
      file: "debug/src/node.js",
      from: "const supportsColor = require('supports-color');",
      to: "const supportsColor = null;",
    }),
    Object.freeze({
      file: "ioredis/built/utils/index.js",
      from: PACKAGE_META_READ,
      to: `        const parsed = { version: ${JSON.stringify(version)} };`,
    }),
    Object.freeze({
      file: "ioredis/built/Command.js",
      from: "reject((0, utils_1.optimizeErrorStack)(err, this.errorStack.stack, __dirname));",
      to: 'reject((0, utils_1.optimizeErrorStack)(err, this.errorStack.stack, ""));',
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

/** The version in the package.json of the ioredis whose file `file` is, a path under its `node_modules/ioredis`. */
function ioredisVersionOf(file) {
  const marker = "/node_modules/ioredis/";
  const at = file.replaceAll("\\", "/").lastIndexOf(marker);
  if (at === -1) throw new Error(`${file} is no file of an installed ioredis.`);
  const directory = file.slice(0, at + marker.length - 1);
  return JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")).version;
}

/**
 * Each of `exactRewrites`, applied to its file as esbuild loads it, with the version read from the package.json of
 * the ioredis the loaded file belongs to where the loaded file is ioredis's.
 */
const exactRewritesPlugin = {
  name: "exact-rewrites",
  setup(esbuild) {
    for (const [index, { file }] of exactRewrites(IOREDIS_VERSION).entries()) {
      esbuild.onLoad({ filter: fileFilter(file) }, (args) => {
        const version = file.startsWith("ioredis/") ? ioredisVersionOf(args.path) : IOREDIS_VERSION;
        const rewrite = exactRewrites(version)[index];
        return { contents: rewriteExactly(readFileSync(args.path, "utf8"), rewrite, args.path), loader: "js" };
      });
    }
  },
};

/**
 * The packages from under `node_modules` the bundle carries, all in the driver chunk: ioredis and the eight packages
 * it brings, read from the metafile of a split build of the driver when the package was first measured (ioredis
 * 5.11.1, esbuild 0.28.2).
 */
export const DRIVER_PACKAGES = Object.freeze([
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

/** The package's own modules the driver chunk must hold: the wire and the client. */
const CHUNK_MODULES = ["src/wire.ts", "src/client.ts"];

/** The package's modules every bundle must carry: the agent's closed command table and the read-only ACL proof. */
const READ_ONLY_MODULES = ["src/agent-statement.ts", "src/read-only-proof.ts"];

/** The `node_modules` package an input belongs to, by its last `node_modules/<name>` or `@scope/<name>`, or undefined. */
function packageOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  if (at === -1) return undefined;
  return segments.slice(at + 1, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/** The directory, relative like the input, of the `node_modules` package the input belongs to. */
function packageDirectoryOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  return segments.slice(0, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/** The path of an input relative to its `node_modules` package's directory. */
function withinPackage(input) {
  return input.slice(packageDirectoryOf(input).length + 1);
}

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

/** The inputs of `outputs`, each with the output that holds it. */
function inputsOf(metafile, outputs) {
  return [...outputs].flatMap((output) =>
    Object.keys(metafile.outputs[output].inputs).map((input) => ({ output, input })),
  );
}

/**
 * Whether the outputs `entryOutput` reaches by static imports hold no input from under `node_modules` other than the
 * SDK's published form (`isSdkInput`).
 *
 * @throws {Error} Naming each such input and the output that holds it, when there is one.
 */
export function refuseEntryClosure(metafile, entryOutput) {
  const found = inputsOf(metafile, closure(metafile, [entryOutput], "import-statement")).filter(
    ({ input }) => input.includes("node_modules/") && !isSdkInput(input),
  );
  if (found.length > 0) {
    throw new Error(
      `The entry's static closure would load a package on import: ${found.map(({ output, input }) => `${input} (in ${output})`).join(", ")}. Only the chunk the session's open imports may hold the driver.`,
    );
  }
}

/**
 * The one output that the entry reaches only through a dynamic import and that holds ioredis, at `IOREDIS_VERSION`,
 * read from the package.json of the directory its inputs name under `workingDir` (the directory the metafile's input
 * paths are relative to), with the wire and the client beside it.
 *
 * @returns {string} The driver chunk's output path.
 * @throws {Error} Naming the outputs that hold ioredis, what the chunk lacks, or the version it holds.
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
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === "ioredis"),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold ioredis; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  const missing = CHUNK_MODULES.filter((module) => !inputs.includes(module));
  if (missing.length > 0) {
    throw new Error(
      `The driver chunk ${chunk} would not hold ${missing.join(" and ")}: the wire and the client load only with the driver.`,
    );
  }
  const directories = [
    ...new Set(inputs.filter((input) => packageOf(input) === "ioredis").map((input) => packageDirectoryOf(input))),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunk ${chunk} holds ${directories.length} copies of ioredis, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== IOREDIS_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds ioredis ${version}, where the package is measured against ${IOREDIS_VERSION} exactly.`,
    );
  }
  return chunk;
}

/**
 * Whether each file the patch names is an input of the driver chunk `chunk` with bytes in the output.
 *
 * @throws {Error} Naming the first such file the chunk does not carry.
 */
export function requirePatchedInputs(metafile, chunk, patch = readPatch()) {
  const carried = Object.entries(metafile.outputs[chunk].inputs)
    .filter(([input, entry]) => packageOf(input) === "ioredis" && (entry.bytesInOutput ?? 0) > 0)
    .map(([input]) => withinPackage(input));
  const missing = patch.find(({ file }) => !carried.includes(file));
  if (missing !== undefined) {
    throw new Error(
      `The driver chunk ${chunk} would not carry ioredis/${missing.file}, which ${PATCH_FILE} changes: the patched driver is the one the package runs.`,
    );
  }
}

/**
 * Whether the packages from under `node_modules` the bundle carries are exactly `DRIVER_PACKAGES`, the SDK, in
 * either form, aside.
 *
 * @throws {Error} Naming each package outside the set and each package of the set the bundle no longer carries.
 */
export function refuseDependencies(metafile) {
  const carried = new Set(
    Object.keys(metafile.inputs)
      .map(packageOf)
      .filter((name) => name !== undefined && name !== "@libredb/provider-sdk"),
  );
  const extra = [...carried]
    .filter((name) => !DRIVER_PACKAGES.includes(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const gone = DRIVER_PACKAGES.filter((name) => !carried.has(name));
  if (extra.length > 0 || gone.length > 0) {
    const parts = [
      ...(extra.length > 0 ? [`would carry ${extra.join(", ")}, outside the driver's reviewed set`] : []),
      ...(gone.length > 0 ? [`would no longer carry ${gone.join(", ")}`] : []),
    ];
    throw new Error(
      `The bundle ${parts.join(", and ")}. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.`,
    );
  }
}

/**
 * Whether each of `exactRewrites` applied to exactly one input of the bundle.
 *
 * @throws {Error} Naming the rewrite's file and the number of inputs it applies to.
 */
export function requireRewrittenInputs(metafile) {
  for (const rewrite of exactRewrites(IOREDIS_VERSION)) {
    const filter = fileFilter(rewrite.file);
    const count = Object.keys(metafile.inputs).filter((input) => filter.test(`/${input}`)).length;
    if (count !== 1) {
      throw new Error(
        `The rewrite of ${rewrite.file} must apply to exactly one input of the bundle, and applies to ${count}.`,
      );
    }
  }
}

/** Whether `specifier` names a Node.js built-in, bare or under `node:`. */
function isBuiltin(specifier) {
  return builtins.has(specifier.startsWith("node:") ? specifier.slice(5) : specifier);
}

/**
 * Whether every import an output leaves to the runtime (esbuild's external edges) names a Node.js built-in: an import
 * of another output is the bundle's own, and anything else is a bare specifier admission refuses.
 *
 * @throws {Error} Naming each such specifier and the output that imports it.
 */
export function refuseBareImports(metafile) {
  const found = Object.entries(metafile.outputs).flatMap(([output, entry]) =>
    entry.imports.filter((edge) => edge.external && !isBuiltin(edge.path)).map((edge) => `${edge.path} (in ${output})`),
  );
  if (found.length > 0) {
    throw new Error(
      `The bundle would import ${found.join(", ")}, which is neither one of its own chunks nor a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
  }
}

/**
 * Whether `metafile` holds the agent's closed command table and the read-only ACL proof.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = READ_ONLY_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the agent's closed command table and the read-only ACL proof keep the agent's every command a read on a user the server refuses every write, so the bundle must carry both.`,
    );
  }
}

/** A read of the script directory or file, as a whole word of an output's text. */
const SCRIPT_PATH_READ = /\b(__dirname|__filename)\b/g;

/**
 * Whether no output in `metafile`, read from `workingDir` (the directory its output paths are relative to), reads
 * `__dirname` or `__filename`, which an ES module has no binding for under Node.js. The rule reads the text, so a
 * string or comment holding either word fails the build too, for a person to read.
 *
 * @throws {Error} Naming each such read by its output and line.
 */
export function refuseDirname(metafile, workingDir = here) {
  const found = Object.keys(metafile.outputs).flatMap((output) =>
    readFileSync(path.resolve(workingDir, output), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        [...line.matchAll(SCRIPT_PATH_READ)].map((match) => `${output} line ${index + 1} reads ${match[1]}`),
      ),
  );
  if (found.length > 0) {
    throw new Error(
      `The bundle would read the script directory, which an ES module has no binding for: ${found.join(", ")}.`,
    );
  }
}

/** Whether `node` is a string literal or a template without substitution, and its text if so; null otherwise. */
function staticString(node) {
  if (node === undefined) return null;
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null;
}

/** Whether the identifier `node` stands where its parent gives a name rather than reads a binding. */
function isNamePosition(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isBindingElement(parent)
  ) {
    return parent.propertyName === node || (!ts.isBindingElement(parent) && parent.name === node);
  }
  if (ts.isLabeledStatement(parent) || ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) {
    return parent.label === node;
  }
  if (ts.isImportSpecifier(parent)) return parent.propertyName === node;
  if (ts.isExportSpecifier(parent)) {
    // A re-export's names are the other module's; otherwise the exported name of `export { a as b }` is a name, and
    // the local one, `a`, or the only one of `export { a }`, reads the binding.
    if (parent.parent.parent.moduleSpecifier !== undefined) return true;
    return parent.propertyName !== undefined && parent.name === node;
  }
  if (ts.isNamespaceExport(parent) || ts.isMetaProperty(parent)) return true;
  if (ts.isImportAttribute(parent)) return parent.name === node;
  return false;
}

/** The runtime load `node` makes, if any, in the words of the rule Studio's lock applies. */
function runtimeLoadForm(node) {
  if (ts.isIdentifier(node)) {
    if (node.text === "createRequire") return "names createRequire";
    if (node.text !== "require" || isNamePosition(node)) return null;
    // The callee of a call of `require` is judged at the call.
    const calls = ts.isCallExpression(node.parent) && node.parent.expression === node;
    return calls ? null : "reads require other than to call it with a string";
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text === "createRequire" ? "names createRequire" : null;
  }
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword) {
    return staticString(node.arguments[0]) === null ? "calls import() with something other than a string" : null;
  }
  if (ts.isIdentifier(callee) && callee.text === "require") {
    return staticString(node.arguments[0]) === null ? "calls require() with something other than a string" : null;
  }
  const named =
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "require") ||
    (ts.isElementAccessExpression(callee) && staticString(callee.argumentExpression) === "require");
  return named ? "calls a member named require" : null;
}

/** The order the forms of one line are named in, as Studio's lock names them. */
const RUNTIME_LOAD_FORMS = [
  "names createRequire",
  "reads require other than to call it with a string",
  "calls require() with something other than a string",
  "calls import() with something other than a string",
  "calls a member named require",
];

/**
 * Whether every output in `metafile`, read from `workingDir` (the directory its output paths are relative to), loads
 * nothing at run time that Studio's lock cannot record, by the rule its pack, lock and key commands apply to every
 * module file of a package (`runtimeLoads` in Studio's scripts/providers-lock.ts): a module that names
 * `createRequire`, reads `require` other than to call it with a string, calls `require()` or `import()` with anything
 * but a string, or calls a member named `require`. Each output is parsed as an ES module by the TypeScript compiler's
 * parser, which the package builds with, and walked with an explicit stack.
 *
 * @throws {Error} Naming each such load by its output, line and form, in the order Studio's lock names them.
 */
export function refuseRuntimeLoads(metafile, workingDir = here) {
  const found = Object.keys(metafile.outputs).flatMap((output) => {
    const text = readFileSync(path.resolve(workingDir, output), "utf8");
    const source = ts.createSourceFile(output, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const loads = new Map();
    const pending = [source];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      const form = runtimeLoadForm(node);
      if (form !== null) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        loads.set(`${line} ${form}`, { line, form });
      }
      ts.forEachChild(node, (child) => {
        pending.push(child);
      });
    }
    return [...loads.values()]
      .sort((a, b) => a.line - b.line || RUNTIME_LOAD_FORMS.indexOf(a.form) - RUNTIME_LOAD_FORMS.indexOf(b.form))
      .map(({ line, form }) => `${output} line ${line} ${form}`);
  });
  if (found.length > 0) {
    throw new Error(
      `The bundle would load at run time what Studio's lock cannot record, which the pack step refuses: ${found.join(", ")}.`,
    );
  }
}

/** Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given. */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const entry = path.posix.parse(manifest.runtime.entry);
  if (entry.ext !== ".mjs") throw new Error(`runtime.entry must name an .mjs file: ${manifest.runtime.entry}.`);
  const patch = readPatch();
  const result = await build({
    absWorkingDir: here,
    entryPoints: { [entry.name]: "src/index.ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    splitting: true,
    // Every provider package's build minifies, and keeps the names of classes and functions, which a class's `name`
    // and a thrown error's stack read.
    minify: true,
    keepNames: true,
    outdir: path.join(outdir, entry.dir),
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    plugins: [builtinRequires, patchedText(patch), exactRewritesPlugin],
    // The notices and the checks read the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  refuseEntryClosure(result.metafile, entryOutput);
  const chunk = requireDriverChunk(result.metafile, entryOutput);
  requirePatchedInputs(result.metafile, chunk, patch);
  refuseDependencies(result.metafile);
  requireRewrittenInputs(result.metafile);
  refuseBareImports(result.metafile);
  requireReadOnlyModules(result.metafile);
  refuseDirname(result.metafile);
  refuseRuntimeLoads(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}
