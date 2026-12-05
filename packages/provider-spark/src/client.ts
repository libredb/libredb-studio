/**
 * Apache Spark over Spark Connect: one Spark session per request scope plus a client-owned metadata session that never
 * receives user text, every result read through the bounded decoder, and every failure mapped once, here, onto the
 * package's classes of the contract kinds. Studio treats every Spark statement as write-capable: Spark has no
 * engine-side read-only mode, so no read-only surface is declared.
 *
 * The record (`provider.ts`) reaches this class only through `wire.ts`, builds one client per session with the open's
 * input, and hands every call its own deadline: a statement, every read of the tree and the overview's statements run
 * until the call's deadline, which Studio's host derives from the connection's query timeout. The statement timeout the
 * open is handed (`SparkConnectionInput.statementTimeoutMs`) stays the session's own: the deadline sentences name it,
 * the setup statements of a session, which every caller of its scope shares, run under it from the setup's start, and
 * the connect's namespace read runs under the shorter of it and the open's time left.
 *
 * The constructor validates nothing and opens nothing. Its second argument replaces the wire transport for a test; the
 * record never passes it.
 */
import type { Container } from "@libredb/provider-sdk/calls";
import {
  buildSparkConnectionOptions,
  type SparkConnectionInput,
  type SparkConnectionOptions,
  sparkErrorConnection,
} from "./connection-options";
import {
  SPARK_CONTROL_DEADLINE_MS,
  SPARK_HEARTBEAT_DEADLINE_MS,
  SPARK_INTROSPECT_IN_FLIGHT_MAX,
  SPARK_REFUSED_SESSION_MAP_MAX,
  SPARK_RESULT_ROW_BUDGET,
  SPARK_RUN_TAG_PREFIX,
  SPARK_STREAM_MAX_RECEIVED_BYTES,
} from "./constants";
import {
  DatabaseConfigError,
  QueryError,
  SPARK_ERROR_SENTENCES,
  SparkError,
  type SparkErrorConnection,
  sparkVersionText,
  toDatabaseError,
  toSparkError,
} from "./errors";
import { SparkRuns, type SparkStatementResult } from "./execute";
import {
  grpcWireTransport,
  type SparkPlanStream,
  sparkCallMetadata,
  type SparkWireCall,
  type SparkWireChannel,
  type SparkWireTransport,
} from "./grpc-client";
import { SparkHeartbeat } from "./heartbeat";
import * as introspect from "./introspect";
import { readHealth, readOverview, type SparkMonitoringDeps } from "./monitoring";
import {
  configGetAllRequest,
  configGetOptionRequest,
  configSetRequest,
  releaseSessionRequest,
  type SparkSessionRef,
  sqlCommandRequest,
  versionRequest,
} from "./requests";
import { readCommandAnswer, SPARK_CUT_WARNINGS } from "./result-stream";
import { SparkSessions } from "./session";
import { scriptBlockRefusal, SPARK_STATEMENT_SENTENCES, unicodeSpaceRefusal, uriFormRefusal } from "./statement-shape";
import { meetsSparkFloor, parseSparkVersion } from "./version";

/** Below the namespace level nothing nests: an answer, not a refusal. */
const CONTAINER_DEPTH = 2;
/** A setup statement's stream takes the same bound on bytes received as a run's. */
const SETUP_LIMITS = { maxReceivedBytes: SPARK_STREAM_MAX_RECEIVED_BYTES };
/** The object kinds the manifest states (`objects.objectKinds`): tables and views carry columns, functions none. */
const SPARK_KIND_IDS: ReadonlySet<string> = new Set(["table", "view", "function"]);

/** The client's own sentences: a surface called before the connect, and a path of the wrong shape. */
const SPARK_CLIENT_SENTENCES = Object.freeze({
  notConnected: "Provider is not connected. Call connect() first.",
  containerPath: (container: readonly string[]) =>
    `An Apache Spark container path is [catalog, namespace], received ${JSON.stringify(container)}`,
  objectPath: (kind: string, path: readonly string[]) =>
    `An Apache Spark "${kind}" path is [catalog, namespace, name], received ${JSON.stringify(path)}`,
});

/** A notice a statement or a connection answers with. */
export interface SparkWarning {
  readonly message: string;
}

/**
 * One completed statement: its unique field names, its rows keyed by them, their count, the measured time in whole
 * milliseconds, each field's Spark type, and, for a result cut at one of Studio's budgets, its warning and the
 * statement budget it was cut under.
 */
