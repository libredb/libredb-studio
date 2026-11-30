/**
 * `@libredb/provider-sdk/agent`: what a provider package's SQL dialect composes agent statements with
 * (docs/providers/CONTRACT.md, clauses M-32, M-67 and M-68): the composed statement building blocks (the refusal a
 * composer throws and its reason codes, the catalog selector and its validation, `equalsClause`, the catalog read and
 * plan estimate shapes), the cell readers a catalog read's rows are read back with, the statistics and profile types,
 * and the signature of each function a package exports for a dialect slot Studio calls.
 * Studio's own engine overlays use the same functions, so a provider package and Studio compose one statement for one
 * selector. Each is pure and names no engine, and the entry imports nothing outside its own directory, so it loads in a
 * browser as on a server. The package root re-exports it, as it does every entry but the testing one.
 */
export { numeric, qualified, text, truthy } from "./catalog-cells";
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
export type {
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
