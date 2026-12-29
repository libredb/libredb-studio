/**
 * Storage Facade — public API for all storage operations.
 * Maintains the same sync interface as the original storage.ts.
 * Dispatches CustomEvent on every mutation for the sync hook.
 */

import { DatabaseConnection, QueryHistoryItem, SavedQuery, SchemaSnapshot, SavedChartConfig } from "../types";
import { type AuditEvent } from "../audit";
import { DEFAULT_MASKING_CONFIG, type MaskingConfig } from "../data-masking";
import { DEFAULT_THRESHOLDS, type ThresholdConfig } from "../monitoring-thresholds";
import {
  activeCatalogKey,
  readJSON,
  writeJSON,
  readString,
  writeString,
  remove,
  removeWorkspaceTabs,
} from "./local-storage";
import type { ConnectionGroup, StorageCollection } from "./types";

const MAX_HISTORY_ITEMS = 500;

const MAX_SNAPSHOTS = 50;
const MAX_AUDIT_EVENTS = 1000;

/** Dispatch a custom event to notify the sync hook of a mutation */
function dispatchChange(collection: StorageCollection, data: unknown): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("libredb-storage-change", {
      detail: { collection, data },
    }),
  );
}

/** Revive Date fields from JSON-parsed objects */
function reviveDates<T>(items: T[], ...dateFields: string[]): T[] {
  return items.map((item) => {
    const revived = { ...item } as Record<string, unknown>;
    for (const field of dateFields) {
      if (revived[field]) {
        revived[field] = new Date(revived[field] as string);
      }
    }
    return revived as unknown as T;
  });
}