export interface SparkQueryResult {
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly columnTypes?: Record<string, string>;
  readonly warnings?: SparkWarning[];
  readonly pagination?: {
    readonly limit: number;
    readonly offset: number;
    readonly hasMore: boolean;
    readonly totalReturned: number;
    readonly wasLimited: boolean;
  };
}

/**
 * The probe session ids of connects refused at the version check, by connection id and configured endpoint, which is
 * the far end under an SSH tunnel: the tunnel's local forward listens on a new ephemeral port for each attempt, so the
 * channel target changes from one attempt to the next. A server without ReleaseSession keeps a session until it idles
 * out, so the next connect of the same connection reads the version on the remembered id, and repeated refusals hold
 * one server session, not one per attempt. Past the bound the oldest entry is dropped; a connect that meets the floor,
 * or that released its probe, removes its connection's entry.
 */
const REFUSED_PROBES = new Map<string, string>();

function rememberRefusedProbe(key: string, sessionId: string): void {
  REFUSED_PROBES.delete(key);
  REFUSED_PROBES.set(key, sessionId);
  for (const oldest of REFUSED_PROBES.keys()) {
    if (REFUSED_PROBES.size <= SPARK_REFUSED_SESSION_MAP_MAX) break;
    REFUSED_PROBES.delete(oldest);
  }
}

/** The test seam: absent, the real gRPC adapter is used. */
export interface SparkDeps {
  readonly transport: SparkWireTransport;
}

/** A metadata statement waiting for a slot: granted one in arrival order, or refused. */
interface SlotWaiter {
  readonly grant: () => void;
  readonly refuse: (error: SparkError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * The metadata statements in flight on one connection, at most SPARK_INTROSPECT_IN_FLIGHT_MAX. The namespace walk keeps
 * its own batches to that bound, but two tree expansions and a count or a bulk column read at the same moment would
 * pass it on one channel, so every metadata statement runs in a slot. A statement waits for a free slot in arrival
 * order, and the wait counts against its deadline: one still waiting when its deadline passes is refused unsent, with
 * the sentence of a statement whose timeout passed before Studio could send it. A slot is given back however its
 * statement ends. Once the connection closes, every statement still waiting, and every later one, is refused as
 * cancelled.
 */
class SparkMetadataSlots {
  private free = SPARK_INTROSPECT_IN_FLIGHT_MAX;
  private readonly waiting: SlotWaiter[] = [];
  private closed = false;

  constructor(private readonly timeoutMs: number) {}

  /** Runs `statement` once a slot is free, and gives the slot back when it ends. */
  async run<T>(deadline: Date, statement: () => Promise<T>): Promise<T> {
    await this.take(deadline);
    try {
      return await statement();
    } finally {
      this.giveBack();
    }
  }

  /** Refuses every statement still waiting, and every later one; the slots in use come back as their statements end. */
  close(): void {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.refuse(new SparkError("cancelled", SPARK_ERROR_SENTENCES.cancelled));
    }
  }

  private take(deadline: Date): Promise<void> {
    if (this.closed) return Promise.reject(new SparkError("cancelled", SPARK_ERROR_SENTENCES.cancelled));
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter: SlotWaiter = {
        grant: resolve,
        refuse: reject,
        timer: setTimeout(() => {
          this.waiting.splice(this.waiting.indexOf(waiter), 1);
          reject(new SparkError("deadline", SPARK_ERROR_SENTENCES.deadlineBeforeSend(this.timeoutMs)));
        }, deadline.getTime() - Date.now()),
      };
      this.waiting.push(waiter);
    });
  }

  /** A slot given back goes to the statement that has waited longest, or is free again. */
  private giveBack(): void {
    const next = this.waiting.shift();
    if (next === undefined) {
      this.free += 1;
      return;
    }
    clearTimeout(next.timer);
    next.grant();
  }
}

/**
 * `waiting` until `deadline`: when the deadline passes first, the statement that waits is refused with `sentence`, and
 * what it waited for goes on.
 */
function beforeDeadline<T>(waiting: Promise<T>, deadline: Date, sentence: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SparkError("deadline", sentence)), deadline.getTime() - Date.now());
  });
  return Promise.race([waiting, passed]).finally(() => clearTimeout(timer));
}

/** The earlier of two deadlines. */
function earlier(first: Date, second: Date): Date {
  return first.getTime() <= second.getTime() ? first : second;
}

