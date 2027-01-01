/**
 * An engine that is on the server and not in use, as `GET /api/engines` names one in `notInUse`, for the component and
 * hook tests of the places that list a connection or a saved query of one.
 */
import type { ClientCatalog, EngineNotInUse } from "@/lib/catalog/client-catalog";

/** The engine not in use of these tests: neutral, named by no bundled package. */
export const IDLE: EngineNotInUse = {
  id: "acmeidle",
  name: "Acme Idle",
  products: ["Acme Twin"],
  pastePrefixes: ["acmeidle://"],
};

/** What every surface says of a connection of `IDLE`. */
export const IDLE_SENTENCE = "Acme Idle is on this server and not in use. An administrator can add it.";

/** The title of the notice and of the page that refuse one. */
export const IDLE_TITLE = "Engine not in use";

/** `catalog` as a server answers it that has `unused` and does not use them. */
export function withNotInUse(catalog: ClientCatalog, unused: readonly EngineNotInUse[] = [IDLE]): ClientCatalog {
  return { ...catalog, notInUse: unused };
}
