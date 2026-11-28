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
    canonicalJsonText(clientCatalogOf(server.engines, server.unavailable), "planted client catalog"),
  );
  return { server, client, refused };
}
