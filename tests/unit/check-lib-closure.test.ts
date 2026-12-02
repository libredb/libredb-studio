import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONNECTION_IMPORT_ACTION_ID as RENDERED_IMPORT_ACTION_ID } from "@/components/ConnectionImportPanel";
import { credentialWarningFor } from "@/lib/db/credential-warnings";
import {
  CONNECTION_IMPORT_ACTION_ID,
  checkLibClosure,
  CREDENTIAL_WARNING_FRAME,
  moduleClosure,
} from "../../scripts/check-lib-closure.mjs";
import { SYNTHETIC_PAIR, SYNTHETIC_PASSWORD } from "../helpers/synthetic-credential-warnings";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

/** A throwaway dist directory holding the given files, each path relative to it with forward slashes. */
function dist(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lib-closure-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, ...file.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
  return root;
}

/** The display name of the bundled package's engine the planted dist ships, as its packed manifest declares it. */
const LISTED_NAME = "Acme Listed";

/**
 * The bundled providers directory a planted dist ships: its lock naming one package, and that package's packed
 * manifest. Only what the check reads is planted: the lock's entries and each manifest's engines.
 */
const BUNDLED = {
  "providers/providers.lock.json": `${JSON.stringify({
    lockVersion: 1,
    entries: [{ name: "@acme/provider-listed", version: "1.0.0", engines: ["acmelisted"] }],
  })}\n`,
  "providers/@acme/provider-listed/1.0.0/libredb-provider.json": `${JSON.stringify({
    engines: [{ id: "acmelisted", displayName: LISTED_NAME }],
  })}\n`,
  "providers/@acme/provider-listed/1.0.0/dist/index.mjs": "export default {};\n",
};

/** A planted chunk's composed package engine, as the library's catalog carries it. */
const LISTED = `const listed = { id: "acmelisted", client: { displayName: ${JSON.stringify(LISTED_NAME)} } };\n`;

/** The bundled providers directory's lock, relative to dist. */
const BUNDLED_LOCK = "providers/providers.lock.json";

const GOOD = {
  ...BUNDLED,
  "components.js": "'use strict';\nvar a = require('./chunk-a.js');\nrequire(\"./chunk-b.js\");\n",
  "chunk-a.js": `function ConnectionModal({ isOpen }) {}\nfunction useConnectionForm({ isOpen }) {}\n${LISTED}`,
  "chunk-b.js": `const frame = "${CREDENTIAL_WARNING_FRAME}";\nconst action = "${CONNECTION_IMPORT_ACTION_ID}";\nconst load = () => import('./chunk-k.js');\nfunction clientCatalogOf(engines, unavailable) {}\n`,
  "chunk-k.js": 'const yaml = require("yaml");\nfunction importKubeconfig(text) {}\n',
  "workspace.js": `'use strict';\nrequire('./chunk-c.js');\n${LISTED}`,
  "chunk-c.js": "function StudioWorkspace() {}\nfunction clientCatalogOf(engines, unavailable) {}\n",
  "components.mjs": "import { ConnectionModal } from './chunk-a.mjs';\nimport \"./chunk-b.mjs\";\n",
  "chunk-a.mjs": `function ConnectionModal({ isOpen }) {}\nfunction useConnectionForm({ isOpen }) {}\n${LISTED}`,
  "chunk-b.mjs": `const frame = "${CREDENTIAL_WARNING_FRAME}";\nconst action = "${CONNECTION_IMPORT_ACTION_ID}";\nconst load = () => import('./chunk-k.mjs');\nfunction clientCatalogOf(engines, unavailable) {}\n`,
  "chunk-k.mjs": 'import { parseDocument } from "yaml";\nfunction importKubeconfig(text) {}\n',
  "workspace.mjs": `import { StudioWorkspace } from './chunk-c.mjs';\n${LISTED}`,
  "chunk-c.mjs": "function StudioWorkspace() {}\nfunction clientCatalogOf(engines, unavailable) {}\n",
};

describe("CREDENTIAL_WARNING_FRAME", () => {
  test("is the frame credentialWarningFor builds its sentence from, so the check looks for the string it ships", () => {
    expect(credentialWarningFor([SYNTHETIC_PAIR], { user: "root", password: SYNTHETIC_PASSWORD })).toBe(
      `${CREDENTIAL_WARNING_FRAME}${SYNTHETIC_PAIR.message}`,
    );
  });
});

describe("CONNECTION_IMPORT_ACTION_ID", () => {
  test("is the test id the import panel renders, so the check looks for the string it ships", () => {
    expect(CONNECTION_IMPORT_ACTION_ID).toBe(RENDERED_IMPORT_ACTION_ID);
  });
});

