/**
 * The monitoring panel vocabulary (FND-4): the panels the dashboard draws, and whether an engine offers each. An engine
 * states its panels in its manifest's `facets.monitoring`, which its record's client facts carry, and
 * `getMonitoringData` and fleet health read them before they call a provider member, so neither calls a member the
 * engine does not offer.
 *
 * This module loads nothing: the one value here is the panel vocabulary.
 */

/**
 * The seven monitoring panels, in the order the dashboard draws them. Each is the key of `MonitoringData` its read
 * fills: `overview` from `getOverview`, `performance` from `getPerformanceMetrics`, `slowQueries` from
 * `getSlowQueries`, `activeSessions` from `getActiveSessions`, `tables` from `getTableStats`, `indexes` from
 * `getIndexStats` and `storage` from `getStorageStats`.
 */
export const MONITORING_PANELS = Object.freeze([
  "overview",
  "performance",
  "slowQueries",
  "activeSessions",
  "tables",
  "indexes",
  "storage",
] as const);

export type MonitoringPanel = (typeof MONITORING_PANELS)[number];

/**
 * Whether an engine offers a facet. `"offered"`: its read asks the engine (or an embedded engine's own file), now or
 * from what the engine said at connect. `"not-offered"`: the engine has nothing to read for it, so `getMonitoringData`
 * never calls the member and no surface draws it; a member that would answer a stub empty, a constant or a refusal without asking
 * the engine is declared not offered.
 */
export type FacetOffer = "offered" | "not-offered";

/** Every monitoring panel, each stated as offered or not, so no panel is offered or withheld by default. */
export type MonitoringPanelOffer = Readonly<Record<MonitoringPanel, FacetOffer>>;
