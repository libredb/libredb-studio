/**
 * The server catalog boot composes when bundled provider packages are admitted: each package's manifest, admitted by
 * the SDK's validator, with the grants it states as its package rows, as the bundled packages' rows are composed. No
 * package code is imported: a case that reads only the catalog (a seed schema, a discovered connection's validation)
 * needs the manifest and nothing else.
 *
 * A package is named by its key in the bundled set (scripts/bundled-set.mjs), the last segment of its npm name, such as
 * `provider-postgres`, and the set answers its name, its manifest file, its entry file and its directory; a key the set
 * holds no package of is thrown by name.
 */
import { readFileSync } from "node:fs";
import type { GrantRegister } from "@libredb/grant-register";
import path from "node:path";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { pathToFileURL } from "node:url";
import type { OpenContext, ProviderFunctions, ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
} from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { withManifestGrants } from "@/lib/provider-host/manifest-grants";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { composedCapabilities } from "./generator-engine";
import { admittedFor, VALIDATOR, withCatalog } from "./package-catalog";
import { bundledPackage } from "../../scripts/bundled-set.mjs";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/** The catalog serving the bundled package of each key named, in order. */
export function servingCommittedPackages(...directories: readonly string[]): ServerCatalog {
  return servingCommittedPackagesBeside([], [], ...directories);
}

/**
 * {@link servingCommittedPackages} with each package bundled, from its directory in the bundled set, as Studio's
 * distribution ships it: a case that reads what only a bundled package serves, such as the resource kinds the
 * Kubernetes discovery export is read by (src/lib/seed/resource-discovery-kinds.ts).
 */
export function servingBundledCommittedPackages(...directories: readonly string[]): ServerCatalog {
  return composeCommitted([], [], directories, {}, {}, true);
}

/**
 * {@link servingCommittedPackagesWithFunctions} with each package bundled, as {@link servingBundledCommittedPackages}
 * serves it.
 */
export async function servingBundledCommittedPackagesWithFunctions(
  ...directories: readonly string[]
): Promise<ServerCatalog> {
  const code = await packageCode(directories);
  const functions: Record<string, ProviderFunctions> = {};
  for (const directory of directories) functions[directory] = code[directory].functions;
  return composeCommitted([], [], directories, functions, {}, true);
}

/**
 * The catalog serving the planted packages `planted`, granted by their package rows `rows`, beside the bundled package
 * of each key named, in order: a case that plants an engine of its own and reads a seed connection of a packaged engine
 * too.
 */
export function servingCommittedPackagesBeside(
  planted: readonly AdmittedForCatalog[],
  rows: Parameters<typeof STUDIO_GRANT_REGISTER.withPackageRows>[0],
  ...directories: readonly string[]
): ServerCatalog {
  return composeCommitted(planted, rows, directories, {});
}

/**
 * {@link servingCommittedPackages} with each package's function table, read from the record its entry
 * (its entry file in the bundled set) exports, so a host call of a package function, such as an agent overlay's
 * composer or shape test, runs the package's own code. Unlike {@link servingCommittedPackages}, this imports the code of
 * each package named.
 */
export async function servingCommittedPackagesWithFunctions(...directories: readonly string[]): Promise<ServerCatalog> {
  const code = await packageCode(directories);
  const functions: Record<string, ProviderFunctions> = {};
  for (const directory of directories) functions[directory] = code[directory].functions;
  return composeCommitted([], [], directories, functions);
}

/**
 * {@link servingCommittedPackagesWithFunctions} with each package's implementation too, so a session open runs the
 * package's own code over its own driver: a case of Studio's open path against a real package, such as an open that
 * dials a listener the case runs.
 */
export async function servingCommittedPackagesWithCode(...directories: readonly string[]): Promise<ServerCatalog> {
  return composeCommitted([], [], directories, {}, await packageCode(directories));
}

/** The function table and implementation each package's entry file exports. */
async function packageCode(
  directories: readonly string[],
): Promise<Record<string, { readonly functions: ProviderFunctions; readonly impl: ProviderImpl<unknown> }>> {
  const code: Record<string, { readonly functions: ProviderFunctions; readonly impl: ProviderImpl<unknown> }> = {};
  for (const directory of directories) {
    const entry = pathToFileURL(bundledPackage(REPOSITORY_ROOT, directory).entryFile).href;
    // oxlint-disable-next-line no-await-in-loop -- each package's entry is imported once, in the order named.
    const record = (
      (await import(entry)) as {
        default: { readonly functions?: ProviderFunctions; readonly impl: ProviderImpl<unknown> };
      }
    ).default;
    code[directory] = { functions: record.functions ?? {}, impl: record.impl };
  }
  return code;
}

