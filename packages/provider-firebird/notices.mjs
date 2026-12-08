/**
 * THIRD_PARTY_NOTICES.txt's text for the package's bundle, which build-steps.mjs writes at the root of the artifact:
 * the artifact carries a bundle, not node_modules, so each bundled package's licence and notice files travel here.
 *
 * The rule is the VS Code extension's (vscode-extension/scripts/notices.mjs), narrowed to what this bundle needs: each
 * package that contributed an input to esbuild's metafile from under `node_modules` is named as `name@version
 * (licence)`, followed by the line naming where its source is, read from its package.json's `repository`, and the text
 * of each of its files named LICENSE, LICENCE, NOTICE or COPYING, in any case and with any extension. A package whose
 * name and licence `LICENSE_ALLOWLIST` does not admit together, a package with no such file, or a package admitted under
 * a licence of `SOURCE_REQUIRED` that names no repository fails the build, naming it.
 * The package's own code and the bundled `@libredb/provider-sdk` are LibreDB's, which the header says.
 * The SDK's published form, read from `node_modules/@libredb/provider-sdk/` outside the repository, is that same
 * code, so no entry names it (`isSdkInput`).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The bundled packages this package admits, each by name with the licences admitted for it: node-firebird, the bundle's
 * only package, under `MPL-2.0` (the lead's decision Q5 of #3185). No licence is admitted as a class: a package of any
 * other name fails the build whatever its licence, so a new package or licence is a reviewed change to this list. A
 * package on it passes with one of its ids, or with an OR expression of plain ids one of which is its; an expression
 * with AND or WITH is refused.
 */
const LICENSE_ALLOWLIST = new Map([["node-firebird", ["MPL-2.0"]]]);

/**
 * The admitted licences under which the notices must say where the package's source is, read against the licence
 * `LICENSE_ALLOWLIST` admits the package under: the Mozilla Public License asks that a recipient of the code in
 * executable form is told how to obtain its source form (MPL-2.0, section 3.2), and the bundle carries the driver
 * minified. The source's location is read from the package's own package.json, and no file of the package is edited.
 */
const SOURCE_REQUIRED = ["MPL-2.0"];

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

/**
 * The licence `LICENSE_ALLOWLIST` admits the package `name` under, from its licence `expression`: the expression itself
 * where it is one of the ids admitted for that name, or the first alternative of an OR expression of plain ids that is
 * one of them; undefined where the name is not on the list or no alternative is admitted for it.
 */
function admittedLicence(name, expression) {
  const admitted = LICENSE_ALLOWLIST.get(name);
  if (admitted === undefined) return undefined;
  const alternatives = expression.replace(/^\((.*)\)$/, "$1").split(" OR ");
  if (!alternatives.every((alternative) => SPDX_ID.test(alternative))) return undefined;
  return alternatives.find((alternative) => admitted.includes(alternative));
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Where a package's source is, from its package.json's `repository`: the URL of the record's `url`, or the text itself,
 * with npm's `git+` prefix and `.git` suffix left off; undefined where it states none.
 */
export function sourceOf(repository) {
  const url = typeof repository === "string" ? repository : repository?.url;
  if (typeof url !== "string" || url === "") return undefined;
  return url.replace(/^git\+/, "").replace(/\.git$/, "");
}

/** One bundled package's entry: its title and the text of its licence and notice files. */
function entryOf(directory) {
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const id = `${manifest.name}@${manifest.version}`;
  const licence = typeof manifest.license === "string" ? admittedLicence(manifest.name, manifest.license) : undefined;
  if (licence === undefined) {
    throw new Error(
      `${id} is licensed ${JSON.stringify(manifest.license)}, which LICENSE_ALLOWLIST in notices.mjs does not admit for ${manifest.name}.`,
    );
  }
  const source = sourceOf(manifest.repository);
  if (source === undefined && SOURCE_REQUIRED.includes(licence)) {
    throw new Error(
      `${id} is licensed ${manifest.license}, and its package.json names no repository to say where its source is.`,
    );
  }
  const files = readdirSync(directory)
    .filter((file) => LICENCE_FILE.test(file))
    .sort(compare);
  if (files.length === 0) throw new Error(`${id} has no LICENSE, LICENCE, NOTICE or COPYING file in ${directory}.`);
  const texts = files.map((file) => `\n${file}:\n\n${readFileSync(path.join(directory, file), "utf8").trimEnd()}\n`);
  const title = `${id} (${manifest.license})${source === undefined ? "" : `\nSource: ${source}`}`;
  return { name: manifest.name, title, texts: texts.join("") };
}

/**
 * The notices text for every package that contributed an input to `metafile`, its input paths relative to
 * `workingDir`, under a header naming `owner`, the package's own name and licence from its package.json.
 */
export function renderNotices(metafile, workingDir, owner) {
  const header =
    `Third-party notices for ${owner.name}\n\n` +
    `The code of ${owner.name} and of @libredb/provider-sdk, which its bundle includes, is LibreDB's, under the ${owner.license} licence.\n` +
    "Each entry below names another package whose code the bundle includes, its version and its licence,\n" +
    "followed by the text of the package's licence and notice files.\n";
  const directories = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    if (isSdkInput(input)) continue;
    const directory = packageDirectory(input, workingDir);
    if (directory !== undefined) directories.add(directory);
  }
  const entries = [...directories].map(entryOf).sort((a, b) => compare(a.name, b.name) || compare(a.title, b.title));
  return `${header}${entries.map((entry) => `\n${"-".repeat(80)}\n${entry.title}\n${entry.texts}`).join("")}`;
}