export const storage = {
  // ═══════════════════════════════════════════════════════════════════════════
  // Connections
  // ═══════════════════════════════════════════════════════════════════════════

  getConnections: (): DatabaseConnection[] => {
    const data = readJSON<DatabaseConnection[]>("connections");
    if (!data) return [];
    return reviveDates(data, "createdAt");
  },

  saveConnection: (connection: DatabaseConnection) => {
    const connections = storage.getConnections();
    const existingIndex = connections.findIndex((c) => c.id === connection.id);

    if (existingIndex > -1) {
      connections[existingIndex] = connection;
    } else {
      connections.push(connection);
    }

    writeJSON("connections", connections);
    dispatchChange("connections", connections);
  },

  /**
   * Writes the stored copy of a seed as the file now states it, and raises no change: a change sends this browser's
   * whole list to the server storage, over a connection another browser saved since the last pull.
   */
  followSeed: (copy: DatabaseConnection) => {
    writeJSON(
      "connections",
      storage.getConnections().map((stored) => (stored.id === copy.id ? copy : stored)),
    );
  },

  getDismissedSeeds: (): string[] => {
    return readJSON<string[]>("dismissed_seeds") ?? [];
  },

  deleteConnection: (id: string) => {
    const connections = storage.getConnections();
    const target = connections.find((c) => c.id === id);
    if (target?.seedId) {
      const dismissed = storage.getDismissedSeeds();
      if (!dismissed.includes(target.seedId)) {
        const next = [...dismissed, target.seedId];
        writeJSON("dismissed_seeds", next);
        dispatchChange("dismissed_seeds", next);
      }
    }
    const filtered = connections.filter((c) => c.id !== id);
    writeJSON("connections", filtered);
    dispatchChange("connections", filtered);

    const favorites = storage.getFavoriteConnectionIds();
    if (favorites.includes(id)) {
      const nextFavorites = favorites.filter((favId) => favId !== id);
      writeJSON("favorite_connections", nextFavorites);
      dispatchChange("favorite_connections", nextFavorites);
    }

    const order = storage.getConnectionOrder();
    if (order.includes(id)) {
      const nextOrder = order.filter((orderedId) => orderedId !== id);
      writeJSON("connection_order", nextOrder);
      dispatchChange("connection_order", nextOrder);
    }

    const groups = storage.getConnectionGroups();
    if (groups.some((group) => group.connectionIds.includes(id))) {
      const nextGroups = groups.map((group) => ({
        ...group,
        connectionIds: group.connectionIds.filter((memberId) => memberId !== id),
      }));
      writeJSON("connection_groups", nextGroups);
      dispatchChange("connection_groups", nextGroups);
    }

    // The SQL the user typed for this connection is still under its own key; nothing in the UI
    // can reach it once the connection is gone (#1448).
    removeWorkspaceTabs(id);
    remove(activeCatalogKey(id));
  },

  getFavoriteConnectionIds: (): string[] => {
    return readJSON<string[]>("favorite_connections") ?? [];
  },

  /** Flips the connection's favorite state and returns the updated id list. */
  toggleFavoriteConnection: (id: string): string[] => {
    const current = storage.getFavoriteConnectionIds();
    const next = current.includes(id) ? current.filter((favId) => favId !== id) : [...current, id];
    writeJSON("favorite_connections", next);
    dispatchChange("favorite_connections", next);
    return next;
  },

  getConnectionOrder: (): string[] => {
    return readJSON<string[]>("connection_order") ?? [];
  },

  /** Replaces the persisted order wholesale — callers hand over the full id list they want. */
  setConnectionOrder: (order: string[]) => {
    writeJSON("connection_order", order);
    dispatchChange("connection_order", order);
  },

  getConnectionGroups: (): ConnectionGroup[] => {
    return readJSON<ConnectionGroup[]>("connection_groups") ?? [];
  },

  /** Replaces the persisted groups wholesale — callers hand over the full ordered list. */
  setConnectionGroups: (groups: ConnectionGroup[]) => {
    writeJSON("connection_groups", groups);
    dispatchChange("connection_groups", groups);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // History
  // ═══════════════════════════════════════════════════════════════════════════

  getHistory: (): QueryHistoryItem[] => {
    const data = readJSON<QueryHistoryItem[]>("history");
    if (!data) return [];
    return reviveDates(data, "executedAt");
  },

  addToHistory: (item: QueryHistoryItem) => {
    const history = storage.getHistory();
    const newHistory = [item, ...history].slice(0, MAX_HISTORY_ITEMS);
    writeJSON("history", newHistory);
    dispatchChange("history", newHistory);
  },

  clearHistory: () => {
    writeJSON("history", []);
    dispatchChange("history", []);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Saved Queries
  // ═══════════════════════════════════════════════════════════════════════════

  getSavedQueries: (): SavedQuery[] => {
    const data = readJSON<SavedQuery[]>("saved_queries");
    if (!data) return [];
    return reviveDates(data, "createdAt", "updatedAt");
  },

  saveQuery: (query: SavedQuery) => {
    const queries = storage.getSavedQueries();
    const existingIndex = queries.findIndex((q) => q.id === query.id);

    if (existingIndex > -1) {
      queries[existingIndex] = { ...query, updatedAt: new Date() };
    } else {
      queries.push({ ...query, createdAt: new Date(), updatedAt: new Date() });
    }

    writeJSON("saved_queries", queries);
    dispatchChange("saved_queries", queries);
  },

  deleteSavedQuery: (id: string) => {
    const queries = storage.getSavedQueries();
    const filtered = queries.filter((q) => q.id !== id);
    writeJSON("saved_queries", filtered);
    dispatchChange("saved_queries", filtered);
  },

  importSavedQueries: (incoming: readonly SavedQuery[]) => {
    const existing = storage.getSavedQueries();
    const ids = new Set(existing.map((query) => query.id));
    const added: SavedQuery[] = [];
    const collisions: string[] = [];
    for (const query of incoming) {
      if (ids.has(query.id)) {
        collisions.push(query.id);
      } else {
        ids.add(query.id);
        added.push(query);
      }
    }
    if (added.length > 0) {
      const merged = [...existing, ...added];
      if (!writeJSON("saved_queries", merged)) throw new Error("Could not save imported queries.");
      dispatchChange("saved_queries", merged);
    }
    return { imported: added.length, collisions };
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Schema Snapshots
  // ═══════════════════════════════════════════════════════════════════════════

  getSchemaSnapshots: (connectionId?: string): SchemaSnapshot[] => {
    const data = readJSON<SchemaSnapshot[]>("schema_snapshots");
    if (!data) return [];
    const snapshots = reviveDates(data, "createdAt");
    if (connectionId) {
      return snapshots.filter((s) => s.connectionId === connectionId);
    }
    return snapshots;
  },

  saveSchemaSnapshot: (snapshot: SchemaSnapshot) => {
    const snapshots = storage.getSchemaSnapshots();
    snapshots.push({ ...snapshot, createdAt: new Date() });
    const trimmed = snapshots.slice(-MAX_SNAPSHOTS);
    writeJSON("schema_snapshots", trimmed);
    dispatchChange("schema_snapshots", trimmed);
  },

  deleteSchemaSnapshot: (id: string) => {
    const snapshots = storage.getSchemaSnapshots();
    const filtered = snapshots.filter((s) => s.id !== id);
    writeJSON("schema_snapshots", filtered);
    dispatchChange("schema_snapshots", filtered);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Saved Charts
  // ═══════════════════════════════════════════════════════════════════════════

  getSavedCharts: (): SavedChartConfig[] => {
    const data = readJSON<SavedChartConfig[]>("saved_charts");
    if (!data) return [];
    return reviveDates(data, "createdAt");
  },

  saveChart: (chart: SavedChartConfig) => {
    const charts = storage.getSavedCharts();
    const existingIndex = charts.findIndex((c) => c.id === chart.id);
    if (existingIndex > -1) {
      charts[existingIndex] = chart;
    } else {
      charts.push({ ...chart, createdAt: new Date() });
    }
    writeJSON("saved_charts", charts);
    dispatchChange("saved_charts", charts);
  },

  deleteChart: (id: string) => {
    const charts = storage.getSavedCharts();
    const filtered = charts.filter((c) => c.id !== id);
    writeJSON("saved_charts", filtered);
    dispatchChange("saved_charts", filtered);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Active Connection ID
  // ═══════════════════════════════════════════════════════════════════════════

  getActiveConnectionId: (): string | null => {
    return readString("active_connection_id");
  },

  setActiveConnectionId: (id: string | null) => {
    if (typeof window === "undefined") return;
    if (id) {
      writeString("active_connection_id", id);
    } else {
      remove("active_connection_id");
    }
    dispatchChange("active_connection_id", id);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Active database of a server-level connection (#1530)
  // ═══════════════════════════════════════════════════════════════════════════

  getActiveCatalog: (connectionId: string): string | null => readString(activeCatalogKey(connectionId)),

  setActiveCatalog: (connectionId: string, catalog: string) => writeString(activeCatalogKey(connectionId), catalog),

  // ═══════════════════════════════════════════════════════════════════════════
  // Audit Log (consolidated from audit.ts)
  // ═══════════════════════════════════════════════════════════════════════════

  getAuditLog: (): AuditEvent[] => {
    const data = readJSON<AuditEvent[]>("audit_log");
    return data ?? [];
  },

  saveAuditLog: (events: AuditEvent[]) => {
    const trimmed = events.slice(-MAX_AUDIT_EVENTS);
    writeJSON("audit_log", trimmed);
    dispatchChange("audit_log", trimmed);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Masking Config (consolidated from data-masking.ts)
  // ═══════════════════════════════════════════════════════════════════════════

  getMaskingConfig: (): MaskingConfig => {
    const data = readJSON<MaskingConfig>("masking_config");
    if (!data) return DEFAULT_MASKING_CONFIG;

    // Merge with defaults to ensure new builtin patterns are included
    const builtinIds = new Set(DEFAULT_MASKING_CONFIG.patterns.filter((p) => p.isBuiltin).map((p) => p.id));
    const storedIds = new Set(data.patterns.map((p) => p.id));

    for (const defaultPattern of DEFAULT_MASKING_CONFIG.patterns) {
      if (defaultPattern.isBuiltin && !storedIds.has(defaultPattern.id)) {
        data.patterns.push(defaultPattern);
      }
    }

    if (!data.roleSettings) {
      data.roleSettings = DEFAULT_MASKING_CONFIG.roleSettings;
    }

    data.patterns = data.patterns.filter((p) => !p.isBuiltin || builtinIds.has(p.id) || !p.id.startsWith("builtin-"));

    return data;
  },

  saveMaskingConfig: (config: MaskingConfig) => {
    writeJSON("masking_config", config);
    dispatchChange("masking_config", config);
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // Threshold Config (consolidated from SecurityTab.tsx)
  // ═══════════════════════════════════════════════════════════════════════════

  getThresholdConfig: (): ThresholdConfig[] => {
    const data = readJSON<ThresholdConfig[]>("threshold_config");
    return data ?? DEFAULT_THRESHOLDS;
  },

  saveThresholdConfig: (thresholds: ThresholdConfig[]) => {
    writeJSON("threshold_config", thresholds);
    dispatchChange("threshold_config", thresholds);
  },
};