/** One opened channel with everything that runs over it. */
interface SparkConnection {
  readonly options: SparkConnectionOptions;
  readonly channel: SparkWireChannel;
  readonly metadata: Readonly<Record<string, string>>;
  readonly sessions: SparkSessions;
  readonly runs: SparkRuns;
  readonly metadataSlots: SparkMetadataSlots;
  /**
   * The connect's version read and its probe's release, from the moment the read is sent, each call under its control
   * deadline. It never rejects, the connect meets their failures itself, and the close waits for it before it closes
   * the channel, so a release still to be sent goes out on an open channel.
   */
  probe: Promise<void>;
}

/** One completed statement as the client answers it; a cut is reported with its warning and on `pagination.wasLimited`. */
function toQueryResult(result: SparkStatementResult, executionTime: number): SparkQueryResult {
  return {
    fields: result.fields,
    rows: result.rows,
    rowCount: result.rows.length,
    executionTime,
    ...(result.fields.length === 0 ? {} : { columnTypes: result.columnTypes }),
    ...(result.cut === null
      ? {}
      : {
          warnings: [{ message: SPARK_CUT_WARNINGS[result.cut] }],
          pagination: {
            limit: SPARK_RESULT_ROW_BUDGET,
            offset: 0,
            hasMore: false,
            totalReturned: result.rows.length,
            wasLimited: true,
          },
        }),
  };
}

/** The `server_side_session_id` of a Config answer or an ExecutePlan response, or "" when it carries none. */
function serverSideId(answer: unknown): string {
  const id = (answer as { server_side_session_id?: unknown } | undefined)?.server_side_session_id;
  return typeof id === "string" ? id : "";
}

/**
 * A control call, a session's Config set among them, with its failure mapped. The session registry maps no failure and
 * repeats a metadata read only for a SparkError of the categories session-closed and session-changed, so every session
 * setup step, and every metadata read that is not a run, maps its own failure: here, or for a setup statement in the
 * setup phase. Unmapped, a closed session would never be read again on a new one, and a server's text would reach a
 * sentence without passing serverText.
 */
async function mapControl<T>(connection: SparkErrorConnection, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toSparkError(error, { connection, phase: "control" });
  }
}

/** A setup statement's own ids: a new operation and a new tag, never a run's. */
function setupIds() {
  return { operationId: crypto.randomUUID(), tag: `${SPARK_RUN_TAG_PREFIX}${crypto.randomUUID()}` };
}

/** Reads a setup statement's answer to its end, past progress and metrics, and answers the server-side id it carried. */
async function readSetupAnswer(stream: SparkPlanStream): Promise<string> {
  let observed = "";
  const read = stream.read.bind(stream);
  stream.read = async () => {
    const response = await read();
    observed = serverSideId(response) || observed;
    return response;
  };
  await readCommandAnswer(stream);
  return observed;
}

/** A `[catalog, namespace]` container, refused at any other depth before any statement. */
function checkedContainer(container: readonly string[]): readonly string[] {
  if (container.length !== CONTAINER_DEPTH) throw new QueryError(SPARK_CLIENT_SENTENCES.containerPath(container));
  return container;
}

/** A `[catalog, namespace, name]` path of a kind the manifest states, refused otherwise before any statement. */
function checkedObjectPath(path: readonly string[], kind: string): readonly string[] {
  if (!SPARK_KIND_IDS.has(kind)) throw new QueryError(introspect.SPARK_INTROSPECT_SENTENCES.noKind(kind));
  if (path.length !== CONTAINER_DEPTH + 1) throw new QueryError(SPARK_CLIENT_SENTENCES.objectPath(kind, path));
  return path;
}

export class SparkClient {
  /** Whether the client is connected, and the failure that last ended a connect, which a later connect clears. */
  private readonly state: { connected: boolean; lastError?: Error } = { connected: false };
  /** The connected channel, its sessions and its runs. */
  private connection: SparkConnection | null = null;
  /** The connection `connect()` is still opening, so `disconnect()` can end it too. */
  private connecting: SparkConnection | null = null;
  /** Connections whose close is still stopping their runs and releasing their sessions. */
  private readonly closing = new Set<SparkConnection>();
  /** Each connection's one close, from the moment it began: none is closed twice, and every caller waits for it. */
  private readonly closes = new WeakMap<SparkConnection, Promise<void>>();
  /** How many connects began: each connect takes the next number when it begins. */
  private connectsBegun = 0;
  /** Session releases in progress, each under the control deadline. */
  private releasing = 0;

  constructor(
    private readonly input: SparkConnectionInput,
    private readonly deps: Partial<SparkDeps> = {},
  ) {}

  public isConnected(): boolean {
    return this.state.connected;
  }

  private setConnected(connected: boolean): void {
    this.state.connected = connected;
    if (connected) this.state.lastError = undefined;
  }

