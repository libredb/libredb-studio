// The child's request handlers: each reads its params at the edge, then calls the provider layer as the route it
// mirrors does (part 1, "The backend interface"). A provider-reaching step runs inside `answeringFor`, so its failure is
// answered with the connection's scrub, as the routes answer it: withheld when its text holds a credential of the
// connection, with its SQLSTATE otherwise. A failure of a provider package's call inside that step (its open, execute,
// cancel or tree read) is first answered as the routes answer it (`failedAs`), so it reaches the host as the error of
// the kind the package raised, not-sent for an open, in the words its record grants, and is logged once.
// The factory functions arrive as one parameter object, which main.ts fills with the real ones and the unit leg with
// fakes, so this module value-imports neither src/lib/db/factory.ts nor src/lib/api/test-connection.ts itself.
// Every engine the backend serves, an admitted provider package's, is opened through the
// factory's session openers and read through the entry they answer (`entryTreeTarget`, `entryConsoleTarget`), as the
// server's routes open and read it, and every fact of an engine is read from its record in the served catalog. A
// server-level connection's tree is read on its server session and routed by the catalog each address names first
// (`serverTreeTarget`), and a run naming a catalog runs on that catalog's session, as the server's routes do.
import { type CancellationToken, ErrorCodes, type MessageConnection, ResponseError } from "vscode-jsonrpc";
import { assertEditorFieldsOffered } from "@/lib/api/editor-provider";
import { cancelEditorRunOnEach, checkEditorQuery, openWithinBudget, runEditorQuery } from "@/lib/api/editor-query";
import { databaseErrorBody, internalErrorBody, withWithheldText } from "@/lib/api/error-body";
import { type ObjectTree, objectTree } from "@/lib/api/object-tree";
import { type PackageCall, packageFailureAnswer } from "@/lib/api/package-errors";
import {
  entryConsoleTarget,
  entryTreeTarget,
  type RaisedBy,
  recordingRaised,
  serverTreeTarget,
  type TreeTarget,
} from "@/lib/api/session-target";
import { pageOptionError } from "@/lib/api/page-probe";
import { gateRun, type RunGateAnswerBody, type RunGateRequest } from "@/lib/api/run-confirmation";
import { runConfirmationIssuerForProcess } from "@/lib/api/run-confirmation-token";
import type { testConnection } from "@/lib/api/test-connection";
import { parsePaste } from "@/lib/connection-string-parser";
import { readServedPaste } from "@/lib/api/connection-paste";
import {
  assertCatalogServed,
  catalogServerLevel,
  catalogSessionConnection,
  connectionObjectModel,
  servesCatalogSessions,
} from "@/lib/db/catalog-scope";
import { recordCapabilities, sessionRunControls, withSessionRunControls } from "@/lib/db/client-capabilities";
import { servedPasteRows } from "@/lib/db/connection-string";
import {
  errorRecord,
  type ProviderTextScrub,
  type ProviderWords,
  providerTextScrub,
  scrubKindCounts,
  scrubObjectDetail,
  withheldProviderError,
} from "@/lib/db/operations/provider-text";
import { type EngineRecord, servedEngineRecord, servedEngines, servedPackage } from "@/lib/db/server-catalog";
import type {
  CachedSession,
  clearProviderCache,
  enabledProviderTypes,
  findCachedCatalogEntries,
  getOrCreateCatalogSession,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateServerSession,
} from "@/lib/db/factory";
import { findKind, kindHasColumns } from "@/lib/db/object-kinds";
import type {
  Container,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ProviderCapabilities,
  ProviderLabels,
  QueryPrepareOptions,
} from "@/lib/db/types";
import { noGrammarDefect } from "@/lib/editor/statement-analysis";
import { servedEditorLanguageOf } from "@/lib/catalog/served-editor-language";
import { HostDefectError } from "@/lib/provider-host/access";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { isRequestReadRangeList, writePackageRequest } from "@/lib/provider-host/dialect-requests";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { GeneratorRefusedError, requestWrittenOnServer } from "@/lib/db/query-generators";
import { generateTableQuery } from "@/lib/query-generators";
import { type SqlSpanGrammar, spanGrammarOf } from "@/lib/sql/spans";
import { type RunTarget, runnableTarget } from "@/lib/sql/run-target";
import type { ColumnSchema, DatabaseConnection } from "@/lib/types";
import {
  type BackendErrorCode,
  type BackendErrorData,
  type CancelResult,
  type EngineCatalog,
  EXIT_NOTIFICATION,
  type InitializeResult,
  METHODS,
  type OpenResult,
  type PastedConnection,
  type Posture,
  PROTOCOL_VERSION,
  type QueryPage,
  type RunTargetResult,
  type SelectStatementResult,
  type TestConnectionResult,
} from "../protocol";
import { engineCatalog } from "./engine-catalog";
import { checkLocalFile } from "./local-file";
import { ConnectionRegistry, notOpenSentence, type OpenRecord } from "./registry";

/** The factory functions the handlers call, as one object. */
export interface BackendFactory {
  /** The editor's session of any served engine: what the open, query/run and query/cancel read on. */
  getOrCreateEditorSession: typeof getOrCreateEditorSession;
  /** The tree calls' session of any served engine, the connection's metadata session. */
  getOrCreateMetadataSession: typeof getOrCreateMetadataSession;
  /** The tree calls' session of a server-level connection, on which its databases are listed. */
  getOrCreateServerSession: typeof getOrCreateServerSession;
  /** The session of one database of a server-level connection: the tree calls and query/run naming that database. */
  getOrCreateCatalogSession: typeof getOrCreateCatalogSession;
  /** The cached catalog sessions of a server-level connection under its editor session's frame: query/cancel's. */
  findCachedCatalogEntries: typeof findCachedCatalogEntries;
  /** Never a scope: the child serves one person's process (part 1). */
  removeProvider(connectionId: string): Promise<void>;
  clearProviderCache: typeof clearProviderCache;
  enabledProviderTypes: typeof enabledProviderTypes;
  testConnection: typeof testConnection;
}

