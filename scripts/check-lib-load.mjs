#!/usr/bin/env node
/**
 * Whether the packed library loads under Node the way a consumer installs it: `bun run lib:load`, after
 * `bun run build:lib`.
 *
 * attw resolves types and `lib:closure` reads the built text, and both pass a dist that cannot load: one that names
 * an unpublished workspace package, a package the manifest does not declare, or a file Node cannot import. This check
 * packs the package as it is published and fails by name on each of those (docs/TOOLCHAIN.md, "The packed library
 * loads (`lib:load`)"):
 *
 * 1. It packs the repository with `bun pm pack` (as `attw` does) and extracts the tarball to
 *    `<os.tmpdir()>/lib-load-<random>/node_modules/<name>/`, the place a consumer's install puts it.
 * 2. The packed `package.json` names no workspace package under `dependencies`, `peerDependencies` or
 *    `optionalDependencies`, since a consumer cannot install an unpublished package; and every `dependencies` and
 *    `peerDependencies` name of a workspace package is a root `dependencies` or `peerDependencies` name, since the
 *    library build bundles the package and computes its externals from the root manifest alone.
 * 3. Every bare specifier of every `.js`, `.mjs`, `.cjs`, `.d.ts` and `.d.mts` file of the packed `dist/` is a
 *    declared `dependencies` or `peerDependencies` name, a Node builtin (`module.isBuiltin`), or a Bun runtime module
 *    (`bun:`), read with the TypeScript parser so text inside a string is never taken for an import; the bundled
 *    providers directory `dist/providers/` is scanned too. A computed `import()` or `require()` fails in any file,
 *    because what it loads cannot be checked. A declaration file's relative
 *    specifier must be one of the two forms the build writes, `./<name>.js` naming `<name>.d.ts` from a `.d.ts` or
 *    `./<name>.mjs` naming `<name>.d.mts` from a `.d.mts`, with that declaration file in the dist, because no load
 *    reads a declaration and a dangling one would otherwise pass.
 * 4. Only the declared names are linked into the temporary `node_modules`, each to the repository's install, and a
 *    child `node` (scripts/load-lib-closure.mjs) loads every module of the `index` and `providers` closures, ESM by
 *    `import()` and CJS by `require`, dynamic imports included.
 * 5. The composed specifiers: over the dist files outside `dist/providers/`, the literal `./providers/` specifiers of
 *    the `.mjs` files, and of the `.js` files, are exactly `./providers/<name>/<version>/<entry>` of each entry of the
 *    packed lock `dist/providers/providers.lock.json`, `<entry>` its packed manifest's `runtime.entry`: the build
 *    composed each package the lock names into both formats, and nothing else (src/lib/provider-host/composed-admission.ts).
 * 6. For each format, a child `node` (scripts/load-lib-admission.mjs) loads the providers entry, awaits its
 *    `admitBundledProviders()`, the library's admission of the packages its build composed
 *    (src/lib/provider-host/library-admission.ts), then opens each admitted engine: it binds and closes a port on
 *    127.0.0.1, builds the engine's provider with `createDatabaseProvider` and awaits `connect()` on that port, and an
 *    engine whose packed manifest grants it a local file (`grants.grants.opensLocalFile`) also names a directory the
 *    child made as its database, since such an engine opens a file rather than dial a port and no file opens on a
 *    directory; and each field an engine's packed manifest refuses blank (`connection.fieldRules[].required`) holds a
 *    value the child generates, so the open reaches the dial rather than the refusal of a blank field; an engine whose
 *    packed manifest states that its host is an endpoint URL (`connection.hostEndpoint`) names as its host the endpoint
 *    URL of the first scheme it lists at 127.0.0.1 and that port, and no port, since it takes no port field. The
 *    step fails unless the packages admitted are exactly the lock's entries, by name, version, digest and engines, none
 *    is refused, and each open's `connect()` rejects not-sent with an error the library records as the package's own:
 *    one the providers entry's `isProviderPackageOpenFailure` answers true for
 *    (src/lib/provider-host/package-open-failures.ts), the answer of a failed open the package's own open raised,
 *    whatever its class, a configuration error the package raised before any dial included. An error the library
 *    answers as Studio's fails the step whatever its class: the open check's refusal, an engine the library does not
 *    serve from its package, the connect budget's end, and every other refusal of core's. The child runs without
 *    `DB_HTTP_BLOCK_PRIVATE_HOSTS` (src/lib/db/egress-decision.ts) and `LIBREDB_ENABLED_PROVIDERS`
 *    (src/lib/db/enabled-providers.ts), since either changes what an open answers, and with `STORAGE_SQLITE_PATH`
 *    naming a storage file in a temporary directory of the run's own, removed after it, so an open that writes beneath
 *    Studio's data directory (a state directory an engine states) writes there and never into the caller's.
 * 7. A bundling host: for each format, esbuild bundles the packed `dist/providers.mjs` or `dist/providers.js` the way
 *    a host's bundler does (`bundle`, `platform: "node"`, `target: "node24"`, `packages: "external"`, and every native
 *    addon external, since machine code is no module a bundler can inline: a package's loader requires its addon only
 *    when its driver is first used, and in a bundled host, which carries no addon beside it, that require fails and the
 *    package answers its own refusal) into
 *    `<temp>/bundled-host/<esm|cjs>/host.mjs` or `host.cjs`, a directory holding nothing else, whose bare specifiers
 *    resolve through the declared names linked in step 4. The step fails on any esbuild error or warning, when a lock
 *    entry's entry file is not among the bundle's inputs, when the child of step 6 fails over the one file, and when
 *    the directory holds anything but that file after the run: the library needs no providers directory, lock or
 *    file beside it at run time, and the child's data directory is the run's own, as in step 6.
 *
 * The load is isolated so that only what the package declares can resolve:
 *
 * - the check refuses a temporary root with an ancestor directory holding `node_modules`, since Node would resolve an
 *   undeclared package there; set TMPDIR (TEMP on Windows) to move it;
 * - the child runs without `NODE_PATH` and `NODE_OPTIONS`, with `HOME` and `USERPROFILE` set to an empty directory,
 *   because Node's CommonJS loader also searches `$HOME/.node_modules` and `$HOME/.node_libraries` (Node docs,
 *   "Loading from the global folders");
 * - the check refuses when `<node prefix>/lib/node`, the third global folder, exists;
 * - each child has a 1 GB heap and a 120 s timeout, so a module whose top-level code hangs is named, not waited on.
 *
 * It prints one failure per line and a summary line, exits 1 on any failure, and always removes its temporary root.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import ts from "typescript";
import { providerPackageDirectories, workspacePackageManifests } from "./workspace-packages.mjs";

/** The entries whose closures are loaded: the package root and the providers entry, in both formats. */
const ENTRIES = ["index.mjs", "index.js", "providers.mjs", "providers.js"];

