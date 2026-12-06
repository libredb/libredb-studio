/**
 * A fake provider package session, for the tests of a session Studio opens through a provider package: the MCP
 * server's (how many opens a call makes, a held open joined by concurrent calls, a failing open, one session per
 * execution profile, a package's raw failure redacted), the factory's, and the editor routes' and hooks' runs (a query,
 * Test Connection, a reserved storage path). It is served through the host core as any package is: a file installs
 * the catalog `fakePackageCatalog` composes, the committed package `PACKAGE_STAND_IN.directory` with its function
 * table and its record, and with its implementation replaced by `FAKE_PACKAGE_IMPL`
 * (`servingCommittedPackageOver` in ./committed-package-catalog.ts), so the engine's record, grants and catalog entry
 * stay the package's own and only its session is the fake. A case that needs a record of its own states the change
 * (`fakePackageCatalog(change)`), which replaces the stand-in's record in that catalog (`withEngineRecord`). The host
 * core must be installed in the file's process, as every package open needs it.
 *
 * `PACKAGE_STAND_IN` names the stand-in in one place: the engine id and the repository package that serves it. It is
 * LibreDB, the last engine that moved into a provider package (#3182), whose package opens a file on the Studio server
 * and answers its statements whole. A test reads the engine's id from `PACKAGE_STAND_IN.type` and its display name
 * from its record, never a literal.
 *
 * The fake opens without a file or a network. Each open builds one `FakePackageProvider` and connects it, so
 * `countMethod`, `gateMethod` and `failNextCall` of tests/helpers/mcp-fixtures.ts count, hold or fail the package's
 * opens on its `connect`, as they did a legacy provider's. Its console execute answers what the test states
 * (`FakePackageProvider.answer`) through `queryReadOnly` for a read-only execute and `query` for any other, and records
 * each statement it was sent; a statement with no answer stated throws, naming that, so a case that reads rows states
 * them. It applies no page, as the LibreDB package applies none. Its object tree is what the test states for the
 * connection's database (`FakePackageProvider.tree`): what each tree read answers, and a tree read of a database no
 * test stated throws, naming it; the object model the reads are held to is the record's. Its health read answers a
 * healthy record.
 */
import type {
  Container,
  DatabaseObject,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  ObjectDetail,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { sparseRowsSource } from "@libredb/provider-sdk/calls";
import { openEngineOnce } from "@/lib/db/factory";
import { type EngineRecord, type ServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { teardownContractSession } from "@/lib/provider-host/core/contract-session";
import { openedSession } from "@/lib/provider-host/open-engine";
import type { ProviderExecutionContext } from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType, QueryResult } from "@/lib/types";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  type CommittedPackages,
  committedPackageOver,
  committedPackagesWithFunctions,
  servingCommittedPackageOver,
} from "./committed-package-catalog";
import { withEngineRecord } from "./package-catalog";

/** The engine id of the stand-in, a type id of the published union. */
const STAND_IN_TYPE: DatabaseType = "libredb";

/** The package engine the fake serves: its type id, and the directory of the repository package that declares it. */
export const PACKAGE_STAND_IN = Object.freeze({
  type: STAND_IN_TYPE,
  directory: "provider-libredb",
});

/**
 * One database's object tree, as a test states it: the containers, objects and details its tree reads answer. A
 * container's parent and an object's container are its path without the last segment; each read answers the stated
 * entries in the order they are stated.
 */
export interface FakePackageTree {
  readonly containers: readonly Container[];
  readonly objects: readonly DatabaseObject[];
  readonly details: readonly ObjectDetail[];
}

const samePath = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((segment, index) => segment === right[index]);

/** The fake's session: one per open, connected by the open and disconnected by the close. */
export class FakePackageProvider {
  /** What an execute answers for the statement it was sent; set by the test, and unset again by `resetFakePackage`. */
  static answer: ((statement: string) => QueryResult) | null = null;
  /** Each statement an execute was sent, in order. */
  static statements: string[] = [];
  /** The object tree of each database, by the connection's `database`; set by the test, emptied by `resetFakePackage`. */
  static tree: Record<string, FakePackageTree> = {};
  /** Each session an open built, in order; emptied by `resetFakePackage`. */
  static opened: FakePackageProvider[] = [];