/** What initialize reads off the process the child runs in, and the Node floor of the root package.json. */
export interface BackendRuntime {
  versions: NodeJS.ProcessVersions;
  platform: string;
  arch: string;
  nodeFloor: string;
}

/** The route label a test connection is logged under. */
export const TEST_ROUTE = "vscode/connection/test";
/** The route label a failed cancel of a run is logged under. */
export const RUN_ROUTE = "vscode/query/run";
/** The route label a cancel's failures, and a failure after a cancel stopped waiting, are logged under. */
const CANCEL_ROUTE = "vscode/query/cancel";
/** The route label a failure of connection/open's open is logged under. */
const OPEN_ROUTE = "vscode/connection/open";
/** The route label a failure of query/target's open is logged under. */
const TARGET_ROUTE = "vscode/query/target";

/** The user the run gate's advisory warning names for this child: it serves one VS Code window and has no login. */
export const RUN_CONFIRMATION_USER = "vscode-extension";

/** Params the child cannot read: InvalidParams, naming the field, with no data. */
export function invalidParams(message: string): ResponseError<void> {
  return new ResponseError<void>(ErrorCodes.InvalidParams, message);
}

/** A refusal of the extension's own, with an HTTP status as its code and a BackendErrorCode as data.code. */
export function refusal(status: number, code: BackendErrorCode, message: string): ResponseError<BackendErrorData> {
  return new ResponseError<BackendErrorData>(status, message, { code });
}

/**
 * The span grammar connection/open answers for `engine`, what the Results view reads a result's order under: the
 * lexical facts (`spanGrammarOf`) of the record's own grammar, `engine.statementGrammar`, where its grants say a
 * register row reviewed that grammar (`grants.reviewedGrammar`), and null otherwise, so the webview is never handed a
 * grammar no row reviewed and the grid makes no claim about order there (part b of #2675). A package engine's grammar is
 * the one its manifest declares, reviewed only where its register row names the grammar's digest.
 */
export function openAnswerSpanGrammar(engine: EngineRecord): SqlSpanGrammar | null {
  const grammar = engine.statementGrammar;
  return engine.grants.reviewedGrammar && grammar !== null ? spanGrammarOf(grammar) : null;
}

/**
 * The capabilities and labels a handler reads of an opened connection of `engine`: the record's own,
 * `recordCapabilities` of the object model the connection answers (`connectionObjectModel`: the declared session
 * model, with the engine's server level above its levels on a server-level connection), its calls and maintenance, catalog
 * sessions where the connection serves them (`servesCatalogSessions`), and the labels its presentation declares, null
 * where it declares none, as provider-meta answers a package's engine.
 *
 * Where `editorEntry`, the connection's editor session the caller just opened, is handed, the capabilities carry that
 * session's own run controls (`sessionRunControls`), its cancel offer, its blocking claim and the plan its open
 * stated, laid over the record's (`withSessionRunControls`), as provider-meta answers them once the session is open.
 * connection/open hands it; runTarget and selectStatement do not, since they read only the statement terminator, the
 * editor language and the preview projection.
 */
function declarationsOf(
  connection: DatabaseConnection,
  engine: EngineRecord,
  editorEntry?: CachedSession,
): { capabilities: ProviderCapabilities & { supportsQueryCancel: boolean }; labels: ProviderLabels | null } {
  const declared = {
    ...recordCapabilities(engine, connectionObjectModel(engine, connection), servedPackage(engine).session),
    ...(servesCatalogSessions(engine, connection) ? { catalogSessions: true as const } : {}),
  };
  const capabilities =
    editorEntry === undefined
      ? declared
      : withSessionRunControls(
          declared,
          sessionRunControls(entryConsoleTarget(editorEntry, connection).session, engine),
        );
  return {
    capabilities: { ...capabilities, supportsQueryCancel: capabilities.supportsQueryCancel === true },
    labels: engine.presentation?.labels ?? null,
  };
}

const FLOOR = /^>=(\d+)\.(\d+)\.(\d+)$/;

/** Whether the Node version `found` is at or above `floor`, which must be the `>=X.Y.Z` form of engines.node. */
export function nodeMeetsFloor(found: string, floor: string): boolean {
  const match = FLOOR.exec(floor);
  if (match === null) {
    throw new Error(`engines.node is "${floor}"; the backend's floor check reads only the ">=X.Y.Z" form.`);
  }
  const needed = match.slice(1).map(Number);
  const have = found.split(".").map(Number);
  const first = needed.findIndex((part, index) => have[index] !== part);
  return first === -1 || have[first] > needed[first];
}

