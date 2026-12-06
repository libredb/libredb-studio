/**
 * Unit tests for SQLBaseProvider
 * Uses a concrete TestSQLProvider to expose protected methods
 */

import { describe, test, expect } from "bun:test";
import { SQLBaseProvider } from "@/lib/db/providers/sql/sql-base";
import { plantedEngineId } from "../../helpers/generator-engine";
import type {
  DatabaseConnection,
  QueryResult,
  Container,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  HealthInfo,
  MaintenanceType,
  MaintenanceResult,
  ProviderOptions,
  DatabaseOverview,
  PerformanceMetrics,
  SlowQueryStats,
  ActiveSessionDetails,
  TableStats,
  IndexStats,
  StorageStats,
} from "@/lib/db/types";

// ============================================================================
// Concrete test provider
// ============================================================================

class TestSQLProvider extends SQLBaseProvider {
  constructor(config: DatabaseConnection, options: ProviderOptions = {}) {
    super(config, options);
  }

  async connect(): Promise<void> {
    this.setConnected(true);
  }
  async disconnect(): Promise<void> {
    this.setConnected(false);
  }
  async query(): Promise<QueryResult> {
    return { rows: [], fields: [], rowCount: 0, executionTime: 0 };
  }
  async listContainers(): Promise<Container[]> {
    return [];
  }
  async countObjects(): Promise<Record<string, KindCount>> {
    return {};
  }
  async listObjects(): Promise<DatabaseObject[]> {
    return [];
  }
  async describeObject(path: readonly string[]): Promise<ObjectDetail> {
    return { path, columns: [], indexes: [], foreignKeys: [] };
  }
  async describeObjects(): Promise<ObjectDetailBatch> {
    return { details: [] };
  }
  async getHealth(): Promise<HealthInfo> {
    return { activeConnections: 0, databaseSize: "0", cacheHitRatio: "0%", slowQueries: [], activeSessions: [] };
  }
  async runMaintenance(type: MaintenanceType, target?: string): Promise<MaintenanceResult> {
    void type;
    void target;
    return { success: true, executionTime: 0, message: "ok" };
  }
  async getOverview(): Promise<DatabaseOverview> {
    return {
      version: "",
      uptime: "",
      activeConnections: 0,
      maxConnections: 0,
      databaseSize: "",
      databaseSizeBytes: 0,
      tableCount: 0,
      indexCount: 0,
    };
  }
  async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    return { cacheHitRatio: 0 };
  }
  async getSlowQueries(): Promise<SlowQueryStats[]> {
    return [];
  }
  async getActiveSessions(): Promise<ActiveSessionDetails[]> {
    return [];
  }
  async getTableStats(): Promise<TableStats[]> {
    return [];
  }
  async getIndexStats(): Promise<IndexStats[]> {
    return [];
  }
  async getStorageStats(): Promise<StorageStats[]> {
    return [];
  }

  // Expose protected methods
  public callEscapeIdentifier(id: string): string {
    return this.escapeIdentifier(id);
  }
  public callBuildLimitClause(limit: number, offset?: number): string {
    return this.buildLimitClause(limit, offset);
  }
  public callGetInformationSchemaName(): string {
    return this.getInformationSchemaName();
  }
  public callGetDefaultSchema(): string {
    return this.getDefaultSchema();
  }
  public callIsReadOnlyQuery(sql: string): boolean {
    return this.isReadOnlyQuery(sql);
  }
  public callIsSchemaModifyingQuery(sql: string): boolean {
    return this.isSchemaModifyingQuery(sql);
  }
}

// ============================================================================
// Helpers
// ============================================================================

function makeConfig(type: DatabaseConnection["type"], overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "test-1",
    name: "Test DB",
    type,
    host: "localhost",
    port: 5432,
    database: "testdb",
    user: "testuser",
    password: "secret",
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

// ============================================================================
// Tests
// ============================================================================

describe("SQLBaseProvider", () => {
  // --------------------------------------------------------------------------
  // escapeIdentifier
  // --------------------------------------------------------------------------

  describe("escapeIdentifier()", () => {
    test("a legacy SQL engine wraps in double quotes", () => {
      const p = new TestSQLProvider(makeConfig("libredb"));
      expect(p.callEscapeIdentifier("users")).toBe('"users"');
    });

    test("an engine with no dialect branch wraps in double quotes", () => {
      const p = new TestSQLProvider(makeConfig(plantedEngineId() as DatabaseConnection["type"]));
      expect(p.callEscapeIdentifier("users")).toBe('"users"');
    });

    test("a legacy SQL engine escapes embedded double quotes", () => {
      const p = new TestSQLProvider(makeConfig("libredb"));
      expect(p.callEscapeIdentifier('my"table')).toBe('"my""table"');
    });
  });

  // --------------------------------------------------------------------------
  // buildLimitClause
  // --------------------------------------------------------------------------

  describe("buildLimitClause()", () => {
    test("builds LIMIT without offset", () => {
      const p = new TestSQLProvider(makeConfig("libredb"));
      expect(p.callBuildLimitClause(100)).toBe("LIMIT 100");
    });

    test("builds LIMIT OFFSET when offset > 0", () => {
      const p = new TestSQLProvider(makeConfig("libredb"));
      expect(p.callBuildLimitClause(50, 10)).toBe("LIMIT 50 OFFSET 10");
    });

    test("LIMIT only when offset is 0", () => {
      const p = new TestSQLProvider(makeConfig("libredb"));
      expect(p.callBuildLimitClause(50, 0)).toBe("LIMIT 50");
    });
  });

  // shouldEnableSSL, the cloud host list that turned TLS on, left with PostgreSQL, its last caller, for its provider
  // package (#3177), which keeps the list beside its own connection.

  // --------------------------------------------------------------------------
  // getInformationSchemaName
  // --------------------------------------------------------------------------

  describe("getInformationSchemaName()", () => {
    test("returns information_schema", () => {
      const p = new TestSQLProvider(makeConfig("libredb"));
      expect(p.callGetInformationSchemaName()).toBe("information_schema");
    });
  });

  // --------------------------------------------------------------------------
  // getDefaultSchema
  // --------------------------------------------------------------------------

  describe("getDefaultSchema()", () => {
    // PostgreSQL's `public`, the one default schema a legacy engine had, left with its move into its provider package
    // (#3177).
    test("an engine with no default schema returns an empty string", () => {
      const p = new TestSQLProvider(makeConfig(plantedEngineId() as DatabaseConnection["type"]));
      expect(p.callGetDefaultSchema()).toBe("");
    });
  });

  // --------------------------------------------------------------------------
  // isReadOnlyQuery
  // --------------------------------------------------------------------------

  // Each case run on a bundled engine's connection left with LibreDB's move into its provider package (#3182):
  // SQLBaseProvider reads a bundled engine's by-type rows, and no engine Studio bundles is left to read; the class goes
  // with the legacy machinery (backlog PP398).

  // --------------------------------------------------------------------------
  // isSchemaModifyingQuery
  // --------------------------------------------------------------------------

  // --------------------------------------------------------------------------
  // prepareQuery (override from SQLBaseProvider)
  // --------------------------------------------------------------------------
});
