import type { EngineFacets } from "@/lib/db/engine-facets/types";

/**
 * `opcua`: the monitoring panels whose reads ask the engine, now or from what it said at connect. `getMonitoringData`
 * never reads a panel not offered and no surface draws it:
 *
 * - `performance`: `getPerformanceMetrics` answers `{}` without asking the engine.
 * - `slowQueries`: `getSlowQueries` answers `[]` without asking the engine.
 * - `activeSessions`: `getActiveSessions` answers `[]` without asking the engine.
 * - `tables`: `getTableStats` refuses with `OPCUA_NO_TABLE_STATISTICS` without asking the engine.
 * - `indexes`: `getIndexStats` refuses with `OPCUA_NO_TABLE_STATISTICS` without asking the engine.
 * - `storage`: `getStorageStats` refuses with `OPCUA_NO_TABLE_STATISTICS` without asking the engine.
 *
 * Maintenance: `opcua` offers no maintenance operation.
 *
 * State directory: the client PKI, the installation's key pair and trust list (./pki.ts), under `opcua-pki` in Studio's
 * data directory, or where `LIBREDB_OPCUA_PKI_ROOT` names an absolute path. Read from the server's own environment
 * rather than from a connection, because a private key is the installation's identity and not one reader's setting:
 * every connection from this Studio presents the same client certificate, which is what a server administrator adds to
 * a trust list once. Core resolves the root at each build and hands it over (`LegacyProviderHost`), and refuses a
 * database file in it.
 */
export const OPCUA_ENGINE_FACETS: EngineFacets = {
  monitoring: {
    overview: "offered",
    performance: "not-offered",
    slowQueries: "not-offered",
    activeSessions: "not-offered",
    tables: "not-offered",
    indexes: "not-offered",
    storage: "not-offered",
  },
  maintenance: [],
  editor: {
    queryLanguage: "json",
    queryDialect: "opcua",
    explainFormat: null,
  },
  stateDirectory: { name: "opcua-pki", environment: "LIBREDB_OPCUA_PKI_ROOT" },
};
