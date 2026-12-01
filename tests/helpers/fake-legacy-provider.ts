/**
 * A fake legacy provider, for the MCP server's tests of a provider the legacy factory builds: how many connects a call
 * makes, a held connect joined by concurrent calls, a failing connect, one provider per execution profile, a legacy
 * provider's raw failure redacted. A test file mounts it on one legacy engine's provider module with one line at its
 * top, `mock.module(LEGACY_STAND_IN.module, fakeLegacyModule)`, so the legacy adapter's dynamic import of that module
 * (src/lib/provider-host/legacy-adapter/open.ts) builds the fake for a connection of that engine's type, and its
 * record, grants and catalog stay the engine's own. bun replaces a module for the whole process, and the test runner
 * runs each file in a process of its own (tests/run-tests.ts), so the mount reaches no other file.
 *
 * `LEGACY_STAND_IN` names the mount in one place: the engine id, its provider module and its export. The change that
 * moves that engine into a provider package names another legacy engine here, and the legacy adapter's deletion
 * deletes this helper with its users. A test reads the engine's id from `LEGACY_STAND_IN.type` and its display name
 * from its record, never a literal.
 *
 * The fake connects without a network. Its read answers what the test states (`FakeLegacyProvider.answer`) and records
 * each statement it was sent; a read with no answer stated throws, naming that, so a case that reads rows states them.
 * Its methods are plain prototype methods, so `countMethod`, `gateMethod` and `failNextCall` of
 * tests/helpers/mcp-fixtures.ts count, hold or fail them as they do a real provider's.
 */
import { createDatabaseProvider } from "@/lib/db/factory";
import type { PreparedQuery, QueryPrepareOptions } from "@/lib/db/types";
import type { DatabaseType, QueryResult } from "@/lib/types";

/** The legacy engine the fake is mounted on: its type id, its provider module, and the module's provider export. */
export const LEGACY_STAND_IN = Object.freeze({
  type: "postgres" as DatabaseType,
  module: "@/lib/db/providers/sql/postgres",
  exportName: "PostgresProvider",
});

/** A legacy provider that connects without a network and answers the reads a test states. */
export class FakeLegacyProvider {
  /** What a read answers for the statement it was sent; set by the test, and unset again by `resetFakeLegacy`. */
  static answer: ((statement: string) => QueryResult) | null = null;
  /** Each statement a read was sent, in order. */
  static statements: string[] = [];

  private connected = false;

  constructor(readonly config: { readonly type: DatabaseType }) {}

  get type(): DatabaseType {
    return this.config.type;
  }

  async connect(): Promise<void> {
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  hasRunsInFlight(): boolean {
    return false;
  }

  getCapabilities(): Record<string, unknown> {
    return { supportsResultPagination: true, queryLanguage: "sql" };
  }

  /**
   * Appends the page to a statement that starts with SELECT, as `LIMIT n` and, past the first row, `OFFSET m`, and
   * answers any other statement unpaged, as a SQL provider answers a statement it does not read as a SELECT
   * (`SQLBaseProvider.prepareQuery`), so Studio refuses an offset on it.
   */
  prepareQuery(query: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;
    if (!/^\s*select\b/i.test(query)) return { query, wasLimited: false, limit, offset };
    return {
      query: `${query} LIMIT ${limit}${offset > 0 ? ` OFFSET ${offset}` : ""}`,
      wasLimited: true,
      limit,
      offset,
    };
  }

  /**
   * @throws {Error} When the test stated no answer.
   */
  async queryReadOnly(statement: string): Promise<QueryResult> {
    FakeLegacyProvider.statements.push(statement);
    if (FakeLegacyProvider.answer === null) {
      throw new Error(`the fake legacy provider was sent a read with no answer stated: ${statement}`);
    }
    return FakeLegacyProvider.answer(statement);
  }
}

/** The module the fake replaces `LEGACY_STAND_IN.module` with: its provider export is the fake. */
export function fakeLegacyModule(): Record<string, unknown> {
  return { [LEGACY_STAND_IN.exportName]: FakeLegacyProvider };
}

/** Unsets the stated answer and forgets the statements, for a file's `afterEach`. */
export function resetFakeLegacy(): void {
  FakeLegacyProvider.answer = null;
  FakeLegacyProvider.statements = [];
}

/**
 * The provider the legacy factory builds for a connection of `LEGACY_STAND_IN.type`, disconnected again: a file's
 * case that its mount took reads it, so a mount that did not take fails by name rather than as a network attempt.
 */
export async function builtLegacyStandIn(): Promise<unknown> {
  const provider = await createDatabaseProvider({
    id: "fake-legacy-mount",
    name: "fake legacy mount",
    type: LEGACY_STAND_IN.type,
    host: "db.example.test",
    database: "app",
    createdAt: new Date(),
  });
  await provider.disconnect();
  return provider;
}