/** The dist files whose specifiers are read: the JavaScript and the declaration files a consumer installs. */
const SCANNED = /\.(?:[cm]?js|d\.m?ts)$/;

/** A declaration file, and the JavaScript extension its relative specifiers carry: `.js` from `.d.ts`, `.mjs` from `.d.mts`. */
const DECLARATION = /\.d\.(m?)ts$/;

const LOAD_LIB_CLOSURE = fileURLToPath(new URL("./load-lib-closure.mjs", import.meta.url));
const LOAD_LIB_ADMISSION = fileURLToPath(new URL("./load-lib-admission.mjs", import.meta.url));

/** The bundled providers directory's lock in the packed dist, which the place step copies there. */
const PROVIDERS_LOCK = ["providers", "providers.lock.json"];

/** The providers entry of each format, which the admission step loads, and the bundled host file each becomes. */
const ADMISSION_ENTRIES = [
  { format: "esm", entry: "providers.mjs", host: "host.mjs" },
  { format: "cjs", entry: "providers.js", host: "host.cjs" },
];

/** The prefix of the admission child's summary line, which it prints after any log line of the admission. */
const ADMISSION_PREFIX = "admission: ";

/** The prefix of a composed module's import of a bundled package's entry (scripts/library-providers.ts). */
const COMPOSED_PREFIX = "./providers/";

/** The variables that change what an open answers, which the admission child runs without. */
const OPEN_SETTINGS = ["DB_HTTP_BLOCK_PRIVATE_HOSTS", "LIBREDB_ENABLED_PROVIDERS"];

/** The manifest fields a consumer's install reads. */
const PUBLISHED_DEPENDENCY_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

