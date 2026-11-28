/**
 * The engine catalog the published library serves: the bundled catalog its build carries, composed when the bundle
 * loads from the legacy adapter's records (src/lib/provider-host/legacy-adapter/records.ts) by `clientCatalogOf`, the
 * composer the server's client catalog is composed with, under the same held-grammar test (`gateHoldsGrammar`), so it
 * equals what GET /api/engines answers with nothing installed, but for the agent rail's words: the published package
 * holds no agent module and no agent surface (tests/unit/agent-package-boundary.test.ts), so the library composes no
 * registry of statement languages and every engine's `agentRail` is null here. `StudioWorkspace` renders its readers
 * inside it
 * (`EngineCatalogValue`, src/hooks/use-client-catalog.ts), and so does every published component that reads the
 * catalog, through its wrapper in ./library-components.
 *
 * Only src/workspace and src/exports import it: Studio's own pages read the server's catalog. An in-repo provider
 * package's engine joins it with the library's composition of provider packages, a later change; until then the
 * library serves the bundled engines alone.
 */
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";

/**
 * No engine's agent rail words: the library draws no agent rail, and composing the words would load the agent's
 * statement language facets into the published package.
 */
const NO_AGENT_RAIL = (): null => null;

/** The published library's engine catalog: the bundled engines, none unavailable, no agent rail words. */
export const LIBRARY_CATALOG: ClientCatalog = clientCatalogOf(
  LEGACY_ENGINES,
  new Map(),
  gateHoldsGrammar,
  NO_AGENT_RAIL,
);
