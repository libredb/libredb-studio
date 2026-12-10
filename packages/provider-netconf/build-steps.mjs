/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API with code splitting into the manifest's `runtime.entry` under the output
 * directory and the chunks it imports under `chunks/` beside it, and at the directory's root THIRD_PARTY_NOTICES.txt
 * with the licence and notice files of every package the bundle includes (notices.mjs says how), and nothing else
 * written there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle
 * too.
 *
 * THE DRIVER. NETCONF runs over SSH, and the package speaks SSH through ssh2's client, `ssh2/lib/client.js` alone, so
 * the bundle carries no SSH server, HTTP agent or key generator, none of which a read-only client calls. ssh2 brings
 * four packages: asn1, bcrypt-pbkdf, safer-buffer and tweetnacl. Studio's core imports ssh2 too, for its SSH tunnel, so
 * the package declares the root's own range as a development dependency, which keeps one installed copy, and the build
 * holds the version it bundles to 1.17.0 exactly, the version the package is measured against.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. So the record reaches src/wire.ts, the only module that value-imports the node port
 * (src/node-ports.ts, the only importer of ssh2 and `node:net`), by one literal relative `import("./wire")` when a
 * session opens, and esbuild writes that module and everything only it reaches into a chunk of its own.
 *
 * NO NATIVE BINDING. ssh2 makes two optional native loads, each in a try that takes the pure JavaScript path when the
 * load throws: its crypto binding (`require('./crypto/build/Release/sshcrypto.node')` in lib/protocol/crypto.js) and
 * cpu-features (`require('cpu-features')` in lib/protocol/constants.js), which only tunes the cipher order. A bundle
 * cannot carry a compiled addon, so the plugin `nativeStubs` resolves each of the two, from the module that makes it
 * and nowhere else, to a module of the build's own namespace (`NATIVE_STUB_NAMESPACE`) whose evaluation throws
 * `NATIVE_STUB_REFUSAL`, and ssh2's own try takes the pure JavaScript path, as it does on an install where the
 * optional dependencies did not build.
 *
 * THREE EXACT REWRITES of driver text (`EXACT_REWRITES`), each found exactly once in its file or the build throws
 * naming the file, so a driver upgrade that moves the text fails the build by name instead of shipping a bundle that
 * fails at load:
 * - tweetnacl 0.14.5's nacl-fast.js picks its random source once when it is evaluated, Node.js's crypto when a
 *   CommonJS `require` exists, by `typeof require !== 'undefined'`. esbuild answers that read of `require` with its
 *   `__require` shim, which the pack step refuses, so the test reads `true`, the answer Node.js gives the CommonJS
 *   module, and the branch taken and its `require('crypto')`, which `builtinRequires` makes a static import, are
 *   unchanged.
 * - ssh2's lib/protocol/crypto/poly1305.js prefixes `__dirname+"/"` to the path of its WebAssembly when ssh2's crypto
 *   initialises at load; an ES module has no `__dirname` under Node.js, so the load failed. The WebAssembly is an inline
 *   data URI the module never reads from the script directory, so the prefix becomes `"/"`.
 * - ssh2's lib/agent.js computes Pageant's executable path from `__dirname` when it is evaluated. Pageant is reached
 *   only through an SSH agent, which the package never configures (src/node-ports.ts hands ssh2 a closed set of
 *   options), so the path becomes `null` and the bundle carries no read of the script directory.
 * `requireRewrittenInputs` holds that each rewritten file is an input of the bundle exactly once, so a rewrite applied
 * nowhere fails the build too.
 *
 * The checks read the metafile once esbuild has written the bundle and before the notices are written, each throwing
 * with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds ssh2, at `SSH2_VERSION`
 *   exactly, read from the package.json in the directory its inputs name, and src/wire.ts, src/node-ports.ts and
 *   src/dial.ts beside it.
 * - `refuseDependencies`: the packages from under `node_modules` the whole bundle carries are exactly
 *   `DRIVER_PACKAGES`; a new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `refuseNativeBindings`: no input is a compiled addon or a file of cpu-features or nan, and each optional native
 *   load is resolved exactly once, from its module, to the stub. With the stubs and nothing else, the pure JavaScript
 *   path is the one taken.
 * - `refuseUnusedDriverModules`: no input is ssh2's lib/index.js, server.js, http-agents.js or keygen.js.
 * - `requireRewrittenInputs`: each of the three rewritten files is an input exactly once.
 * - `refuseBareImports`: no output imports a specifier that is neither one of its own chunks nor a Node.js built-in, so
 *   the bundle meets Studio's admission rule, which refuses every bare specifier a package's modules import. The
 *   built-in list read here is the running Node.js's own; Studio's admission judges against its own committed list.
 * - `requireReadOnlyModules`: the bundle carries what makes the package read only by structure: src/requests.ts, the
 *   one builder of element text, which writes four reads and a close and nothing else, and the editor write path's
 *   proof; and src/agent-client.ts, the agent's closed client.
 * - `refuseRuntimeLoads`: no output loads at run time what Studio's lock cannot record, by the rule Studio's pack, lock
 *   and key commands apply to every module file of a package, so the bundle is one the pack step takes.
 *
 * A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so esbuild
 * writes no `__require` shim that would need `createRequire` at run time (ssh2 and its packages are CommonJS).
 *
 * Neither the package nor ssh2's lib/ reads an environment variable, so the manifest declares none.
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

