/**
 * The server catalog boot composes when repository provider packages are admitted: each package's committed manifest
 * (packages/<directory>/libredb-provider.json), admitted by the SDK's validator, with the grants it states as its
 * package rows, as the bundled packages' rows are composed. No package code is imported: a case that reads only the
 * catalog (a seed schema, a discovered connection's validation) needs the manifest and nothing else.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { withManifestGrants } from "@/lib/provider-host/manifest-grants";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { composedCapabilities } from "./generator-engine";
import { admittedFor, VALIDATOR } from "./package-catalog";

const PACKAGES_ROOT = path.resolve(import.meta.dir, "..", "..", "packages");

/** The catalog serving the repository packages under packages/<directory> for each directory named, in order. */
export function servingCommittedPackages(...directories: readonly string[]): ServerCatalog {
  let register = STUDIO_GRANT_REGISTER;
  const admitted: AdmittedForCatalog[] = [];
  for (const directory of directories) {
    const name = `@libredb/${directory}`;
    const verdict = VALIDATOR.validate(
      JSON.parse(readFileSync(path.join(PACKAGES_ROOT, directory, "libredb-provider.json"), "utf8")),
    );
    if (!verdict.admitted) throw new Error(`the ${name} provider package's manifest is refused`);
    const entry = admittedFor(name, verdict.manifest);
    register = withManifestGrants(register, entry, verdict.manifest);
    admitted.push(entry);
  }
  return composeServerCatalog(admitted, [], register);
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
 * Engine `id` of the repository package under packages/<directory>, served alone: its record in the catalog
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
 * Engine `id` as the repository package under packages/<directory> declares it in its committed manifest, admitted by
 * the SDK's validator: a real engine's declaration for the core tests that hand Studio's projections one, where Studio
 * itself no longer ships that engine's declaration.
 *
 * @throws {Error} Naming the package, where its manifest is refused, or `id`, where it declares no such engine.
 */
export function committedPackageEngineDeclaration(directory: string, id: string): ManifestEngine {
  const verdict = VALIDATOR.validate(
    JSON.parse(readFileSync(path.join(PACKAGES_ROOT, directory, "libredb-provider.json"), "utf8")),
  );
  if (!verdict.admitted) throw new Error(`the @libredb/${directory} provider package's manifest is refused`);
  const engine = verdict.manifest.engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the @libredb/${directory} provider package declares no ${id}`);
  return engine;
}

/**
 * The SQL grammar engine `id` of the repository package under packages/<directory> declares, composed as the server
 * catalog composes a package engine's (`grammarFromFacts`).
 *
 * @throws {Error} From `committedPackageEngineDeclaration`, or naming `id`, where the engine states no SQL text.
 */
export function committedPackageGrammar(directory: string, id: string): SqlGrammar {
  const sqlText = committedPackageEngineDeclaration(directory, id).sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error(`${id} states no SQL text`);
  return grammarFromFacts(sqlText.grammar);
}
