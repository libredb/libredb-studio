/**
 * `@libredb/provider-sdk/agent`: what a provider package's SQL dialect composes agent statements with
 * (docs/providers/CONTRACT.md, clauses M-32, M-67 and M-68): the composed statement building blocks (the refusal a
 * composer throws and its reason codes, the catalog selector and its validation, `equalsClause`, the catalog read and
 * plan estimate shapes), the catalog rows module a capture builder reads a catalog read's rows back with (the cell
 * readers, the table index and its helpers, the kind resolver and the capture's shape), the statistics and profile
 * types, the plan reading the agent weighs (the summary of an estimating plan, the tally of its steps' access and the
 * reader of a reported number), and the signature of each function a package exports for a dialect slot Studio calls.
 * Studio's own engine overlays use the same functions, so a provider package and Studio compose one statement for one
 * selector. Each is pure and names no engine, and the entry imports no value from outside its own directory, so it
 * loads in a browser as on a server. The package root re-exports it, as it does every entry but the testing one.
 */
export { numeric, qualified, text, truthy } from "./catalog-cells";
export {
  type AgentCatalogCapture,
  attach,
  type CapturedTable,
  type CatalogRows,
  type ComposedKindResolver,
  emptyTable,
  markPrimary,
  type MutableTable,
  type TableIndex,
} from "./catalog-rows";
export {
  AGENT_COMPOSED_SQL_DENY_CODES,
  type AgentCatalogKind,
  type AgentCatalogRead,
  type AgentCatalogRows,
  type AgentCatalogSelector,
  type AgentComposedSqlDenyCode,
  AgentComposedSqlError,
  type AgentPlanEstimate,
  assertSelector,
  equalsClause,
  MAX_CATALOG_SELECTOR_LENGTH,
} from "./composed-sql";
export {
  type AgentPlanAccess,
  type AgentPlanSummary,
  type PlanAccessTally,
  planAccessOf,
  reportedPlanNumber,
} from "./plan-reading";
export type {
  AgentCaptureBuilder,
  AgentCatalogComposer,
  AgentColumnEstimate,
  AgentDeclaredSchemaFold,
  AgentDigitRunShapeTest,
  AgentEmailShapeTest,
  AgentProfileComposition,
  AgentStatisticsBuilder,
  AgentStatisticsReading,
  AgentTableEstimate,
} from "./types";