/**
 * Every module specifier in a file, read with the TypeScript parser: import and export declarations, `import x =
 * require("y")`, `import()`, `require()`, `require.resolve()`, import type nodes and triple-slash `types` references.
 * `computed` counts the `import()`, `require()` and `require.resolve()` calls whose argument is not a literal.
 * @param {string} text
 * @param {string} fileName decides how the text is parsed, by its extension
 * @returns {{ specifiers: string[], computed: number }}
 */
export function moduleSpecifiers(text, fileName) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const specifiers = source.typeReferenceDirectives.map((reference) => reference.fileName);
  let computed = 0;

  const literal = (node) => (node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined);
  const isRequire = (expression) =>
    (ts.isIdentifier(expression) && expression.text === "require") ||
    (ts.isPropertyAccessExpression(expression) &&
      ts.isIdentifier(expression.expression) &&
      expression.expression.text === "require" &&
      expression.name.text === "resolve");

  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      specifiers.push(literal(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      specifiers.push(literal(node.moduleReference.expression));
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifiers.push(literal(node.argument.literal));
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequire(node.expression))
    ) {
      const specifier = literal(node.arguments[0]);
      if (specifier === undefined) computed += 1;
      else specifiers.push(specifier);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { specifiers, computed };
}

/** The package a bare specifier names: `@scope/name` or `name`, its subpath dropped. */
export function packageNameOf(specifier) {
  const segments = specifier.split("/");
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
}

/** Every file under `directory`, as sorted POSIX paths relative to it. */
function filesUnder(directory) {
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/**
 * Whether a declaration file's relative specifier names a declaration file of the dist in a form the build writes:
 * `./<name>.js` from a `.d.ts` naming `<name>.d.ts`, or `./<name>.mjs` from a `.d.mts` naming `<name>.d.mts`.
 * @param {string} file the declaration file, a POSIX path relative to the dist
 * @param {string} specifier its relative specifier
 * @param {Set<string>} distFiles every file of the dist, POSIX paths relative to it
 */
function namesDistDeclaration(file, specifier, distFiles) {
  const esm = DECLARATION.exec(file)[1];
  const extension = `.${esm}js`;
  if (!specifier.startsWith("./") || !specifier.endsWith(extension)) return false;
  const target = path.posix.join(path.posix.dirname(file), `${specifier.slice(0, -extension.length)}.d.${esm}ts`);
  return distFiles.has(target);
}

/**
 * The failures of the specifier rule over every scanned file of `distDir`, one sentence each, and how many files it
 * read. A JavaScript file's relative specifier is the build's own file and is not checked here; the load checks it. A
 * declaration file's relative specifier is checked here, since nothing loads a declaration: it must name a declaration
 * file of the dist in a form the build writes.
 * @param {string} distDir
 * @param {{ dependencies?: Record<string, string>, peerDependencies?: Record<string, string> }} manifest
 * @returns {{ files: number, failures: string[] }}
 */
export function undeclaredSpecifiers(distDir, manifest) {
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const distFiles = filesUnder(distDir);
  const distFileSet = new Set(distFiles);
  const files = distFiles.filter((file) => SCANNED.test(file));
  const failures = [];
  for (const file of files) {
    const { specifiers, computed } = moduleSpecifiers(fs.readFileSync(path.join(distDir, file), "utf8"), file);
    for (const specifier of specifiers) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        if (!DECLARATION.test(file) || namesDistDeclaration(file, specifier, distFileSet)) continue;
        failures.push(
          `dist/${file} imports "${specifier}", which names no declaration file of the dist in a form the build writes (./<name>.js naming <name>.d.ts from a .d.ts, ./<name>.mjs naming <name>.d.mts from a .d.mts).`,
        );
        continue;
      }
      if (specifier.startsWith("bun:") || isBuiltin(specifier) || declared.has(packageNameOf(specifier))) continue;
      failures.push(
        `dist/${file} imports "${specifier}", which is not a dependencies or peerDependencies name of the packed package.json, a Node builtin or a Bun runtime module.`,
      );
    }
    if (computed > 0) {
      failures.push(
        `dist/${file} has ${computed} computed import() or require() whose specifier is not a literal, so what it loads cannot be checked.`,
      );
    }
  }
  return { files: files.length, failures };
}