export interface BackendHandlers {
  initialize(params: unknown): InitializeResult;
  testConnection(params: unknown): Promise<TestConnectionResult>;
  openConnection(params: unknown): Promise<OpenResult>;
  closeConnection(params: unknown): Promise<null>;
  listContainers(params: unknown, token: CancellationToken): Promise<readonly Container[]>;
  countObjects(params: unknown, token: CancellationToken): Promise<Record<string, KindCount>>;
  listObjects(params: unknown, token: CancellationToken): Promise<readonly DatabaseObject[]>;
  describeObject(params: unknown, token: CancellationToken): Promise<ObjectDetail>;
  runQuery(params: unknown, token: CancellationToken): Promise<QueryPage>;
  cancelQuery(params: unknown, token: CancellationToken): Promise<CancelResult>;
  shutdown(): Promise<null>;
  listEngines(params: unknown): EngineCatalog;
  parsePastedConnection(params: unknown): PastedConnection;
  selectStatement(params: unknown, token: CancellationToken): Promise<SelectStatementResult>;
  runTarget(params: unknown): Promise<RunTargetResult>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** An object with no own key, and not an array: what engines/list takes. */
function isEmptyObject(value: unknown): boolean {
  return isObject(value) && !Array.isArray(value) && Object.keys(value).length === 0;
}

/** The field `name` of a params object, or undefined when the params are not an object. */
function fieldOf(params: unknown, name: string): unknown {
  return isObject(params) ? params[name] : undefined;
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "") throw invalidParams(`${field} must be a non-empty string`);
  return value;
}

function aString(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalidParams(`${field} must be a string`);
  return value;
}

function stringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((part) => typeof part === "string")) {
    throw invalidParams(`${field} must be an array of strings`);
  }
  return value;
}

function anInteger(value: unknown, field: string): number {
  if (!Number.isInteger(value)) throw invalidParams(`${field} must be an integer`);
  return value as number;
}

/** The object of objects/selectStatement: the fields the generator addresses it by, checked; the rest as sent. */
function databaseObjectOf(value: unknown): DatabaseObject {
  if (!isObject(value)) throw invalidParams("object must be an object");
  stringArray(value.path, "object.path");
  aString(value.kind, "object.kind");
  aString(value.name, "object.name");
  // The other fields (readRanges among them) are the provider's and the generator's to read, as they are on the web.
  return value as unknown as DatabaseObject;
}

/** The catalog field of query/run and query/target: absent, or a non-empty string. */
function catalogOf(params: unknown): string | undefined {
  const catalog = fieldOf(params, "catalog");
  return catalog === undefined ? undefined : nonEmptyString(catalog, "catalog");
}

/**
 * The run gate's answer as the JSON-RPC error the route's answer would be: the route's status as the code and its
 * sentence; a body with a code carries it as data.code, a 428's offer beside it; a body without one carries no data.
 */
function gateAnswerError(status: number, body: RunGateAnswerBody): ResponseError<BackendErrorData | void> {
  if (body.code === undefined) return new ResponseError<void>(status, body.error);
  return new ResponseError<BackendErrorData>(status, body.error, {
    code: body.code,
    ...(body.confirmation !== undefined && { confirmation: body.confirmation }),
  });
}

/** The connectionId every request after connection/open names its connection by. */
function connectionIdOf(params: unknown): string {
  return nonEmptyString(fieldOf(params, "connectionId"), "connectionId");
}

/** The connection and posture of a connection/test or connection/open, revived and with the posture made explicit. */
function readConnectionParams(params: unknown): OpenRecord {
  const wire = fieldOf(params, "connection");
  if (!isObject(wire)) throw invalidParams("connection must be an object");
  nonEmptyString(wire.id, "connection.id");
  aString(wire.type, "connection.type");
  const createdAt = new Date(typeof wire.createdAt === "string" ? wire.createdAt : Number.NaN);
  if (Number.isNaN(createdAt.getTime())) throw invalidParams("connection.createdAt must be an ISO date string");
  const allowExternalFileAccess = fieldOf(fieldOf(params, "posture"), "allowExternalFileAccess");
  if (typeof allowExternalFileAccess !== "boolean") {
    throw invalidParams("posture.allowExternalFileAccess must be a boolean");
  }
  // The other fields are the provider's to check, as they are behind the routes.
  const connection = { ...wire, createdAt } as unknown as DatabaseConnection;
  return { connection, posture: { allowExternalFileAccess } };
}

/**
 * Runs `read` with a signal the request's cancellation aborts, as a dropped browser request is a route's caller going
 * away: a token already cancelled aborts it at once, so the host core's tree call refuses the read before it is made.
 * The token's listener is disposed once `read` answered or failed. The tree calls pass the signal to `objectTree`.
 */
async function underCancellation<T>(token: CancellationToken, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const listener = token.onCancellationRequested(() => controller.abort());
  if (token.isCancellationRequested) controller.abort();
  try {
    return await read(controller.signal);
  } finally {
    listener.dispose();
  }
}

/**
 * Runs `work`, a handler's provider-reaching step on `connection`, and answers every failure of it as `toResponseError`
 * answers it with the connection's scrub (core's scrub, `providerTextScrub(connection, "any")`): the error's own status,
 * code, kind, outcome and retryable, with its texts replaced when they hold a credential of the connection and its
 * SQLSTATE beside them when they do not. A `ResponseError` of the child's own is rethrown as it is. A provider
 * package's failure reaches it already answered by `failedAs`, as the routes answer it before `createErrorResponse`.
 */
async function answeringFor<T>(connection: DatabaseConnection, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ResponseError) throw error;
    throw toResponseError(error, providerTextScrub(connection, "any"));
  }
}