  private setError(error: Error): void {
    this.state.lastError = error;
    this.state.connected = false;
  }

  // -- control calls -------------------------------------------------------------------------------------------------

  /**
   * A control call: its own deadline from the moment it is sent, or `cap` where that is earlier, and a signal no run
   * aborts. A heartbeat beat passes SPARK_HEARTBEAT_DEADLINE_MS; every other control call takes
   * SPARK_CONTROL_DEADLINE_MS.
   */
  private static control(
    metadata: Readonly<Record<string, string>>,
    deadlineMs: number = SPARK_CONTROL_DEADLINE_MS,
    cap?: Date,
  ): SparkWireCall {
    const own = new Date(Date.now() + deadlineMs);
    return { metadata, deadline: cap === undefined ? own : earlier(own, cap), signal: new AbortController().signal };
  }

  /** AnalyzePlan spark_version on `session`: one unary call, no Spark job; "" when the answer carries no text. */
  private static async version(
    connection: Pick<SparkConnection, "channel" | "metadata">,
    session: SparkSessionRef,
    cap?: Date,
  ): Promise<string> {
    const answer = await connection.channel.unary(
      "AnalyzePlan",
      versionRequest(session),
      SparkClient.control(connection.metadata, SPARK_CONTROL_DEADLINE_MS, cap),
    );
    const version = (answer as { spark_version?: { version?: unknown } | null }).spark_version?.version;
    return typeof version === "string" ? version : "";
  }

  /** The channel and everything that runs over it; sends nothing. */
  private open(options: SparkConnectionOptions): SparkConnection {
    const channel = (this.deps.transport ?? grpcWireTransport)(options);
    const metadata = sparkCallMetadata(options.token);
    const errorConnection = sparkErrorConnection(options);
    const control = () => SparkClient.control(metadata);
    const sessions = new SparkSessions(
      {
        // Each setup step maps its own failure, and answers the server-side id of its answer, which the registry
        // observes before the session's first run.
        configSet: (session, pairs) =>
          mapControl(errorConnection, async () =>
            serverSideId(await channel.unary("Config", configSetRequest(session, pairs), control())),
          ),
        // SET CATALOG and USE NAMESPACE can wait on a catalog that is slow on first use, so both share the
        // statement timeout from the setup's start, and a failure names its statement. Every caller of the scope
        // shares the setup, so no one call's deadline bounds it.
        runSetup: async (session, sql, setupStart) => {
          const call: SparkWireCall = {
            metadata,
            deadline: new Date(setupStart + options.callTimeoutMs),
            signal: new AbortController().signal,
          };
          try {
            return await readSetupAnswer(
              channel.executePlan(sqlCommandRequest(session, sql, setupIds()), call, SETUP_LIMITS),
            );
          } catch (error) {
            throw toSparkError(error, {
              connection: errorConnection,
              phase: "setup",
              step: sql,
              timeoutMs: options.callTimeoutMs,
            });
          }
        },
        // The registry swallows a failed release: the server drops an unreleased session after its idle timeout.
        release: async (session) => {
          await channel.unary("ReleaseSession", releaseSessionRequest(session), control());
        },
      },
      { catalog: options.catalog, namespace: options.namespace },
    );
    // Each beat goes on the run's own session and channel, under its own deadline; a failed beat ends nothing.
    const heartbeat = new SparkHeartbeat(async (session) => {
      await channel.unary(
        "Config",
        configGetOptionRequest(session, ["spark.sql.ansi.enabled"]),
        SparkClient.control(metadata, SPARK_HEARTBEAT_DEADLINE_MS),
      );
    });
    const runs = new SparkRuns({
      channel: () => channel,
      metadata,
      heartbeat,
      sessions,
      errorConnection,
      timeoutMs: options.callTimeoutMs,
    });
    return {
      options,
      channel,
      metadata,
      sessions,
      runs,
      metadataSlots: new SparkMetadataSlots(options.callTimeoutMs),
      probe: Promise.resolve(),
    };
  }

  // -- lifecycle -----------------------------------------------------------------------------------------------------

