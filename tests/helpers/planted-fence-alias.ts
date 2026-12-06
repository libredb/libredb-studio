/**
 * A served catalog with one planted package engine that states a fence alias, for the tests that hold the fence tag
 * readers to the catalog: the engine `PLANTED_FENCE_ENGINE`, a fixture id of the package catalog's `acme<case>` form,
 * declaring the alias `PLANTED_FENCE_ALIAS`, neither of which names an engine, driver or language of Studio's.
 *
 * The server's composition is built by the server's composer from a package built in memory (./package-catalog), and
 * the browser's copy is its client catalog through the canonical text parsed back, as `fetch` hands the page the body
 * of GET /api/engines. Kept apart from ./planted-client-catalog, whose catalogs plant engines with no alias.
 */
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { agentRailOfRecords } from "./bundled-agent-registry";
import type { CommittedPackages } from "./committed-package-catalog";
import { admittedFor, admittedManifest } from "./package-catalog";

/** The planted package engine's id. */
export const PLANTED_FENCE_ENGINE = "acmefence";

/** The fence alias the planted engine declares. */
export const PLANTED_FENCE_ALIAS = "acmefenceql";

/** The planted catalog: the server's composition and the browser's copy of its client catalog. */
export interface PlantedFenceCatalog {
  readonly server: ServerCatalog;
  readonly client: ClientCatalog;
}

/**
 * The bundled engines, then one admitted package serving `PLANTED_FENCE_ENGINE` with its alias, beside the committed
 * packages `beside` names, if any.
 */
export function plantedFenceCatalog(beside?: CommittedPackages): PlantedFenceCatalog {
  const manifest = admittedManifest(PLANTED_FENCE_ENGINE, (engine) => {
    engine.editor.fenceAliases = [PLANTED_FENCE_ALIAS];
  });
  const server = composeServerCatalog(
    [admittedFor(`acme-${PLANTED_FENCE_ENGINE}`, manifest), ...(beside?.admitted ?? [])],
    [],
    beside === undefined ? STUDIO_GRANT_REGISTER : beside.withRows(STUDIO_GRANT_REGISTER),
  );
  const client: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted fence catalog",
    ),
  );
  return { server, client };
}
