/**
 * A browser's copy of a client catalog that serves planted package engines beside the bundled ones, and names engines
 * only refused packages name: composed by the server's composer from packages built in memory
 * (./package-catalog), read through `clientCatalogOf` and the canonical text parsed back, as `fetch` hands the page the
 * body of GET /api/engines. So every client member a later change adds to a record follows without a fixture of its
 * own.
 *
 * Kept apart from ./engine-catalog, which every reader test imports, so those tests load no admission or composer.
 */
import { randomUUID } from "node:crypto";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog, type RefusedForCatalog } from "@/lib/db/server-catalog-compose";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { admittedFor, admittedManifest, type EditableEngine } from "./package-catalog";

/** The code a planted refused package is refused with. */
export const PLANTED_REFUSAL_CODE = "PROVIDER_LOAD_FAILED";

/** A planted catalog: the server's composition and the browser's copy of its client catalog. */
export interface PlantedClientCatalog {
  readonly server: ServerCatalog;
  readonly client: ClientCatalog;
  /** The refused packages, each named and versioned with a marker generated at run time. */
  readonly refused: readonly RefusedForCatalog[];
}

/**
 * The bundled engines, then one admitted package per id of `served`, each serving that engine; and one refused package
 * per id of `unavailable`, each naming that engine and refused with `PLANTED_REFUSAL_CODE`. `edits` holds, by served
 * id, the edit applied to that engine's minimal manifest before it is admitted (`admittedManifest`), so its entry is
 * still composed from its declaration.
 */
export function plantedClientCatalog(
  served: readonly string[],
  unavailable: readonly string[] = [],
  edits: Readonly<Record<string, (engine: EditableEngine) => void>> = {},
): PlantedClientCatalog {
  const refused = unavailable.map(
    (id): RefusedForCatalog => ({
      name: `acme-refused-${randomUUID()}`,
      version: `1.0.0-${randomUUID()}`,
      engines: [id],
      code: PLANTED_REFUSAL_CODE,
    }),
  );
  const server = composeServerCatalog(
    served.map((id) =>
      admittedFor(`acme-served-${id}`, admittedManifest(id, Object.hasOwn(edits, id) ? edits[id] : undefined)),
    ),
    refused,
    STUDIO_GRANT_REGISTER,
  );
  const client: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, gateHoldsGrammar, agentRailOfRecords(server.engines)),
      "planted client catalog",
    ),
  );
  return { server, client, refused };
}

/**
 * A copy of the browser's `catalog` whose engine `id` holds `grants` over its own, every other engine and the unavailable
 * ids as they are: the catalog a server would answer had Studio granted that engine so, which a browser reader cannot
 * tell from the route's body. Never a mock.
 *
 * @throws {Error} When `catalog` serves no engine `id`.
 */
export function withGrants(
  catalog: ClientCatalog,
  id: string,
  grants: Partial<ClientCatalog["engines"][number]["grants"]>,
): ClientCatalog {
  if (!catalog.engines.some((engine) => engine.id === id)) {
    throw new Error(`withGrants was handed ${JSON.stringify(id)}, which the catalog does not serve`);
  }
  return JSON.parse(
    JSON.stringify({
      engines: catalog.engines.map((engine) =>
        engine.id === id ? { ...engine, grants: { ...engine.grants, ...grants } } : engine,
      ),
      unavailable: catalog.unavailable,
    }),
  );
}

/** The members `withClientConnection` writes over an engine's connection facts and over its connection form. */
export interface ClientConnectionMembers {
  readonly connection?: Partial<ClientCatalog["engines"][number]["client"]["connection"]>;
  readonly form?: Partial<ClientCatalog["engines"][number]["client"]["connection"]["form"]>;
}

/**
 * A copy of the browser's `catalog` whose engine `id` holds `members.connection` over its `client.connection` and
 * `members.form` over its `client.connection.form`, every other engine and the unavailable ids as they are: the catalog
 * a server would answer had the engine declared those connection facts, which the dialog cannot tell from the route's
 * body. Never a mock, and no shared table is changed.
 *
 * @throws {Error} When `catalog` serves no engine `id`.
 */
export function withClientConnection(
  catalog: ClientCatalog,
  id: string,
  members: ClientConnectionMembers,
): ClientCatalog {
  if (!catalog.engines.some((engine) => engine.id === id)) {
    throw new Error(`withClientConnection was handed ${JSON.stringify(id)}, which the catalog does not serve`);
  }
  return JSON.parse(
    JSON.stringify({
      engines: catalog.engines.map((engine) => {
        if (engine.id !== id) return engine;
        const { connection } = engine.client;
        return {
          ...engine,
          client: {
            ...engine.client,
            connection: {
              ...connection,
              ...members.connection,
              form: { ...connection.form, ...members.form },
            },
          },
        };
      }),
      unavailable: catalog.unavailable,
    }),
  );
}

/**
 * A copy of the browser's `catalog` whose engine `id` is granted the statement language `statementLanguage` and carries
 * `agentRail` as its agent rail's words, every other engine and the unavailable ids as they are: the entry a server
 * would answer had Studio granted that engine a language declared as data and composed its words. Never a mock.
 *
 * @throws {Error} When `catalog` serves no engine `id`.
 */
export function withAgentRail(
  catalog: ClientCatalog,
  id: string,
  statementLanguage: string,
  agentRail: ClientCatalog["engines"][number]["agentRail"],
): ClientCatalog {
  const granted = withGrants(catalog, id, { statementLanguage });
  return {
    engines: granted.engines.map((engine) => (engine.id === id ? { ...engine, agentRail } : engine)),
    unavailable: granted.unavailable,
  };
}
