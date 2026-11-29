#!/usr/bin/env node
/**
 * Which modules each package entry carries, read from the built package rather than assumed.
 *
 * tsup splits chunks (`splitting: true` in tsup.config.ts), so an entry file holds little more than requires of
 * `./chunk-<hash>.js`, and grepping `dist/workspace.js` alone proves nothing about what a host that imports it
 * loads. This walks the closure of relative requires and imports of each entry inside `dist/`, for both the
 * CommonJS entries (`.js`, which a `require` host loads) and the ESM ones (`.mjs`, which an `import` host and most
 * bundlers load), and checks the package claim of the declared credential warning:
 *
 * - the closure of `dist/components.js` and of `dist/components.mjs` holds the fixed sentence frame of
 *   `credentialWarningFor`, so a host that mounts the exported `ConnectionModal` draws the warning;
 * - the same closures hold the test id of the dialog's import action, so a host that mounts the exported
 *   `ConnectionModal` offers the import a type declares;
 * - the closure of `dist/workspace.js` and of `dist/workspace.mjs` holds neither the `ConnectionModal` nor the
 *   `useConnectionForm` module, so `StudioWorkspace`, which mounts no connection dialog, shows none;
 * - the same closures hold the `clientCatalogOf` function and load no `node:crypto`, so `StudioWorkspace` composes the
 *   legacy engines of the catalog it serves when the bundle loads (src/workspace/library-catalog.ts) in the browser it
 *   runs in;
 * - the closure of `dist/components.js` and of `dist/components.mjs` holds the `clientCatalogOf` function and loads no
 *   `node:crypto`, so the published `ConnectionModal` (src/workspace/library-components.tsx) composes the same catalog
 *   for the dialog's readers in the browser it runs in;
 * - the eager closure of `dist/components.js` and of `dist/components.mjs`, its static requires and imports alone,
 *   holds neither the kubeconfig importer nor a load of the `yaml` package, while the whole closure, dynamic imports
 *   included, holds the importer: the dialog's import loads both only when it opens;
 * - no closure of the four entries loads a file of the bundled providers directory `dist/providers/`, the provider
 *   loader `dist/provider-loader.cjs` or the anchor naming that directory `dist/library-providers-directory.cjs`, which
 *   the place step copies into dist (scripts/library-providers.ts) for the server entry alone, so no package code, no
 *   driver a package bundles and no loader reaches a browser;
 * - each closure of the four entries holds the display name of every engine of every package the shipped lock
 *   `dist/providers/providers.lock.json` names, read from the package's packed `libredb-provider.json`, so the
 *   library's catalog lists the packages its build carries as data composed at build time
 *   (src/workspace/library-catalog.ts). A missing lock is one failure, and no engine is looked for then.
 *
 * Run after `bun run build:lib`: `bun run lib:closure`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A relative specifier of a sibling file, in either quote, in the forms tsup writes between dist files: a
 * `require(...)`, an `import ... from`, a bare `import`, and a dynamic `import(...)`.
 */