  private connected = false;

  /**
   * @param database The connection's `database`, which keys the stated tree.
   * @param context What core decided for the open that built this session: the file it admitted, for an engine whose
   * record grants a local file, and the root of the state directory its record declares; each absent otherwise.
   */
  constructor(
    readonly database: string,
    readonly context: Pick<OpenContext, "admittedFile" | "stateDirectory"> = {},
  ) {}

  async connect(): Promise<void> {
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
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
        `the fake package session was asked a tree read no test stated: describe ${JSON.stringify(path)}`,
      );
    }
    return detail;
  }

  /**
   * @throws {Error} When the test stated no tree for this session's database.
   */
  private statedTree(action: string): FakePackageTree {
    const tree = FakePackageProvider.tree[this.database];
    if (tree === undefined) {
      throw new Error(`the fake package session was asked a tree read no test stated: ${action} on ${this.database}`);
    }
    return tree;
  }

  /**
   * A read-only execute: answered as the test states and recorded.
   *
   * @throws {Error} When the test stated no answer.
   */
  async queryReadOnly(statement: string): Promise<QueryResult> {
    FakePackageProvider.statements.push(statement);
    if (FakePackageProvider.answer === null) {
      throw new Error(`the fake package session was sent a read with no answer stated: ${statement}`);
    }
    return FakePackageProvider.answer(statement);
  }

  /**
   * Any other execute, the editor's run of a statement: answered and recorded as `queryReadOnly` is.
   *
   * @throws {Error} When the test stated no answer.
   */
  async query(statement: string): Promise<QueryResult> {
    FakePackageProvider.statements.push(statement);
    if (FakePackageProvider.answer === null) {
      throw new Error(`the fake package session was sent a statement with no answer stated: ${statement}`);
    }
    return FakePackageProvider.answer(statement);
  }
}

/**
 * A stated answer as the contract's one result: its fields as columns, each row's values in their order, as sparse
 * rows, so a field a row object lacks is a member the answered row lacks, as it was in the stated row.
 */
function executeAnswer(result: QueryResult): ExecuteAnswer {
  const fields = result.fields;
  return {
    results: [
      sparseRowsSource(
        fields.map((name) => ({ name })),
        result.rows.map((row) => fields.map((name) => (row as Record<string, unknown>)[name])),
        result.rowCount,
      ),
    ],
    warnings: [],
    executionTimeMs: result.executionTime,
    pageApplied: false,
  };
}

async function open(ctx: OpenContext): Promise<OpenAnswer<FakePackageProvider>> {
  const session = new FakePackageProvider(String(ctx.connection.database ?? ""), {
    ...(ctx.admittedFile === undefined ? {} : { admittedFile: ctx.admittedFile }),
    ...(ctx.stateDirectory === undefined ? {} : { stateDirectory: ctx.stateDirectory }),
  });
  FakePackageProvider.opened.push(session);
  await session.connect();
  return { handle: session };
}

async function execute(session: FakePackageProvider, request: ExecuteRequest): Promise<ExecuteAnswer> {
  const result =
    request.readOnly === undefined
      ? await session.query(request.statement)
      : await session.queryReadOnly(request.statement);
  return executeAnswer(result);
}

/**
 * @throws {Error} Naming the action, for a tree read the fake answers none of (`count`, `describeMany`).
 */
async function tree(session: FakePackageProvider, request: TreeRequest): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: await session.listContainers(request.parent) };
    case "list":
      return { objects: await session.listObjects(request.container, request.kind) };
    case "describe":
      return { detail: await session.describeObject(request.path) };
    default:
      throw new Error(`the fake package session answers no ${request.action} tree read`);
  }
}

/** The implementation the stand-in's record serves in `fakePackageCatalog`'s catalog. */
export const FAKE_PACKAGE_IMPL: ProviderImpl<FakePackageProvider> = Object.freeze({
  open,
  close: (session: FakePackageProvider) => session.disconnect(),
  health: (session: FakePackageProvider) => session.getHealth(),
  console: Object.freeze({ execute }),
  objects: Object.freeze({ tree }),
});

