/**
 * Apache Spark's provider implementation: Spark SQL over Spark Connect, one `SparkClient` per session.
 *
 * COMPOSITION AND DELEGATION ONLY. The client (`client.ts`) holds the channel, the sessions, the runs, the tree and the
 * panels' reads, exactly as the legacy provider class held them; what stays here is which client call each contract
 * call makes, the call's deadline handed to it, the answer's contract form, and the one edge every failure leaves by
 * (`toThrown`).
 *
 * THE DRIVER LOADS ON THE FIRST OPEN (the boot budget rule, build-steps.mjs): the record reaches the client, the gRPC
 * client, the connection reader, the Arrow decoder, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs, apache-arrow and
 * the generated descriptor by one literal `import("./wire")`, made at each open. Nothing else of the package imports the
 * wire.
 *
 * EVERY CHANNEL DIALS THROUGH THE OPEN'S EGRESS SERVICE (`egress.ts`): an open without the service is refused by name
 * before the wire loads, and a refusal of the service reaches the caller as the very object.
 *
 * TIME IS THE CALL'S: a statement, every tree read, Source, the overview and health run until the call's deadline
 * (`CallContext.deadline`), which Studio's host derives from the connection's query timeout, as the legacy provider ran
 * each from now plus that timeout. The open's statement timeout (`OpenContext.statementTimeoutMs`) stays the session's
 * own (`client.ts`); handed none, by another host or a test, the open's time left stands in for it.
 *
 * A namespace of a catalog such as Iceberg's can hold several parts, which is why the manifest states how a container's
 * name is spelled.
 */