const RELATIVE_SPECIFIER = /(?:\brequire\(|\bimport\(|\bfrom\s*|\bimport\s*)(["'])(\.\/[^"']+)\1/g;

/** The static forms of {@link RELATIVE_SPECIFIER} alone: what a host loads with the entry, before any dynamic import. */
const STATIC_SPECIFIER = /(?:\brequire\(|\bfrom\s*|\bimport\s*)(["'])(\.\/[^"']+)\1/g;

/** The two entry pairs a host can load, with the word for how each reaches its chunks. */
const ENTRY_PAIRS = [
  { components: "components.js", workspace: "workspace.js", closure: "require" },
  { components: "components.mjs", workspace: "workspace.mjs", closure: "import" },
];

/** The frame `credentialWarningFor` builds every sentence from (src/lib/db/credential-warnings.ts). */
export const CREDENTIAL_WARNING_FRAME = "Credential warning: ";

/** The test id of the connection dialog's import action (`CONNECTION_IMPORT_ACTION_ID` in src/components/ConnectionImportPanel.tsx). */
export const CONNECTION_IMPORT_ACTION_ID = "connection-import-open";

const CONNECTION_MODAL = /\bfunction ConnectionModal\(/;
const USE_CONNECTION_FORM = /\bfunction useConnectionForm\(/;
/** The client catalog's composer (src/lib/catalog/client-catalog-of.ts), which the library composes its catalog with. */
const CLIENT_CATALOG_OF = /\bfunction clientCatalogOf\(/;
/** A load of Node's crypto module, by either name, which no closure the browser loads may hold. */
const NODE_CRYPTO = /(?:\brequire\(|\bfrom\s*|\bimport\s*)(["'])(?:node:)?crypto\1/;
/** The kubeconfig importer's entry (src/lib/kubernetes/kubeconfig-import.ts), which only a dynamic import may reach. */
const KUBECONFIG_IMPORTER = /\bfunction importKubeconfig\(/;
/** A static load of the `yaml` package, which only the kubeconfig importer needs in the components entry. */
const YAML_PACKAGE = /(?:\brequire\(|\bfrom\s*|\bimport\s*)(["'])yaml\1/;

/** The bundled providers directory the place step copies into dist, and its lock, relative to dist. */
const PROVIDERS_DIRECTORY = "providers";
const PROVIDERS_LOCK = `${PROVIDERS_DIRECTORY}/providers.lock.json`;

/** The library's CommonJS files the place step copies to the root of dist, which only the server entry loads. */
const SERVER_ONLY_FILES = ["provider-loader.cjs", "library-providers-directory.cjs"];

/**
 * Every engine of every package the shipped lock names, with the display name its packed manifest declares; null when
 * the lock is missing.
 * @param {string} distDir
 * @returns {{ id: string, displayName: string, pkg: string }[] | null}
 */
function bundledEngines(distDir) {
  const lockFile = path.join(distDir, ...PROVIDERS_LOCK.split("/"));
  if (!fs.existsSync(lockFile)) return null;
  const { entries } = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  return entries.flatMap(({ name, version, engines }) => {
    const manifestFile = path.join(distDir, PROVIDERS_DIRECTORY, ...name.split("/"), version, "libredb-provider.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    return manifest.engines
      .filter(({ id }) => engines.includes(id))
      .map(({ id, displayName }) => ({ id, displayName, pkg: `${name} ${version}` }));
  });
}

/**
 * The failures of one entry's closure against the server-only files and the bundled packages' engines.
 * @param {string} distDir
 * @param {string} entry
 * @param {string} closure
 * @param {{ id: string, displayName: string, pkg: string }[] | null} engines
 * @returns {string[]}
 */
function packageFailures(distDir, entry, closure, engines) {
  const failures = [];
  const files = moduleClosure(distDir, entry);
  for (const file of files) {
    const what = SERVER_ONLY_FILES.includes(file)
      ? file
      : file.startsWith(`${PROVIDERS_DIRECTORY}/`)
        ? `${file} of the bundled providers directory`
        : null;
    if (what !== null) {
      failures.push(
        `dist/${entry}: its ${closure} closure loads ${what}, which only the server entry may load: no package code, package driver or loader reaches a browser.`,
      );
    }
  }
  const text = files.map((file) => fs.readFileSync(path.join(distDir, file), "utf8")).join("\n");
  for (const { id, displayName, pkg } of engines ?? []) {
    if (!text.includes(JSON.stringify(displayName))) {
      failures.push(
        `dist/${entry}: its ${closure} closure does not hold the engine ${id} of the bundled package ${pkg}, by its display name ${JSON.stringify(displayName)}, so the library's catalog would not list it.`,
      );
    }
  }
  return failures;
}

/**
 * Every dist file the entry requires or imports, directly or through another, the entry included, sorted.
 * @param {string} distDir
 * @param {string} entry
 * @returns {string[]}
 */
export function moduleClosure(distDir, entry, specifier = RELATIVE_SPECIFIER) {
  const seen = new Set();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(path.join(distDir, file), "utf8");
    for (const match of text.matchAll(specifier)) pending.push(path.posix.normalize(match[2]));
  }
  return [...seen].sort();
}

function closureText(distDir, entry, specifier = RELATIVE_SPECIFIER) {
  return moduleClosure(distDir, entry, specifier)
    .map((file) => fs.readFileSync(path.join(distDir, file), "utf8"))
    .join("\n");
}

/**
 * The broken claims, one sentence each; empty when every claim holds.
 * @param {string} distDir
 * @returns {string[]}
 */
export function checkLibClosure(distDir) {
  const failures = [];
  const engines = bundledEngines(distDir);
  if (engines === null) {
    failures.push(
      `dist/${PROVIDERS_LOCK}: the bundled providers directory's lock is missing, so no bundled package's engine can be looked for.`,
    );
  }
  for (const pair of ENTRY_PAIRS) {
    const components = closureText(distDir, pair.components);
    if (!components.includes(CREDENTIAL_WARNING_FRAME)) {
      failures.push(
        `dist/${pair.components}: its ${pair.closure} closure does not hold the credential warning frame "${CREDENTIAL_WARNING_FRAME}", so a host mounting ConnectionModal would draw no warning.`,
      );
    }
    if (!components.includes(CONNECTION_IMPORT_ACTION_ID)) {
      failures.push(
        `dist/${pair.components}: its ${pair.closure} closure does not hold the import action "${CONNECTION_IMPORT_ACTION_ID}", so a host mounting ConnectionModal would offer no declared import.`,
      );
    }
    if (!CONNECTION_MODAL.test(components)) {
      failures.push(
        `dist/${pair.components}: its ${pair.closure} closure holds no ConnectionModal function, so the workspace check would prove nothing.`,
      );
    }
    const eager = closureText(distDir, pair.components, STATIC_SPECIFIER);
    if (KUBECONFIG_IMPORTER.test(eager)) {
      failures.push(
        `dist/${pair.components}: its eager ${pair.closure} closure holds the kubeconfig importer, which must load only when the import opens.`,
      );
    }
    if (YAML_PACKAGE.test(eager)) {
      failures.push(
        `dist/${pair.components}: its eager ${pair.closure} closure loads the yaml package, which only the kubeconfig importer needs.`,
      );
    }
    if (!KUBECONFIG_IMPORTER.test(components)) {
      failures.push(
        `dist/${pair.components}: its ${pair.closure} closure holds no kubeconfig importer behind a dynamic import, so the eager check would prove nothing.`,
      );
    }
    if (!CLIENT_CATALOG_OF.test(components)) {
      failures.push(
        `dist/${pair.components}: its ${pair.closure} closure holds no clientCatalogOf function, so the published ConnectionModal composes no engine catalog to serve.`,
      );
    }
    if (NODE_CRYPTO.test(components)) {
      failures.push(
        `dist/${pair.components}: its ${pair.closure} closure loads node:crypto, which the browser the library runs in does not have.`,
      );
    }
    failures.push(...packageFailures(distDir, pair.components, pair.closure, engines));
    const workspace = closureText(distDir, pair.workspace);
    if (CONNECTION_MODAL.test(workspace)) {
      failures.push(`dist/${pair.workspace}: its ${pair.closure} closure holds the ConnectionModal module.`);
    }
    if (USE_CONNECTION_FORM.test(workspace)) {
      failures.push(`dist/${pair.workspace}: its ${pair.closure} closure holds the useConnectionForm module.`);
    }
    if (!CLIENT_CATALOG_OF.test(workspace)) {
      failures.push(
        `dist/${pair.workspace}: its ${pair.closure} closure holds no clientCatalogOf function, so StudioWorkspace composes no engine catalog to serve.`,
      );
    }
    if (NODE_CRYPTO.test(workspace)) {
      failures.push(
        `dist/${pair.workspace}: its ${pair.closure} closure loads node:crypto, which the browser the library runs in does not have.`,
      );
    }
    failures.push(...packageFailures(distDir, pair.workspace, pair.closure, engines));
  }
  return failures;
}

function main(argv) {
  const distFlag = argv.indexOf("--dist");
  const distDir = path.resolve(distFlag === -1 ? "dist" : argv[distFlag + 1]);
  const failures = checkLibClosure(distDir);
  for (const failure of failures) console.error(failure);
  if (failures.length === 0) {
    console.log(
      "lib closure: components carries the credential warning and the import action, loads the kubeconfig importer lazily, and composes its engine catalog without node:crypto; workspace carries no connection dialog, and composes its engine catalog without node:crypto; both carry every bundled package's engine and load no package code and no loader.",
    );
  }
  process.exit(failures.length === 0 ? 0 : 1);
}

/**
 * Whether this file runs as the program rather than as the unit test's import. Real paths are compared on both
 * sides, as `scripts/generate-etcd-descriptor.mjs` does, so the check also runs from a symlinked checkout, where
 * `process.argv[1]` keeps the link and `import.meta.url` is the real file (backlog REL5).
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
  main(process.argv.slice(2));
}
