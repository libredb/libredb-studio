/**
 * The building blocks every composed agent statement shares (#1821): the refusal type the
 * tool layer maps to a typed outcome, the catalog selector and its validation, and the
 * estimating-plan request shape.
 *
 * A leaf on purpose. It imports nothing from the agent, so a module that composes SQL for
 * one engine can take these without importing `composed-sql.ts`, which holds every engine's
 * composition and the dispatchers over them.
 *
 * Every member but two is the SDK's own (`@libredb/provider-sdk/agent`), re-exported, so Studio's overlays and a
 * provider package's composers share one implementation. The two kept here read core: `AgentEstimatingExplain`, typed
 * by core's read-only statement mode, and `equalsClause`, which writes the literal by type id with core's
 * `quoteLiteral`; its callers are the bundled overlays alone, each passing its own id, and it writes the clause through
 * the SDK's `equalsClause`, so one function writes it.
 */

import { equalsClause as sdkEqualsClause } from "@libredb/provider-sdk/agent";
import { quoteLiteral } from "@/lib/sql/values";
import type { ReadOnlyStatementMode } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";

export {
  type AgentCatalogKind,
  type AgentCatalogRead,
  type AgentCatalogRows,
  type AgentCatalogSelector,
  AgentComposedSqlError,
  type AgentPlanEstimate,
  assertSelector,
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

/** `AND <column> = '<value>'`, the literal written as engine `dialect` writes one, or nothing when the selector is absent. */
export function equalsClause(column: string, value: string | undefined, field: string, dialect: DatabaseType): string {
  return sdkEqualsClause(column, value, field, (selector) => quoteLiteral(selector, dialect));
}
