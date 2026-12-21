// The metafile checks of part 5 "Builds": each bundle keeps its boundary, or the build fails.
// esbuild names an input by its path from absWorkingDir (vscode-extension/), always with forward slashes,
// so root files read "../src/..." and root packages "../node_modules/...".

import { builtinModules } from "node:module";
import { posix } from "node:path";

/** The imports the child leaves to a runtime require (part 5, "The child's externals"). */
export const CHILD_EXTERNALS = ["cpu-features", "*.node"];

/**
 * The child is CJS, where esbuild leaves import.meta empty, so a bundled module that reads it, such as a
 * createRequire(import.meta.url), throws at load: open's index.js reads import.meta.url. The injected module and the
 * define give import.meta.url and filename the child's own file, and the override turns any import.meta still left
 * empty into a build error.
 */
export const CHILD_IMPORT_META = {
  inject: ["scripts/child-import-meta.mjs"],
  define: { "import.meta.url": "libredbImportMetaUrl", "import.meta.filename": "__filename" },
  logOverride: { "empty-import-meta": "error" },
};

/** "vscode-extension/src/host/extension.ts", "src/lib/types.ts" or "node_modules/pg/lib/index.js": the input's path from the repository root. */
export function repoPath(input, workingDir) {
  const root = posix.dirname(toPosix(workingDir));
  return posix.relative(root, posix.resolve(toPosix(workingDir), input));
}

/** The package an input belongs to, the innermost node_modules segment ("@scope/name" kept whole), or null. */
export function inputPackage(path) {
  const segments = path.split("/");
  const at = segments.lastIndexOf("node_modules");
  if (at === -1) return null;
  const name = segments[at + 1];
  return name.startsWith("@") ? `${name}/${segments[at + 2]}` : name;
}

/** Each returns ["<repo path or import>: <rule>"], empty when the bundle keeps its boundary. */
export function hostViolations(metafile, workingDir) {
  const violations = inputViolations(metafile, workingDir, HOST_INPUT_RULES);
  for (const path of externalImports(metafile)) {
    if (path !== "vscode" && !isBuiltin(path)) {
      violations.push(`${path}: an external import other than vscode or a Node builtin`);
    }
  }
  return violations;
}

/**
 * The outputs say which imports stay external, never the inputs: an input also lists as external an import TypeScript
 * elides and esbuild's own <runtime>, though neither reaches the bundle. A driver reaches no bundle, since the engines'
 * code lives in provider packages the child does not bundle, so an optional package a driver requires inside its own
 * try is refused like any other external not on CHILD_EXTERNALS.
 */
export function childViolations(metafile, workingDir) {
  const violations = inputViolations(metafile, workingDir, CHILD_INPUT_RULES);
  for (const path of externalImports(metafile)) {
    if (path === "vscode") violations.push("vscode: the child never imports vscode");
    else if (!isChildExternal(path)) violations.push(`${path}: an external import that is not on CHILD_EXTERNALS`);
  }
  return violations;
}

/** Packages the webview must never carry: next, Monaco, the replaced sonner, and pg, the storage layer's driver. */
export const WEBVIEW_FORBIDDEN_PACKAGES = [
  "next",
  "monaco-editor",
  "@monaco-editor/react",
  "@monaco-editor/loader",
  "sonner",
  "pg",
];

/** Packages the webview must carry from exactly one directory: two Reacts break hooks, two get-nonce copies lose the nonce. */
export const WEBVIEW_SINGLE_COPY = ["react", "react-dom", "get-nonce"];

const ENGINE_CATALOG_DIR = "src/lib/db/engine-catalog/";
const PROVIDERS_DIR = "src/lib/db/providers/";
/** The grant register (src/lib/grant-register/), which only the server and the lock command read: no bundle carries it. */
const GRANT_REGISTER_DIR = "src/lib/grant-register/";
/** The provider SDK, which the root installs from the registry and the webview reaches through its entries alone. */
const SDK_PACKAGE = "@libredb/provider-sdk";
/**
 * The SDK entries the webview may import, by specifier: the SQL entry, whose grammar type and compatibility default
 * Studio's SQL readers import (src/lib/sql/spans.ts and words.ts); the row helpers entry, whose column naming
 * src/lib/db/utils/result-fields.ts re-exports for the grid; and the vector entry, whose sparse cell reader the grid's
 * vector renderer imports through src/lib/db/vector/sparse.ts. Each is one of Studio's browser entries
 * (tests/helpers/sdk-browser-entries.ts); what each reaches inside the package is the SDK's own guard to hold. The host
 * carries none of the SDK, which its package rule refuses.
 */
