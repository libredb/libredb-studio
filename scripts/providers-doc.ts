#!/usr/bin/env bun
/**
 * The provider list generator: writes `docs/DATABASE_PROVIDERS.md` and one marked block in README.md and each
 * translation from the manifests of the provider packages Studio bundles, so the engines a reader is told about are
 * the engines the packages declare, and nothing about an engine is kept by hand in Studio's documents.
 *
 * What it reads: the bundled packages of the list `distribution/bundled/package.json`, through `bundledSet`
 * (scripts/bundled-set.mjs), the one reader of that list, each with its name, which the set holds to the installed
 * package.json, and its package.json and manifest file; each installed package.json's `repository`; each
 * engine's document in the installed package, `docs/<engine id>.md`; then each package's manifest, which the SDK's
 * validator must admit (a refusal is one line per refusal, naming the file). A member a manifest leaves out is rendered
 * at its absent reading,
 * read from the SDK's table (`@libredb/provider-sdk/absent-readings`), the same reading every composer of the SDK and
 * of Studio takes, so the list never states a default of its own.
 *
 * What it writes:
 * - `docs/DATABASE_PROVIDERS.md` (`PROVIDERS_DOC`), whole: one section per engine of every listed package, in display
 *   name order (code unit order of the lower-cased name, then the type id), with its type id, package (linked to its
 *   npm page, `NPM_PACKAGE_PAGE`, never to a directory of the repository), its document (linked to the file
 *   `<repository.directory>/docs/<engine id>.md` on the `main` branch of the plugins repository,
 *   `PLUGINS_REPOSITORY`, so a package's next version changes no line of the list by itself), location,
 *   connection fields, defaults, TLS modes, SSH tunnel, write reach, MCP exposure and agent credential form, then its
 *   compatible products with the versions claimed and tested, and each product's notes. An engine whose installed
 *   package holds no `docs/<engine id>.md`, or whose package.json does not state the `repository.url`
 *   `PLUGINS_REPOSITORY_URL` and a string `repository.directory`, is refused by its package and its engine, and
 *   nothing at all is written: no engine is listed without its document's link;
 * - in each of `README_FILES`, the lines from the line `BLOCK_START` to the line `BLOCK_END`, both included: the
 *   generated note, then an HTML table of the engine names in the list's order, `ENGINES_PER_ROW` to a row, each row
 *   one source line and the last padded with empty cells, each name with the products its compatibility rows name
 *   besides its own display name in a `<sub>` line under it, every text HTML-escaped; then one sentence linking the
 *   list, relative to the README's own directory (one directory up from a translation in docs/i18n/).
 *   The block is the same in the ten files but for that link, so a translation never restates an engine by hand. A
 *   README that does not hold each marker exactly once, as a line of its own, start before end, is refused by name,
 *   and nothing at all is written.
 *
 * The command line is `--write`, which writes every file whose text differs, or `--check`, which writes nothing and
 * names each file that differs; either answers 0 when nothing was refused or differs and 1 otherwise. Any other
 * command line prints the usage and answers 2. `bun run providers:docs` writes, and `bun run providers:docs:check` is
 * the drift guard of the required "Lint, Typecheck and Build" job.
 *
 * It imports nothing under tests/. Unit tested in tests/unit/scripts/providers-doc.test.ts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import {
  type CompatibilityEntry,
  compileManifestValidator,
  type EngineDeclaration,
  type ProviderManifest,
  refusalSentence,
} from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { bundledSet } from "./bundled-set.mjs";
import { CANONICAL, LOCALIZED } from "./readme-check.mjs";

/** The generated provider list, repository-relative. */
export const PROVIDERS_DOC = "docs/DATABASE_PROVIDERS.md";

/** The READMEs that carry the generated block: README.md and its translations, as the README check lists them. */
export const README_FILES: readonly string[] = Object.freeze([CANONICAL, ...LOCALIZED]);

/** The line that opens a README's generated block. */
export const BLOCK_START = "<!-- providers-start -->";

/** The line that closes a README's generated block. */
export const BLOCK_END = "<!-- providers-end -->";

const WRITE_COMMAND = "bun run providers:docs";
const USAGE = "Usage: bun scripts/providers-doc.ts --write | --check";
/** The npm page of a package, by its name: where the list links each package. */
const NPM_PACKAGE_PAGE = "https://www.npmjs.com/package/";
/** The plugins repository as a bundled package's package.json states it, its one accepted `repository.url`. */
const PLUGINS_REPOSITORY_URL = "git+https://github.com/libredb/libredb-studio-plugins.git";
/** The plugins repository's web address: where the list links each engine's document, on its `main` branch. */
const PLUGINS_REPOSITORY = "https://github.com/libredb/libredb-studio-plugins";