  /**
   * The option checks, the channel, the version read on a probe session, the metadata session's setup, then the current
   * catalog and namespace read, under the shorter of the statement timeout and `deadline`, the open's. A failure closes
   * what it opened and is mapped once. A second `connect()` replaces the first connection and closes it; when the
   * second fails, it closes the first connection too, so no connection stays open behind a client that reports itself
   * disconnected. A connect still running when a second one starts is displaced: its connection's close begins at
   * once, so it sends nothing more but its probe's release, and it ends cancelled. One still running when a disconnect
   * begins ends cancelled too. A connect answers once every connection it replaced or displaced is closed.
   */
  public async connect(deadline: Date): Promise<void> {
    const generation = ++this.connectsBegun;
    let options: SparkConnectionOptions | undefined;
    let opened: SparkConnection | null = null;
    // The connection of a connect still opening that this one displaced.
    let overtaken: SparkConnection | null = null;
    try {
      options = buildSparkConnectionOptions(this.input);
      opened = this.open(options);
      overtaken = this.connecting;
      this.connecting = opened;
      if (overtaken !== null) {
        // Its close begins now, so the displaced connect sends nothing more but its probe's release. This connect waits
        // for that close before it answers and meets its failure there; the handler here only keeps a failure that
        // lands before then from being reported as unhandled.
        this.close(overtaken).catch(() => undefined);
      }
      await this.checkVersion(opened);
      await this.metadataSql(
        opened,
        "SHOW CURRENT NAMESPACE",
        earlier(new Date(Date.now() + options.callTimeoutMs), deadline),
      );
      // A disconnect() or a second connect() took this connection while it opened: this connect ended cancelled.
      if (this.connecting !== opened) throw new SparkError("cancelled", SPARK_ERROR_SENTENCES.cancelled);
    } catch (error) {
      // A disconnect() or a second connect() took this connection from `connecting`: this connect ended cancelled,
      // whatever its own call met then, a failure of the channel a disconnect closed included, so it never reports a
      // server that answered as unreachable.
      const taken = opened !== null && this.connecting !== opened;
      // Once a later connect began, whether it displaced this one or began after a disconnect took it, this connect
      // leaves the client's state to that later connect, whatever became of it since: still opening, connected,
      // failed, or connected and then disconnected.
      const displaced = this.connectsBegun !== generation;
      // A refusal of the option checks is already the package's DatabaseConfigError.
      const failure = toDatabaseError(
        taken
          ? new SparkError("cancelled", SPARK_ERROR_SENTENCES.cancelled)
          : options === undefined
            ? error
            : toSparkError(error, { connection: sparkErrorConnection(options), phase: "connect" }),
      );
      // Not displaced, the failure becomes the client's state at once, before any close awaits, so a connect that
      // completes during the closes keeps its own; the connection this one was to replace is closed too.
      const previous = displaced ? null : this.connection;
      if (!displaced) {
        this.connection = null;
        this.setError(failure);
      }
      if (opened !== null && this.connecting === opened) this.connecting = null;
      // Every close starts at once, so no connection waits outside `connection`, `connecting` and `closing` for
      // another's close, and a Stop reaches its runs throughout. A close rejects only when a channel's close() throws,
      // and that error then reaches this connect's caller in place of its own failure.
      await Promise.all(
        [opened, previous, overtaken]
          .filter((item): item is SparkConnection => item !== null)
          .map((item) => this.close(item)),
      );
      throw failure;
    }
    this.connecting = null;
    const previous = this.connection;
    this.connection = opened;
    this.setConnected(true);
    await Promise.all(
      [previous, overtaken].filter((item): item is SparkConnection => item !== null).map((item) => this.close(item)),
    );
  }

  /**
   * The version read on a probe session before any setup, and the floor. The probe is released whatever the version:
   * a connect that meets the floor sets up a metadata session of its own, because the session registry creates every
   * session id itself, and a refused one leaves no session behind on a server that offers ReleaseSession. A probe is
   * remembered for the next connect of this connection when it was refused, for a version below the floor or for one
   * Studio cannot read, and the server cannot release it, having no ReleaseSession.
   * The read and the release are the connection's probe from the moment the read is sent, so a close that begins
   * between the version answer and the release, a disconnect's or a second connect's, waits for the release before it
   * closes the channel.
   */
  private async checkVersion(connection: SparkConnection): Promise<void> {
    const probed = this.readVersionOnProbe(connection);
    // The connect meets a failure of the read through `probed`; the close only waits.
    connection.probe = probed.then(
      () => undefined,
      () => undefined,
    );
    const refusal = await probed;
    if (refusal !== undefined) throw new SparkError("version", refusal);
  }