/**
 * The committed packages `directories` admitted for a catalog composed beside other packages: their entries, and the
 * package rows each one's manifest states.
 */
export interface CommittedPackages {
  readonly admitted: readonly AdmittedForCatalog[];
  /** `register` with the package rows each package's manifest states. */
  readonly withRows: (register: GrantRegister) => GrantRegister;
}

/**
 * The committed packages `directories`, each with its function table, admitted for a catalog that a fixture composes
 * beside packages of its own (tests/helpers/package-session-fixture.ts `admitSessionPackages`). Like
 * {@link servingCommittedPackagesWithFunctions}, this imports the code of each package named.
 */
export async function committedPackagesWithFunctions(...directories: readonly string[]): Promise<CommittedPackages> {
  const code = await packageCode(directories);
  const functions: Record<string, ProviderFunctions> = {};
  for (const directory of directories) functions[directory] = code[directory].functions;
  return committedPackages(directories, functions, {});
}

/**
 * {@link committedPackagesWithFunctions} with each package's implementation too, so a session open runs the package's
 * own code over its own driver, as {@link servingCommittedPackagesWithCode} serves it.
 */
export async function committedPackagesWithCode(...directories: readonly string[]): Promise<CommittedPackages> {
  return committedPackages(directories, {}, await packageCode(directories));
}

/**
 * The committed packages `directories`, each with its function table if any, and with its function table and
 * implementation where `code` holds them; each bundled from its directory where `bundled`, else an operator's package.
 */
function committedPackages(
  directories: readonly string[],
  functions: Readonly<Record<string, ProviderFunctions>>,
  code: Readonly<Record<string, { readonly functions: ProviderFunctions; readonly impl: ProviderImpl<unknown> }>>,
  bundled = false,
): CommittedPackages {
  const admitted: { readonly entry: AdmittedForCatalog; readonly manifest: ProviderManifest }[] = [];
  for (const directory of directories) {
    const pkg = bundledPackage(REPOSITORY_ROOT, directory);
    const name = pkg.name;
    const verdict = VALIDATOR.validate(JSON.parse(readFileSync(pkg.manifestFile, "utf8")));
    if (!verdict.admitted) throw new Error(`the ${name} provider package's manifest is refused`);
    const own = code[directory];
    const table = own?.functions ?? functions[directory];
    const entry = admittedFor(name, verdict.manifest, {
      ...(table === undefined ? {} : { functions: table }),
      ...(own === undefined ? {} : { impl: own.impl }),
      ...(bundled ? { bundled: true, directory: pkg.directory } : {}),
    });
    admitted.push({ entry, manifest: verdict.manifest });
  }
  return {
    admitted: admitted.map(({ entry }) => entry),
    withRows: (register) =>
      admitted.reduce((rows, { entry, manifest }) => withManifestGrants(rows, entry, manifest), register),
  };
}

/**
 * The catalog serving `planted` beside the committed packages `directories`, each with its function table if any, and
 * with its function table and implementation where `code` holds them; each bundled where `bundled`.
 */
function composeCommitted(
  planted: readonly AdmittedForCatalog[],
  rows: Parameters<typeof STUDIO_GRANT_REGISTER.withPackageRows>[0],
  directories: readonly string[],
  functions: Readonly<Record<string, ProviderFunctions>>,
  code: Readonly<Record<string, { readonly functions: ProviderFunctions; readonly impl: ProviderImpl<unknown> }>> = {},
  bundled = false,
): ServerCatalog {
  const committed = committedPackages(directories, functions, code, bundled);
  return composeServerCatalog(
    [...planted, ...committed.admitted],
    [],
    committed.withRows(STUDIO_GRANT_REGISTER.withPackageRows(rows)),
  );
}

/**
 * Runs `read` with `catalog` installed in place of the catalog a test file installed for all its cases, and installs
 * the file's catalog, the one `fileCatalog` answers, again after, whatever `read` does: a case that installs a crafted
 * catalog of its own in a file that serves a provider package's engine to every other case.
 */
export async function withCatalogInPlaceOf<T>(
  fileCatalog: () => ServerCatalog,
  catalog: ServerCatalog,
  read: () => T | Promise<T>,
): Promise<T> {
  forgetServerCatalog();
  try {
    return await withCatalog(catalog, read);
  } finally {
    installServerCatalog(fileCatalog());
  }
}