describe("moduleClosure", () => {
  test("follows every relative require, in either quote, once each", () => {
    expect(moduleClosure(dist(GOOD), "components.js")).toEqual([
      "chunk-a.js",
      "chunk-b.js",
      "chunk-k.js",
      "components.js",
    ]);
  });

  test("follows every relative import: a named one, a bare one and a dynamic one", () => {
    const root = dist({
      "e.mjs": "import { a } from './a.mjs';\nimport \"./b.mjs\";\nconst c = () => import('./c.mjs');\n",
      "a.mjs": "export const a = 1;",
      "b.mjs": "",
      "c.mjs": "export const c = 1;",
    });
    expect(moduleClosure(root, "e.mjs")).toEqual(["a.mjs", "b.mjs", "c.mjs", "e.mjs"]);
  });

  test("terminates on a require cycle", () => {
    const root = dist({ "e.js": "require('./x.js');", "x.js": "require('./y.js');", "y.js": "require('./x.js');" });
    expect(moduleClosure(root, "e.js")).toEqual(["e.js", "x.js", "y.js"]);
  });

  test("follows a relative import of a file in a subdirectory against that file's directory", () => {
    const root = dist({
      "e.mjs": "const load = () => import('./providers/acme/1.0.0/dist/index.mjs');\n",
      "providers/acme/1.0.0/dist/index.mjs": "import { helper } from './helper.mjs';\n",
      "providers/acme/1.0.0/dist/helper.mjs": "export const helper = 1;\n",
    });
    expect(moduleClosure(root, "e.mjs")).toEqual([
      "e.mjs",
      "providers/acme/1.0.0/dist/helper.mjs",
      "providers/acme/1.0.0/dist/index.mjs",
    ]);
  });

  test("throws on a required file that does not exist", () => {
    expect(() => moduleClosure(dist({ "e.js": "require('./missing.js');" }), "e.js")).toThrow(/ENOENT/);
  });
});