export const WEBVIEW_SDK_ENTRIES = [`${SDK_PACKAGE}/rows`, `${SDK_PACKAGE}/sql`, `${SDK_PACKAGE}/vector`];

/** Whether `specifier` names the SDK: its root entry or a subpath of it. */
function isSdkSpecifier(specifier) {
  return specifier === SDK_PACKAGE || specifier.startsWith(`${SDK_PACKAGE}/`);
}

/**
 * The webview's SDK rules: an import of the SDK from outside the package names one of WEBVIEW_SDK_ENTRIES, and every
 * SDK module the webview carries is reached through the imports of such an entry, so a chunk an entry the webview may
 * not import brought in is refused even when it imports nothing else.
 */
function webviewSdkViolations(metafile, workingDir) {
  const violations = [];
  const reached = new Set();
  const pending = [];
  for (const [input, { imports }] of Object.entries(metafile.inputs)) {
    if (inputPackage(input) === SDK_PACKAGE) continue;
    for (const imported of imports) {
      const specifier = imported.original ?? imported.path;
      if (!isSdkSpecifier(specifier)) continue;
      if (WEBVIEW_SDK_ENTRIES.includes(specifier)) pending.push(imported.path);
      else {
        violations.push(
          `${repoPath(input, workingDir)}: imports ${specifier}, an SDK entry the webview may not import`,
        );
      }
    }
  }
  while (pending.length > 0) {
    const input = pending.pop();
    if (reached.has(input) || metafile.inputs[input] === undefined) continue;
    reached.add(input);
    for (const imported of metafile.inputs[input].imports) pending.push(imported.path);
  }
  for (const input of Object.keys(metafile.inputs)) {
    if (inputPackage(input) === SDK_PACKAGE && !reached.has(input)) {
      violations.push(`${repoPath(input, workingDir)}: an SDK module no entry the webview may import reaches`);
    }
  }
  return violations;
}

/**
 * The webview's input rules (part 4 criterion 3). The grid reads every engine fact from its grid context, so the
 * webview bundles no engine catalog module, no provider file and no grant register module, and of the SDK only what
 * WEBVIEW_SDK_ENTRIES reach. pg is named in WEBVIEW_FORBIDDEN_PACKAGES because Studio's own storage layer imports it.
 */
export function webviewViolations(metafile, workingDir) {
  const violations = externalImports(metafile).map((path) => `${path}: the webview leaves nothing external`);
  const directories = new Map(WEBVIEW_SINGLE_COPY.map((name) => [name, new Set()]));
  for (const input of Object.keys(metafile.inputs)) {
    const path = repoPath(input, workingDir);
    const pkg = inputPackage(input);
    if (directories.has(pkg)) directories.get(pkg).add(packageDirectory(input, pkg));
    if (WEBVIEW_FORBIDDEN_PACKAGES.includes(pkg)) violations.push(`${path}: the webview never bundles ${pkg}`);
    else if (path.startsWith(ENGINE_CATALOG_DIR))
      violations.push(`${path}: the webview never bundles the engine catalog`);
    else if (path.startsWith(PROVIDERS_DIR)) violations.push(`${path}: the webview never bundles a provider`);
    else if (path.startsWith(GRANT_REGISTER_DIR)) {
      violations.push(`${path}: the webview never bundles the grant register`);
    } else if (path.startsWith("vscode-extension/src/host/") || path.startsWith("vscode-extension/src/backend/")) {
      violations.push(`${path}: the webview never bundles host or backend code`);
    }
  }
  violations.push(...webviewSdkViolations(metafile, workingDir));
  for (const [name, found] of directories) {
    if (found.size !== 1) violations.push(`${name}: ${name} is bundled from ${found.size} directories`);
  }
  return violations;
}