  /** The version read on the probe session and the probe's release; answers the version check's refusal, if any. */
  private async readVersionOnProbe(connection: SparkConnection): Promise<string | undefined> {
    const { host, port } = connection.options.endpoint;
    const key = `${this.input.connectionId}\u0000${host}\u0000${port}`;
    const probe: SparkSessionRef = { sessionId: REFUSED_PROBES.get(key) ?? crypto.randomUUID() };
    const text = await SparkClient.version(connection, probe);
    const version = parseSparkVersion(text);
    // A server's text: sparkVersionText withholds a token in it and bounds it before a sentence quotes it.
    const shown = sparkVersionText(text, connection.options.secretForms);
    const refusal =
      version === undefined
        ? SPARK_ERROR_SENTENCES.versionUnreadable(shown)
        : meetsSparkFloor(version)
          ? undefined
          : SPARK_ERROR_SENTENCES.versionTooOld(shown);
    if (refusal === undefined) REFUSED_PROBES.delete(key);
    try {
      await connection.channel.unary(
        "ReleaseSession",
        releaseSessionRequest(probe),
        SparkClient.control(connection.metadata),
      );
      // A released id is closed on the server, so no later connect may read on it.
      REFUSED_PROBES.delete(key);
    } catch (error) {
      const { category } = toSparkError(error, {
        connection: sparkErrorConnection(connection.options),
        phase: "control",
      });
      if (refusal !== undefined && category === "unimplemented") rememberRefusedProbe(key, probe.sessionId);
    }
    return refusal;
  }

  /**
   * Closes `connection` once: the close that began first is recorded before any of it runs, and every caller, a
   * disconnect, a failed connect or one that displaced another, waits for that one. It rejects only when the channel's
   * close() throws, and then every caller meets that error.
   */
  private close(connection: SparkConnection): Promise<void> {
    const began = this.closes.get(connection);
    if (began !== undefined) return began;
    const closed = Promise.withResolvers<void>();
    this.closes.set(connection, closed.promise);
    closed.resolve(this.tearDown(connection));
    return closed.promise;
  }

  /**
   * Refuses the metadata statements still waiting for a slot and closes the session registry, both at once, then stops
   * every run, releases every session under the control deadline, waits for the connect's version read and its probe's
   * release, and closes the channel. The refusals come first, so no slot a stopped run gives back starts a statement,
   * and no session setup or metadata read sends anything while the runs are being stopped.
   */
  private async tearDown(connection: SparkConnection): Promise<void> {
    this.closing.add(connection);
    this.releasing += 1;
    connection.metadataSlots.close();
    connection.sessions.close();
    try {
      await connection.runs.cancelAll();
      await connection.sessions.releaseAll();
      await connection.probe;
    } finally {
      // The bookkeeping comes first, so a channel whose close() throws leaves nothing closing and nothing in flight.
      this.releasing -= 1;
      this.closing.delete(connection);
      connection.channel.close();
    }
  }

  /**
   * Ends the connected connection and one still opening, and answers once every close in progress has ended, one a
   * displaced or a failed connect began included, so no channel of this client is left open; idempotent.
   */
  public async disconnect(): Promise<void> {
    const open = [this.connection, this.connecting, ...this.closing].filter(
      (item): item is SparkConnection => item !== null,
    );
    this.connection = null;
    this.connecting = null;
    this.setConnected(false);
    await Promise.all(open.map((item) => this.close(item)));
  }

  /** The caution for a connection that sends no token, whose server ran its calls; nothing with a token. */
  public connectWarnings(): SparkWarning[] {
    const options = this.connection?.options;
    if (options === undefined || options.token !== undefined) return [];
    return [{ message: SPARK_ERROR_SENTENCES.tokenlessCaution(options.endpoint.host, options.endpoint.port) }];
  }

  /**
   * Test Connection only. With a token configured, one AnalyzePlan without it on a fresh session id, under the control
   * deadline or `deadline` where that is earlier, and, when it was answered, ReleaseSession of that id the same way: an
   * answer means the server runs calls without checking a token. A refusal or any other failure answers []. Without a
   * token nothing is sent, because `connectWarnings()` already cautions.
   */
  public async testConnectionWarnings(deadline: Date): Promise<SparkWarning[]> {
    const connection = this.connection;
    if (connection === null || connection.options.token === undefined) return [];
    const bare = { channel: connection.channel, metadata: sparkCallMetadata(undefined) };
    const probe: SparkSessionRef = { sessionId: crypto.randomUUID() };
    try {
      await SparkClient.version(bare, probe, deadline);
    } catch {
      return [];
    }
    try {
      await bare.channel.unary(
        "ReleaseSession",
        releaseSessionRequest(probe),
        SparkClient.control(bare.metadata, SPARK_CONTROL_DEADLINE_MS, deadline),
      );
    } catch {
      // The caution stands; the server drops an unreleased session after its idle timeout.
    }
    const { host, port } = connection.options.endpoint;
    return [{ message: SPARK_ERROR_SENTENCES.tokenUnchecked(host, port) }];
  }

