/**
 * The engine facets contract (FND-4): what each engine offers, declared in one row beside its provider and collected
 * by `ENGINE_FACETS` in `./index.ts`. `getMonitoringData` and fleet health read a row before they call a provider
 * member, so neither calls a member the engine does not offer, and a legacy engine's record copies its maintenance list
 * (src/lib/provider-host/legacy-adapter/records.ts), which the two maintenance routes read before they open a session,
 * so neither opens a connection for an operation the engine does not offer. A legacy engine's record also composes its
 * client facts' query language, query dialect and explain format from its row's editor binding (`EngineFacets.editor`),
 * the three editor facts no generated module holds by engine, and its client facts' monitoring panels from its row's
 * `monitoring`, which the dashboard and the admin Operations page read from the engine's served catalog entry, and its
 * state directory from its row's `stateDirectory`, where the row declares one.
 * Studio grants the agent readings from the engine's legacy row in the grant register (src/lib/db/claim-grants.ts),
 * never from a row here.
 *
 * This module loads nothing: a row module imports it only as types, and the one value here is the panel vocabulary.
 */

import type {
  ExplainFormat,
  MaintenanceOperation,
  ProviderCapabilities,
  StateDirectoryDeclaration,
} from "@/lib/db/types";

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

/** One engine's row. */
export interface EngineFacets {
  /**
   * The monitoring panels the engine offers, read by `getMonitoringData` and fleet health, and served to the browser in
   * the engine's record's client facts, which the dashboard reads.
   */
  readonly monitoring: MonitoringPanelOffer;
  /**
   * The maintenance operations the engine offers before Studio connects, in the provider's declaration order, which the
   * engine's record copies (`EngineRecord.maintenance`): `POST /api/db/maintenance` and its preview refuse any other
   * operation by name before a session opens. A connected server may accept fewer (PostgreSQL, through
   * `narrowMaintenance`, and MySQL's provider package, through its open's refinement), never more.
   */
  readonly maintenance: readonly MaintenanceOperation[];
  /**
   * The engine's editor binding: the query language its tabs are written in, its query dialect or null where it
   * declares none, and the format of its query plans before Studio connects or null where it offers no explain, each as
   * its provider's capabilities answer them unconnected. The engine's legacy record composes its client facts from it
   * (`clientFactsOf` in src/lib/db/engine-catalog/projection.ts), and the facets census holds it equal to the engine's
   * declaration. A connected provider may refine its explain format; the binding states the declared one.
   */
  readonly editor: EditorBinding;
  /**
   * The directory the engine's provider keeps its own state in across connections, where it keeps one: its name under
   * Studio's data directory and the variable that moves it. The engine's legacy record copies it
   * (`EngineRecord.stateDirectory`); core resolves its root for each build and refuses a database file in it. Absent for
   * an engine that keeps none.
   */
  readonly stateDirectory?: StateDirectoryDeclaration;
}

/** One engine's editor binding, each fact typed by Studio's capability unions, so a misspelt value does not compile. */
export interface EditorBinding {
  readonly queryLanguage: ProviderCapabilities["queryLanguage"];
  readonly queryDialect: NonNullable<ProviderCapabilities["queryDialect"]> | null;
  readonly explainFormat: ExplainFormat | null;
}