/**
 * The catalog serving the stand-in's committed package with its implementation replaced by `FAKE_PACKAGE_IMPL`, and,
 * where `change` is given, the stand-in's record replaced by the frozen record it answers for it.
 */
export async function fakePackageCatalog(change?: (engine: EngineRecord) => EngineRecord): Promise<ServerCatalog> {
  const catalog = await servingCommittedPackageOver(
    PACKAGE_STAND_IN.directory,
    FAKE_PACKAGE_IMPL as ProviderImpl<unknown>,
  );
  return change === undefined ? catalog : withEngineRecord(catalog, PACKAGE_STAND_IN.type, change);
}

/**
 * The stand-in's committed package with its implementation replaced by `FAKE_PACKAGE_IMPL`, admitted for a catalog a
 * fixture composes beside packages of its own (`admitSessionPackages`' `beside`), for a file that plants packages of
 * its own and reads the stand-in too.
 */
export function fakePackageBeside(): Promise<CommittedPackages> {
  return committedPackageOver(PACKAGE_STAND_IN.directory, FAKE_PACKAGE_IMPL as ProviderImpl<unknown>);
}

/**
 * `fakePackageCatalog`'s catalog with the committed packages under packages/<directory> served beside the stand-in,
 * each with its function table: a file whose cases read the stand-in and another packaged engine, such as a control
 * engine, in one catalog.
 */
export async function fakePackageCatalogBeside(...directories: readonly string[]): Promise<ServerCatalog> {
  const fake = await fakePackageBeside();
  const others = await committedPackagesWithFunctions(...directories);
  return composeServerCatalog(
    [...fake.admitted, ...others.admitted],
    [],
    others.withRows(fake.withRows(STUDIO_GRANT_REGISTER)),
  );
}

/** Unsets the stated answer and tree and forgets the statements and the opened sessions, for a file's `afterEach`. */
export function resetFakePackage(): void {
  FakePackageProvider.answer = null;
  FakePackageProvider.statements = [];
  FakePackageProvider.tree = {};
  FakePackageProvider.opened = [];
}

/**
 * What the factory's one open function (`openEngineOnce`) settles to for `connection` under `execution` through the
 * installed catalog: the fake session it built, closed again before this answers, or what the open threw when it
 * refused, so a case reads a refusal core made before any package was asked to open.
 *
 * @throws {Error} When the open succeeded without building a fake session: the installed catalog is not the fake's.
 */
export async function openedOrRefused(
  connection: DatabaseConnection,
  execution: ProviderExecutionContext = {},
): Promise<{ readonly session: FakePackageProvider } | { readonly refused: unknown }> {
  const before = FakePackageProvider.opened.length;
  const within = { deadline: Date.now() + 60_000, signal: new AbortController().signal };
  try {
    const opened = openedSession(
      await openEngineOnce(connection, servedEngineRecord(connection.type), execution, within, {}, 60_000),
    );
    await teardownContractSession(opened.session, opened.env, opened.socketEgress, undefined);
  } catch (error) {
    return { refused: error };
  }
  const session = FakePackageProvider.opened[before];
  if (session === undefined) throw new Error("the open built no fake session: its catalog is not the fake's");
  return { session };
}

/**
 * The session the factory's one open function opens for a connection of `PACKAGE_STAND_IN.type` through the
 * installed catalog, closed again: a file's case that its catalog took reads it, so a catalog that does not serve the
 * fake fails by name rather than as an open of a file.
 *
 * @throws {Error} When the open was refused, or built no fake session.
 */
export async function openedPackageStandIn(): Promise<FakePackageProvider> {
  const answer = await openedOrRefused({
    id: "fake-package-open",
    type: PACKAGE_STAND_IN.type,
    name: "fake package open",
    database: "app",
    createdAt: new Date(),
  });
  if ("refused" in answer) throw answer.refused;
  return answer.session;
}
