/**
 * Snowflake's provider calls: the SQL API v2 over HTTPS, every statement submitted asynchronously, polled and read on
 * its own, signed in with a key-pair JWT or a programmatic access token.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection's fields live in `connection.ts`, the Account field's reading in
 * `account-host.ts` and `account.ts`, the key and the tokens in `auth.ts`, the token lanes and the retry ladder in
 * `transport.ts`, each run's permit, deadline and cancel and the role check in `statements.ts`, the object surface and
 * the connect cautions in `introspect.ts`, the panels in `monitoring.ts` and every failure's kind and sentence in
 * `errors.ts`. What stays here is the session's lifecycle, which read each call makes and the shape of a console
 * answer.
 *
 * The open is the legacy connect: the connection's fields, the key, then the connect statement and the role check,
 * each under the surface timeout. Both need no running warehouse (M100), so a browse-only connection passes them;
 * another role than the configured one fails the open, and what either answer says is wrong is kept on the session as
 * its cautions, which Test Connection's check answers and nothing else reads. A failure closes what the open opened;
 * the open's signal aborting closes its session too, and the open then ends cancelled.
 *
 * Every run is counted by its session's statements until it ends at its deadline, its permit taken from the engine
 * table the implementation builds once (`createEngineTable(SNOWFLAKE_LIMITER_OPTIONS)`), so its `perEngine` bound
 * holds across every session the implementation opens. An execute carries no signal of its own: its run ends at the
 * statement timeout the open was handed, and the editor's Cancel reaches it through `console.cancel` by its run id.
 * The close cancels each run Snowflake has accepted.
 *
 * EVERY SOCKET GOES THROUGH THE CALL'S EGRESS SERVICE: both transports the open builds resolve the account host
 * through the lookup the open's `ctx.socketEgress` answers, and an open handed no service is refused by name before
 * any transport is built.
 *
 * A copy of the legacy provider (src/lib/db/providers/sql/snowflake/index.ts at fd6431523), its connect, its query and
 * its surface reads unchanged but where the contract differs: the legacy was a class of Studio's provider hierarchy,
 * which declared its capabilities, labels and object kinds in code; this is the record's implementation over a
 * session handle, and those declarations are the manifest's.
 */
