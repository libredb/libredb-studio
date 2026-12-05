/**
 * A fake legacy provider, for the tests of a provider the legacy factory builds: the MCP server's (how many connects a
 * call makes, a held connect joined by concurrent calls, a failing connect, one provider per execution profile, a
 * legacy provider's raw failure redacted), the factory's, and the editor routes' and hooks' runs through the legacy
 * bridge (a query, a page, Test Connection, a reserved storage path). A test file mounts it on one legacy engine's provider module with one line at its
 * top, `mock.module(LEGACY_STAND_IN.module, fakeLegacyModule)`, so the build the legacy adapter's open
 * (src/lib/provider-host/legacy-adapter/open.ts) loads from that module through the generated legacy provider index
 * builds the fake for a connection of that engine's type, and its record, grants and catalog stay the engine's own. bun replaces a module for the whole process, and the test runner
 * runs each file in a process of its own (tests/run-tests.ts), so the mount reaches no other file.
 *
 * `LEGACY_STAND_IN` names the mount in one place: the engine id, its provider module, the module's provider class
 * export and its build export. The change that
 * moves that engine into a provider package names another legacy engine here, and the legacy adapter's deletion
 * deletes this helper with its users. A test reads the engine's id from `LEGACY_STAND_IN.type` and its display name
 * from its record, never a literal.
 *
 * The fake connects without a network. Its read and its editor run (`queryReadOnly` and `query`) answer what the test
 * states (`FakeLegacyProvider.answer`) and record each statement they were sent; a statement with no answer stated
 * throws, naming that, so a case that reads rows states them. Its labels are the SQL base provider's words for a table,
 * which the factory's declarations read beside its capabilities.
 * It prepares a statement as `SQLBaseProvider.prepareQuery` does, with the same core functions under the fake's type,
 * so Studio's paging and offset rule meet the core's own preparation. Its object tree is what the test states for the
 * connection's database (`FakeLegacyProvider.tree`): the object model its capabilities answer and what each tree read
 * answers, and a tree read of a database no test stated throws, naming it. Its health read answers a healthy record.
 * Its methods are plain prototype methods, so `countMethod`, `gateMethod` and `failNextCall` of
 * tests/helpers/mcp-fixtures.ts count, hold or fail them as they do a real provider's.
 */
import { createDatabaseProvider } from "@/lib/db/factory";
import type {
  Container,
  DatabaseObject,
  HealthInfo,
  ObjectDetail,
  PreparedQuery,
  ProviderCapabilities,
  ProviderLabels,
  QueryPrepareOptions,
} from "@/lib/db/types";
import { analyzeQuery, applyQueryLimit, DEFAULT_QUERY_LIMIT, MAX_UNLIMITED_ROWS } from "@/lib/db/utils/query-limiter";
import type { DatabaseType, QueryResult } from "@/lib/types";

/**
 * The legacy engine the fake is mounted on: its type id, its provider module, the module's provider class export, and
 * the build export the legacy provider index loads (`<ID>_LEGACY_PROVIDER`).
 */
export const LEGACY_STAND_IN = Object.freeze({
  type: "libredb" as DatabaseType,
  module: "@/lib/db/providers/embedded/libredb",
  exportName: "LibreDBProvider",
  buildName: "LIBREDB_LEGACY_PROVIDER",
});

/**
 * One database's object tree, as a test states it: the object model members the fake's capabilities answer, and the
 * containers, objects and details its tree reads answer. A container's parent and an object's container are its path
 * without the last segment; each read answers the stated entries in the order they are stated.
 */
export interface FakeLegacyTree {
  /** `ProviderCapabilities.containerLevels`; absent states none, so the root is the only container. */
  readonly containerLevels?: ProviderCapabilities["containerLevels"];
  readonly objectKinds: NonNullable<ProviderCapabilities["objectKinds"]>;
  readonly containers: readonly Container[];
  readonly objects: readonly DatabaseObject[];
  readonly details: readonly ObjectDetail[];
}

const samePath = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((segment, index) => segment === right[index]);

/** A legacy provider that connects without a network and answers the reads a test states. */
export class FakeLegacyProvider {
  /** What a read answers for the statement it was sent; set by the test, and unset again by `resetFakeLegacy`. */
  static answer: ((statement: string) => QueryResult) | null = null;
  /** Each statement a read was sent, in order. */
  static statements: string[] = [];
  /** The object tree of each database, by the connection's `database`; set by the test, emptied by `resetFakeLegacy`. */
  static tree: Record<string, FakeLegacyTree> = {};

  private connected = false;

  constructor(readonly config: { readonly type: DatabaseType; readonly database?: string }) {}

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

  /** Today's two members, and the stated tree's object model where the test stated one for this database. */
  getCapabilities(): Record<string, unknown> {
    const tree = FakeLegacyProvider.tree[this.config.database ?? ""];
    const model =
      tree === undefined
        ? {}
        : {
            objectKinds: tree.objectKinds,
            ...(tree.containerLevels === undefined ? {} : { containerLevels: tree.containerLevels }),
          };
    return { supportsResultPagination: true, queryLanguage: "sql", ...model };
  }

