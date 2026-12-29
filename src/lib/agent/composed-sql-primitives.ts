/**
 * The building blocks every composed agent statement shares (#1821): the refusal type the
 * tool layer maps to a typed outcome, the catalog selector and its validation, and the
 * estimating-plan request shape.
 *
 * A leaf on purpose. It imports nothing from the agent, so a module that composes SQL for
 * one engine can take these without importing `composed-sql.ts`, which holds every engine's
 * composition and the dispatchers over them.
 *
 * Every member but one is the SDK's own (`@libredb/provider-sdk/agent`), re-exported, so Studio's overlays and a
 * provider package's composers share one implementation. The one kept here reads core: `AgentEstimatingExplain`, typed
 * by core's read-only statement mode. The by-type `equalsClause`, whose callers were the bundled overlays alone, left
 * with the last of them when LibreDB moved into its provider package (#3182).
 */

import type { ReadOnlyStatementMode } from "@/lib/db/types";

export {
  type AgentCatalogKind,
  type AgentCatalogRead,
  type AgentCatalogRows,
  type AgentCatalogSelector,
  AgentComposedSqlError,
  type AgentPlanEstimate,
  MAX_CATALOG_SELECTOR_LENGTH,
} from "@libredb/provider-sdk/agent";

/**
 * An estimating plan request: the statement to send, and what the provider is being
 * asked to do with it. See `ReadOnlyStatementMode` for why the second field exists.
 */
export interface AgentEstimatingExplain {
  readonly sql: string;
  readonly mode: ReadOnlyStatementMode;
}