import type {
  CancelAnswer,
  CancelRequest,
  CheckCaution,
  Column,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  SourceRequest,
  TestConnectionCheckAnswer,
  TreeAnswer,
  TreeRequest,
  Warning,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { jwtClaim, keyPairTokenSource, type LoadedKey, loadPrivateKey, patTokenSource, readAccessToken } from "./auth";
import { readSettings, unpadded, withoutLineEnd } from "./connection";
import { connectDeadlineError, SNOWFLAKE_ERROR_SENTENCES, SnowflakeError, toThrown } from "./errors";
import {
  connectCautions,
  connectStatement,
  countObjects,
  describeObject,
  describeObjects,
  getHealth,
  listDatabases,
  listObjects,
  listSchemas,
  readObjectSource,
  type SchemaColumnsMemo,
} from "./introspect";
import { createEngineTable, type EngineTable } from "./limiter";
import { createSnowflakeMonitoring, type SnowflakeMonitoring } from "./monitoring";
import {
  createSnowflakeStatements,
  deadlineMsFor,
  foldIdentifier,
  SNOWFLAKE_LIMITER_OPTIONS,
  SNOWFLAKE_QUERY_TAGS,
  SNOWFLAKE_UNRESOLVED_CODES,
  type SnowflakeResult,
  type SnowflakeStatements,
} from "./statements";
import { createSnowflakeTransport, type SnowflakeTransportDeps } from "./transport";

/** Every sentence this file shows. */
export const SNOWFLAKE_PROVIDER_SENTENCES = Object.freeze({
  params: "Snowflake's SQL API takes no bound parameters from Studio; write the value in the statement.",
  noEgress:
    "This connection was handed no egress service, so the Snowflake account is not dialled: Studio's host hands one on every call.",
  objectPath: (kind: string, path: readonly string[]) =>
    `A Snowflake "${kind}" path is [database, schema, name], received ${JSON.stringify(path)}`,
});

/**
 * The statement timeout a session runs its statements under when the open is handed none: Studio's default query
 * timeout, which bounded every legacy run where the connection set none. Studio's host hands one on every open.
 */
const DEFAULT_STATEMENT_TIMEOUT_MS = 60_000;

/** How long one schema's column read is shared by the inventory's table and view reads. */
const SCHEMA_COLUMNS_TTL_MS = 10_000;

/** Below the schema level nothing nests: an answer, not a refusal. */
const CONTAINER_DEPTH = 2;

/** One open session: its statements, panels and column memo, the names its reads are scoped by, and its cautions. */
export interface SnowflakeSession {
  readonly statements: SnowflakeStatements;
  readonly monitoring: SnowflakeMonitoring;
  readonly memo: SchemaColumnsMemo;
  /** The connection's Database, Schema and Warehouse, each without the whitespace around it. */
  readonly database: string | undefined;
  readonly schema: string | undefined;
  readonly warehouse: string | undefined;
  /** What the connect statement and the role check said is wrong, in the order Test Connection shows them. */
  readonly cautions: readonly Warning[];
}

/** A column read kept for `SCHEMA_COLUMNS_TTL_MS` by the injected clock; an older entry is dropped when met. */
function schemaColumnsMemo(now: () => number): SchemaColumnsMemo {
  const entries = new Map<string, { readonly at: number; readonly result: SnowflakeResult }>();
  const sweep = (at: number): void => {
    for (const [key, entry] of entries) if (at - entry.at >= SCHEMA_COLUMNS_TTL_MS) entries.delete(key);
  };
  return {
    get(key) {
      sweep(now());
      return entries.get(key)?.result;
    },
    set(key, result) {
      const at = now();
      sweep(at);
      entries.set(key, { at, result });
    },
  };
}

/** The secret forms no failure text may echo, read from the connection: the token and the passphrase. */
function secretsOf(ctx: OpenContext): readonly string[] {
  const { password, privateKeyPassphrase } = ctx.connection;
  return [password, privateKeyPassphrase].filter((value): value is string => typeof value === "string" && value !== "");
}

/**
 * Opens one session over transports built with `deps`, its runs' permits taken from `engineTable`: the connection's
 * fields, the key and the tokens, then the connect statement and the role check under the surface timeout. A failure
 * closes the session and is worded by `errors.ts`, a deadline of either statement as a connection failure naming the
 * host and the wait.
 */
async function openSession(
  deps: SnowflakeTransportDeps,
  engineTable: EngineTable,
  ctx: OpenContext,
): Promise<OpenAnswer<SnowflakeSession>> {
  let statements: SnowflakeStatements | null = null;
  let host = "";
  // The opened session is closed once, by the open's abort or by its failure, whichever comes first.
  let closing: Promise<void> | null = null;
  const closeOpened = (opened: SnowflakeStatements): Promise<void> => {
    closing ??= opened.close();
    return closing;
  };
  const closeOnAbort = (): void => {
    if (statements !== null) void closeOpened(statements);
  };
  try {
    const egress = ctx.socketEgress;
    if (egress === undefined) throw new SnowflakeError("config", SNOWFLAKE_PROVIDER_SENTENCES.noEgress);
    const connection = ctx.connection;
    const settings = readSettings(connection);
    host = settings.endpoint.host;
    const loaded: LoadedKey | null =
      settings.method === "keypair"
        ? loadPrivateKey(connection.privateKey, withoutLineEnd(connection.privateKeyPassphrase))
        : null;
    const { endpoint, user, role } = settings;
    const claim = jwtClaim(endpoint.accountClaim, user);
    const tokens =
      loaded === null
        ? patTokenSource(readAccessToken(connection.password as string))
        : keyPairTokenSource(loaded, claim, deps.now);
    const transport = createSnowflakeTransport(
      { origin: endpoint.origin, tls: { rejectUnauthorized: true, identity: endpoint.host }, tokens, egress },
      deps,
    );
    const [database, schema, warehouse] = [connection.database, connection.schema, connection.warehouse].map(unpadded);
    const opened = createSnowflakeStatements({
      transport,
      origin: endpoint.origin,
      context: { database, schema, warehouse, role },
      queryTimeoutMs: ctx.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
      failure: {
        host: endpoint.host,
        user,
        role,
        ...(warehouse === undefined || warehouse === "" ? {} : { warehouse }),
        authMethod: settings.method,
        accountClaim: claim.account,
        userClaim: claim.user,
        fingerprint: loaded?.fingerprint.text ?? null,
        fingerprintHex8: loaded?.fingerprint.hex8 ?? null,
        publicKeyBody: loaded?.fingerprint.publicKeyBody ?? null,
      },
      secrets: () => secretsOf(ctx),
      deps,
      engineTable,
    });
    statements = opened;
    ctx.signal.addEventListener("abort", closeOnAbort, { once: true });
    if (ctx.signal.aborted) closeOnAbort();
    const answer = await opened.runSurface(connectStatement(warehouse), SNOWFLAKE_QUERY_TAGS.connect);
    const roleCautions = await opened.checkRole();
    // The open's signal aborted while either statement ran and closed the session: the open ended cancelled.
    if (ctx.signal.aborted) throw new SnowflakeError("cancelled", SNOWFLAKE_ERROR_SENTENCES.cancelled);
    // A warehouse the connect SHOW already cautioned on is not cautioned twice by the role check.
    const showCautions = connectCautions(answer, warehouse, role);
    const cautions = [
      ...showCautions,
      ...roleCautions.filter(
        (caution) => showCautions.length === 0 || caution.code !== SNOWFLAKE_UNRESOLVED_CODES.warehouse,
      ),
    ];
    return {
      handle: {
        statements: opened,
        monitoring: createSnowflakeMonitoring({
          run: opened.runSurface,
          warehouse,
          database,
          schema,
          role,
          now: deps.now,
        }),
        memo: schemaColumnsMemo(deps.now),
        database,
        schema,
        warehouse,
        cautions,
      },
    };
  } catch (error) {
    if (statements !== null) await closeOpened(statements);
    throw toThrown(connectDeadlineError(error, host, (s) => deadlineMsFor(s) / 1000));
  } finally {
    ctx.signal.removeEventListener("abort", closeOnAbort);
  }
}

/** Ends every run: each one Snowflake accepted is cancelled under its own 5 s, then the transport is closed. */
async function closeSession(session: SnowflakeSession): Promise<void> {
  await session.statements.close();
}

/**
 * One completed user statement as console execute answers it: one result set, positional under its fields, each typed
 * with the type Snowflake declared, and its warnings. A run cut at `MAX_UNLIMITED_ROWS` answers the provider's own
 * bound applied, as the legacy result's `pagination.wasLimited` did, beside the cut warning the run carries.
 */
function executeAnswer(result: SnowflakeResult, executionTimeMs: number): ExecuteAnswer {
  const columns: Column[] = result.fields.map((name) => {
    const type = Object.hasOwn(result.columnTypes, name) ? result.columnTypes[name] : undefined;
    return type === undefined ? { name } : { name, type };
  });
  const rows = result.rows.map((row) => result.fields.map((name) => row[name]));
  return {
    results: [rowsSource(columns, rows, rows.length)],
    warnings: result.warnings,
    executionTimeMs,
    pageApplied: false,
    ...(result.cut ? { boundApplied: true as const } : {}),
  };
}

/**
 * Runs one editor statement under the request's run id, so `cancel` reaches it. Bound parameters are refused before
 * anything is sent: the manifest honours none, so Studio sends none, and one that arrives anyway is refused rather
 * than dropped.
 */
async function execute(session: SnowflakeSession, request: ExecuteRequest): Promise<ExecuteAnswer> {
  try {
    if (request.params !== undefined && request.params.length > 0) {
      throw new SnowflakeError("query", SNOWFLAKE_PROVIDER_SENTENCES.params);
    }
    const started = performance.now();
    const result = await session.statements.runUser(request.statement, request.runId);
    return executeAnswer(result, Math.round(performance.now() - started));
  } catch (error) {
    throw toThrown(error);
  }
}

/** Answers true only once the run ended cancelled; an unknown run id answers false and sends nothing. */
async function cancel(session: SnowflakeSession, request: CancelRequest): Promise<CancelAnswer> {
  return { cancelled: await session.statements.cancel(request.runId) };
}

/** An object path `[database, schema, name]`; Studio's host holds the kind to the manifest's. */
function objectPath(path: readonly string[], kind: string): readonly [string, string, string] {
  if (path.length !== 3) throw new SnowflakeError("query", SNOWFLAKE_PROVIDER_SENTENCES.objectPath(kind, path));
  return [path[0], path[1], path[2]];
}

/** A container path `[database, schema]`; Studio's host holds its length to the manifest's levels. */
function schemaPath(container: readonly string[]): readonly [string, string] {
  return [container[0], container[1]];
}

/**
 * Every database the role sees, one database's schemas, or nothing below a schema. The configured schema is marked
 * only in the configured database, so the agent walk keeps it.
 */
async function containers(session: SnowflakeSession, parent: readonly string[] = []) {
  const run = session.statements.runSurface;
  if (parent.length >= CONTAINER_DEPTH) return [];
  if (parent.length === 0) return listDatabases(run, session.database);
  const configured = session.database ? foldIdentifier(session.database) : null;
  return listSchemas(run, parent[0], parent[0] === configured ? session.schema : undefined);
}

/** The object tree: the databases and schemas, each kind's count, a kind's objects, and one object's or a kind's columns. */
async function tree(session: SnowflakeSession, request: TreeRequest): Promise<TreeAnswer> {
  const run = session.statements.runSurface;
  try {
    switch (request.action) {
      case "containers":
        return { containers: await containers(session, request.parent) };
      case "count":
        return { counts: await countObjects(run, schemaPath(request.container)) };
      case "list":
        return { objects: await listObjects(run, schemaPath(request.container), request.kind) };
      case "describe":
        return { detail: await describeObject(run, objectPath(request.path, request.kind), request.kind) };
      case "describeMany":
        return await describeObjects(run, schemaPath(request.container), request.kind, request.limit, session.memo);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** One object's definition: a view's stored text, every other kind's through `GET_DDL`. */
async function source(session: SnowflakeSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  try {
    return await readObjectSource(session.statements.runSurface, objectPath(request.path, request.kind), request.kind);
  } catch (error) {
    throw toThrown(error);
  }
}

/** One monitoring panel. */
async function panel(session: SnowflakeSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  const monitoring = session.monitoring;
  try {
    switch (request.panel) {
      case "overview":
        return { overview: await monitoring.getOverview() };
      case "performance":
        return { performance: await monitoring.getPerformanceMetrics() };
      case "slowQueries":
        return { slowQueries: await monitoring.getSlowQueries({ limit: request.limit }) };
      case "activeSessions":
        return { activeSessions: await monitoring.getActiveSessions({ limit: request.limit }) };
      case "tables":
        return {
          tables: await monitoring.getTableStats(request.schema === undefined ? {} : { schema: request.schema }),
        };
      case "indexes":
        return {
          indexes: await monitoring.getIndexStats(request.schema === undefined ? {} : { schema: request.schema }),
        };
      case "storage":
        return { storage: await monitoring.getStorageStats() };
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** The session's health: the connect statement again, tagged health, which needs no running warehouse. */
async function health(session: SnowflakeSession): Promise<HealthInfo> {
  try {
    return await getHealth(session.statements.runSurface, session.warehouse);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * A caution's id: the code the role check names it by, in a declared caution id's form (lower case, hyphens), which
 * Studio logs and never shows; a caution with no code answers none.
 */
function cautionId(code: Warning["code"]): string | undefined {
  return typeof code === "string" ? code.toLowerCase().replaceAll("_", "-") : undefined;
}

/** Test Connection's check: the cautions the open kept, in its order; it sends nothing. */
async function check(session: SnowflakeSession): Promise<TestConnectionCheckAnswer> {
  return {
    cautions: session.cautions.map((caution): CheckCaution => {
      const id = cautionId(caution.code);
      return id === undefined ? { text: caution.message } : { text: caution.message, id };
    }),
  };
}

/**
 * The implementation the package's record serves, every session's transports built with `deps`: the SDK's transports
 * and the process's clock in the record, scripted ones in a test. One engine table is built here, so every session
 * of the implementation shares its `perEngine` bound.
 */
export function snowflakeProviderImpl(deps: SnowflakeTransportDeps): ProviderImpl<SnowflakeSession> {
  const engineTable = createEngineTable(SNOWFLAKE_LIMITER_OPTIONS);
  return {
    open: (ctx) => openSession(deps, engineTable, ctx),
    close: closeSession,
    health,
    console: { execute, cancel },
    objects: { tree, source },
    monitoring: { panel },
    testConnection: { check },
  };
}