import type {
  CallContext,
  CancelAnswer,
  CancelRequest,
  CheckCaution,
  Column,
  EndScopeAnswer,
  EndScopeRequest,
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
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import type { SparkClient, SparkQueryResult } from "./client";
import { SPARK_NO_EGRESS_SERVICE } from "./egress";
import { DatabaseConfigError, QueryError, toThrown } from "./errors";
import type { SparkWireTransport } from "./grpc-client";

/** What the record reaches through `import("./wire")`: the client. */
export type SparkWire = typeof import("./wire");

/**
 * The seams the implementation is built over. Studio's host passes none: the wire is the literal `import("./wire")` and
 * the client dials the SDK's gRPC channel. A test passes a transport of its own, or a wire loader that counts its loads.
 */
export interface SparkSeams {
  readonly transport?: SparkWireTransport;
  readonly loadWire?: () => Promise<SparkWire>;
}

/** One open session: its client. */
export interface SparkHandle {
  readonly client: SparkClient;
}

/** The record's own refusals: a read-only execute, which Spark has no boundary for, and a panel it does not offer. */
export const SPARK_RECORD_SENTENCES = Object.freeze({
  readOnlyRefused:
    "Apache Spark has no read-only mode Studio can hold a statement to, so a read-only execute is not sent.",
  panelNotOffered: (panel: string) => `Apache Spark offers no ${panel} panel in Studio; only the overview is read.`,
});

/** The ids of the Test Connection cautions the check answers. */
const TOKENLESS_CAUTION = "spark-tokenless";
const TOKEN_UNCHECKED_CAUTION = "spark-token-unchecked";

/** The call's deadline as the client takes it. */
function deadlineOf(ctx: CallContext): Date {
  return new Date(ctx.deadline);
}

/** The driver's side of the package, by the one literal dynamic import of `wire.ts`, unless a test hands its own. */
function wire(seams: SparkSeams): Promise<SparkWire> {
  return seams.loadWire === undefined ? import("./wire") : seams.loadWire();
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
 * The open: refused by name before the wire loads when the call hands no egress service, then the client over the
 * open's connection, TLS, tunnel and egress service, connected within the open's deadline. A failed connect closes
 * what it opened (`SparkClient.connect`).
 */
async function open(seams: SparkSeams, ctx: OpenContext): Promise<OpenAnswer<SparkHandle>> {
  return answered(async () => {
    if (ctx.socketEgress === undefined) throw new DatabaseConfigError(SPARK_NO_EGRESS_SERVICE);
    const loaded = await wire(seams);
    // At least one millisecond: the bound the connection reader admits, for an open whose time is already up.
    const statementTimeoutMs = ctx.statementTimeoutMs ?? Math.max(1, ctx.deadline - Date.now());
    const client = new loaded.SparkClient(
      {
        connection: ctx.connection,
        ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
        ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
        connectionId: ctx.connectionId,
        statementTimeoutMs,
        socketEgress: ctx.socketEgress,
      },
      seams.transport === undefined ? {} : { transport: seams.transport },
    );
    await client.connect(deadlineOf(ctx));
    return { handle: { client } };
  });
}

/** A statement's answer: one result, its rows positional under its unique fields, and the bound a cut applied. */
function executeAnswer(result: SparkQueryResult): ExecuteAnswer {
  const types = result.columnTypes ?? {};
  const columns: Column[] = result.fields.map((name) =>
    Object.hasOwn(types, name) ? { name, type: types[name] } : { name },
  );
  const rows = result.rows.map((row) => result.fields.map((field) => row[field]));
  return {
    results: [rowsSource(columns, rows, result.rowCount)],
    warnings: result.warnings ?? [],
    executionTimeMs: result.executionTime,
    pageApplied: false,
    ...(result.pagination?.wasLimited === true ? { boundApplied: true as const } : {}),
  };
}

/**
 * One statement in its scope's session until the call's deadline. A read-only execute is refused before anything is
 * sent: the manifest honours none, so Studio sends none, and one that arrives anyway would run write-capable.
 */
function execute(handle: SparkHandle, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  return answered(async () => {
    if (request.readOnly !== undefined) throw new QueryError(SPARK_RECORD_SENTENCES.readOnlyRefused);
    const result = await handle.client.query(
      request.statement,
      request.params,
      request.runId,
      request.scope,
      deadlineOf(ctx),
    );
    return executeAnswer(result);
  });
}

/** The tree's five requests, each until the call's deadline. */
function tree(handle: SparkHandle, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  const { client } = handle;
  const deadline = deadlineOf(ctx);
  return answered(async (): Promise<TreeAnswer> => {
    switch (request.action) {
      case "containers":
        return { containers: await client.listContainers(request.parent ?? [], deadline) };
      case "count":
        return { counts: await client.countObjects(request.container, deadline) };
      case "list":
        return { objects: await client.listObjects(request.container, request.kind, deadline) };
      case "describe":
        return { detail: await client.describeObject(request.path, request.kind, deadline) };
      case "describeMany":
        return await client.describeObjects(request.container, request.kind, request.limit, deadline);
    }
  });
}

/** The overview, the one panel the manifest offers; any other is refused with the record's sentence. */
function panel(handle: SparkHandle, request: MonitoringPanelRequest, ctx: CallContext): Promise<MonitoringPanelAnswer> {
  return answered(async () => {
    if (request.panel !== "overview") throw new QueryError(SPARK_RECORD_SENTENCES.panelNotOffered(request.panel));
    return { overview: await handle.client.getOverview(deadlineOf(ctx)) };
  });
}

/**
 * Test Connection's cautions: the tokenless caution for a connection that sends no token, whose server ran its calls,
 * with nothing sent for it; and for one that sends a token, the token-unchecked caution when one call sent without it
 * on a fresh session, then released, was answered, within the check's deadline (`SparkClient.testConnectionWarnings`).
 */
function check(handle: SparkHandle, ctx: CallContext): Promise<TestConnectionCheckAnswer> {
  return answered(async () => {
    const tokenless = handle.client.connectWarnings();
    const cautions: CheckCaution[] =
      tokenless.length > 0
        ? tokenless.map((warning) => ({ id: TOKENLESS_CAUTION, text: warning.message }))
        : (await handle.client.testConnectionWarnings(deadlineOf(ctx))).map((warning) => ({
            id: TOKEN_UNCHECKED_CAUTION,
            text: warning.message,
          }));
    return { cautions };
  });
}

/** The implementation over `seams`; Studio's host calls this once, through the package's entry. */
export function sparkProviderImpl(seams: SparkSeams = {}): ProviderImpl<SparkHandle> {
  return {
    open: (ctx) => open(seams, ctx),
    close: (handle) => answered(() => handle.client.disconnect()),
    health: (handle, ctx): Promise<HealthInfo> => answered(() => handle.client.getHealth(deadlineOf(ctx))),
    console: {
      execute,
      cancel: (handle, request: CancelRequest): Promise<CancelAnswer> =>
        answered(async () => ({ cancelled: await handle.client.cancelQuery(request.runId) })),
      endScope: (handle, request: EndScopeRequest): Promise<EndScopeAnswer> =>
        answered(async () => ({ openTransaction: await handle.client.endOpenQueryTransaction(request.scope) })),
    },
    objects: {
      tree,
      source: (handle, request: SourceRequest, ctx): Promise<ObjectSourceDocument> =>
        answered(() => handle.client.readObjectSource(request.path, request.kind, deadlineOf(ctx))),
    },
    monitoring: { panel },
    testConnection: { check },
  };
}