/**
 * The catalog serving the bundled package of the key `directory` with its function table, its implementation
 * replaced by `impl`: a case of Studio's open path that counts or stops the package's opens before its driver dials,
 * as a legacy provider's case spied on its connect.
 */
export async function servingCommittedPackageOver(
  directory: string,
  impl: ProviderImpl<unknown>,
): Promise<ServerCatalog> {
  const code = await packageCode([directory]);
  return composeCommitted([], [], [directory], {}, { [directory]: { functions: code[directory].functions, impl } });
}

/**
 * The bundled package of the key `directory` with its function table, its implementation replaced by `impl`,
 * admitted for a catalog a fixture composes beside packages of its own (tests/helpers/package-session-fixture.ts
 * `admitSessionPackages`), as {@link servingCommittedPackageOver} serves it alone.
 */
export async function committedPackageOver(directory: string, impl: ProviderImpl<unknown>): Promise<CommittedPackages> {
  const code = await packageCode([directory]);
  return committedPackages([directory], {}, { [directory]: { functions: code[directory].functions, impl } });
}

/**
 * An implementation whose open fails with the error `stop` answers for its context, and whose every other call fails
 * naming it: an open that never reaches a database, for a case that reads only whether, as whom and with what Studio
 * opened the package, and how Studio answers the package's failure.
 */
export function stoppedOpenImpl(stop: (ctx: OpenContext) => Error): ProviderImpl<unknown> {
  const unexpected = (call: string) => () =>
    Promise.reject(new Error(`a stopped open answers no ${call}: a test defect`));
  return {
    open: (ctx) => Promise.reject(stop(ctx)),
    close: unexpected("close"),
    health: unexpected("health"),
    console: { execute: unexpected("execute") },
  } as ProviderImpl<unknown>;
}

/** An engine entry of a provider manifest. */
type ManifestEngine = ProviderManifest["engines"][number];

/** A repository package's engine as the server and the browser hold it, and the capabilities provider-meta answers. */
export interface CommittedPackageEngine {
  readonly record: EngineRecord;
  readonly engine: ClientEngine;
  readonly capabilities: ProviderCapabilities;
}

/**
 * Engine `id` of the bundled package of the key `directory`, served alone: its record in the catalog
 * `servingCommittedPackages` composes, its entry in the browser's copy of that catalog, and its composed capabilities,
 * for the core tests whose subject is that engine's own served fact.
 *
 * @throws {Error} Naming `id`, where the package's catalog serves no such engine.
 */
export function committedPackageEngine(directory: string, id: string): CommittedPackageEngine {
  const server = servingCommittedPackages(directory);
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      `${directory} client catalog`,
    ),
  );
  const record = server.engines.get(id);
  const engine = catalog.engines.find((candidate) => candidate.id === id);
  if (record === undefined || engine === undefined) throw new Error(`the ${directory} catalog serves no ${id}`);
  return { record, engine, capabilities: composedCapabilities(record) };
}

/**
 * Engine `id` as the bundled package of the key `directory` declares it in its manifest, admitted by
 * the SDK's validator: a real engine's declaration for the core tests that hand Studio's projections one, where Studio
 * itself no longer ships that engine's declaration.
 *
 * @throws {Error} Naming the package, where its manifest is refused, or `id`, where it declares no such engine.
 */
export function committedPackageEngineDeclaration(directory: string, id: string): ManifestEngine {
  const { name, manifestFile } = bundledPackage(REPOSITORY_ROOT, directory);
  const verdict = VALIDATOR.validate(JSON.parse(readFileSync(manifestFile, "utf8")));
  if (!verdict.admitted) throw new Error(`the ${name} provider package's manifest is refused`);
  const engine = verdict.manifest.engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the ${name} provider package declares no ${id}`);
  return engine;
}

/**
 * The SQL grammar engine `id` of the bundled package of the key `directory` declares, composed as the server
 * catalog composes a package engine's (`grammarFromFacts`).
 *
 * @throws {Error} From `committedPackageEngineDeclaration`, or naming `id`, where the engine states no SQL text.
 */
export function committedPackageGrammar(directory: string, id: string): SqlGrammar {
  const sqlText = committedPackageEngineDeclaration(directory, id).sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error(`${id} states no SQL text`);
  return grammarFromFacts(sqlText.grammar);
}
