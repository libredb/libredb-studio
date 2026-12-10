/**
 * Neo4j's provider implementation: one session per handle, read-only Cypher over Bolt against Neo4j 5.26, the tree of
 * labels, relationship types, indexes and constraints, the monitoring panels, and the agent's read on a session of the
 * agent read-only profile.
 *
 * COMPOSITION AND DELEGATION ONLY. The open, the console's run, the cancel and the close live in `session.ts`, the tree
 * in `objects.ts`, health and the panels in `monitoring-panels.ts`, the agent's read in `agent-read.ts`, the catalog's
 * statements in `catalog.ts`, the server's classification in `statement-gate.ts`, the error kinds in `kinds.ts`. What
 * stays here is which read each call makes, within which call, and how its refusals leave the record (`toThrown`).
 *
 * THE DRIVER IS REACHED LAZILY. Every call reaches the session, the Bolt client and neo4j-driver-lite through one
 * literal `import("./wire")`, so importing the package's entry loads no driver (the build holds it). A test hands its
 * own client factory (`seams.createClient`) in place of the Bolt client, and may hand its own catalog and statement gate
 * in place of the package's (`seams.catalog`, `seams.statementGate`), as the legacy provider's tests handed the shared
 * graph provider an engine profile of their own.
 *
 * TWO KINDS OF SESSION, by the open's policy: every session but one runs the editor's road and opens unproved, so plan
 * mode keeps grounding on a user that can write; a session opened `readOnly` for a caller that sends statements is the
 * agent read-only profile's, whose user is proved at the open and again before every agent statement, and which alone
 * answers a read-only execute.
 *
 * TIME IS THE CALL'S: every run waits what its call has left (`callTimeMs`), on the clock the implementation is built
 * with, `Date.now` unless a test hands its own, and the call's signal aborts it. The open dials with the open's
 * statement timeout as its connect deadline where the caller gave one, as the legacy provider dialled with its query
 * timeout.
 */
import type {
  CallContext,
  CancelAnswer,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MonitoringPanelAnswer,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  TreeAnswer,
} from "@libredb/provider-sdk/calls";
import type { GraphCatalog } from "./catalog";
import type { GraphClientFactory } from "./client";
import { toThrown } from "./kinds";
import type { Clock, Neo4jEngine, Neo4jSession } from "./session";
import type { GraphStatementGate } from "./statement-gate";

/** What one open holds: the session. */
export interface Neo4jHandle {
  readonly session: Neo4jSession;
}

/** What the implementation is built over; each absent member is the package's own. */
export interface Neo4jSeams {
  /** The clock every call's time is read on: `Date.now` unless a test hands its own. */
  readonly now: Clock;
  /** Makes the client of every open: the Bolt client (`bolt-client.ts`) unless a test hands its own. */
  readonly createClient: GraphClientFactory;
  /** The catalog's reads: `catalog.ts`'s unless a test hands its own. */
  readonly catalog: GraphCatalog;
  /** The server's classification before every run: `statement-gate.ts`'s unless a test hands its own. */
  readonly statementGate: GraphStatementGate;
}

type Wire = typeof import("./wire");

/** The driver's side of the package, by the one literal dynamic import of `wire.ts`. */
function wire(): Promise<Wire> {
  return import("./wire");
}

/** A connection field the connection holds as text, or absent. */
function textField(ctx: OpenContext, field: "user" | "password" | "database"): string | undefined {
  const value = ctx.connection[field];
  return typeof value === "string" ? value : undefined;
}

/** The open: the session, under the agent read-only profile proved to read only. */
async function open(seams: Partial<Neo4jSeams>, now: Clock, ctx: OpenContext): Promise<OpenAnswer<Neo4jHandle>> {
  const loaded = await wire();
  const engine: Neo4jEngine = {
    catalog: seams.catalog ?? loaded.neo4jCatalog,
    statementGate: seams.statementGate ?? loaded.neo4jStatementGate,
  };
  const user = textField(ctx, "user");
  const password = textField(ctx, "password");
  const database = textField(ctx, "database");
  const left = Math.max(1, Math.floor(ctx.deadline - now()));
  const session = await loaded.openNeo4jSession({
    host: ctx.connection.host,
    port: ctx.connection.port,
    ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
    ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
    connectTimeoutMs: ctx.statementTimeoutMs === undefined ? left : Math.min(ctx.statementTimeoutMs, left),
    readOnlyProfile: ctx.policy.readOnly && ctx.policy.sendsStatements,
    createClient: seams.createClient ?? loaded.createBoltClient,
    engine,
    now,
    ctx,
  });
  return {
    handle: { session },
    ...(session.server === undefined ? {} : { serverVersion: session.server.version }),
  };
}

/** The console's run of one statement, or, with `request.readOnly`, one agent statement. */
async function execute(
  handle: Neo4jHandle,
  request: ExecuteRequest,
  ctx: CallContext,
  now: Clock,
): Promise<ExecuteAnswer> {
  const loaded = await wire();
  if (request.readOnly === undefined) {
    return loaded.executeNeo4j(handle.session, request.statement, request.runId, ctx);
  }
  return loaded.runNeo4jAgentRead(
    handle.session,
    request.statement,
    {
      statementTimeoutMs: Math.max(1, Math.floor(ctx.deadline - now())),
      maxResultRows: request.readOnly.budget.maxRows,
      maxResultBytes: request.readOnly.budget.maxBytes,
    },
    request.readOnly.mode ?? "execute",
    ctx.signal,
  );
}

/** `run`'s answer, its failure thrown as the record throws it. */
async function answered<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The implementation over `seams`, the wall clock, the Bolt client, the package's catalog and its statement gate
 * unless a test hands its own. Studio's host calls this once, through the package's entry; nothing is shared between
 * sessions but the seams.
 */
export function neo4jProviderImpl(seams: Partial<Neo4jSeams> = {}): ProviderImpl<Neo4jHandle> {
  const now: Clock = seams.now ?? Date.now;
  return {
    open: (ctx) => answered(() => open(seams, now, ctx)),
    close: (handle) => answered(async () => (await wire()).closeNeo4jSession(handle.session)),
    health: (handle): Promise<HealthInfo> => answered(async () => (await wire()).readNeo4jHealth(handle.session)),
    console: {
      execute: (handle, request, ctx) => answered(() => execute(handle, request, ctx, now)),
      cancel: (handle, request): Promise<CancelAnswer> =>
        answered(async () => ({ cancelled: (await wire()).cancelNeo4jRun(handle.session, request.runId) })),
    },
    objects: {
      tree: (handle, request): Promise<TreeAnswer> =>
        answered(async () => (await wire()).neo4jTree(handle.session, request)),
    },
    monitoring: {
      panel: (handle, request): Promise<MonitoringPanelAnswer> =>
        answered(async () => (await wire()).readNeo4jPanel(handle.session, request)),
    },
  };
}
