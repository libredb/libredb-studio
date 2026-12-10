/**
 * THIRD_PARTY_NOTICES.txt's text for the package's bundle, which build-steps.mjs writes at the root of the artifact:
 * the artifact carries a bundle, not node_modules, so each bundled package's licence and notice files travel here.
 *
 * The rule is SQL Server's package's (packages/provider-mssql/notices.mjs at 367669a4c), the VS Code extension's
 * narrowed to what a bundle needs: each package that contributed an input to esbuild's metafile from under
 * `node_modules` is named as `name@version (licence)`, followed by the text of each of its files named LICENSE,
 * LICENCE, NOTICE or COPYING, in any case and with any extension. A licence outside `LICENSE_ALLOWLIST`, or a package
 * with no such file, fails the build, naming it. The package's own code and the bundled `@libredb/provider-sdk` are
 * LibreDB's, which the header says.
 * The SDK's published form, read from `node_modules/@libredb/provider-sdk/` outside the repository, is that same
 * code, so no entry names it (`isSdkInput`).
 *
 * The driver is copied beside the bundle, not bundled, so it contributes no input to the metafile: the header names it
 * with its version and licence, as the manifest's `runtime.native` and its package.json state them, and says that its
 * licence and the notices of the Rust crates its addons link follow at the end. db2-node's npm package ships no licence
 * file, so those notices are written from its source by generate-crate-notices.sh into native/crate-notices.txt beside
 * this module, and the text ends with that file's bytes as they are (`CRATE_NOTICES`), after the entries.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The driver's licence and its crates' notices, which generate-crate-notices.sh writes; never edited by hand. */
const CRATE_NOTICES = fileURLToPath(new URL("./native/crate-notices.txt", import.meta.url));

/**
 * The licences a bundled package may carry; the bundle includes no package from `node_modules` today, so the list is
 * SQL Server's package's, and a new one is a reviewed change to this list. A package passes with one of these ids, or
 * with an OR expression of plain ids one of which is here; an expression with AND or WITH is refused.
 */
const LICENSE_ALLOWLIST = ["0BSD", "Apache-2.0", "BSD-3-Clause", "ISC", "MIT"];

const LICENCE_FILE = /^(LICENSE|LICENCE|NOTICE|COPYING)/i;
const SPDX_ID = /^[A-Za-z0-9.+-]+$/;

/** The directory of the package an input path belongs to: its last `node_modules/<name>` or `@scope/<name>`. */
function packageDirectory(input, workingDir) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  if (at === -1) return undefined;
  const scoped = segments[at + 1].startsWith("@");
  return path.resolve(workingDir, ...segments.slice(0, at + (scoped ? 3 : 2)));
}

/**
 * Whether `input` is a file of the SDK's published form, `node_modules/@libredb/provider-sdk/...`: the package the
 * input's last `node_modules` segment names is `@libredb/provider-sdk`. The SDK is LibreDB's code in either of its
 * forms, which the header names; its workspace form, `../provider-sdk/...`, is under no `node_modules`, and a package
 * installed in the SDK's own `node_modules` is that package, never the SDK.
 */
export function isSdkInput(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  return at !== -1 && segments[at + 1] === "@libredb" && segments[at + 2] === "provider-sdk";
}

/** An id on `LICENSE_ALLOWLIST`, or an OR expression of plain ids with one on it. */
function spdxAllowed(expression) {
  const alternatives = expression.replace(/^\((.*)\)$/, "$1").split(" OR ");
  return (
    alternatives.every((alternative) => SPDX_ID.test(alternative)) &&
    alternatives.some((alternative) => LICENSE_ALLOWLIST.includes(alternative))
  );
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One bundled package's entry: its title and the text of its licence and notice files. */
function entryOf(directory) {
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const id = `${manifest.name}@${manifest.version}`;
  if (typeof manifest.license !== "string" || !spdxAllowed(manifest.license)) {
    throw new Error(
      `${id} is licensed ${JSON.stringify(manifest.license)}, which is not on LICENSE_ALLOWLIST in notices.mjs.`,
    );
  }
  const files = readdirSync(directory)
    .filter((file) => LICENCE_FILE.test(file))
    .sort(compare);
  if (files.length === 0) throw new Error(`${id} has no LICENSE, LICENCE, NOTICE or COPYING file in ${directory}.`);
  const texts = files.map((file) => `\n${file}:\n\n${readFileSync(path.join(directory, file), "utf8").trimEnd()}\n`);
  return { name: manifest.name, title: `${id} (${manifest.license})`, texts: texts.join("") };
}

/**
 * The notices text for every package that contributed an input to `metafile`, its input paths relative to
 * `workingDir`, under a header naming `owner`, the package's own name and licence from its package.json, and the
 * driver the build copies beside the bundle, `native`, the manifest's `runtime.native` entry; then the driver's licence
 * and its crates' notices, `CRATE_NOTICES`.
 */
export function renderNotices(metafile, workingDir, owner, native) {
  // The driver's package exports only its entry, so its package.json is read beside the entry it resolves to.
  const entry = createRequire(path.join(workingDir, "package.json")).resolve(native.package);
  const driver = JSON.parse(readFileSync(path.join(path.dirname(entry), "package.json"), "utf8"));
  if (driver.version !== native.version) {
    throw new Error(
      `${native.package}@${driver.version} is installed, and the manifest's runtime.native declares ${native.version}.`,
    );
  }
  const header =
    `Third-party notices for ${owner.name}\n\n` +
    `The code of ${owner.name} and of @libredb/provider-sdk, which its bundle includes, is LibreDB's, under the ${owner.license} licence.\n` +
    `${native.package}@${driver.version} (${driver.license}), the Db2 driver, is copied beside the bundle into dist/db2-node/, its JavaScript and its\n` +
    "native addons. Its npm package ships no licence file: its licence and the notices of the Rust crates its addons link\n" +
    "follow at the end of this file, after the entries below.\n" +
    "Each entry below names another package whose code the bundle includes, its version and its licence,\n" +
    "followed by the text of the package's licence and notice files.\n";
  const directories = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    if (isSdkInput(input)) continue;
    const directory = packageDirectory(input, workingDir);
    if (directory !== undefined) directories.add(directory);
  }
  const entries = [...directories].map(entryOf).sort((a, b) => compare(a.name, b.name) || compare(a.title, b.title));
  const crates = readFileSync(CRATE_NOTICES, "utf8");
  return `${header}${entries.map((entry) => `\n${"-".repeat(80)}\n${entry.title}\n${entry.texts}`).join("")}\n${crates}`;
}
