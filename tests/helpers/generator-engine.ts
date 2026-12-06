/**
 * The engines the query generators' tests hand a generator (`GeneratorEngine`, src/lib/db/query-generators/types.ts):
 * a bundled engine as the browser holds it, and planted package engines whose SQL generator forms are their own. The
 * result export's and the SQL writing's tests read the same served engine (`ResultExportSource.engine`, `sqlWritingOf`).
 *
 * `bundledGeneratorCatalog` is the browser's copy of the bundled catalog, the composed catalog's canonical text parsed
 * back as `fetch` hands the page the body of GET /api/engines, once per test file, and `generatorEngine` reads the
 * published catalog's copy the same way, so a generator test reads the forms the browser reads. `plantedSqlEngines` composes two package engines speaking SQL with no dialect through the server's
 * composer (./package-catalog): one stating the SDK's minimal manifest's forms, which name functions Studio holds none
 * for under a package's id, and one stating none. Ids are generated at run time; no engine id, driver or dialect name of
 * Studio's is written here.
 *
 * Kept apart from ./engine-catalog, which every reader test imports, so the generator tests load no React.
 */
import { randomUUID } from "node:crypto";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { declaredSessionModel, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { admittedFor, admittedManifest } from "./package-catalog";
import { publishedClientCatalog } from "./planted-client-catalog";

/** The engine records Studio bundles: none, since every engine is served from its provider package. */
const NO_RECORDS: ReadonlyMap<string, EngineRecord> = new Map();

let bundled: ClientCatalog | undefined;

/** The browser's copy of the bundled catalog, composed on the first call. */
export function bundledGeneratorCatalog(): ClientCatalog {
  bundled ??= JSON.parse(
    canonicalJsonText(clientCatalogOf(NO_RECORDS, new Map(), agentRailOfRecords(NO_RECORDS)), "bundled client catalog"),
  );
  return bundled as ClientCatalog;
}

let published: ClientCatalog | undefined;

/**
 * The served engine `id` in the browser's copy of the published catalog: the bundled engines and each provider package
 * the distribution lists, as GET /api/engines answers once boot admits them (`publishedClientCatalog`), so an engine
 * served from its package, such as PostgreSQL since #3177, is read as the browser reads it.
 *
 * @throws {Error} Naming `id`, where the published catalog serves no such engine.
 */
export function generatorEngine(id: string): ClientEngine {
  published ??= publishedClientCatalog();
  const engine = published.engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the published catalog serves no ${JSON.stringify(id)}`);
  return engine;
}

/** A planted package engine as the browser holds it, and the capabilities provider-meta answers for it. */
export interface PlantedGeneratorEngine {
  readonly engine: ClientEngine;
  readonly capabilities: ProviderCapabilities;
}

/** Two planted SQL package engines and the browser's copy of the catalog serving them beside the bundled engines. */
export interface PlantedSqlEngines {
  readonly catalog: ClientCatalog;
  /** States the minimal manifest's SQL generator forms, each naming a function Studio holds none for under its id. */
  readonly named: PlantedGeneratorEngine;
  /** States no SQL generator forms, so it writes Studio's shared forms. */
  readonly shared: PlantedGeneratorEngine;
}

/** A fixture engine id generated at run time, of the engine id's form, never one the bundled catalog serves. */
export function plantedEngineId(): string {
  return `acme${randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

/** What provider-meta answers package engine `record`: its record's capabilities, composed as the route composes them. */
export function composedCapabilities(record: EngineRecord): ProviderCapabilities {
  return recordCapabilities(record, declaredSessionModel(record), servedPackage(record).session);
}

/** The two planted SQL package engines of `PlantedSqlEngines`, beside the bundled engines. */
export function plantedSqlEngines(): PlantedSqlEngines {
  const namedId = plantedEngineId();
  const sharedId = plantedEngineId();
  const server = composeServerCatalog(
    [
      admittedFor(`acme-named-${randomUUID()}`, admittedManifest(namedId)),
      admittedFor(
        `acme-shared-${randomUUID()}`,
        admittedManifest(sharedId, (engine) => {
          (engine as Record<string, unknown>).sqlGenerators = null;
        }),
      ),
    ],
    [],
    STUDIO_GRANT_REGISTER,
  );
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted generator catalog",
    ),
  );
  const planted = (id: string): PlantedGeneratorEngine => {
    const engine = catalog.engines.find((candidate) => candidate.id === id);
    const record = server.engines.get(id);
    if (engine === undefined || record === undefined) throw new Error(`the planted catalog serves no ${id}`);
    return { engine, capabilities: composedCapabilities(record) };
  };
  return { catalog, named: planted(namedId), shared: planted(sharedId) };
}
