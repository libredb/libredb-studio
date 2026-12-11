/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API with code splitting, minified with names kept, into the manifest's
 * `runtime.entry` under the output directory and the chunks it imports under `chunks/` beside it, and at the
 * directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes
 * (notices.mjs says how), and nothing else written there. esbuild's default for legal comments is kept, so a licence
 * banner an input carries stays in the bundle too.
 *
 * THE DRIVER. The package speaks to MongoDB through the official driver, mongodb, declared at 7.10.0 exactly in the
 * package's dependencies, and the build holds the version it bundles to `MONGODB_VERSION`. The driver brings the
 * packages `DRIVER_PACKAGES` names besides itself: bson, mongodb-connection-string-url and the URL parser it reads
 * through, and @mongodb-js/saslprep with the bitfield it reads through.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. So the record reaches src/wire.ts, the only value importer of mongodb and the one module
 * through which the record reaches src/session.ts, by one literal relative `import("./wire")` when a call needs a
 * connection, and esbuild writes that module and everything only it reaches into a chunk of its own.
 *
 * SEVEN EXACT REWRITES of driver text (`exactRewrites`), all of mongodb/lib/deps.js, each found exactly once in its file
 * or the build throws naming the file, so a driver upgrade that moves the text fails the build by name instead of
 * shipping a bundle that loads what it cannot. deps.js loads each of the driver's seven optional peer dependencies,
 * kerberos, @mongodb-js/zstd, @aws-sdk/credential-providers, gcp-metadata, snappy, socks and
 * mongodb-client-encryption, by a `require('<name>')` inside a try, and answers a load that throws with the driver's
 * own missing-dependency answer, a `MongoMissingDependencyError` naming the peer (its `kModuleError` form). A bundle has
 * no `node_modules` to load a peer from, and Studio's admission refuses every bare specifier a package imports, so each
 * `require` becomes `OPTIONAL_PEER_ABSENT(name)`, an expression that throws an Error saying the peer is not bundled, and
 * deps.js answers it as it answers a peer an install lacks. Kerberos (GSSAPI), snappy and zstd compression on a
 * Node.js without built-in zstd, client-side field level encryption, the AWS and GCP credential lookups and SOCKS
 * proxies therefore answer exactly as on Studio's own install, which installs none of the seven.
 * `requireRewrittenInputs` holds that each rewritten file is an input of the bundle exactly once, so a rewrite applied
 * nowhere fails the build too.
 *
 * The checks read the metafile once esbuild has written the bundle and before the notices are written, each throwing
 * with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds mongodb, at
 *   `MONGODB_VERSION` exactly, read from the package.json in the directory its inputs name, and src/wire.ts and
 *   src/session.ts beside it.
 * - `refuseDependencies`: the packages from under `node_modules` the whole bundle carries are exactly
 *   `DRIVER_PACKAGES`; a new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `requireRewrittenInputs`: above.
 * - `refuseBareImports`: no output imports a specifier that is neither one of its own chunks nor a Node.js built-in, so
 *   the bundle meets Studio's admission rule, which refuses every bare specifier a package's modules import. The
 *   built-in list read here is the running Node.js's own; Studio's admission judges against its own committed list.
 * - `requireReadOnlyModules`: the bundle carries what keeps the agent's commands reads: src/agent-read.ts, the agent's
 *   bounded read of one command envelope, and src/agent-boundary.ts, the read-only proof its connection opens with.
 * - `refuseDirname`: no output reads `__dirname` or `__filename`, which an ES module has no binding for.
 * - `refuseRuntimeLoads`: no output loads at run time what Studio's lock cannot record, by the rule Studio's pack, lock
 *   and key commands apply to every module file of a package, so the bundle is one the pack step takes.
 *
 * A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so esbuild
 * writes no `__require` shim that would need `createRequire` at run time (the driver and its packages are CommonJS).
 *
 * The package reads no environment variable, so the manifest declares none.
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

