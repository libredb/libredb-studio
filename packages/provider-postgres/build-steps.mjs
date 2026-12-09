/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `pg` 8.23.1 with the thirteen packages it brings and the SDK included, bundled by esbuild's JS API into one ES
 * module at the manifest's `runtime.entry` under the output directory, and beside it, at the directory's root,
 * THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes (notices.mjs says
 * how), and nothing else written there. esbuild's default for legal comments is kept, so a licence banner an input
 * carries stays in the bundle too.
 *
 * THE DRIVER. Studio's core imports `pg` too, for its own PostgreSQL store, governance and query events, so the
 * package declares the root's own range as a development dependency, which keeps one installed copy, and the build
 * holds the version it bundles to `PG_VERSION` exactly, the version the package is measured against. Measured when the
 * build was first made (`pg` 8.23.1, esbuild 0.28.2): the driver and the packages it reaches are CommonJS, their
 * `require()` calls name a Node built-in, one of the packages, or `pg-native`, and none makes a dynamic `import()`.
 *
 * A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules
 * (`builtinRequires`), so esbuild writes no `__require` shim that would need `createRequire` at run time.
 *
 * NO NATIVE CLIENT. pg's native client (lib/native/client.js) loads `pg-native`, a compiled libpq binding a bundle
 * cannot carry, which pg reaches only through its lazy `native` getter or `NODE_PG_FORCE_NATIVE`; the package uses
 * neither. The plugin `nativeStubs` resolves that one load, from that module and nowhere else, to a module of the
 * build's own namespace (`NATIVE_STUB_NAMESPACE`) whose evaluation throws the error Node.js throws for a module that is
 * not installed (`NATIVE_STUB_SOURCE`, code `MODULE_NOT_FOUND`), so pg's getter answers null, as it does on an install
 * where pg-native was never added.
 *
 * The checks read the metafile once esbuild has written the bundle and before the notices are written, each throwing
 * with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseDependencies`: the packages from under `node_modules` the bundle carries are exactly `DRIVER_PACKAGES`; a
 *   new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `requireDriverVersion`: the bundle holds one copy of `pg`, at `PG_VERSION` exactly, read from the package.json in
 *   the directory its inputs name.
 * - `refuseNativeBindings`: no input is a compiled addon, and `pg-native` is resolved exactly once, from pg's native
 *   client, to the stub.
 * - `refuseBareImports`: the bundle imports no specifier that is not a Node.js built-in, so it meets Studio's
 *   admission rule, which refuses every bare specifier a package's modules import. The built-in list read here is the
 *   running Node.js's own; Studio's admission judges against its own committed list.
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
import { renderNotices } from "./notices.mjs";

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

/** The namespace of the module that stands in for pg's optional native load. */
export const NATIVE_STUB_NAMESPACE = "native-absent";

/**
 * What the module standing in for `pg-native` runs when it is evaluated: it throws as Node.js throws for a module that
 * is not installed, `MODULE_NOT_FOUND`, the one error pg's lazy `native` getter answers null for.
 */
export const NATIVE_STUB_SOURCE =
  "const absent = new Error(\"Cannot find module 'pg-native': this bundle carries no native binding\");\n" +
  'absent.code = "MODULE_NOT_FOUND";\n' +
  "throw absent;\n";

/** pg's optional native load: the module of pg that makes it, and the specifier it loads. */
export const OPTIONAL_NATIVE_LOAD = Object.freeze({ importer: "lib/native/client.js", specifier: "pg-native" });

/** Whether `file` is the module of pg at `relative` (posix), on any platform's separators. */
function isPgModule(file, relative) {
  return file.replaceAll("\\", "/").endsWith(`/node_modules/pg/${relative}`);
}

/**
 * `pg-native`, loaded from pg's native client, resolves to a module of `NATIVE_STUB_NAMESPACE` whose evaluation throws
 * `NATIVE_STUB_SOURCE`'s error. The same specifier from any other module is left to esbuild, and `refuseDependencies`
 * and `refuseNativeBindings` refuse what it finds.
 */
const nativeStubs = {
  name: "native-stubs",
  setup(esbuild) {
    esbuild.onResolve({ filter: /^pg-native$/ }, (args) => {
      if (!isPgModule(args.importer, OPTIONAL_NATIVE_LOAD.importer)) return undefined;
      return { path: OPTIONAL_NATIVE_LOAD.specifier, namespace: NATIVE_STUB_NAMESPACE };
    });
    esbuild.onLoad({ filter: /.*/, namespace: NATIVE_STUB_NAMESPACE }, () => ({
      contents: NATIVE_STUB_SOURCE,
      loader: "js",
    }));
  },
};

/** The pg version the package is measured against. */
export const PG_VERSION = "8.23.1";

/**
 * The packages from under `node_modules` the bundle carries: pg and the thirteen it brings, read from the metafile
 * when the build was first made (`pg` 8.23.1, esbuild 0.28.2). pg-cloudflare is resolved under Node.js to its empty
 * module (its `exports` default), which pg's stream selection reaches only on Cloudflare Workers.
 */
export const DRIVER_PACKAGES = Object.freeze([
  "pg",
  "pg-cloudflare",
  "pg-connection-string",
  "pg-int8",
  "pg-pool",
  "pg-protocol",
  "pg-types",
  "pgpass",
  "postgres-array",
  "postgres-bytea",
  "postgres-date",
  "postgres-interval",
  "split2",
  "xtend",
]);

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
 * Whether the bundle holds exactly one copy of pg, at `PG_VERSION`, read from the package.json of the directory its
 * inputs name under `workingDir` (the directory the metafile's input paths are relative to).
 *
 * @throws {Error} Naming the number of copies, or the version the bundle holds.
 */
export function requireDriverVersion(metafile, workingDir = here) {
  const directories = [
    ...new Set(
      Object.keys(metafile.inputs)
        .filter((input) => packageOf(input) === "pg")
        .map((input) => packageDirectoryOf(input)),
    ),
  ];
  if (directories.length !== 1) {
    throw new Error(`The bundle holds ${directories.length} copies of pg, where it must hold exactly one.`);
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== PG_VERSION) {
    throw new Error(`The bundle holds pg ${version}, where the package is measured against ${PG_VERSION} exactly.`);
  }
}

/**
 * Whether the bundle carries no native binding: no input is a compiled addon (a `.node` file), and
 * `OPTIONAL_NATIVE_LOAD` is resolved exactly once in the bundle, from pg's native client, to the stub.
 *
 * @throws {Error} Naming each native input, or how the load is resolved when it is not resolved to the stub once.
 */
export function refuseNativeBindings(metafile) {
  const native = Object.keys(metafile.inputs).filter((input) => input.endsWith(".node"));
  if (native.length > 0) {
    throw new Error(`The bundle would carry a native binding, which it cannot load: ${native.join(", ")}.`);
  }
  const { importer, specifier } = OPTIONAL_NATIVE_LOAD;
  const edges = Object.entries(metafile.inputs).flatMap(([input, entry]) =>
    (entry.imports ?? []).filter((edge) => edge.original === specifier).map((edge) => ({ input, edge })),
  );
  const [only] = edges;
  if (
    edges.length !== 1 ||
    only.edge.path !== `${NATIVE_STUB_NAMESPACE}:${specifier}` ||
    !isPgModule(`/${only.input}`, importer)
  ) {
    const how =
      edges.length === 1 ? `resolved to ${only.edge.path} from ${only.input}` : `resolved ${edges.length} times`;
    throw new Error(
      `pg's optional native load ${JSON.stringify(specifier)} must be resolved exactly once, from ${importer}, to the build's stub; it is ${how}.`,
    );
  }
}

/** Whether `specifier` names a Node.js built-in, bare or under `node:`. */
function isBuiltin(specifier) {
  return builtins.has(specifier.startsWith("node:") ? specifier.slice(5) : specifier);
}

/**
 * Whether every import the bundle leaves to the runtime (esbuild's external edges) names a Node.js built-in.
 *
 * @throws {Error} Naming each other specifier and the output that imports it.
 */
export function refuseBareImports(metafile) {
  const found = Object.entries(metafile.outputs).flatMap(([output, entry]) =>
    entry.imports.filter((edge) => edge.external && !isBuiltin(edge.path)).map((edge) => `${edge.path} (in ${output})`),
  );
  if (found.length > 0) {
    throw new Error(
      `The bundle would import ${found.join(", ")}, which is not a Node.js built-in: Studio's admission refuses every bare specifier a package imports.`,
    );
  }
}

/** Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given. */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const result = await build({
    absWorkingDir: here,
    entryPoints: ["src/index.ts"],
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
    outfile: path.join(outdir, manifest.runtime.entry),
    plugins: [builtinRequires, nativeStubs],
    // The notices and the checks read the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  refuseDependencies(result.metafile);
  requireDriverVersion(result.metafile);
  refuseNativeBindings(result.metafile);
  refuseBareImports(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}