export function createHandlers(
  factory: BackendFactory,
  runtime: BackendRuntime,
  registry: ConnectionRegistry = new ConnectionRegistry(),
): BackendHandlers {
  // The run confirmation's issuer: this child's own secret and session, drawn once and held only in its memory, so a
  // token from another child or from before a restart is not verifiable (docs/VSCODE_EXTENSION.md section 7).
  const issuer = runConfirmationIssuerForProcess(RUN_CONFIRMATION_USER);
  /**
   * The run gate's request for a statement on an open record, with the server catalog's record of its engine, as the
   * query route builds it for one statement.
   */
  const gateRequest = (
    record: OpenRecord,
    engine: EngineRecord,
    catalog: string | undefined,
    sql: string,
    confirmation: unknown,
  ) =>
    ({
      route: RUN_ROUTE,
      issuer,
      connection: record.connection,
      engine,
      catalog,
      sql,
      params: undefined,
      confirmation,
      explain: false,
    }) satisfies RunGateRequest;

  /** The record connection/open stored for this id, or the CONNECTION_NOT_OPEN refusal the host reopens on. */
  const openRecord = (connectionId: string): OpenRecord => {
    const record = registry.get(connectionId);
    if (record === undefined) {
      throw refusal(404, "CONNECTION_NOT_OPEN", notOpenSentence(connectionId));
    }
    return record;
  };

  // A type the channel leaves out gets the factory's own "not available" refusal, so the extension's file rules run
  // only on an enabled one.
  const checkEnabledLocalFile = (connection: DatabaseConnection, posture: Posture): void => {
    const enabled = factory.enabledProviderTypes();
    if (enabled === null || enabled.includes(connection.type)) checkLocalFile(connection, posture);
  };

  // The served catalog's record of an open record's engine, read at each call.
  const engineOf = (record: OpenRecord) => servedEngineRecord(record.connection.type);
  // The editor's session of an open record, as the query route resolves it: the cached entry, or a new one opened
  // from the record after the idle sweep closed the old one. Engine-shape checks of a path stay with the engine.
  const editorEntryOf = (record: OpenRecord, wait?: OpenWait) =>
    factory.getOrCreateEditorSession(record.connection, engineOf(record), record.posture, wait);
  // The target the four tree calls and selectStatement's describe read on, as the six tree routes resolve theirs
  // (`metadataTreeTarget` in src/lib/api/editor-provider.ts): the connection's metadata session, beside the editor's,
  // so a tree call never waits for the editor's statements, except on a connection that serves one session, whose tree
  // reads on the editor's. On a server-level connection
  // (`servesCatalogSessions`) it is the server session's, which lists the databases, with every read below them routed
  // to the session of the database its address names first (`serverTreeTarget`), admitted on that listing first.
  const treeTargetOf = async (record: OpenRecord): Promise<TreeTarget> => {
    const engine = engineOf(record);
    const { connection, posture } = record;
    const level = catalogServerLevel(engine, connection);
    if (level === null) {
      return entryTreeTarget(await factory.getOrCreateMetadataSession(connection, engine, posture), connection);
    }
    const entries = {
      level,
      server: await factory.getOrCreateServerSession(connection, engine, posture),
      openCatalog: (catalog: string) => factory.getOrCreateCatalogSession(connection, engine, posture, catalog),
    };
    return serverTreeTarget(entries, connection, engine);
  };
  /**
   * Answers `error`, a failure of the `call` of an open record's engine, as the routes answer it (`packageFailureAnswer`
   * in src/lib/api/package-errors.ts): Studio's own as raised; a
   * provider package's logged once under `route`, its words through the connection's scrub,
   * and answered as a fresh error of the kind it raised as data or else as Studio's answer of the call, not-sent for an
   * open, in Studio's sentence naming its code where no register row grants the engine its own words. `answeringFor`
   * then answers the error it throws, which carries no log line of its own.
   */
  const failedAs =
    (record: OpenRecord, call: PackageCall, route: string) =>
    (error: unknown): never => {
      throw packageFailureAnswer(engineOf(record), call, error, providerTextScrub(record.connection, "any"), route);
    };
  // The tree calls' target of an open record, a failure of its open answered as the open's.
  const openTreeTarget = (record: OpenRecord, route: string) =>
    treeTargetOf(record).catch(failedAs(record, "open", route));
  /**
   * `read` on the object tree of `target`, the tree calls' target of an open record, as the object routes read it
   * (`readRun` in src/lib/api/object-route.ts): a value the session's own tree function raised (`recordingRaised`) or a
   * host defect, whose refusals name whose defect it is, is answered as the tree read's (`failedAs`), and a failed open
   * of a server-level connection's catalog session as the open's; any other failure, such as the host core's own
   * timeout or cancel, is Studio's own and answered as raised.
   */
  const readTree = async <T>(
    record: OpenRecord,
    target: TreeTarget,
    signal: AbortSignal,
    route: string,
    read: (tree: ObjectTree) => Promise<T>,
  ): Promise<T> => {
    const raised = new Map<unknown, RaisedBy>();
    try {
      return await read(objectTree(recordingRaised(target, raised), signal, route));
    } catch (error) {
      const raisedBy = raised.get(error);
      if (raisedBy === "open") failedAs(record, "open", route)(error);
      if (raisedBy !== undefined || error instanceof HostDefectError) failedAs(record, "tree read", route)(error);
      throw error;
    }
  };
  // `read` on the tree of an open record's tree target, opened first.
  const treeOf = async <T>(
    record: OpenRecord,
    signal: AbortSignal,
    route: string,
    read: (tree: ObjectTree) => Promise<T>,
  ): Promise<T> => readTree(record, await openTreeTarget(record, route), signal, route, read);
  // How the provider's sentences in a tree answer reach the host, as the object routes answer them: through the
  // connection's scrub, by the engine record's grant of its own words (`providerSentence`), under the method's name.
  const treeWords = (record: OpenRecord, route: string): ProviderWords => ({
    scrub: providerTextScrub(record.connection, "any"),
    ownWords: servedEngineRecord(record.connection.type).grants.ownWords,
    route,
  });

  // Each id's connection/open and connection/close run one at a time, in the order they arrived: a second open finds
  // the first one's provider and record, and a close never runs beside an open of the same id. The factory also
  // shares one open in flight per cache key, which keeps its cache whole; this keeps the child's own records in order.
  const turns = new Map<string, Promise<void>>();
  const inTurn = <T>(connectionId: string, step: () => Promise<T>): Promise<T> => {
    const run = (turns.get(connectionId) ?? Promise.resolve()).then(step);
    const done = run.then(
      () => undefined,
      () => undefined,
    );
    turns.set(connectionId, done);
    void done.then(() => {
      if (turns.get(connectionId) === done) turns.delete(connectionId);
    });
    return run;
  };

  return {
    initialize(params) {
      const protocolVersion = fieldOf(params, "protocolVersion");
      if (typeof protocolVersion !== "number") throw invalidParams("protocolVersion must be a number");
      if (protocolVersion !== PROTOCOL_VERSION) {
        throw refusal(
          500,
          "PROTOCOL_MISMATCH",
          `The LibreDB backend speaks protocol version ${PROTOCOL_VERSION}, but the extension sent version ${protocolVersion}. Reinstall the LibreDB extension.`,
        );
      }
      const { versions, platform, arch, nodeFloor } = runtime;
      if (!nodeMeetsFloor(versions.node, nodeFloor)) {
        throw refusal(
          500,
          "RUNTIME_UNSUPPORTED",
          `The LibreDB backend needs Node ${nodeFloor.slice(2)} or later and was started on Node ${versions.node}.`,
        );
      }
      return {
        protocolVersion: PROTOCOL_VERSION,
        runtime: {
          node: versions.node,
          electron: versions.electron ?? null,
          modules: versions.modules,
          platform,
          arch,
        },
        enabledProviders: factory.enabledProviderTypes(),
      };
    },

    // The core bounds the whole test by its own deadline, the engine's connect budget: at
    // it the core answers a ConnectionError naming the budget, closes a one-shot tunnel at once and
    // the provider it built once the driver's connect settles. The engine's record is the one the catalog this child's
    // admission installed holds. The record of a failure the core logged already goes unread: this answer
    // (`toResponseError`) writes no log line of its own.
    async testConnection(params) {
      const { connection, posture } = readConnectionParams(params);
      checkEnabledLocalFile(connection, posture);
      return await answeringFor(connection, () =>
        factory.testConnection(connection, servedEngineRecord(connection.type), posture, TEST_ROUTE, { logged: false }),
      );
    },

    async openConnection(params) {
      const record = readConnectionParams(params);
      checkEnabledLocalFile(record.connection, record.posture);
      const { id } = record.connection;
      return await answeringFor(record.connection, () =>
        inTurn(id, async () => {
          // An edited connection closes its old pool now rather than at the idle sweep.
          if (registry.differs(record)) {
            registry.delete(id);
            await factory.removeProvider(id);
          }
          const engine = engineOf(record);
          const editorEntry = await editorEntryOf(record).catch(failedAs(record, "open", OPEN_ROUTE));
          registry.set(record);
          const { capabilities, labels } = declarationsOf(record.connection, engine, editorEntry);
          return {
            description: {
              capabilities,
              labels,
              editorLanguage: servedEditorLanguageOf(engine),
              // The engine's record's execution UI facts, as the browser reads them (`executionUiOf`).
              commitKeyword: engine.client.editor.executionUi.commitKeyword,
              spanGrammar: openAnswerSpanGrammar(engine),
            },
          };
        }),
      );
    },

    async closeConnection(params) {
      const connectionId = connectionIdOf(params);
      return await inTurn(connectionId, async () => {
        registry.delete(connectionId);
        await factory.removeProvider(connectionId);
        return null;
      });
    },

    // The four tree calls read through the host core's tree call (`objectTree`), as the object routes do, each under
    // its own deadline and the request's cancellation.
    async listContainers(params, token) {
      const connectionId = connectionIdOf(params);
      const parent = fieldOf(params, "parent");
      const path = parent === undefined ? undefined : stringArray(parent, "parent");
      const record = openRecord(connectionId);
      return await underCancellation(token, (signal) =>
        answeringFor(record.connection, async () =>
          treeOf(record, signal, METHODS.listContainers, (tree) => tree.listContainers(path)),
        ),
      );
    },

    async countObjects(params, token) {
      const connectionId = connectionIdOf(params);
      const container = stringArray(fieldOf(params, "container"), "container");
      const record = openRecord(connectionId);
      // The counts' `unavailable` and `sampledFrom` sentences are the provider's own words, answered as the object
      // routes answer them (`treeWords`).
      return await underCancellation(token, (signal) =>
        answeringFor(record.connection, async () =>
          scrubKindCounts(
            treeWords(record, METHODS.countObjects),
            await treeOf(record, signal, METHODS.countObjects, (tree) => tree.countObjects(container)),
          ),
        ),
      );
    },

    async listObjects(params, token) {
      const connectionId = connectionIdOf(params);
      const container = stringArray(fieldOf(params, "container"), "container");
      const kind = aString(fieldOf(params, "kind"), "kind");
      const record = openRecord(connectionId);
      return await underCancellation(token, (signal) =>
        answeringFor(record.connection, async () =>
          treeOf(record, signal, METHODS.listObjects, (tree) => tree.listObjects(container, kind)),
        ),
      );
    },

    async describeObject(params, token) {
      const connectionId = connectionIdOf(params);
      const path = stringArray(fieldOf(params, "path"), "path");
      const kind = aString(fieldOf(params, "kind"), "kind");
      const record = openRecord(connectionId);
      // The description's `indexes.unavailable` sentence is the provider's own words, answered as the object routes
      // answer it (`treeWords`).
      return await underCancellation(token, (signal) =>
        answeringFor(record.connection, async () =>
          scrubObjectDetail(
            treeWords(record, METHODS.describeObject),
            await treeOf(record, signal, METHODS.describeObject, (tree) => tree.describeObject(path, kind)),
          ),
        ),
      );
    },

    // The steps of POST /api/db/query for one statement, in its order (part 1, "What query/run re-does from the query
    // route"), through the same functions.
    async runQuery(params, token) {
      const connectionId = connectionIdOf(params);
      const queryId = nonEmptyString(fieldOf(params, "queryId"), "queryId");
      const statement = aString(fieldOf(params, "statement"), "statement");
      const catalog = catalogOf(params);
      const bounds = { limit: fieldOf(params, "limit"), offset: fieldOf(params, "offset") };
      // Its sentence names options.limit as the route's body does, so both channels word it once.
      const boundsError = pageOptionError(bounds);
      if (boundsError !== null) throw invalidParams(boundsError);
      // pageOptionError held each bound to a non-negative safe integer when present.
      const options = bounds as QueryPrepareOptions;

      const record = openRecord(connectionId);
      // The server catalog's record of the connection's engine, read once for the text bound, the run gate and the open.
      const engine = engineOf(record);
      // The bounds and the statement were read above, so what refuses here is the connection's statement timeout,
      // invalid params, or the console text bound the engine's statement language row states, which the route answers
      // 413 with no code.
      const refused = checkEditorQuery({
        statement,
        engine,
        options,
        queryTimeout: record.connection.queryTimeout,
      });
      if (refused !== null) {
        throw refused.status === 413 ? refusal(413, "TEXT_TOO_LARGE", refused.error) : invalidParams(refused.error);
      }
      // An editor statement or a catalog the record does not offer, as the query route refuses it: not-sent, before the
      // gate and any open.
      await answeringFor(record.connection, async () =>
        assertEditorFieldsOffered(engine, {
          connection: record.connection,
          body: { catalog },
          explain: false,
          database: undefined,
          unlimited: false,
        }),
      );
      // The server's run gate, after the fields, the bounds and the text bound and before any provider, as the route
      // orders it: a request it answers builds no provider and runs nothing. A page read is classified like any run.
      const gate = await gateRun(gateRequest(record, engine, catalog, statement, fieldOf(params, "confirmation")));
      if (gate.kind === "answer") throw gateAnswerError(gate.status, gate.body);

      // A cancelled request is the caller going away, as a dropped browser request is the route's.
      const controller = new AbortController();
      const listener = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();
      try {
        return await answeringFor(record.connection, async () => {
          // The open waits within the engine's connect budget its record states, as the query route's does: the call
          // stops waiting when the wait ends, and the open goes on for the next call. The run reads the editor's session
          // of the record, or, naming a catalog on a server-level connection, that catalog's session
          // (`getOrCreateCatalogSession`, which admits the catalog on the server's listing first), as `editorTarget`
          // routes the query route's; a catalog on any other connection was refused before the open
          // (`assertEditorFieldsOffered`). A failure of the open is the open's, and any failure of the run the
          // execute's, as the query route answers them.
          // The catalog's connection names it at the server level the connection serves (`assertCatalogServed`).
          const target = await openWithinBudget(controller.signal, packageConnectBudget(engine), async (wait) => {
            if (catalog === undefined) return entryConsoleTarget(await editorEntryOf(record, wait), record.connection);
            const level = assertCatalogServed(engine, record.connection, catalog);
            return entryConsoleTarget(
              await factory.getOrCreateCatalogSession(record.connection, engine, record.posture, catalog, wait),
              catalogSessionConnection(level, record.connection, catalog),
            );
          }).catch(failedAs(record, "open", RUN_ROUTE));
          const { body, resultSetCount } = await runEditorQuery(target, {
            statement,
            options,
            queryId,
            signal: controller.signal,
            route: RUN_ROUTE,
            scrub: providerTextScrub(record.connection, "any"),
          }).catch(failedAs(record, "execute", RUN_ROUTE));
          return {
            ...body,
            ...(resultSetCount > 1 && { resultSetCount }),
            ...(gate.unconfirmed && { confirmation: "unconfirmed" as const }),
          };
        });
      } finally {
        listener.dispose();
      }
    },

    // As POST /api/db/cancel (`editorCancelTargets` in src/lib/api/editor-provider.ts): the editor's session of the
    // connection, then each catalog session of a server-level connection the cache holds under that session's frame,
    // since a run that named a catalog runs there; it opens no catalog session.
    async cancelQuery(params, token) {
      const connectionId = connectionIdOf(params);
      const queryId = nonEmptyString(fieldOf(params, "queryId"), "queryId");
      const record = openRecord(connectionId);
      // The request's cancellation is the caller going away, as a dropped browser request is the cancel route's: it
      // ends the wait for the provider's open and for the engine's answer, and a token already cancelled sends no cancel.
      const controller = new AbortController();
      const listener = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();
      try {
        return await answeringFor(record.connection, async () => {
          // A failure of the open is the open's, and any failure of the cancel the cancel's, as the cancel route answers
          // them.
          const editorEntry = await openWithinBudget(
            controller.signal,
            packageConnectBudget(engineOf(record)),
            (wait) => editorEntryOf(record, wait),
          ).catch(failedAs(record, "open", CANCEL_ROUTE));
          const targets = [
            entryConsoleTarget(editorEntry, record.connection),
            ...factory
              .findCachedCatalogEntries(editorEntry.connectionId, editorEntry.frame)
              .map(({ catalog, level, entry }) =>
                entryConsoleTarget(entry, catalogSessionConnection(level, record.connection, catalog)),
              ),
          ];
          // Through the provider host core's cancel call on each session in turn, bounded by its cleanup deadline and
          // the request's signal.
          const answer = await cancelEditorRunOnEach(targets, queryId, controller.signal, CANCEL_ROUTE).catch(
            failedAs(record, "cancel", CANCEL_ROUTE),
          );
          if (!answer.offered) {
            throw refusal(400, "CANCEL_UNSUPPORTED", "Query cancellation is not supported for this database type");
          }
          return { cancelled: answer.cancelled };
        });
      } finally {
        listener.dispose();
      }
    },

    // The dispatcher refuses every request from here on; this closes every pool the factory holds.
    async shutdown() {
      await factory.clearProviderCache();
      return null;
    },

    // No provider: the catalog this process serves, read at each call, and the enabled set the factory's refusal
    // reads keeps an engine out of the catalogue.
    listEngines(params) {
      if (!isEmptyObject(params)) throw invalidParams("engines/list takes an empty params object");
      return engineCatalog(servedEngines(), factory.enabledProviderTypes());
    },

    // No provider and no line: the text is a credential. It is read over the paste rows of the catalog this process
    // serves, read at each call (a provider package engine's declared URL form among them), and the label is the
    // served entry's display name. A row whose paste names a reader its provider package exports hands the text to
    // that reader in this process, as the web's POST /api/connections/paste hands it on Studio's server, through the
    // same reading (readServedPaste): the same bound, the same claims, a sentence quoting a secret field withheld, and
    // a refusal before the package is called answered as the paste's refusal in Studio's sentence.
    parsePastedConnection(params) {
      const text = aString(fieldOf(params, "text"), "text");
      const parsed = parsePaste(text, servedPasteRows(servedEngines().values()), (type, claimed) => {
        const read = readServedPaste(servedEngineRecord(type), claimed);
        return read.kind === "refused" ? { error: read.sentence } : read.answer;
      });
      return { parsed, label: parsed === null ? null : servedEngineRecord(parsed.type).client.displayName };
    },

    // What the web's tree click writes (handleTableClick), with the columns read only where the engine declares a
    // projection for a kind that has them (part 3, "Backend additions" 1), through the host core's tree call under the
    // request's cancellation. A package engine whose dialect row or SQL statement facts name request functions is
    // written by its package's function in this process (writePackageRequest), as the web's server writes it, from the
    // object's path, an empty list of columns, the object's readable pieces as sent and the open connection's read-only
    // mode: the backend holds no columns for the object, and the read above that would describe them runs only under a
    // previewProjection, which no provider manifest states, so a function that projects columns writes its no-columns
    // form here. The function's decline is answered as POST /api/db/objects/request answers it: 422
    // with Studio's fixed sentence.
    async selectStatement(params, token) {
      const connectionId = connectionIdOf(params);
      const object = databaseObjectOf(fieldOf(params, "object"));
      const record = openRecord(connectionId);
      const statementOf = (write: () => string) => {
        try {
          return { statement: write() };
        } catch (error) {
          throw refusal(500, "INTERNAL_ERROR", (error as Error).message);
        }
      };
      // The object is one the extension's tree drew, never a key a key browser opened, so its path names no single key.
      // Its readable pieces are held to the form the web's request route holds them to, since the object is passed as
      // sent; the read-only mode is the open connection's, never a member of the request.
      const packageStatementOf = (engine: EngineRecord) => {
        const { readRanges } = object;
        if (readRanges !== undefined && !isRequestReadRangeList(readRanges)) {
          throw invalidParams(
            "object.readRanges must be a list of pieces, each one key, one prefix, or a start and an end, all texts",
          );
        }
        const scope = {
          namesKey: false,
          ...(readRanges === undefined ? {} : { readRanges }),
          readOnly: record.connection.readOnly === true,
        };
        try {
          return { statement: writePackageRequest(engine, "table", object.path, [], scope) };
        } catch (error) {
          if (error instanceof GeneratorRefusedError) throw refusal(422, "REQUEST_DECLINED", error.message);
          throw refusal(500, "INTERNAL_ERROR", (error as Error).message);
        }
      };
      return await underCancellation(token, (signal) =>
        answeringFor(record.connection, async () => {
          const engine = engineOf(record);
          if (requestWrittenOnServer(engine)) return packageStatementOf(engine);
          const target = await openTreeTarget(record, METHODS.selectStatement);
          const { capabilities } = declarationsOf(record.connection, engine);
          let columns: readonly ColumnSchema[] | undefined;
          if (capabilities.previewProjection !== undefined && kindHasColumns(findKind(capabilities, object.kind))) {
            columns = await readTree(
              record,
              target,
              signal,
              METHODS.selectStatement,
              async (tree) => (await tree.describeObject(object.path, object.kind)).columns,
            );
          }
          return statementOf(() => generateTableQuery(object.path, engine, capabilities, columns));
        }),
      );
    },

    // The web editor's run target rule on the offsets the host's editor reports, through runnableTarget: a target with
    // no code under the sql editor language answers "", so the host's one blank check says "Nothing to run." (builder's
    // call 4). The target also carries the server's run gate's verdict on it, asked with "ask" on the catalog the run
    // will reach: null where the gate does not ask, else the 428's offer with a token query/run accepts once.
    async runTarget(params) {
      const connectionId = connectionIdOf(params);
      const text = aString(fieldOf(params, "text"), "text");
      const selectionField = fieldOf(params, "selection");
      if (!isObject(selectionField)) throw invalidParams("selection must be an object");
      const selection = {
        start: anInteger(selectionField.start, "selection.start"),
        end: anInteger(selectionField.end, "selection.end"),
      };
      const cursor = anInteger(fieldOf(params, "cursor"), "cursor");
      const catalog = catalogOf(params);
      const record = openRecord(connectionId);
      const engine = engineOf(record);
      // As handleObjectRequest (src/lib/api/object-route.ts) resolves it: the cached session, or a new one opened from
      // the record after the idle sweep closed the old one.
      const { capabilities } = await answeringFor(record.connection, async () => {
        await editorEntryOf(record).catch(failedAs(record, "open", TARGET_ROUTE));
        return declarationsOf(record.connection, engine);
      });
      // The record's grammar; a record that holds none is refused as the web editor's analysis refuses it, a host defect.
      const grammar = engine.statementGrammar;
      if (grammar === null) throw new Error(noGrammarDefect(engine.id));
      const rule = {
        editorLanguage: servedEditorLanguageOf(engine),
        statementTerminator: capabilities.statementTerminator,
        grammar,
      };
      let target: RunTarget;
      try {
        target = runnableTarget({ text, selection, cursor, ...rule });
      } catch (error) {
        // Offsets the rule cannot honour are the caller's params (the PR 10 ruling); anything else is an error answer.
        throw error instanceof RangeError ? invalidParams(error.message) : error;
      }
      // Nothing to run asks nothing.
      if (rule.editorLanguage === "sql" && target.statement === "") return { statement: "", confirmation: null };
      const gate = await gateRun(gateRequest(record, engine, catalog, target.statement, "ask"));
      if (gate.kind === "run") return { ...target, confirmation: null };
      // Asked with "ask", the gate answers a 428 with its offer or a refusal, which is this request's answer.
      if (gate.status !== 428 || gate.body.confirmation === undefined) throw gateAnswerError(gate.status, gate.body);
      return { ...target, confirmation: gate.body.confirmation };
    },
  };
}