/**
 * The failures of the two workspace rules, one sentence each: the packed manifest names no workspace package where a
 * consumer's install reads it, and a workspace package's dependencies are the library's own. The second rule passes
 * over the provider packages (`providers`): the library build bundles no provider package's source, since nothing
 * under src/ imports one, and a provider package ships as its own packed artifact with its driver inside.
 * @param {Record<string, Record<string, string> | undefined>} manifest the packed (or root) package.json
 * @param {{ directory: string, manifest: Record<string, any> }[]} packages from workspacePackageManifests
 * @param {readonly string[]} providers the provider package directories, from providerPackageDirectories
 * @returns {string[]}
 */
export function workspaceDependencyFailures(manifest, packages, providers) {
  const names = new Set(packages.map((entry) => entry.manifest.name));
  const failures = [];
  for (const field of PUBLISHED_DEPENDENCY_FIELDS) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (!names.has(name)) continue;
      failures.push(
        `the packed package.json names the workspace package "${name}" under ${field}, which a consumer cannot install: the library build bundles it, so the root may list it under devDependencies only (packages/README.md, "Library").`,
      );
    }
  }
  const rootNames = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const providerDirectories = new Set(providers);
  for (const { directory, manifest: packageManifest } of packages) {
    if (providerDirectories.has(directory)) continue;
    const required = [
      ...Object.keys(packageManifest.dependencies ?? {}),
      ...Object.keys(packageManifest.peerDependencies ?? {}),
    ];
    for (const name of new Set(required)) {
      if (names.has(name) || rootNames.has(name)) continue;
      failures.push(
        `${directory} depends on "${name}", which the root package.json does not declare under dependencies or peerDependencies: the library build bundles the package, so its dependencies must be the library's own (packages/README.md, "Library").`,
      );
    }
  }
  return failures;
}

/**
 * The nearest ancestor of `directory` (the directory itself excluded) that holds `node_modules`, or null. Asks
 * `exists` once per ancestor, up to and including the filesystem root.
 * @param {string} directory
 * @param {(candidate: string) => boolean} exists
 * @returns {string | null}
 */
export function ancestorNodeModules(directory, exists) {
  let current = path.resolve(directory);
  const top = path.parse(current).root;
  while (current !== top) {
    current = path.dirname(current);
    if (exists(path.join(current, "node_modules"))) return current;
  }
  return null;
}

/**
 * The child's environment: the parent's without NODE_PATH and NODE_OPTIONS, with HOME and USERPROFILE at `home`.
 * @param {Record<string, string | undefined>} parentEnv
 * @param {string} home
 * @returns {Record<string, string | undefined>}
 */
export function childEnvironment(parentEnv, home) {
  /** @type {Record<string, string | undefined>} */
  const env = {};
  for (const [key, value] of Object.entries(parentEnv)) {
    const upper = key.toUpperCase();
    if (upper === "NODE_PATH" || upper === "NODE_OPTIONS" || upper === "HOME" || upper === "USERPROFILE") continue;
    env[key] = value;
  }
  return { ...env, HOME: home, USERPROFILE: home };
}

/**
 * Links each distinct `dependencies` and `peerDependencies` name of `manifest` into `targetNodeModules`, as a
 * junction (a plain symbolic link on POSIX) to the same name in `repositoryNodeModules`. Throws, naming it, on a
 * declared name the repository has not installed.
 * @returns {string[]} the linked names, sorted
 */
export function linkDeclaredDependencies(manifest, repositoryNodeModules, targetNodeModules) {
  const names = [
    ...new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]),
  ].sort();
  for (const name of names) {
    const source = path.join(repositoryNodeModules, name);
    if (!fs.existsSync(source)) {
      throw new Error(
        `"${name}" is declared by the packed package.json but is not installed in ${repositoryNodeModules}, so the load cannot provide it. Run bun install.`,
      );
    }
    const target = path.join(targetNodeModules, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(source, target, "junction");
  }
  return names;
}

/** Runs a command with a timeout and throws, naming it, when it does not exit 0. */
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 120_000 });
  if (result.error) throw new Error(`${command} ${args.join(" ")} could not run: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited ${result.status ?? result.signal}: ${result.stderr.trim()}`);
  }
}

/**
 * Packs `root` with `bun pm pack` into `<temp>/pack`, extracts it there, and moves the package to
 * `<temp>/node_modules/<name>`. tar runs in the pack directory on the archive's base name, so no drive letter
 * reaches its arguments (GNU tar reads `C:` as a remote host).
 * @returns {{ packageDir: string, manifest: Record<string, any> }}
 */