/** The mongodb version the package is measured against. */
export const MONGODB_VERSION = "7.10.0";

/** The driver's seven optional peer dependencies, in the order mongodb/lib/deps.js loads them. */
export const OPTIONAL_PEERS = Object.freeze([
  "kerberos",
  "@mongodb-js/zstd",
  "@aws-sdk/credential-providers",
  "gcp-metadata",
  "snappy",
  "socks",
  "mongodb-client-encryption",
]);

/**
 * The expression a load of the optional peer `name` becomes: it throws an Error saying the peer is not bundled, which
 * deps.js's own catch answers with the driver's missing-dependency answer for that peer.
 */
export function OPTIONAL_PEER_ABSENT(name) {
  const message = `Cannot find module '${name}': @libredb/provider-mongodb bundles none of the driver's optional peer dependencies.`;
  return `(() => { throw new Error(${JSON.stringify(message)}); })()`;
}

/**
 * The rewrites of driver text, each of one file named under `node_modules`, `from` found there exactly once: each
 * optional peer's `require` in mongodb/lib/deps.js becomes `OPTIONAL_PEER_ABSENT` of it.
 */
export function exactRewrites() {
  return Object.freeze(
    OPTIONAL_PEERS.map((name) =>
      Object.freeze({ file: "mongodb/lib/deps.js", from: `require('${name}')`, to: OPTIONAL_PEER_ABSENT(name) }),
    ),
  );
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

/** The esbuild filter of the file `relative` names under `node_modules`, on either separator. */
function fileFilter(relative) {
  const escaped = relative
    .split("/")
    .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\\\/]");
  return new RegExp(`[\\\\/]node_modules[\\\\/]${escaped}$`);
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
 * The packages from under `node_modules` the bundle carries, all in the driver chunk: mongodb and the packages it
 * brings, read from the metafile of a split build of the driver when the package was first measured (mongodb 7.9.0,
 * esbuild 0.28.2).
 */
export const DRIVER_PACKAGES = Object.freeze([
  "@mongodb-js/saslprep",
  "bson",
  "memory-pager",
  "mongodb",
  "mongodb-connection-string-url",
  "punycode",
  "sparse-bitfield",
  "tr46",
  "webidl-conversions",
  "whatwg-url",
]);

/** The package's own modules the driver chunk must hold: the wire and the session. */
const CHUNK_MODULES = ["src/wire.ts", "src/session.ts"];

/** The package's modules every bundle must carry: the agent's bounded read and the read-only proof. */
const READ_ONLY_MODULES = ["src/agent-read.ts", "src/agent-boundary.ts"];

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
 * The one output that the entry reaches only through a dynamic import and that holds mongodb, at `MONGODB_VERSION`,
 * read from the package.json of the directory its inputs name under `workingDir` (the directory the metafile's input
 * paths are relative to), with the wire and the session beside it.
 *
 * @returns {string} The driver chunk's output path.
 * @throws {Error} Naming the outputs that hold mongodb, what the chunk lacks, or the version it holds.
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
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === "mongodb"),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold mongodb; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  const missing = CHUNK_MODULES.filter((module) => !inputs.includes(module));
  if (missing.length > 0) {
    throw new Error(
      `The driver chunk ${chunk} would not hold ${missing.join(" and ")}: the wire and the session load only with the driver.`,
    );
  }
  const directories = [
    ...new Set(inputs.filter((input) => packageOf(input) === "mongodb").map((input) => packageDirectoryOf(input))),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunk ${chunk} holds ${directories.length} copies of mongodb, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== MONGODB_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds mongodb ${version}, where the package is measured against ${MONGODB_VERSION} exactly.`,
    );
  }
  return chunk;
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
 * Whether `metafile` holds the agent's bounded read and the read-only proof.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = READ_ONLY_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the agent's bounded read of one command envelope and the read-only proof keep the agent's every command a read by a user the server proves holds no write, so the bundle must carry both.`,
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
    plugins: [builtinRequires, exactRewritesPlugin],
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
