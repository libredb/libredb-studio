/**
 * THIRD_PARTY_NOTICES.txt's text for the package's bundle, which build-steps.mjs writes at the root of the artifact:
 * the artifact carries a bundle, not node_modules, so each bundled package's licence and notice files travel here.
 *
 * The rule is the VS Code extension's (vscode-extension/scripts/notices.mjs), narrowed to what this bundle needs: each
 * package that contributed an input to esbuild's metafile from under `node_modules` is named as `name@version
 * (licence)`, followed by the text of each of its files named LICENSE, LICENCE, NOTICE or COPYING, in any case and with
 * any extension. A licence outside `LICENSE_ALLOWLIST`, or a package with no such file, fails the build, naming it.
 * The package's own code and the bundled `@libredb/provider-sdk` are LibreDB's, which the header says.
 * The SDK's published form, read from `node_modules/@libredb/provider-sdk/` outside the repository, is that same
 * code, so no entry names it (`isSdkInput`).
 *
 * Two more entries are the package's own source but not LibreDB's: the generated src/proto/descriptor.ts, which the
 * driver chunk carries, is Oxia's client API and the gRPC health service read from the `.proto` files vendored beside
 * it, oxia-db/oxia at the tag v0.16.10 and grpc/grpc-proto at the commit 2eb777aba6593c31e21f7f69a163486bdc793501,
 * each under the Apache License 2.0. It is no `node_modules` input, so the rule above would not name it; when the
 * metafile holds src/proto/descriptor.ts, the notices name both: Oxia's entry carries the text of src/proto/LICENSE and
 * of src/proto/NOTICE, which the licence's section 4(d) asks a redistribution to carry, and grpc-proto's the text of
 * src/proto/grpc/LICENSE (grpc-proto has no NOTICE file at that commit).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The licences a bundled package may carry, the four the bundle's packages carry; a new one is a reviewed change to
 * this list. A package passes with one of these ids, or with an OR expression of plain ids one of which is here; an
 * expression with AND or WITH is refused.
 */
const LICENSE_ALLOWLIST = ["Apache-2.0", "BSD-3-Clause", "ISC", "MIT"];

const LICENCE_FILE = /^(LICENSE|LICENCE|NOTICE|COPYING)/i;

/** The input that carries the vendored protos. */
const DESCRIPTOR = "src/proto/descriptor.ts";

/** The vendored protos, each with its title and its licence and notice files, relative to the package. */
const VENDORED_PROTOS = [
  {
    title: "oxia-db/oxia v0.16.10 (Apache-2.0)",
    files: [
      ["LICENSE", "src/proto/LICENSE"],
      ["NOTICE", "src/proto/NOTICE"],
    ],
  },
  {
    title: "grpc/grpc-proto 2eb777aba6593c31e21f7f69a163486bdc793501 (Apache-2.0)",
    files: [["LICENSE", "src/proto/grpc/LICENSE"]],
  },
];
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
  if (Object.hasOwn(metafile.inputs, DESCRIPTOR)) {
    for (const proto of VENDORED_PROTOS) {
      const texts = proto.files.map(
        ([file, source]) => `\n${file}:\n\n${readFileSync(path.join(workingDir, source), "utf8").trimEnd()}\n`,
      );
      entries.push({ name: proto.title, title: proto.title, texts: texts.join("") });
    }
  }
  return `${header}${entries.map((entry) => `\n${"-".repeat(80)}\n${entry.title}\n${entry.texts}`).join("")}`;
}