export function packPackage(root, temp, tar = "tar") {
  const packDirectory = path.join(temp, "pack");
  run("bun", ["pm", "pack", "--quiet", "--destination", packDirectory], root);
  const archives = fs.readdirSync(packDirectory).filter((file) => file.endsWith(".tgz"));
  if (archives.length !== 1) {
    throw new Error(`bun pm pack left ${archives.length} archives in ${packDirectory}, expected one.`);
  }
  run(tar, ["-xzf", archives[0]], packDirectory);
  const extracted = path.join(packDirectory, "package");
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, "package.json"), "utf8"));
  const packageDir = path.join(temp, "node_modules", manifest.name);
  fs.mkdirSync(path.dirname(packageDir), { recursive: true });
  fs.renameSync(extracted, packageDir);
  return { packageDir, manifest };
}

/**
 * Loads each entry's closure from `<packageDir>/dist` in a child `node` (scripts/load-lib-closure.mjs) with a 1 GB
 * heap, and returns how many modules it checked and one sentence per failing module, or one naming the timeout, or one
 * naming the child's exit status and output when that status does not match its failure lines.
 * @param {string} packageDir
 * @param {string[]} entries
 * @param {{ env: Record<string, string | undefined>, timeoutMs?: number }} options
 * @returns {{ modules: number, failures: string[] }}
 */
export function loadFailures(packageDir, entries, { env, timeoutMs = 120_000 }) {
  const result = spawnSync(
    "node",
    ["--max-old-space-size=1024", LOAD_LIB_CLOSURE, path.join(packageDir, "dist"), ...entries],
    { cwd: packageDir, env, encoding: "utf8", timeout: timeoutMs },
  );
  if (result.error?.code === "ETIMEDOUT") {
    return {
      modules: 0,
      failures: [
        `the load of ${entries.join(", ")} did not finish within ${timeoutMs / 1000} s: a module's top-level code hangs or keeps the process open.`,
      ],
    };
  }
  if (result.error) throw result.error;
  const lines = result.stdout.trim().split("\n");
  const summary = /^checked (\d+) modules$/.exec(lines.at(-1) ?? "");
  const failureLines = lines.length - 1;
  // The child exits 0 with no failure line or 1 with at least one. Any other pairing, such as 1 with none from an
  // unhandled rejection or a late throw in a module's top-level code after the summary, is reported with its stderr.
  const consistent = (result.status === 0 && failureLines === 0) || (result.status === 1 && failureLines > 0);
  if (summary === null || !consistent) {
    return {
      modules: 0,
      failures: [
        `the load child exited ${result.status ?? result.signal}: ${`${result.stdout}${result.stderr}`.trim()}`,
      ],
    };
  }
  return { modules: Number(summary[1]), failures: lines.slice(0, -1) };
}

/**
 * The packages of `entries` as the admission step compares them: name, version, digest and sorted engines, sorted by
 * name.
 * @param {readonly { name: string, version: string, digest: string, engines: readonly string[] }[]} entries
 */
function comparablePackages(entries) {
  return entries
    .map(({ name, version, digest, engines }) => ({ name, version, digest, engines: [...engines].sort() }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The packed lock's entries, each with its entry file's composed specifier, `./providers/<name>/<version>/<entry>`,
 * `<entry>` its packed manifest's `runtime.entry`, the ids of its manifest's engines whose grants open a local file
 * (`grants.grants.opensLocalFile`), each engine's fields its field rules refuse blank, as `<engine>:<field>`
 * (`connection.fieldRules[]` that states its `required` sentence; an engine that leaves its field rules out, and a rule
 * that leaves the sentence out, refuse no field blank), and each engine whose host is an endpoint URL
 * with the first scheme it lists, as `<engine>:<scheme>` (`connection.hostEndpoint.schemes[0].scheme`).
 * @param {string} distDir
 */
function lockedPackages(distDir) {
  const lock = JSON.parse(fs.readFileSync(path.join(distDir, ...PROVIDERS_LOCK), "utf8"));
  return lock.entries.map((entry) => {
    const directory = path.join(distDir, "providers", ...entry.name.split("/"), entry.version);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, "libredb-provider.json"), "utf8"));
    return {
      ...entry,
      specifier: `${COMPOSED_PREFIX}${entry.name}/${entry.version}/${manifest.runtime.entry}`,
      localFileEngines: manifest.engines
        .filter((engine) => engine.grants.grants.opensLocalFile === true)
        .map((engine) => engine.id),
      requiredFields: manifest.engines
        .filter((engine) => engine.connection.fieldRules !== undefined)
        .flatMap((engine) =>
          engine.connection.fieldRules
            .filter((rule) => rule.required !== undefined)
            .map(({ field }) => `${engine.id}:${field}`),
        ),
      hostEndpoints: manifest.engines
        .filter((engine) => engine.connection.hostEndpoint !== undefined)
        .map((engine) => `${engine.id}:${engine.connection.hostEndpoint.schemes[0].scheme}`),
    };
  });
}

