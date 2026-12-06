/**
 * An engine agent mode cannot execute on, for the tests of the posture and of availability: the planted package engine
 * of planted-client-catalog.ts, granted no statement language and no agent execution but every operational reading, so
 * the operations workflow opens on it. No legacy engine is closed since Snowflake, the last, moved into its provider
 * package, and these are the grants its legacy row held.
 */
import type { AgentEngine } from "@/lib/agent/agent-manifest";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { DatabaseType } from "@/lib/types";
import { plantedClientCatalog, withGrants } from "./planted-client-catalog";

/** The closed engine's id, a type id only its planted catalog serves. */
export const CLOSED_ENGINE = "acmestoreone" as DatabaseType;

/** The label a test hands the posture for the closed engine as its `engineLabel`; its planted entry's own display name
 * is ExampleDB, which a component reading the catalog shows. */
export const CLOSED_LABEL = "Acme Store";

const READINGS = Object.freeze([
  "sessions",
  "slow-queries",
  "table-stats",
  "index-stats",
  "storage",
  "health",
] as const);

/** The closed engine as availability reads it: no language, no execution, every reading, no read-only session. */
export function closedAgentEngine(): AgentEngine {
  return Object.freeze({
    id: CLOSED_ENGINE,
    grants: Object.freeze({
      statementLanguage: null,
      requestsStatementLanguage: false,
      agentExecution: false,
      agentReadings: READINGS,
    }),
    offers: Object.freeze({ readOnlyStatements: false }),
  });
}

/** Studio's engines and the closed engine, granted every reading, as the browser reads them. */
export function closedClientCatalog(): ClientCatalog {
  return withGrants(plantedClientCatalog([CLOSED_ENGINE]).client, CLOSED_ENGINE, { agentReadings: READINGS });
}