/** The namespace of the modules that stand in for ssh2's optional native loads. */
export const NATIVE_STUB_NAMESPACE = "native-absent";

/** What a module standing in for a native load throws when it is evaluated. */
const NATIVE_STUB_REFUSAL = "this bundle carries no native binding";

/** ssh2's two optional native loads: the module of ssh2 that makes each, and the specifier it loads. */
export const OPTIONAL_NATIVE_LOADS = Object.freeze([
  Object.freeze({ importer: "lib/protocol/crypto.js", specifier: "./crypto/build/Release/sshcrypto.node" }),
  Object.freeze({ importer: "lib/protocol/constants.js", specifier: "cpu-features" }),
]);

/** Whether `file` is the module of ssh2 at `relative` (posix), on any platform's separators. */
function isSsh2Module(file, relative) {
  return file.replaceAll("\\", "/").endsWith(`/node_modules/ssh2/${relative}`);
}

/**
 * Each of ssh2's optional native loads, from the module that makes it, resolves to a module of
 * `NATIVE_STUB_NAMESPACE` whose evaluation throws `NATIVE_STUB_REFUSAL`, so ssh2's own try takes the pure JavaScript
 * path. The same specifier from any other module is left to esbuild, which refuses a compiled addon.
 */
const nativeStubs = {
  name: "native-stubs",
  setup(esbuild) {
    esbuild.onResolve({ filter: /^(\.\/crypto\/build\/Release\/sshcrypto\.node|cpu-features)$/ }, (args) => {
      const load = OPTIONAL_NATIVE_LOADS.find(
        ({ importer, specifier }) => specifier === args.path && isSsh2Module(args.importer, importer),
      );
      if (load === undefined) return undefined;
      return { path: load.specifier, namespace: NATIVE_STUB_NAMESPACE };
    });
    esbuild.onLoad({ filter: /.*/, namespace: NATIVE_STUB_NAMESPACE }, () => ({
      contents: `throw new Error(${JSON.stringify(NATIVE_STUB_REFUSAL)});\n`,
      loader: "js",
    }));
  },
};

/** The rewrites of driver text, each of one file named under `node_modules`, `from` found there exactly once. */
export const EXACT_REWRITES = Object.freeze([
  Object.freeze({
    file: "tweetnacl/nacl-fast.js",
    from: "} else if (typeof require !== 'undefined') {",
    to: "} else if (true) {",
  }),
  Object.freeze({ file: "ssh2/lib/protocol/crypto/poly1305.js", from: '__dirname+"/"', to: '"/"' }),
  Object.freeze({
    file: "ssh2/lib/agent.js",
    from: "const EXEPATH = resolve(__dirname, '..', 'util/pagent.exe');",
    to: "const EXEPATH = null;",
  }),
]);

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

/** Each of `EXACT_REWRITES`, applied to its file as esbuild loads it. */
const exactRewrites = {
  name: "exact-rewrites",
  setup(esbuild) {
    for (const rewrite of EXACT_REWRITES) {
      esbuild.onLoad({ filter: fileFilter(rewrite.file) }, (args) => ({
        contents: rewriteExactly(readFileSync(args.path, "utf8"), rewrite, args.path),
        loader: "js",
      }));
    }
  },
};

/** The ssh2 version the package is measured against. */
export const SSH2_VERSION = "1.17.0";

/**
 * The packages from under `node_modules` the bundle carries, all in the driver chunk: ssh2's client and the four
 * packages it brings, read from the metafile of the split when it was first built (ssh2 1.17.0, esbuild 0.28.2).
 */
export const DRIVER_PACKAGES = Object.freeze(["asn1", "bcrypt-pbkdf", "safer-buffer", "ssh2", "tweetnacl"]);

/** The package's own modules the driver chunk must hold: the wire, the node port and the dial. */
const CHUNK_MODULES = ["src/wire.ts", "src/node-ports.ts", "src/dial.ts"];

/** The package's modules every bundle must carry: the request builder and the agent's closed client. */
const READ_ONLY_MODULES = ["src/requests.ts", "src/agent-client.ts"];

/** The modules of ssh2 the package never calls, which a client-only import leaves out. */
const UNUSED_SSH2_MODULES = ["lib/index.js", "lib/server.js", "lib/http-agents.js", "lib/keygen.js"];