/**
 * The admission child's arguments after its entry file: `--local-file <engine>` for each engine granted a local file,
 * `--required-field <engine>:<field>` for each field an engine's field rules refuse blank, and
 * `--host-endpoint <engine>:<scheme>` for each engine whose host is an endpoint URL.
 */
function openArguments(packages) {
  return packages.flatMap(({ localFileEngines, requiredFields, hostEndpoints }) => [
    ...localFileEngines.flatMap((engine) => ["--local-file", engine]),
    ...requiredFields.flatMap((field) => ["--required-field", field]),
    ...hostEndpoints.flatMap((endpoint) => ["--host-endpoint", endpoint]),
  ]);
}

/**
 * The failures of step 5 over `distDir`, one sentence each: a composed specifier that is no lock entry's, and a lock
 * entry no `.mjs` file, or no `.js` file, of the dist outside `providers/` imports.
 * @param {string} distDir
 * @returns {string[]}
 */
export function composedSpecifierFailures(distDir) {
  const packages = lockedPackages(distDir);
  const expected = new Set(packages.map(({ specifier }) => specifier));
  const failures = [];
  const found = { mjs: new Set(), js: new Set() };
  for (const file of filesUnder(distDir)) {
    const format = file.endsWith(".mjs") ? "mjs" : file.endsWith(".js") ? "js" : undefined;
    if (format === undefined || file.startsWith(`${COMPOSED_PREFIX.slice(2)}`)) continue;
    const { specifiers } = moduleSpecifiers(fs.readFileSync(path.join(distDir, file), "utf8"), file);
    for (const specifier of specifiers.filter((name) => name.startsWith(COMPOSED_PREFIX))) {
      found[format].add(specifier);
      if (!expected.has(specifier)) {
        failures.push(
          `dist/${file} imports "${specifier}", which is the entry file of no package of the packed lock dist/${PROVIDERS_LOCK.join("/")}.`,
        );
      }
    }
  }
  for (const [format, library] of [
    ["mjs", "ESM"],
    ["js", "CommonJS"],
  ]) {
    for (const { name, version, specifier } of packages) {
      if (found[format].has(specifier)) continue;
      failures.push(
        `no .${format} file of the packed dist imports "${specifier}", the entry file of ${name} ${version} of the packed lock, so the ${library} library does not carry it.`,
      );
    }
  }
  return failures;
}

/** The child's environment for the admission step: `env` without the variables that change what an open answers. */
function admissionEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !OPEN_SETTINGS.includes(key.toUpperCase())));
}

/**
 * One open the admission child reports, as a sentence of what it answered, or null when it is the package's own: a
 * rejection at `connect`, not-sent, that the library records as its package's own (`packageOwn`, the providers entry's
 * `isProviderPackageOpenFailure`). The class of the error never passes an open by itself, since the library answers a
 * package's own refusal of its configuration in the open check's class.
 */
function openFailure(open) {
  if (open.settled === "resolved") return "its connect() resolved on a refused port";
  if (open.outcome === "not-sent" && open.step === "connect" && open.packageOwn === true) return null;
  const studios = open.packageOwn === true ? "" : ", which the library answered as Studio's";
  return `its open answered ${open.name} (${open.code}, ${open.outcome}) at ${open.step}${studios}, not the package's own not-sent refusal of a refused connect`;
}

/**
 * Runs the admission child (scripts/load-lib-admission.mjs) over `file` with a 1 GB heap, naming the engines of
 * `packages` granted a local file and the fields their field rules require, and answers its failures against the packages, each sentence starting with `label`.
 *
 * The child keeps Studio's data directory in a temporary directory of this run's own, made before the child and removed
 * after it: its `STORAGE_SQLITE_PATH` names a storage file there, whatever the caller's environment names. An engine
 * that states a state directory writes beneath Studio's data directory on its first open (src/lib/data-dir.ts), so
 * the check writes neither beside the file it loads nor into the data directory of the environment it was run in.
 */