  /** True while a run, or a session release, of any of this client's connections is in progress. */
  public hasRunsInFlight(): boolean {
    return this.releasing > 0 || this.reachable().some((connection) => connection.runs.runsInFlight() > 0);
  }

  /** The connected connection, one still opening, and every one whose close is still stopping its runs. */
  private reachable(): SparkConnection[] {
    return [this.connection, this.connecting, ...this.closing].filter(
      (connection): connection is SparkConnection => connection !== null,
    );
  }

  private requireConnection(): SparkConnection {
    if (!this.state.connected || this.connection === null) {
      throw new DatabaseConfigError(SPARK_CLIENT_SENTENCES.notConnected);
    }
    return this.connection;
  }

  // -- statements ----------------------------------------------------------------------------------------------------

  /**
   * One statement in its scope's session (a statement session without a scope), until `deadline`, the call's. Bound
   * parameters, a scripting block, a Unicode space and an unquoted address Studio's reader reads differently are
   * refused before any call.
   */
  public async query(
    sql: string,
    params: readonly unknown[] | undefined,
    queryId: string | undefined,
    scope: string | undefined,
    deadline: Date,
  ): Promise<SparkQueryResult> {
    if (params !== undefined && params.length > 0) throw new QueryError(SPARK_STATEMENT_SENTENCES.boundParameters);
    const refusal = scriptBlockRefusal(sql) ?? unicodeSpaceRefusal(sql) ?? uriFormRefusal(sql);
    if (refusal !== undefined) throw new QueryError(refusal);
    const connection = this.requireConnection();
    try {
      const started = performance.now();
      const result = await connection.runs.run({
        sql,
        queryId,
        session: () => connection.sessions.forScope(scope),
        deadline,
      });
      return toQueryResult(result, Math.round(performance.now() - started));
    } catch (error) {
      throw toDatabaseError(error);
    }
  }

  /**
   * Stop: true once the run settled as cancelled within the control deadline, false for an unknown or finished run. A
   * run on a connection whose close is still stopping it is reached too.
   */
  public async cancelQuery(queryId: string): Promise<boolean> {
    const answers = await Promise.all(this.reachable().map((connection) => connection.runs.cancel(queryId)));
    return answers.includes(true);
  }

  /**
   * Releases the scope's request session. Spark has no transaction across statements, so there is never one to roll
   * back, and the answer is always "none".
   */
  public async endOpenQueryTransaction(scope?: string): Promise<"none"> {
    const connection = this.connection;
    if (scope === undefined || connection === null) return "none";
    this.releasing += 1;
    try {
      await connection.sessions.endScope(scope);
    } finally {
      this.releasing -= 1;
    }
    return "none";
  }

  // -- the metadata session ------------------------------------------------------------------------------------------

  /**
   * One statement the client wrote, in one of the connection's metadata slots, on the metadata session, read again once
   * on a new one when the server closed it, until `deadline`, the deadline of the read it belongs to. Its waits count
   * against it: the wait for a slot, and the wait for the metadata session's setup, the first one and the repeat's. A
   * statement whose deadline passes before it is sent is refused with the not-sent sentence. The repeat comes only
   * after the statement was sent on the session the server closed, so a repeat whose deadline passes before it is sent
   * again, waiting for the new session's setup or at its send, is refused with the sentence of a lost metadata session
   * instead.
   */
  private metadataSql(connection: SparkConnection, sql: string, deadline: Date): Promise<SparkStatementResult> {
    const beforeSend = (repeat: boolean) =>
      repeat ? () => SPARK_ERROR_SENTENCES.metadataSessionLost : SPARK_ERROR_SENTENCES.deadlineBeforeSend;
    return connection.metadataSlots.run(deadline, () =>
      connection.sessions.readMetadata(
        (session, repeat) =>
          connection.runs.run({ sql, session: async () => session, deadline, deadlineBeforeSend: beforeSend(repeat) }),
        (setup, repeat) => beforeDeadline(setup, deadline, beforeSend(repeat)(connection.options.callTimeoutMs)),
      ),
    );
  }

  /** Config get_all under `prefix` on the metadata session; Spark answers each key with the prefix removed. */
  private confAll(connection: SparkConnection, prefix: string): Promise<Readonly<Record<string, string>>> {
    return connection.sessions.readMetadata(async (session) => {
      const answer = await mapControl(sparkErrorConnection(connection.options), () =>
        connection.channel.unary(
          "Config",
          configGetAllRequest(session, prefix),
          SparkClient.control(connection.metadata),
        ),
      );
      const pairs = (answer as { pairs?: readonly { key?: unknown; value?: unknown }[] | null }).pairs ?? [];
      return Object.fromEntries(
        pairs.map((pair) => [String(pair.key), typeof pair.value === "string" ? pair.value : ""]),
      );
    });
  }