/** The webview's output rules: one script, results.js, an IIFE (the entry reads document.currentScript), no eval. */
export function webviewOutputViolations(metafile, code) {
  const scripts = Object.keys(metafile.outputs).filter((output) => output.endsWith(".js"));
  if (scripts.length !== 1 || !scripts[0].endsWith("/results.js")) {
    return [`dist/webview: the webview is one script, results.js, and esbuild wrote ${scripts.length}`];
  }
  const violations = [];
  if (!/^(?:"use strict";\s*)?\(\(\)\s*=>\s*\{/.test(code))
    violations.push(`${scripts[0]}: the webview script is not an IIFE`);
  for (const call of ["eval(", "new Function"]) {
    if (code.includes(call)) violations.push(`${scripts[0]}: the webview script calls ${call}`);
  }
  return violations;
}

/** "../node_modules/a/node_modules/react/index.js" -> "../node_modules/a/node_modules/react/". */
function packageDirectory(input, pkg) {
  const marker = `node_modules/${pkg}/`;
  return input.slice(0, input.lastIndexOf(marker) + marker.length);
}

/** Throws Error("<label> bundle crosses its boundary:\n<one violation per line>") on a non-empty list. */
export function assertNoViolations(label, violations) {
  if (violations.length > 0) throw new Error(`${label} bundle crosses its boundary:\n${violations.join("\n")}`);
}

const HOST_PACKAGES = new Set(["vscode-jsonrpc"]);
const REACT_PACKAGES = new Set(["react", "react-dom"]);
const MONACO_PACKAGES = new Set(["monaco-editor", "@monaco-editor/react", "@monaco-editor/loader"]);

/** [test on (repo path, package), rule]; an input reports the first rule it breaks. */
const HOST_INPUT_RULES = [
  [(path) => path.startsWith(PROVIDERS_DIR), "the host never bundles a provider"],
  [(path) => path.startsWith(ENGINE_CATALOG_DIR), "the host never bundles the engine catalog"],
  [(path) => path.startsWith(GRANT_REGISTER_DIR), "the host never bundles the grant register"],
  [(path) => path === "src/lib/db/factory.ts", "the host never bundles the provider factory"],
  [(_path, pkg) => pkg !== null && !HOST_PACKAGES.has(pkg), "the host's only package is vscode-jsonrpc"],
  [(path) => path.startsWith("src/components/"), "the host never bundles a component"],
  [(path) => path.startsWith("src/lib/sql/"), "the host never bundles src/lib/sql"],
  [(path) => path.startsWith("src/lib/editor/"), "the host never bundles src/lib/editor"],
  [(path) => path === "src/lib/query-generators.ts", "the host never bundles the query generators"],
  [(path) => path === "src/lib/db-ui-config.ts", "the host never bundles the UI configuration"],
  [
    (path) => path === "src/lib/storage/encryption.ts",
    "the host never bundles the server's storage encryption; it splits secrets through src/lib/storage/secret-fields.ts",
  ],
  [
    (path) => path === "src/lib/storage/connection-secrets.ts",
    "the host never bundles connection-secrets; it splits secrets through src/lib/storage/secret-fields.ts",
  ],
  [(path) => path === "src/lib/config/auth-env.ts", "the host never bundles the server's auth environment"],
];

const CHILD_INPUT_RULES = [
  [(_path, pkg) => pkg === "next", "the child never bundles next"],
  [(_path, pkg) => REACT_PACKAGES.has(pkg), "the child never bundles React"],
  [(_path, pkg) => MONACO_PACKAGES.has(pkg), "the child never bundles Monaco"],
  [(path) => path === "src/lib/governance/start.ts", "the child never bundles the governance start"],
  [(path) => path === "src/lib/query-events/sink.ts", "the child never bundles the query-events sink"],
  [(path) => path.startsWith("src/components/"), "the child never bundles a component"],
  [(path) => path.endsWith(".node"), "the child never bundles a native addon"],
];

function inputViolations(metafile, workingDir, rules) {
  const violations = [];
  for (const input of Object.keys(metafile.inputs)) {
    const path = repoPath(input, workingDir);
    const pkg = inputPackage(input);
    const broken = rules.find(([test]) => test(path, pkg));
    if (broken) violations.push(`${path}: ${broken[1]}`);
  }
  return violations;
}

/** Every import an output leaves external, once. */
function externalImports(metafile) {
  const paths = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const imported of output.imports) if (imported.external) paths.add(imported.path);
  }
  return [...paths];
}

function isBuiltin(path) {
  return path.startsWith("node:") || builtinModules.includes(path);
}

function isChildExternal(path) {
  if (isBuiltin(path)) return true;
  return CHILD_EXTERNALS.some((entry) => {
    if (entry.startsWith("*")) return path.endsWith(entry.slice(1));
    if (entry.endsWith("/*")) return path.startsWith(entry.slice(0, -1));
    return path === entry || path.startsWith(`${entry}/`);
  });
}

function toPosix(path) {
  return path.split("\\").join("/");
}