function admissionRun(label, file, cwd, packages, { env, timeoutMs }) {
  const expected = comparablePackages(packages);
  const args = ["--max-old-space-size=1024", LOAD_LIB_ADMISSION, file, ...openArguments(packages)];
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lib-load-data-"));
  let result;
  try {
    result = spawnSync("node", args, {
      cwd,
      env: { ...admissionEnvironment(env), STORAGE_SQLITE_PATH: path.join(dataDirectory, "libredb-storage.db") },
      encoding: "utf8",
      timeout: timeoutMs,
    });
  } finally {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
  if (result.error?.code === "ETIMEDOUT") return [`${label} did not finish within ${timeoutMs / 1000} s.`];
  if (result.error) throw result.error;
  const summaryLine = result.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith(ADMISSION_PREFIX))
    .at(-1);
  if (result.status !== 0 || summaryLine === undefined) {
    return [`${label} exited ${result.status ?? result.signal}: ${`${result.stdout}${result.stderr}`.trim()}`];
  }
  const { summary, opens } = JSON.parse(summaryLine.slice(ADMISSION_PREFIX.length));
  const failures = [];
  const admitted = comparablePackages(summary.admitted);
  if (JSON.stringify(admitted) !== JSON.stringify(expected)) {
    failures.push(
      `${label} admitted ${JSON.stringify(admitted)}, and the packed lock names ${JSON.stringify(expected)}.`,
    );
  }
  if (summary.refused.length > 0) failures.push(`${label} refused ${JSON.stringify(summary.refused)}.`);
  for (const open of opens) {
    const failure = openFailure(open);
    if (failure !== null) failures.push(`${label} opened the engine ${open.engine}, and ${failure}.`);
  }
  return failures;
}

/**
 * Step 6: runs the library's admission and opens in a child `node` per format, over the packed providers entries,
 * and answers how many packages the packed lock names and one sentence per failure.
 * @param {string} packageDir
 * @param {{ env: Record<string, string | undefined>, timeoutMs?: number }} options
 * @returns {{ packages: number, failures: string[] }}
 */
export function admissionFailures(packageDir, { env, timeoutMs = 120_000 }) {
  const packages = lockedPackages(path.join(packageDir, "dist"));
  const failures = ADMISSION_ENTRIES.flatMap(({ format, entry }) =>
    admissionRun(
      `the ${format} admission of the packed library (dist/${entry})`,
      path.join(packageDir, "dist", entry),
      packageDir,
      packages,
      { env, timeoutMs },
    ),
  );
  return { packages: failures.length === 0 ? packages.length : 0, failures };
}

/**
 * Step 7: bundles each packed providers entry into `<temp>/bundled-host/<format>/` with esbuild and runs the admission
 * child over the one file, and answers how many packages the packed lock names and one sentence per failure.
 * @param {string} packageDir
 * @param {string} temp the temporary root, whose `node_modules` holds the declared names
 * @param {{ env: Record<string, string | undefined>, timeoutMs?: number }} options
 * @returns {{ packages: number, failures: string[] }}
 */
export function bundledHostFailures(packageDir, temp, { env, timeoutMs = 120_000 }) {
  const distDir = path.join(packageDir, "dist");
  const packages = lockedPackages(distDir);
  const expected = comparablePackages(packages);
  const failures = [];
  for (const { format, entry, host } of ADMISSION_ENTRIES) {
    const label = `the ${format} bundled host of the packed library (bundled-host/${format}/${host})`;
    const directory = path.join(temp, "bundled-host", format);
    const outfile = path.join(directory, host);
    let result;
    try {
      result = buildSync({
        entryPoints: [path.join(distDir, entry)],
        outfile,
        bundle: true,
        platform: "node",
        target: "node24",
        format,
        packages: "external",
        external: ["*.node"],
        metafile: true,
        absWorkingDir: packageDir,
        logLevel: "silent",
      });
    } catch (error) {
      failures.push(
        `${label} could not be bundled: ${(error.errors ?? [error]).map((e) => e.text ?? e.message).join("; ")}`,
      );
      continue;
    }
    if (result.warnings.length > 0) {
      failures.push(`${label} was bundled with warnings: ${result.warnings.map(({ text }) => text).join("; ")}`);
    }
    const inputs = new Set(Object.keys(result.metafile.inputs));
    for (const { name, version, specifier } of packages) {
      const input = `dist/${specifier.slice(2)}`;
      if (!inputs.has(input)) failures.push(`${label} does not carry ${input}, the entry file of ${name} ${version}.`);
    }
    failures.push(...admissionRun(label, outfile, directory, packages, { env, timeoutMs }));
    const left = fs.readdirSync(directory);
    if (left.length !== 1 || left[0] !== host) {
      failures.push(`${label} left ${JSON.stringify(left.sort())} in its directory, which held ${host} alone.`);
    }
  }
  return { packages: failures.length === 0 ? expected.length : 0, failures };
}