  /** The tree's statements on `connection`, every statement of the read under `deadline`, the call's. */
  private introspectDeps(connection: SparkConnection, deadline: Date): introspect.SparkIntrospectDeps {
    return {
      runSql: (sql) => this.metadataSql(connection, sql, deadline),
      confKeys: async (prefix) => Object.keys(await this.confAll(connection, prefix)),
    };
  }

  private monitoringDeps(connection: SparkConnection, deadline: Date): SparkMonitoringDeps {
    return {
      // A server's text, shown as the connect path quotes it: a token withheld and the length bounded.
      version: async () =>
        sparkVersionText(
          await connection.sessions.readMetadata((session) =>
            mapControl(sparkErrorConnection(connection.options), () => SparkClient.version(connection, session)),
          ),
          connection.options.secretForms,
        ),
      confAll: (prefix) => this.confAll(connection, prefix),
      currentNamespace: async () => (await this.metadataSql(connection, "SHOW CURRENT NAMESPACE", deadline)).rows.at(0),
      tableCount: async (catalog, namespace) =>
        (await introspect.listObjects(this.introspectDeps(connection, deadline), [catalog, namespace], "table")).length,
    };
  }

  /**
   * Every read of the tree and the panels: connected, and every failure mapped once. A read whose connection's close
   * began, a disconnect's or a second connect's, ended cancelled, whatever its call met then, so a channel that close
   * shut is never reported as a server that did not answer.
   */
  private async surface<T>(read: (connection: SparkConnection) => Promise<T>): Promise<T> {
    const connection = this.requireConnection();
    try {
      return await read(connection);
    } catch (error) {
      throw toDatabaseError(
        this.closes.has(connection) ? new SparkError("cancelled", SPARK_ERROR_SENTENCES.cancelled) : error,
      );
    }
  }

  // -- the object surface: every read until `deadline`, the call's ---------------------------------------------------

  public async listContainers(parent: readonly string[], deadline: Date): Promise<Container[]> {
    if (parent.length >= CONTAINER_DEPTH) {
      this.requireConnection();
      return [];
    }
    return this.surface((connection) =>
      parent.length === 0
        ? introspect.listCatalogs(this.introspectDeps(connection, deadline))
        : introspect.listNamespaces(this.introspectDeps(connection, deadline), parent[0]),
    );
  }

  public async countObjects(container: readonly string[], deadline: Date) {
    const checked = checkedContainer(container);
    return this.surface((connection) => introspect.countObjects(this.introspectDeps(connection, deadline), checked));
  }

  public async listObjects(container: readonly string[], kind: string, deadline: Date) {
    const checked = checkedContainer(container);
    return this.surface((connection) =>
      introspect.listObjects(this.introspectDeps(connection, deadline), checked, kind),
    );
  }

  public async describeObject(path: readonly string[], kind: string, deadline: Date) {
    const checked = checkedObjectPath(path, kind);
    return this.surface((connection) =>
      introspect.describeObject(this.introspectDeps(connection, deadline), checked, kind),
    );
  }

  /**
   * One deadline for the whole read, the call's: its listing and every DESCRIBE TABLE run in the time that is left.
   * Once that time is up the read fails as a statement past its deadline fails, with no details, and sends nothing
   * more.
   */
  public async describeObjects(container: readonly string[], kind: string, limit: number | undefined, deadline: Date) {
    const checked = checkedContainer(container);
    return this.surface((connection) =>
      introspect.describeObjects(this.introspectDeps(connection, deadline), checked, kind, limit),
    );
  }

  public async readObjectSource(path: readonly string[], kind: string, deadline: Date) {
    const checked = checkedObjectPath(path, kind);
    return this.surface((connection) =>
      introspect.readObjectSource(this.introspectDeps(connection, deadline), checked, kind),
    );
  }

  // -- panels --------------------------------------------------------------------------------------------------------

  public async getOverview(deadline: Date) {
    return this.surface((connection) => readOverview(this.monitoringDeps(connection, deadline)));
  }

  /** One AnalyzePlan on the metadata session, which also keeps that session from idling out. */
  public async getHealth(deadline: Date) {
    return this.surface((connection) => readHealth(this.monitoringDeps(connection, deadline)));
  }
}
