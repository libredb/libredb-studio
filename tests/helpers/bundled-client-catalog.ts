/**
 * The browser's copy of the bundled catalog, the one GET /api/engines answers with nothing installed: the legacy
 * records' client catalog, each engine's agent rail words composed over the bundled registry
 * (./bundled-agent-registry) as the server composes them, through its canonical text, as `fetch` hands the page the
 * route's body. A module of its own, with no React and no testing library, so a unit test reads it without loading
 * either; ./engine-catalog renders it.
 */
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import { agentRailOfRecords } from "./bundled-agent-registry";

/** A new parse of the bundled catalog on each call, so a caller's catalog is never another caller's object. */
export function bundledClientCatalog(): ClientCatalog {
  return JSON.parse(
    canonicalJsonText(
      clientCatalogOf(LEGACY_ENGINES, new Map(), gateHoldsGrammar, agentRailOfRecords(LEGACY_ENGINES)),
      "bundled client catalog",
    ),
  );
}