/** Node's third global folder, `<prefix>/lib/node`, where `<prefix>` is computed as Node's module loader does. */
function nodePrefixLibrary() {
  const prefix =
    process.platform === "win32" ? path.resolve(process.execPath, "..") : path.resolve(process.execPath, "..", "..");
  return path.join(prefix, "lib", "node");
}

function check(root, temp) {
  const ancestor = ancestorNodeModules(temp, fs.existsSync);
  if (ancestor !== null) {
    return [
      `${ancestor} holds node_modules above the temporary root ${temp}, so Node would resolve an undeclared package there. Point TMPDIR (TEMP on Windows) at a directory with no node_modules above it.`,
    ];
  }
  const globalFolder = nodePrefixLibrary();
  if (fs.existsSync(globalFolder)) {
    return [
      `${globalFolder} exists, and Node resolves a CommonJS require from it, so an undeclared package could load from there. Run the check with a node whose prefix has no lib/node.`,
    ];
  }
  const home = path.join(temp, "home");
  fs.mkdirSync(home);

  const { packageDir, manifest } = packPackage(root, temp);
  const missing = ENTRIES.filter((entry) => !fs.existsSync(path.join(packageDir, "dist", entry)));
  if (missing.length > 0) {
    return missing.map((entry) => `dist/${entry} is not in the packed package, so its closure cannot load.`);
  }

  const failures = workspaceDependencyFailures(
    manifest,
    workspacePackageManifests(root),
    providerPackageDirectories(root),
  );
  const scan = undeclaredSpecifiers(path.join(packageDir, "dist"), manifest);
  failures.push(...scan.failures);
  linkDeclaredDependencies(manifest, path.join(root, "node_modules"), path.join(temp, "node_modules"));
  const load = loadFailures(packageDir, ENTRIES, { env: childEnvironment(process.env, home) });
  failures.push(...load.failures);
  failures.push(...composedSpecifierFailures(path.join(packageDir, "dist")));
  const admission = admissionFailures(packageDir, { env: childEnvironment(process.env, home) });
  failures.push(...admission.failures);
  const bundled = bundledHostFailures(packageDir, temp, { env: childEnvironment(process.env, home) });
  failures.push(...bundled.failures);
  if (failures.length === 0) {
    console.log(
      `lib:load: ${manifest.name}@${manifest.version} packed, ${scan.files} dist files scanned, ${load.modules} modules of ${ENTRIES.join(", ")} loaded and the ${admission.packages} bundled provider packages admitted and opened, ESM and CJS, under Node ${process.version}, unbundled and by a bundled host with no providers directory`,
    );
  }
  return failures;
}

function main() {
  const started = performance.now();
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, "dist"))) {
    console.error(
      `lib:load: dist/ is missing in ${root}, so there is no package to load. Run bun run build:lib first.`,
    );
    process.exit(1);
  }
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lib-load-"));
  let failures;
  try {
    failures = check(root, temp);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  for (const failure of failures) console.error(`lib:load: ${failure}`);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`lib:load: ${failures.length} failures in ${seconds} s`);
  process.exit(failures.length === 0 ? 0 : 1);
}

/**
 * Whether this file runs as the program rather than as the unit test's import, compared by real path as
 * scripts/check-lib-closure.mjs does, so the check also runs from a symlinked checkout.
 * @param {string | undefined} argv1
 */
function isDirectExecution(argv1) {
  return (
    argv1 !== undefined &&
    fs.existsSync(argv1) &&
    fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
  );
}

if (isDirectExecution(process.argv[1])) {
  main();
}