/**
 * Part 1 "Error classification": a ResponseError passes through; a database error answers P3's status, sentence and
 * code, with its error kind and outcome as the route body carries them; anything else is 500 INTERNAL_ERROR. With the
 * connection's `scrub`, an error whose text holds a credential of the connection answers the same status and data
 * with only its texts replaced (`withWithheldText`), as the routes answer it, and a database error's data also carries
 * the `sqlState` of its error record (`errorRecord`), which the record holds only when the text was not withheld.
 * Without a scrub no data carries one, as a route's body before its connection resolves.
 */
export function toResponseError(error: unknown, scrub?: ProviderTextScrub): ResponseError<BackendErrorData | void> {
  if (error instanceof ResponseError) return error;
  const body = databaseErrorBody(error)?.body ?? internalErrorBody(error);
  const withheld = scrub === undefined ? null : withheldProviderError(scrub, error);
  const {
    statusCode,
    error: message,
    code,
    retryable,
    details,
    fixStatement,
    kind,
    outcome,
  } = withheld === null ? body : withWithheldText(body, withheld.message);
  const sqlState = scrub === undefined ? undefined : errorRecord(scrub, error).sqlState;
  return new ResponseError<BackendErrorData>(statusCode, message, {
    // Both bodies always carry a code; the type leaves it optional for the routes' other answers.
    code: code as BackendErrorCode,
    ...(retryable !== undefined && { retryable }),
    ...(details !== undefined && { details }),
    ...(fixStatement !== undefined && { fixStatement }),
    ...(kind !== undefined && { kind }),
    ...(outcome !== undefined && { outcome }),
    ...(sqlState !== undefined && { sqlState }),
  });
}

