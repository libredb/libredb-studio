/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API with code splitting into the manifest's `runtime.entry` under the output
 * directory and the chunks it imports under `chunks/` beside it, and at the directory's root THIRD_PARTY_NOTICES.txt
 * with the licence and notice files of every package the bundle includes (notices.mjs says how), and nothing else
 * written there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle
 * too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. OPC UA speaks through `node-opcua-client` 2.187.26 and `node-opcua-certificate-manager`
 * 2.187.26, which bring about a hundred packages, about 4.9 MB bundled and some 65 MB of a process's memory once
 * evaluated. So the record reaches src/wire.ts, whose first import is the hostname guard and which is the only module
 * that value-imports the library bridge, by one literal relative `import("./wire")` when a session opens, and esbuild
 * writes that module and everything only it reaches into a chunk of its own. Six checks read the metafile once
 * esbuild has written the bundle and before the notices are written, each throwing with what it found, so a refused
 * build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds node-opcua-client; it holds
 *   node-opcua-client and node-opcua-certificate-manager at `OPCUA_VERSION` and node-opcua-transport at
 *   `TRANSPORT_VERSION` exactly, each read from the package.json in the directory its inputs name (no package.json is
 *   an input of this bundle), and the package's src/hostname-guard.ts, src/library.ts and src/transport.ts beside them.
 *   The transport is pinned exactly because src/transport.ts drives its protected handshake members.
 * - `refuseDependencies`: the packages from under `node_modules` the whole bundle carries are exactly the driver's
 *   reviewed set, `DRIVER_PACKAGES`; a new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `refuseBareImports`: no output imports a specifier that is neither one of its own chunks nor a Node.js built-in, so
 *   the bundle meets Studio's admission rule, which refuses every bare specifier a package's modules import, before it
 *   is packed. The built-in list read here is the running Node.js's own; Studio's admission judges against its own
 *   committed list.
 * - `requireReadOnlyModules`: the bundle carries what makes the package read only by structure: src/library.ts, the
 *   only importer of the library, whose sessions offer the eight read services src/client.ts names and nothing else;
 *   and src/read-request.ts, the console's read request, the editor write path's proof. src/client.ts states types
 *   alone, which no bundle carries, so the seam guard (tests/unit/seam-guard.test.ts) holds it on the sources.
 * - `refuseRuntimeLoads`: no output loads at run time what Studio's lock cannot record, by the rule Studio's pack, lock
 *   and key commands apply to every module file of a package, so the bundle is one the pack step takes.
 *
 * The library reads a few environment variables of its own when it is evaluated or dials (its debug switches, such as
 * `NODEOPCUADEBUG`, and `GLOBAL_MUTEX_PROVIDER` of the certificate manager's lock): they are the operator's
 * environment, read by the library as it reads them outside Studio, and the package declares none of them but one,
 * `NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY`, which it reads only to refuse every open while it is set
 * (src/connection-options.ts, `OPCUA_FORCED_ENDPOINT_DISCOVERY`).
 *
 * `proper-lockfile`: the certificate manager's lock (`@ster5/global-mutex`) imports it in a try and takes its native
 * lock when the import fails, which is what Studio's own install has always done, since proper-lockfile is not
 * installed there. A bare import left in the bundle would be refused by admission, bundling the package would change
 * the lock the PKI directory is held by, and a module standing in for it that throws when evaluated would fail Studio's
 * library load check, which evaluates every module of the closure (scripts/load-lib-closure.mjs). So the plugin
 * `properLockfileImportRefused` replaces each of the lock's imports of the name with a rejection naming it: the
 * library's own try takes its native lock as before, and the bundle holds no module for the name.
 *
 * A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so esbuild
 * writes no `__require` shim that would need `createRequire` at run time (node-opcua's packages are CommonJS in part).
 * The one other read of `require` the driver makes, tweetnacl's test for a CommonJS `require`, is answered as Node.js
 * answers it by the plugin `tweetnaclRequireTest`, so esbuild writes no shim for it either.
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

/** What each of the certificate manager's lock's imports of proper-lockfile rejects with. */
export const PROPER_LOCKFILE_REFUSAL =
  "proper-lockfile is not bundled: the certificate manager's lock takes its native provider";

/** The certificate manager's lock's import of proper-lockfile, in @ster5/global-mutex's dist. */
export const GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT = 'import("proper-lockfile")';

/** How many times @ster5/global-mutex's dist imports proper-lockfile: its provider choice, its lock and its check. */
const GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORTS = 3;

/**
 * @ster5/global-mutex's dist imports proper-lockfile three times: in the try its provider choice takes the native lock
 * from when the import rejects, and in the lock and the check of the proper-lockfile provider, which only that try
 * succeeding chooses. The plugin replaces each `GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT`, found exactly three times in the
 * file or the build throws naming the file, with a promise rejected with `PROPER_LOCKFILE_REFUSAL`, so the try takes
 * the native lock, esbuild resolves no module for the name, and the bundle carries none.
 */
export const properLockfileImportRefused = {
  name: "proper-lockfile-import-refused",
  setup(esbuild) {
    esbuild.onLoad({ filter: /[\\/]@ster5[\\/]global-mutex[\\/]dist[\\/]index\.m?js$/ }, (args) => {
      const text = readFileSync(args.path, "utf8");
      const found = text.split(GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT).length - 1;
      if (found !== GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORTS) {
        throw new Error(
          `${args.path}: ${JSON.stringify(GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT)} must be found exactly ${GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORTS} times, and is found ${found} ${found === 1 ? "time" : "times"}`,
        );
      }
      const rejection = `Promise.reject(new Error(${JSON.stringify(PROPER_LOCKFILE_REFUSAL)}))`;
      return { contents: text.split(GLOBAL_MUTEX_PROPER_LOCKFILE_IMPORT).join(rejection), loader: "js" };
    });
  },
};

/** tweetnacl's test for a CommonJS `require` in nacl-fast.js, which picks Node.js's crypto as its random source. */
export const TWEETNACL_REQUIRE_TEST = "} else if (typeof require !== 'undefined') {";

/**
 * tweetnacl 0.14.5's nacl-fast.js, which sshpk brings (node-opcua-crypto reads keys through it), picks its random
 * source once when it is evaluated: a browser's crypto when `self` has one, else Node.js's crypto when a CommonJS
 * `require` exists, by `TWEETNACL_REQUIRE_TEST`. esbuild answers that read of `require` with its `__require` shim,
 * which reads `require` other than to call it, and the pack step refuses such a module. The plugin replaces the test,
 * found exactly once or the build throws naming the file, with `true`, the answer Node.js gives the CommonJS module and
 * the answer the shim gave too, so the branch taken and its `require('crypto')`, which `builtinRequires` makes a static
 * import, are unchanged.
 */
export const tweetnaclRequireTest = {
  name: "tweetnacl-require-test",
  setup(esbuild) {
    esbuild.onLoad({ filter: /[\\/]tweetnacl[\\/]nacl-fast\.js$/ }, (args) => {
      const text = readFileSync(args.path, "utf8");
      const found = text.split(TWEETNACL_REQUIRE_TEST).length - 1;
      if (found !== 1) {
        throw new Error(
          `${args.path}: ${JSON.stringify(TWEETNACL_REQUIRE_TEST)} must be found exactly once, and is found ${found} times`,
        );
      }
      return { contents: text.replace(TWEETNACL_REQUIRE_TEST, "} else if (true) {"), loader: "js" };
    });
  },
};

/** The node-opcua-client and node-opcua-certificate-manager version the package is measured against. */
export const OPCUA_VERSION = "2.187.26";

/** The node-opcua-transport version node-opcua-client 2.187.26 pins, whose protected members src/transport.ts drives. */
export const TRANSPORT_VERSION = "2.187.19";

/** The driver packages whose versions the chunk is held to, each read from its own package.json. */
const PINNED = Object.freeze([
  ["node-opcua-client", OPCUA_VERSION],
  ["node-opcua-certificate-manager", OPCUA_VERSION],
  ["node-opcua-transport", TRANSPORT_VERSION],
]);

/**
 * The packages from under `node_modules` the bundle carries, all in the driver chunk, read from the metafile of the
 * split when it was first built (node-opcua-client 2.187.26, node-opcua-certificate-manager 2.187.26,
 * node-opcua-transport 2.187.19, esbuild 0.28.2). A name stands for every copy of it the install holds.
 */
export const DRIVER_PACKAGES = Object.freeze([
  "@leichtgewicht/ip-codec",
  "@peculiar/asn1-asym-key",
  "@peculiar/asn1-cms",
  "@peculiar/asn1-csr",
  "@peculiar/asn1-ecc",
  "@peculiar/asn1-pfx",
  "@peculiar/asn1-pkcs8",
  "@peculiar/asn1-pkcs9",
  "@peculiar/asn1-rsa",
  "@peculiar/asn1-schema",
  "@peculiar/asn1-x509",
  "@peculiar/asn1-x509-attr",
  "@peculiar/asn1-x509-post-quantum",
  "@peculiar/json-schema",
  "@peculiar/utils",
  "@peculiar/webcrypto",
  "@peculiar/x509",
  "@ster5/global-mutex",
  "array-flatten",
  "asn1",
  "asn1js",
  "assert-plus",
  "backoff",
  "bcrypt-pbkdf",
  "byline",
  "chalk",
  "chokidar",
  "dns-equal",
  "dns-packet",
  "ecc-jsbn",
  "env-paths",
  "fast-deep-equal",
  "hexy",
  "is-safe-filename",
  "jsbn",
  "multicast-dns",
  "node-opcua-alarm-condition",
  "node-opcua-assert",
  "node-opcua-basic-types",
  "node-opcua-binary-stream",
  "node-opcua-certificate-manager",
  "node-opcua-chunkmanager",
  "node-opcua-client",
  "node-opcua-client-dynamic-extension-object",
  "node-opcua-common",
  "node-opcua-constants",
  "node-opcua-crypto",
  "node-opcua-data-model",
  "node-opcua-data-value",
  "node-opcua-date-time",
  "node-opcua-debug",
  "node-opcua-enum",
  "node-opcua-extension-object",
  "node-opcua-factory",
  "node-opcua-guid",
  "node-opcua-hostname",
  "node-opcua-nodeid",
  "node-opcua-numeric-range",
  "node-opcua-object-registry",
  "node-opcua-packet-analyzer",
  "node-opcua-packet-assembler",
  "node-opcua-pki",
  "node-opcua-pseudo-session",
  "node-opcua-schemas",
  "node-opcua-secure-channel",
  "node-opcua-service-browse",
  "node-opcua-service-call",
  "node-opcua-service-discovery",
  "node-opcua-service-endpoints",
  "node-opcua-service-filter",
  "node-opcua-service-history",
  "node-opcua-service-query",
  "node-opcua-service-read",
  "node-opcua-service-register-node",
  "node-opcua-service-secure-channel",
  "node-opcua-service-session",
  "node-opcua-service-subscription",
  "node-opcua-service-translate-browse-path",
  "node-opcua-service-write",
  "node-opcua-status-code",
  "node-opcua-transport",
  "node-opcua-types",
  "node-opcua-utils",
  "node-opcua-variant",
  "node-opcua-xml2json",
  "pend",
  "precond",
  "pvtsutils",
  "pvutils",
  "readdirp",
  "reflect-metadata",
  "safer-buffer",
  "sshpk",
  "sterfive-bonjour-service",
  "thenify-ex",
  "thunky",
  "tslib",
  "tsyringe",
  "tweetnacl",
  "webcrypto-core",
  "xml-writer",
  "yauzl",
]);

/** The package's own modules the driver chunk must hold: the hostname guard, the library bridge and the transport. */
const CHUNK_MODULES = ["src/hostname-guard.ts", "src/library.ts", "src/transport.ts"];

/** The package's modules every bundle must carry: the library bridge and the read request. */
const READ_ONLY_MODULES = ["src/library.ts", "src/read-request.ts"];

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
 * Whether exactly one output that the entry reaches only through a dynamic import holds node-opcua-client, with the
 * pinned packages at their versions, each read from the package.json of the directory its inputs name under
 * `workingDir` (the directory the metafile's input paths are relative to), and the hostname guard, the library bridge
 * and the transport beside them.
 *
 * @throws {Error} Naming the outputs that hold node-opcua-client, what the chunk lacks, or the version it holds.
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
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === "node-opcua-client"),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold node-opcua-client; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  const missing = CHUNK_MODULES.filter((module) => !inputs.includes(module));
  if (missing.length > 0) {
    throw new Error(
      `The driver chunk ${chunk} would not hold ${missing.join(" and ")}: the hostname guard, the library bridge and the egress transport load only with the driver.`,
    );
  }
  for (const [name, pinned] of PINNED) {
    const directories = [
      ...new Set(inputs.filter((input) => packageOf(input) === name).map((input) => packageDirectoryOf(input))),
    ];
    if (directories.length !== 1) {
      throw new Error(
        `The driver chunk ${chunk} holds ${directories.length === 0 ? "no copy" : `${directories.length} copies`} of ${name}, where it must hold exactly one.`,
      );
    }
    const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
    if (version !== pinned) {
      throw new Error(
        `The driver chunk ${chunk} holds ${name} ${version}, where the package is measured against ${pinned} exactly.`,
      );
    }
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
 * Whether `metafile` holds the library bridge and the read request.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = READ_ONLY_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the only bridge to the library, whose client offers eight read services, and the console's read request keep every request a read, so the bundle must carry both.`,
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
    plugins: [builtinRequires, properLockfileImportRefused, tweetnaclRequireTest],
    // The notices and the six checks read the metafile, so it is always made; it is written out only for
    // `--metafile`.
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
  refuseBareImports(result.metafile);
  requireReadOnlyModules(result.metafile);
  refuseRuntimeLoads(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}