describe("checkLibClosure", () => {
  test("reports nothing when components carries the frame and workspace carries no dialog", () => {
    expect(checkLibClosure(dist(GOOD))).toEqual([]);
  });

  test("reports a broken claim of the ESM entries, which import-condition hosts load, while CommonJS holds", () => {
    const root = dist({ ...GOOD, "workspace.mjs": "import { ConnectionModal } from './chunk-a.mjs';\n" });
    expect(checkLibClosure(root)).toEqual([
      "dist/workspace.mjs: its import closure holds the ConnectionModal module.",
      "dist/workspace.mjs: its import closure holds the useConnectionForm module.",
      "dist/workspace.mjs: its import closure holds no clientCatalogOf function, so StudioWorkspace composes no engine catalog to serve.",
    ]);
  });

  test("reports a components closure without the import action, while the frame holds", () => {
    const root = dist({
      ...GOOD,
      "chunk-b.mjs": `const frame = "${CREDENTIAL_WARNING_FRAME}";\nfunction clientCatalogOf(engines, unavailable) {}\n`,
    });
    expect(checkLibClosure(root)).toEqual([
      `dist/components.mjs: its import closure does not hold the import action "${CONNECTION_IMPORT_ACTION_ID}", so a host mounting ConnectionModal would offer no declared import.`,
      "dist/components.mjs: its import closure holds no kubeconfig importer behind a dynamic import, so the eager check would prove nothing.",
    ]);
  });

  test("reports a kubeconfig importer, or the yaml package, that the components entry loads eagerly", () => {
    const root = dist({
      ...GOOD,
      "components.mjs":
        "import { ConnectionModal } from './chunk-a.mjs';\nimport \"./chunk-b.mjs\";\nimport './chunk-k.mjs';\n",
      "components.js":
        "'use strict';\nvar a = require('./chunk-a.js');\nrequire(\"./chunk-b.js\");\nconst y = require('yaml');\n",
    });
    expect(checkLibClosure(root)).toEqual([
      "dist/components.js: its eager require closure loads the yaml package, which only the kubeconfig importer needs.",
      "dist/components.mjs: its eager import closure holds the kubeconfig importer, which must load only when the import opens.",
      "dist/components.mjs: its eager import closure loads the yaml package, which only the kubeconfig importer needs.",
    ]);
  });

  test("reports a workspace closure without the library's catalog composer, or one that loads node:crypto", () => {
    const root = dist({
      ...GOOD,
      "chunk-c.js":
        "function StudioWorkspace() {}\nconst { createHash } = require('node:crypto');\nfunction clientCatalogOf(engines, unavailable) {}\n",
      "chunk-c.mjs": "function StudioWorkspace() {}\n",
    });
    expect(checkLibClosure(root)).toEqual([
      "dist/workspace.js: its require closure loads node:crypto, which the browser the library runs in does not have.",
      "dist/workspace.mjs: its import closure holds no clientCatalogOf function, so StudioWorkspace composes no engine catalog to serve.",
    ]);
    const bare = dist({
      ...GOOD,
      "chunk-c.mjs": 'import { createHash } from "crypto";\nfunction clientCatalogOf() {}\n',
    });
    expect(checkLibClosure(bare)).toEqual([
      "dist/workspace.mjs: its import closure loads node:crypto, which the browser the library runs in does not have.",
    ]);
  });

  test("reports a components closure without the library's catalog composer, or one that loads node:crypto", () => {
    const root = dist({
      ...GOOD,
      "chunk-b.js": `const frame = "${CREDENTIAL_WARNING_FRAME}";\nconst action = "${CONNECTION_IMPORT_ACTION_ID}";\nconst load = () => import('./chunk-k.js');\n`,
      "chunk-b.mjs": `const frame = "${CREDENTIAL_WARNING_FRAME}";\nconst action = "${CONNECTION_IMPORT_ACTION_ID}";\nconst load = () => import('./chunk-k.mjs');\nimport { createHash } from "node:crypto";\nfunction clientCatalogOf(engines, unavailable) {}\n`,
    });
    expect(checkLibClosure(root)).toEqual([
      "dist/components.js: its require closure holds no clientCatalogOf function, so the published ConnectionModal composes no engine catalog to serve.",
      "dist/components.mjs: its import closure loads node:crypto, which the browser the library runs in does not have.",
    ]);
  });

  test("reports each broken claim in its own sentence", () => {
    const root = dist({
      ...GOOD,
      "components.js": "require('./chunk-c.js');",
      "chunk-c.js": "function StudioWorkspace() {}",
      "workspace.js": "require('./chunk-a.js');",
      "chunk-a.js": "function ConnectionModal({ isOpen }) {}\nfunction useConnectionForm({ isOpen }) {}\n",
    });
    expect(checkLibClosure(root)).toEqual([
      `dist/components.js: its require closure does not hold the credential warning frame "${CREDENTIAL_WARNING_FRAME}", so a host mounting ConnectionModal would draw no warning.`,
      `dist/components.js: its require closure does not hold the import action "${CONNECTION_IMPORT_ACTION_ID}", so a host mounting ConnectionModal would offer no declared import.`,
      "dist/components.js: its require closure holds no ConnectionModal function, so the workspace check would prove nothing.",
      "dist/components.js: its require closure holds no kubeconfig importer behind a dynamic import, so the eager check would prove nothing.",
      "dist/components.js: its require closure holds no clientCatalogOf function, so the published ConnectionModal composes no engine catalog to serve.",
      `dist/components.js: its require closure does not hold the engine acmelisted of the bundled package @acme/provider-listed 1.0.0, by its display name "${LISTED_NAME}", so the library's catalog would not list it.`,
      "dist/workspace.js: its require closure holds the ConnectionModal module.",
      "dist/workspace.js: its require closure holds the useConnectionForm module.",
      "dist/workspace.js: its require closure holds no clientCatalogOf function, so StudioWorkspace composes no engine catalog to serve.",
      `dist/workspace.js: its require closure does not hold the engine acmelisted of the bundled package @acme/provider-listed 1.0.0, by its display name "${LISTED_NAME}", so the library's catalog would not list it.`,
    ]);
  });
  test("a client closure that reaches the bundled providers directory fails by name", () => {
    const root = dist({
      ...GOOD,
      "chunk-c.js":
        "function StudioWorkspace() {}\nfunction clientCatalogOf(engines, unavailable) {}\nconst load = () => import('./providers/@acme/provider-listed/1.0.0/dist/index.mjs');\n",
      "chunk-a.mjs": `function ConnectionModal({ isOpen }) {}\nfunction useConnectionForm({ isOpen }) {}\nconst load = () => import('./providers/@acme/provider-listed/1.0.0/dist/index.mjs');\n${LISTED}`,
    });
    expect(checkLibClosure(root)).toEqual([
      "dist/workspace.js: its require closure loads providers/@acme/provider-listed/1.0.0/dist/index.mjs of the bundled providers directory, which only the server entry may load: no package code or package driver reaches a browser.",
      "dist/components.mjs: its import closure loads providers/@acme/provider-listed/1.0.0/dist/index.mjs of the bundled providers directory, which only the server entry may load: no package code or package driver reaches a browser.",
    ]);
  });

  test("a client closure without a bundled package's engine fails by name", () => {
    const root = dist({
      ...GOOD,
      "workspace.mjs": "import { StudioWorkspace } from './chunk-c.mjs';\n",
      "chunk-a.js": "function ConnectionModal({ isOpen }) {}\nfunction useConnectionForm({ isOpen }) {}\n",
    });
    expect(checkLibClosure(root)).toEqual([
      `dist/components.js: its require closure does not hold the engine acmelisted of the bundled package @acme/provider-listed 1.0.0, by its display name "${LISTED_NAME}", so the library's catalog would not list it.`,
      `dist/workspace.mjs: its import closure does not hold the engine acmelisted of the bundled package @acme/provider-listed 1.0.0, by its display name "${LISTED_NAME}", so the library's catalog would not list it.`,
    ]);
    const { [BUNDLED_LOCK]: _lock, ...withoutLock } = GOOD;
    expect(checkLibClosure(dist(withoutLock))).toEqual([
      "dist/providers/providers.lock.json: the bundled providers directory's lock is missing, so no bundled package's engine can be looked for.",
    ]);
  });
});
