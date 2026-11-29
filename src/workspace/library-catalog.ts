/**
 * The engine catalog the published library serves: the bundled catalog and the packages its build carries
 * (docs/providers/CONTRACT.md, clause C-106). The legacy adapter's records (src/lib/provider-host/legacy-adapter/records.ts)
 * are composed when the bundle loads, then the engines of the provider packages distribution/bundled-providers.json
 * lists follow as declared data, composed at build time from their packages by the library's stage step
 * (`LIBRARY_PACKAGE_ENGINES`, ./library-package-engines), so the browser lists them without loading package code.
 * Both are composed by `clientCatalogOf`, the composer the server's client catalog is composed with, under the same
 * held-grammar test (`gateHoldsGrammar`), so the catalog equals what GET /api/engines answers for a server whose
 * bundled providers directory holds the same packages, but for the agent rail's words: the published package holds no
 * agent module and no agent surface (tests/unit/agent-package-boundary.test.ts), so the library composes no registry
 * of statement languages and every engine's `agentRail` is null here. `StudioWorkspace` renders its readers inside it
 * (`EngineCatalogValue`, src/hooks/use-client-catalog.ts), and so does every published component that reads the
 * catalog, through its wrapper in ./library-components.
 *
 * The library's server entry admits those packages when it first opens one of their engines
 * (src/lib/provider-host/library-admission.ts); a package that admission refuses at run time, such as an install whose
 * files no longer match its lock, stays listed here, and its open answers the refusal by name.
 *
 * Only src/workspace and src/exports import it: Studio's own pages read the server's catalog.
 */
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import { LIBRARY_PACKAGE_ENGINES } from "@/workspace/library-package-engines";

/**
 * No engine's agent rail words: the library draws no agent rail, and composing the words would load the agent's
 * statement language facets into the published package.
 */
const NO_AGENT_RAIL = (): null => null;

/** The legacy engines' client catalog, composed when the bundle loads. */
const LEGACY_CATALOG: ClientCatalog = clientCatalogOf(LEGACY_ENGINES, new Map(), gateHoldsGrammar, NO_AGENT_RAIL);

/**
 * The library's catalog over the package engines `packageEngines`: the legacy engines, then `packageEngines` in their
 * order, none unavailable. Pure.
 */
export function libraryCatalogOf(packageEngines: readonly ClientEngine[]): ClientCatalog {
  return Object.freeze({
    engines: Object.freeze([...LEGACY_CATALOG.engines, ...packageEngines]),
    unavailable: Object.freeze([]),
  });
}

/** The published library's engine catalog: the bundled engines and its packages' engines, no agent rail words. */
export const LIBRARY_CATALOG: ClientCatalog = libraryCatalogOf(LIBRARY_PACKAGE_ENGINES);