/** The answer to a request when the backend's admission did not let it serve; its process has exited already. */
const NOT_ADMITTED_MESSAGE = "The LibreDB backend did not admit its provider packages.";

/**
 * Registers one request handler per METHODS entry and the exit notification on a connection of any transport. Every
 * request waits for `admitted`, the backend's admission (./start.ts), before anything else: answered true, the handler
 * runs; false, the request is refused with NOT_ADMITTED_MESSAGE.
 */
export function registerHandlers(
  connection: MessageConnection,
  handlers: BackendHandlers,
  exit: (code: number) => void,
  admitted: Promise<boolean>,
): void {
  let initialized = false;
  let shuttingDown = false;
  for (const [name, method] of Object.entries(METHODS) as [keyof BackendHandlers, string][]) {
    // Every handler takes the params and the token, and shutdown reads neither.
    const handler = handlers[name] as (params: unknown, token: CancellationToken) => unknown;
    // vscode-jsonrpc passes the params when the request carries any, then the request's token.
    connection.onRequest(method, async (...args: unknown[]) => {
      const token = args.at(-1) as CancellationToken;
      const params = args.length > 1 ? args[0] : undefined;
      try {
        if (!(await admitted)) throw new ResponseError(ErrorCodes.InternalError, NOT_ADMITTED_MESSAGE);
        if (shuttingDown) throw refusal(503, "SHUTTING_DOWN", "The LibreDB backend is shutting down.");
        if (!initialized && name !== "initialize") {
          throw new ResponseError(ErrorCodes.ServerNotInitialized, "The LibreDB backend has not been initialized.");
        }
        if (name === "shutdown") shuttingDown = true;
        const answer = await handler.call(handlers, params, token);
        // A value JSON cannot carry fails here, as this request's answer, rather than inside the transport's writer.
        JSON.stringify(answer);
        if (name === "initialize") initialized = true;
        return answer;
      } catch (error) {
        throw toResponseError(error);
      }
    });
  }
  connection.onNotification(EXIT_NOTIFICATION, () => {
    exit(0);
  });
}