/** The packages whose every file is the native half of ssh2's optional dependencies. */
const NATIVE_PACKAGES = ["cpu-features", "nan"];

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
 * Whether exactly one output that the entry reaches only through a dynamic import holds ssh2, at `SSH2_VERSION`, read
 * from the package.json of the directory its inputs name under `workingDir` (the directory the metafile's input paths
 * are relative to), and the wire, the node port and the dial beside it.
 *
 * @throws {Error} Naming the outputs that hold ssh2, what the chunk lacks, or the version it holds.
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
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === "ssh2"),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold ssh2; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  const missing = CHUNK_MODULES.filter((module) => !inputs.includes(module));
  if (missing.length > 0) {
    throw new Error(
      `The driver chunk ${chunk} would not hold ${missing.join(" and ")}: the wire, the node port and the dial load only with the driver.`,
    );
  }
  const directories = [
    ...new Set(inputs.filter((input) => packageOf(input) === "ssh2").map((input) => packageDirectoryOf(input))),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunk ${chunk} holds ${directories.length} copies of ssh2, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== SSH2_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds ssh2 ${version}, where the package is measured against ${SSH2_VERSION} exactly.`,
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
 * Whether the bundle carries no native binding and takes ssh2's pure JavaScript path: no input is a compiled addon
 * (a `.node` file outside the stub's namespace) or a file of cpu-features or nan, and each of `OPTIONAL_NATIVE_LOADS`
 * is resolved exactly once in the bundle, from ssh2's module that makes it, to the stub.
 *
 * @throws {Error} Naming each native input, or the load that is not resolved to the stub exactly once.
 */
export function refuseNativeBindings(metafile) {
  const native = Object.keys(metafile.inputs).filter(
    (input) =>
      (input.endsWith(".node") && !input.startsWith(`${NATIVE_STUB_NAMESPACE}:`)) ||
      NATIVE_PACKAGES.includes(packageOf(input)),
  );
  if (native.length > 0) {
    throw new Error(
      `The bundle would carry a native binding, which it cannot load: ${native.join(", ")}. ssh2's optional native loads resolve to the build's stub, so the pure JavaScript path is the one taken.`,
    );
  }
  for (const { importer, specifier } of OPTIONAL_NATIVE_LOADS) {
    const edges = Object.entries(metafile.inputs).flatMap(([input, entry]) =>
      (entry.imports ?? []).filter((edge) => edge.original === specifier).map((edge) => ({ input, edge })),
    );
    const stub = `${NATIVE_STUB_NAMESPACE}:${specifier}`;
    const [only] = edges;
    if (
      edges.length !== 1 ||
      only.edge.path !== stub ||
      packageOf(only.input) !== "ssh2" ||
      !isSsh2Module(`/${only.input}`, importer)
    ) {
      const how =
        edges.length === 1 ? `resolved to ${only.edge.path} from ${only.input}` : `resolved ${edges.length} times`;
      throw new Error(
        `ssh2's optional native load ${JSON.stringify(specifier)} must be resolved exactly once, from ${importer}, to the build's stub; it is ${how}.`,
      );
    }
  }
}

/**
 * Whether the bundle carries none of the modules of ssh2 the package never calls: the package imports ssh2's client
 * alone.
 *
 * @throws {Error} Naming the first such module.
 */
export function refuseUnusedDriverModules(metafile) {
  const found = Object.keys(metafile.inputs).find(
    (input) => packageOf(input) === "ssh2" && UNUSED_SSH2_MODULES.some((module) => isSsh2Module(`/${input}`, module)),
  );
  if (found !== undefined) {
    throw new Error(
      `The bundle would carry ${found}, which the package never calls: it imports ssh2's client alone (ssh2/lib/client.js), so the bundle carries no SSH server, HTTP agent or key generator.`,
    );
  }
}

/**
 * Whether each of `EXACT_REWRITES` applied to exactly one input of the bundle.
 *
 * @throws {Error} Naming the rewrite's file and the number of inputs it applies to.
 */
export function requireRewrittenInputs(metafile) {
  for (const rewrite of EXACT_REWRITES) {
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
 * Whether `metafile` holds the request builder and the agent's closed client.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = READ_ONLY_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the request builder, which writes four reads and a close and nothing else, and the agent's closed client keep every request a read, so the bundle must carry both.`,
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
    // Minified with names kept, so the artifact every channel ships stays within the VS Code extension's size
    // budget, and its classes and functions keep their names.
    minify: true,
    keepNames: true,
    format: "esm",
    platform: "node",
    target: "node24",
    splitting: true,
    outdir: path.join(outdir, entry.dir),
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    plugins: [builtinRequires, nativeStubs, exactRewrites],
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
  refuseNativeBindings(result.metafile);
  refuseUnusedDriverModules(result.metafile);
  requireRewrittenInputs(result.metafile);
  refuseBareImports(result.metafile);
  requireReadOnlyModules(result.metafile);
  refuseRuntimeLoads(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}
