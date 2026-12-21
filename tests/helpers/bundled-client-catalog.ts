/**
 * The browser's copy of the bundled catalog, the one GET /api/engines answers with nothing installed: the client
 * catalog of no engine record, each engine's agent rail words composed over the bundled registry
 * (./bundled-agent-registry) as the server composes them, through its canonical text, as `fetch` hands the page the
 * route's body. A module of its own, with no React and no testing library, so a unit test reads it without loading
 * either; ./engine-catalog renders it.
 */
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { agentRailOfRecords } from "./bundled-agent-registry";

/** The engine records Studio bundles: none, since every engine is served from its provider package. */
const NO_RECORDS: ReadonlyMap<string, EngineRecord> = new Map();

/** A new parse of the bundled catalog on each call, so a caller's catalog is never another caller's object. */
export function bundledClientCatalog(): ClientCatalog {
  return JSON.parse(
    canonicalJsonText(clientCatalogOf(NO_RECORDS, new Map(), agentRailOfRecords(NO_RECORDS)), "bundled client catalog"),
  );
}