  /**
   * Prepares a statement as `SQLBaseProvider.prepareQuery` does, with the same core functions under the fake's type: a
   * statement the core reads as a SELECT gets the page the core's limiter writes, which keeps a statement's own LIMIT,
   * and any other statement is answered unpaged, so Studio refuses an offset on it.
   */
  prepareQuery(query: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const { limit = DEFAULT_QUERY_LIMIT, offset = 0, unlimited = false } = options;
    const effectiveLimit = unlimited ? MAX_UNLIMITED_ROWS : limit;
    if (analyzeQuery(query, this.type).type !== "SELECT") {
      return { query, wasLimited: false, limit: effectiveLimit, offset };
    }
    const limited = applyQueryLimit(query, effectiveLimit, offset, {}, this.type);
    return { query: limited.sql, wasLimited: limited.wasLimited, limit: effectiveLimit, offset };
  }

  /** A healthy record of a server with nothing running. */
  async getHealth(): Promise<HealthInfo> {
    return { activeConnections: 1, databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] };
  }

  /** The stated containers under `parent`, the top level when it is absent. */
  async listContainers(parent?: readonly string[]): Promise<Container[]> {
    return this.statedTree("containers").containers.filter((entry) => samePath(entry.path.slice(0, -1), parent ?? []));
  }

  /** The stated objects of `kind` in `container`. */
  async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    return this.statedTree("list").objects.filter(
      (entry) => entry.kind === kind && samePath(entry.path.slice(0, -1), container),
    );
  }

  /**
   * @throws {Error} When the test stated no detail at `path`.
   */
  async describeObject(path: readonly string[]): Promise<ObjectDetail> {
    const detail = this.statedTree("describe").details.find((entry) => samePath(entry.path, path));
    if (detail === undefined) {
      throw new Error(
        `the fake legacy provider was asked a tree read no test stated: describe ${JSON.stringify(path)}`,
      );
    }
    return detail;
  }

  /**
   * @throws {Error} When the test stated no tree for this connection's database.
   */
  private statedTree(action: string): FakeLegacyTree {
    const database = this.config.database ?? "";
    const tree = FakeLegacyProvider.tree[database];
    if (tree === undefined) {
      throw new Error(`the fake legacy provider was asked a tree read no test stated: ${action} on ${database}`);
    }
    return tree;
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

  /**
   * The editor's run of a statement, as the legacy bridge sends it (its params, cancel id and scope are not read):
   * answered and recorded as `queryReadOnly` is.
   *
   * @throws {Error} When the test stated no answer.
   */
  async query(statement: string): Promise<QueryResult> {
    FakeLegacyProvider.statements.push(statement);
    if (FakeLegacyProvider.answer === null) {
      throw new Error(`the fake legacy provider was sent a statement with no answer stated: ${statement}`);
    }
    return FakeLegacyProvider.answer(statement);
  }

  /**
   * The SQL base provider's words for a table and its rows, which the factory's declarations read. Typed as a partial
   * set, so a file-local subclass may state only the words its case reads.
   */
  getLabels(): Partial<ProviderLabels> {
    return { ...FAKE_LEGACY_LABELS };
  }
}

/** The labels `FakeLegacyProvider.getLabels` answers: `SQLBaseProvider`'s table words, stated here. */
const FAKE_LEGACY_LABELS: ProviderLabels = Object.freeze({
  entityName: "Table",
  entityNamePlural: "Tables",
  rowName: "row",
  rowNamePlural: "rows",
  selectAction: "Select Top 50",
  generateAction: "Generate Query",
  analyzeAction: "Analyze Table",
  vacuumAction: "Vacuum Table",
  searchPlaceholder: "Search tables or columns...",
  analyzeGlobalLabel: "Run Analyze",
  analyzeGlobalTitle: "Update Statistics",
  analyzeGlobalDesc: "Updates the planner's statistics for all tables in the database to improve query optimization.",
  vacuumGlobalLabel: "Run Vacuum",
  vacuumGlobalTitle: "Reclaim Space",
  vacuumGlobalDesc: "Removes dead rows from tables and returns space to the operating system.",
});

/** The module the fake replaces `LEGACY_STAND_IN.module` with: its provider class is the fake, and its build builds it. */
export function fakeLegacyModule(): Record<string, unknown> {
  return {
    [LEGACY_STAND_IN.exportName]: FakeLegacyProvider,
    [LEGACY_STAND_IN.buildName]: (connection: { readonly type: DatabaseType }) => new FakeLegacyProvider(connection),
  };
}

/** Unsets the stated answer and tree and forgets the statements, for a file's `afterEach`. */
export function resetFakeLegacy(): void {
  FakeLegacyProvider.answer = null;
  FakeLegacyProvider.statements = [];
  FakeLegacyProvider.tree = {};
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