const GENERATED_NOTE = `<!-- Generated by \`${WRITE_COMMAND}\` from the manifests of the bundled provider packages: edit a manifest, never this text. -->`;

/**
 * A bundled package as the list renders it: its name, and its package.json and manifest file, repository-relative.
 */
export interface ListedPackage {
  readonly name: string;
  readonly packageFile: string;
  readonly manifestFile: string;
}

/** The bundled packages, or the set's refusal. */
export type PackagesRead =
  { readonly ok: true; readonly packages: readonly ListedPackage[] } | { readonly ok: false; readonly refusal: string };

/** What the command line touches, so a test drives it in process. Paths are repository-relative POSIX paths. */
export interface Io {
  readonly packages: () => PackagesRead;
  /** The file's text, or null where there is no such file. */
  readonly read: (file: string) => string | null;
  readonly write: (file: string, text: string) => void;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** The repository at `root`. */
export function realIo(root: string): Io {
  return {
    packages: () => {
      const read = bundledSet(root);
      if (!read.ok) return read;
      const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
      return {
        ok: true,
        packages: read.packages.map(({ name, directory, manifestFile }) => ({
          name,
          packageFile: relative(path.join(directory, "package.json")),
          manifestFile: relative(manifestFile),
        })),
      };
    },
    read: (file) => {
      try {
        return readFileSync(path.join(root, ...file.split("/")), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    write: (file, text) => writeFileSync(path.join(root, ...file.split("/")), text),
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  };
}

/** One engine as the list renders it, with its package, its document's link and its compatibility rows. */
interface ListedEngine {
  readonly engine: EngineDeclaration;
  readonly packageName: string;
  readonly document: { readonly path: string; readonly url: string };
  readonly products: readonly CompatibilityEntry[];
}

/** Whether `value` is a JSON object. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `repository.directory` a package.json states, or the reason it gives no link: it must state the `repository.url`
 * `PLUGINS_REPOSITORY_URL` and a string `repository.directory`.
 */
function repositoryDirectory(stated: unknown): { readonly directory: string } | { readonly missing: string } {
  const repository = isObject(stated) ? stated.repository : undefined;
  if (!isObject(repository) || repository.url !== PLUGINS_REPOSITORY_URL)
    return { missing: `"repository.url" ${PLUGINS_REPOSITORY_URL}` };
  if (typeof repository.directory !== "string") return { missing: 'a string "repository.directory"' };
  return { directory: repository.directory };
}

/** The files the command would write, by path, or every refusal met. */
type Rendered =
  | { readonly ok: true; readonly files: ReadonlyMap<string, string> }
  | { readonly ok: false; readonly refusals: readonly string[] };

/** A table cell's text: a pipe would end the cell, so it is escaped. */
function cell(text: string): string {
  return text.replaceAll("|", "\\|");
}

/** Code spans of `values`, comma separated, or `none` for an empty list. */
function codeList(values: readonly (string | number)[]): string {
  return values.length === 0 ? "none" : values.map((value) => `\`${value}\``).join(", ");
}

function yesNo(value: boolean): string {
  return value ? "Yes" : "No";
}

/** The versions a compatibility row claims. */
function versions(row: CompatibilityEntry): string {
  const claimed = row.versions;
  switch (claimed.kind) {
    case "list":
      return claimed.list.join(", ");
    case "range":
      return `${claimed.from} to ${claimed.to}`;
    case "service":
      return `hosted service, measured ${claimed.measured}`;
  }
}

/** The versions a compatibility row was tested against, each with its image's repository where it names one. */
function tested(row: CompatibilityEntry): string {
  return row.tested
    .map((run) => (run.image === undefined ? run.version : `${run.version} (\`${run.image.repository}\`)`))
    .join(", ");
}

/** One engine's section of the list. */
function engineSection(listed: ListedEngine): string {
  const { engine } = listed;
  const connection = engine.connection;
  const defaults = connection.defaults;
  const declared = connection.declaredFields ?? absentReading("engines[].connection.declaredFields");
  const host = defaults?.host ?? absentReading("engines[].connection.defaults.host");
  const port = defaults?.port ?? absentReading("engines[].connection.defaults.port");
  const tunnel = connection.sshTunnel.offered ? "offered" : `not offered: ${connection.sshTunnel.refusal}`;
  const facts: [string, string][] = [
    ["Type id", `\`${engine.id}\``],
    ["Package", `[\`${listed.packageName}\`](${NPM_PACKAGE_PAGE}${listed.packageName})`],
    ["Document", `[\`${listed.document.path}\`](${listed.document.url})`],
    ["Location", `\`${engine.location}\``],
    ["Connection fields", codeList([...new Set([...connection.fields, ...declared.map((field) => field.name)])])],
    ["Default host", host === null ? "none" : `\`${host}\``],
    ["Default port", port === null ? "none" : String(port)],
    ["TLS modes", codeList(connection.tls.modes)],
    ["SSH tunnel", tunnel],
    ["Write reach", `\`${engine.policy.writeReach}\``],
    ["Exposed to MCP clients", yesNo(engine.mcp.exposable ?? absentReading("engines[].mcp.exposable"))],
    ["Statements run by MCP clients", yesNo(engine.mcp.statementRead ?? absentReading("engines[].mcp.statementRead"))],
    ["Agent credential form", `\`${engine.policy.agentCredentialForm}\``],
  ];
  const lines = [`## ${engine.displayName}`, "", "| Fact | Value |", "| :--- | :--- |"];
  for (const [fact, value] of facts) lines.push(`| ${fact} | ${cell(value)} |`);
  lines.push("", "| Product | Versions | Tested |", "| :--- | :--- | :--- |");
  for (const row of listed.products)
    lines.push(`| ${cell(row.product)} | ${cell(versions(row))} | ${cell(tested(row))} |`);
  for (const row of listed.products) {
    const notes = row.notes ?? absentReading("compatibility[].notes");
    if (notes.length === 0) continue;
    lines.push("", `Notes on ${row.product}:`, "");
    for (const note of notes) lines.push(`- ${note}`);
  }
  return lines.join("\n");
}

/** The whole list. */
function renderList(engines: readonly ListedEngine[], packageCount: number): string {
  const head = [
    "# Database providers",
    "",
    GENERATED_NOTE,
    "",
    "Every engine of the provider packages Studio bundles, as each package's `libredb-provider.json` declares it.",
    "The packages are the ones `distribution/bundled/package.json` lists, each at the version written there.",
    "An engine's document is linked on the `main` branch of the plugins repository, which can be ahead of that version.",
    `This list holds ${engines.length} engines from ${packageCount} packages.`,
    "A member a manifest leaves out is shown at the value Studio reads its absence as.",
    "Write reach, the two MCP rows and the agent credential form are the manifest's claims: Studio grants each only as far as the engine's grant allows.",
    "Write reach `none` means no code of the provider can send a write, `guarded` that every write path is refused while a connection's read-only mode holds, and `open` that at least one path sends a write no Studio gate refuses.",
  ].join("\n");
  return `${[head, ...engines.map(engineSection)].join("\n\n")}\n`;
}

/** The engines in one row of a README's table. */
const ENGINES_PER_ROW = 4;

/** `text` as HTML text: each character HTML gives a meaning to is written as its entity. */
function htmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** An engine's cell of a README's table: its name, and under it the products its compatibility rows name besides it. */
function engineCell({ engine, products }: ListedEngine): string {
  const others = [...new Set(products.map((row) => row.product))].filter((product) => product !== engine.displayName);
  const name = htmlText(engine.displayName);
  return others.length === 0 ? name : `${name}<br><sub>${htmlText(others.join(", "))}</sub>`;
}

/** The block of the README at `file`, its markers included; it links the provider list relative to the README's directory. */
function renderBlock(engines: readonly ListedEngine[], file: string): string {
  const lines = [BLOCK_START, GENERATED_NOTE, "", "<table>"];
  for (let start = 0; start < engines.length; start += ENGINES_PER_ROW) {
    const row = engines.slice(start, start + ENGINES_PER_ROW).map(engineCell);
    while (row.length < ENGINES_PER_ROW) row.push("");
    lines.push(`<tr>${row.map((text) => `<td>${text}</td>`).join("")}</tr>`);
  }
  lines.push(
    "</table>",
    "",
    `Each engine's package, connection fields, TLS modes, SSH tunnel, write reach, MCP exposure and tested versions are in [the provider list](${path.posix.relative(path.posix.dirname(file), PROVIDERS_DOC)}).`,
    BLOCK_END,
  );
  return lines.join("\n");
}

/** `text` with its block replaced by `block`, or the refusal naming `file`. */
function spliceBlock(
  file: string,
  text: string,
  block: string,
): { readonly text: string } | { readonly refusal: string } {
  const lines = text.split("\n");
  const starts = lines.flatMap((line, index) => (line === BLOCK_START ? [index] : []));
  const ends = lines.flatMap((line, index) => (line === BLOCK_END ? [index] : []));
  if (starts.length !== 1 || ends.length !== 1 || starts[0] > ends[0]) {
    return {
      refusal: `${file}: the README does not hold the line ${BLOCK_START} and then the line ${BLOCK_END}, each once; add both where the engine list belongs and run ${WRITE_COMMAND}.`,
    };
  }
  return { text: [...lines.slice(0, starts[0]), block, ...lines.slice(ends[0] + 1)].join("\n") };
}

/** Code unit order of the lower-cased display name, then the type id. */
function byDisplayName(a: ListedEngine, b: ListedEngine): number {
  const left = a.engine.displayName.toLowerCase();
  const right = b.engine.displayName.toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a.engine.id < b.engine.id ? -1 : a.engine.id > b.engine.id ? 1 : 0;
}

/** Every file the command writes, rendered from what `io` reads, or every refusal met. */
function render(io: Io): Rendered {
  const listed = io.packages();
  if (!listed.ok) return { ok: false, refusals: [listed.refusal] };
  const validator = compileManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT));
  const refusals: string[] = [];
  const engines: ListedEngine[] = [];
  const readRequired = (file: string): string | null => {
    const text = io.read(file);
    if (text === null) refusals.push(`${file}: the file is missing.`);
    return text;
  };
  for (const { name: packageName, packageFile, manifestFile } of listed.packages) {
    const packageText = readRequired(packageFile);
    const manifestText = readRequired(manifestFile);
    if (packageText === null || manifestText === null) continue;
    const repository = repositoryDirectory(JSON.parse(packageText));
    const packageDirectory = path.posix.dirname(packageFile);
    const verdict = validator.validate(JSON.parse(manifestText));
    if (!verdict.admitted) {
      for (const refusal of verdict.refusals) refusals.push(`${manifestFile}: ${refusalSentence(refusal)}`);
      continue;
    }
    const manifest: ProviderManifest = verdict.manifest;
    for (const engine of manifest.engines) {
      if ("missing" in repository) {
        refusals.push(
          `${packageFile}: ${packageName} does not state ${repository.missing}, so the document of its engine "${engine.id}" has no link.`,
        );
        continue;
      }
      const documentFile = `${packageDirectory}/docs/${engine.id}.md`;
      if (io.read(documentFile) === null) {
        refusals.push(
          `${documentFile}: the file is missing, so the engine "${engine.id}" of ${packageName} has no document to link; the package must ship docs/${engine.id}.md.`,
        );
        continue;
      }
      const documentPath = `${repository.directory}/docs/${engine.id}.md`;
      const url = `${PLUGINS_REPOSITORY}/blob/main/${documentPath}`;
      const products = manifest.compatibility.filter((row) => row.engine === engine.id);
      engines.push({ engine, packageName, document: { path: documentPath, url }, products });
    }
  }
  engines.sort(byDisplayName);
  const files = new Map<string, string>([[PROVIDERS_DOC, renderList(engines, listed.packages.length)]]);
  for (const file of README_FILES) {
    const text = readRequired(file);
    if (text === null) continue;
    const spliced = spliceBlock(file, text, renderBlock(engines, file));
    if ("refusal" in spliced) refusals.push(spliced.refusal);
    else files.set(file, spliced.text);
  }
  return refusals.length > 0 ? { ok: false, refusals } : { ok: true, files };
}

/** The command line; returns the exit code. */
export function main(argv: readonly string[], io: Io): number {
  const mode = argv.length === 1 && (argv[0] === "--write" || argv[0] === "--check") ? argv[0] : null;
  if (mode === null) {
    io.error(USAGE);
    return 2;
  }
  const rendered = render(io);
  if (!rendered.ok) {
    for (const refusal of rendered.refusals) io.error(refusal);
    return 1;
  }
  const differing = [...rendered.files].filter(([file, text]) => io.read(file) !== text);
  if (mode === "--check") {
    for (const [file] of differing)
      io.error(`${file}: differs from what ${WRITE_COMMAND} writes; run it and commit the result.`);
    if (differing.length === 0) io.log(`OK: ${PROVIDERS_DOC} and the README engine blocks are current.`);
    return differing.length === 0 ? 0 : 1;
  }
  for (const [file, text] of differing) {
    io.write(file, text);
    io.log(`wrote ${file}`);
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), realIo(path.resolve(import.meta.dir, "..")));
}
