/**
 * Load and Release, the only state changes the Milvus provider sends,
 * reached only through the admin-only, audited maintenance route and never from the console, the agent or MCP.
 *
 * Both are per-row operations with a preview: Load is confirmed plainly over the preview, and Release by the
 * collection's exact name. Read-only mode refuses both before any request, in etcd's sentences. One load at
 * a time per session (one opened connection) is Studio's own lock, because the server answers a second LoadCollection during a load
 * with Success; the preview and Load both refuse while GetLoadState answers LoadStateLoading, and Release is not
 * gated, so an administrator can still release a collection whose load does not finish.
 * LoadCollection returns in 15 to 103 ms and the load continues on the server, so Load then polls
 * GetLoadingProgress at once and every second for at most 10 s, inside the run's deadline; a load the server
 * continues after the poll is not covered by the lock. A lost answer reads "may have been applied" and is never resent.
 */
import type { MaintenancePreview, MaintenanceRunAnswer, MaintenanceRunRequest } from "@libredb/provider-sdk/calls";
import type { VectorFieldInfo } from "@libredb/provider-sdk/vector";
import type { GetLoadingProgressResponse, MilvusClient, WireIndexDescription } from "./client";
import type { MilvusReadOnlySource } from "./connection-options";
import { isEgressRefusal } from "./egress";
import { statusFailure, toProviderError } from "./error-table";
import { MilvusFailure, QueryCancelledError, QueryError, RefusedBeforeSendError, TimeoutError } from "./errors";
import {
  formatMilvusBytes,
  loadStateWord,
  type QueryNodeMemory,
  ROW_COUNT_ESTIMATE,
  readSystemInfo,
  statisticsRowCount,
} from "./monitoring";
import { type MilvusSurfaceContext, readCollectionIndexes, surfaceCall, surfaceErrorContext } from "./objects";
import { MILVUS_NAME } from "./request";
import { indexParam, vectorFieldInfos, withIndexKinds } from "./schema";
import { refuseReadOnly } from "./write-policy";

/** An operation the maintenance calls name: the engine lists Load and Release (the manifest's maintenance facet). */
type MaintenanceOperation = MaintenanceRunRequest["operation"];

/**
 * What Release does to every other client: the preview's summary, and the per-row control's description the manifest's
 * Release spec states (manifest.test holds the two equal).
 */
export const RELEASE_DESCRIPTION =
  "Every other client's search and query on this collection then fails with code 101 until it is loaded again.";

/** The poll's interval and window: GetLoadingProgress reports only 0, 50 and 100. */
export const MILVUS_LOAD_POLL_MS = 1_000;
export const MILVUS_LOAD_WINDOW_MS = 10_000;

/**
 * One load at a time per session: an in-memory FIFO lock, so per opened connection and per Studio process,
 * shared by every user of a shared seed. A waiter holds no limiter permit while it waits, and leaves the queue with
 * its signal's reason when that signal aborts, so the session's close frees every waiter. A release given twice frees once.
 */
export class MilvusLoadLock {
  private locked = false;
  private readonly waiting: Array<() => void> = [];

  get held(): boolean {
    return this.locked;
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve(this.releaser());
    }
    return new Promise<() => void>((resolve, reject) => {
      const admit = (): void => {
        signal.removeEventListener("abort", leave);
        resolve(this.releaser());
      };
      const leave = (): void => {
        this.waiting.splice(this.waiting.indexOf(admit), 1);
        reject(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      this.waiting.push(admit);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next === undefined) this.locked = false;
      else next();
    };
  }
}

/** The poll's pause, which holds no permit; an abort, the connection's close, ends it with the signal's reason. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Whether a failure is one the package answers with, the error table's or a refusal of the call's egress service: the
 * kinds a provider failure has, which a preview's note and a Load's progress read word; anything else is a defect.
 */
function isProviderFailure(error: unknown): error is Error {
  return error instanceof MilvusFailure || isEgressRefusal(error);
}

// -- the preview -------------------------------------------------------------------------------------------------------

const LOADING = "LoadStateLoading";

/** The refusal of the preview and of Load while Milvus is still loading the collection, whoever started that load. */
export const STILL_LOADING =
  "This collection is still loading on the server; open the preview again once it reads Loaded.";

/** How fresh the memory figures are: GetMetrics answers from a 5 s cache that every read resets. */
export const METRICS_NOTE = "as reported by the server, possibly several seconds old";

/** The preview's reads and nothing else: no `loadCollection` and no `releaseCollection`. */
export type MilvusPreviewClient = Pick<
  MilvusClient,
  "describeCollection" | "getLoadState" | "getCollectionStatistics" | "describeIndex" | "getMetricsSystemInfo"
>;

export interface MilvusMaintenanceTarget {
  readonly database: string;
  readonly collection: string;
}

/**
 * The collection a per-row operation names: `[database, collection]`, or `[collection]` in the connection's database.
 * Each segment meets Milvus's name rule before any call, so a path that names nothing Milvus could hold sends nothing.
 */
export function maintenanceTarget(path: readonly string[], defaultDatabase: string): MilvusMaintenanceTarget {
  if (path.length < 1 || path.length > 2) {
    throw new QueryError(
      `A Milvus maintenance target is [database, collection] or [collection], received ${JSON.stringify(path)}; nothing was sent.`,
    );
  }
  const target =
    path.length === 2 ? { database: path[0], collection: path[1] } : { database: defaultDatabase, collection: path[0] };
  for (const [label, name] of [
    ["database", target.database],
    ["collection", target.collection],
  ] as const) {
    if (!MILVUS_NAME.test(name)) {
      throw new QueryError(
        `${JSON.stringify(name)} is not a valid Milvus ${label} name: a name starts with a letter or _, holds only letters, digits and _, and is at most 255 characters; nothing was sent.`,
      );
    }
  }
  return target;
}

function notRun(type: MaintenanceOperation): QueryError {
  return new QueryError(`Milvus runs Load and Release, and not ${type}.`);
}

/** The query nodes' memory, or the sentence of the read that did not answer, which the preview's note carries. */
type MemoryRead = { readonly nodes: readonly QueryNodeMemory[] } | { readonly unavailable: string };

async function readQueryNodeMemory(
  client: Pick<MilvusClient, "getMetricsSystemInfo">,
  context: MilvusSurfaceContext,
): Promise<MemoryRead> {
  try {
    const answer = await surfaceCall(context, "metrics read", { database: context.database }, (options) =>
      client.getMetricsSystemInfo(options),
    );
    return { nodes: readSystemInfo(answer.response) };
  } catch (error) {
    // A server without GetMetrics, a user without the privilege, or text Studio cannot read: the figures are left
    // out and the note says why. Anything that is not a provider error is a defect and surfaces as itself.
    if (!isProviderFailure(error)) throw error;
    return { unavailable: error.message };
  }
}

function memoryFacts(read: MemoryRead): MaintenancePreview["facts"] {
  if ("unavailable" in read) return [];
  const single = read.nodes.length === 1;
  const perNode = read.nodes.flatMap((node) =>
    node.memory === undefined || node.memoryUsage === undefined
      ? []
      : [
          {
            label: single ? "Query-node memory" : `Query node ${node.id} memory`,
            value: `${formatMilvusBytes(node.memoryUsage)} used of ${formatMilvusBytes(node.memory)}`,
          },
        ],
  );
  const loaded = read.nodes.flatMap((node) => (node.loadedBinlogSize === undefined ? [] : [node.loadedBinlogSize]));
  if (loaded.length === 0) return perNode;
  const total = loaded.reduce((sum, bytes) => sum + bytes, 0);
  return [...perNode, { label: "Data loaded on query nodes", value: formatMilvusBytes(total) }];
}

/** Said when GetMetrics answered but listed no query node with both memory figures, so no memory fact is drawn. */
const NO_NODE_MEMORY = "GetMetrics listed no query node with its memory figures.";

function memoryNote(read: MemoryRead): string {
  if ("unavailable" in read) return `The server reported no query-node memory: ${read.unavailable}`;
  const reported = read.nodes.some((node) => node.memory !== undefined && node.memoryUsage !== undefined);
  return reported
    ? `Memory figures are ${METRICS_NOTE}; in standalone the memory is the whole process's.`
    : `The server reported no query-node memory: ${NO_NODE_MEMORY}`;
}

function vectorFieldFact(field: VectorFieldInfo, indexes: readonly WireIndexDescription[]): string {
  const index = indexes.find((candidate) => candidate.field_name === field.name);
  if (index === undefined) return `${field.nativeType}, no index`;
  const indexType = indexParam(index, "index_type") ?? "type not reported";
  return `${field.nativeType}, index ${index.index_name} (${indexType}, ${field.nativeMetric ?? "metric not reported"}), ${index.state}`;
}

/**
 * What a Load will read into memory: after the existence check, GetLoadState, GetCollectionStatistics, DescribeIndex
 * and GetMetrics together, each under its own permit, so the preview never holds more than the provider's four. It
 * refuses while Milvus is still loading the collection, and for a vector field with no index, which the server would
 * refuse too. The memory estimate is worded "about the raw data again in shared memory", measured for IVF_FLAT.
 */
async function loadPreview(
  client: MilvusPreviewClient,
  context: MilvusSurfaceContext,
  target: MilvusMaintenanceTarget,
  fields: readonly VectorFieldInfo[],
): Promise<MaintenancePreview> {
  const { database, collection } = target;
  const named = { collection_name: collection };
  const [state, statistics, indexes, memory] = await Promise.all([
    surfaceCall(context, `load state read of collection ${collection}`, target, (options) =>
      client.getLoadState(named, options),
    ),
    surfaceCall(context, `statistics read of collection ${collection}`, target, (options) =>
      client.getCollectionStatistics(named, options),
    ),
    readCollectionIndexes(client, context, database, collection),
    readQueryNodeMemory(client, context),
  ]);
  const indexed = withIndexKinds(fields, indexes);
  const unindexed = indexed.filter((field) => field.indexKind === null).map((field) => field.name);
  const rowCount = statisticsRowCount(statistics.stats);
  const refusal =
    state.state === LOADING
      ? STILL_LOADING
      : unindexed.length > 0
        ? `Vector field ${unindexed.join(", ")} has no index, and Milvus loads only a collection whose vector fields are all indexed: create the index first; Studio does not create one.`
        : undefined;
  return {
    summary: `Load collection ${collection} of database ${database} into query-node memory: expect about the raw data again in shared memory, which every client of this cluster shares until it is released.`,
    facts: [
      { label: "Load state", value: loadStateWord(state.state) },
      ...(rowCount === undefined
        ? []
        : [{ label: "Rows (estimate)", value: `${Number(rowCount).toLocaleString("en-US")} (${ROW_COUNT_ESTIMATE})` }]),
      ...indexed.map((field) => ({ label: `Vector field ${field.name}`, value: vectorFieldFact(field, indexes) })),
      ...memoryFacts(memory),
    ],
    ...(refusal === undefined ? {} : { refusal }),
    note: memoryNote(memory),
  };
}

/** What a Release does: the load state now, and what it does to every other client. Never refused for a loading collection. */
async function releasePreview(
  client: MilvusPreviewClient,
  context: MilvusSurfaceContext,
  target: MilvusMaintenanceTarget,
): Promise<MaintenancePreview> {
  const state = await surfaceCall(context, `load state read of collection ${target.collection}`, target, (options) =>
    client.getLoadState({ collection_name: target.collection }, options),
  );
  return {
    summary: `Release collection ${target.collection} of database ${target.database} from query-node memory. ${RELEASE_DESCRIPTION}`,
    facts: [{ label: "Load state", value: loadStateWord(state.state) }],
  };
}

/**
 * The preview of a per-row operation, read RPCs only, or its refusal with no call on a read-only connection. The
 * path's names are checked with no call; DescribeCollection runs first, because it is the target's existence check and
 * lists the vector fields, so an unknown collection or database is refused in error-table.ts's sentence before any other
 * read.
 */
export async function previewMilvusMaintenance(
  client: MilvusPreviewClient,
  context: MilvusPreviewContext,
  type: MaintenanceOperation,
  path: readonly string[],
): Promise<MaintenancePreview> {
  // The run itself is refused on a read-only connection, so a preview would describe a Load that cannot happen and
  // offer the confirm button the route then answers 400 to (#1418). Refused here in the same sentence, before any read.
  const readOnly = refuseReadOnly(context);
  if (readOnly !== undefined) throw new RefusedBeforeSendError(readOnly);
  if (type !== "load" && type !== "release") throw notRun(type);
  const target = maintenanceTarget(path, context.database);
  const describe = await surfaceCall(context, `preview of collection ${target.collection}`, target, (options) =>
    client.describeCollection({ collection_name: target.collection }, options),
  );
  return type === "load"
    ? loadPreview(client, context, target, vectorFieldInfos(describe))
    : releasePreview(client, context, target);
}

// -- Load and Release --------------------------------------------------------------------------------------------------

/** What only Load and Release call: this module is the one holder of `loadCollection` and `releaseCollection`. */
export type MilvusMaintenanceClient = Pick<
  MilvusClient,
  "getLoadState" | "getLoadingProgress" | "loadCollection" | "releaseCollection"
>;

/** What the preview and the run both read beside the surface. */
export interface MilvusPreviewContext extends MilvusSurfaceContext {
  /** Where the connection's read-only mode was set, if it is read-only. */
  readonly readOnly?: MilvusReadOnlySource;
}

export interface MilvusMaintenanceContext extends MilvusPreviewContext {
  /** The session's one-load lock. */
  readonly lock: MilvusLoadLock;
  /**
   * Aborted by the session's close. The run's budget signal carries it too, and ends a wait for the lock and the
   * poll's sleep; this one tells the close apart from the caller's stop in the sentence.
   */
  readonly lifetime: AbortSignal;
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

const NO_COLLECTION = "Load and Release name one collection, and none was named; nothing was sent.";
const LOCK_WAIT_CLOSED =
  "This Load waited for another Load on this connection, and the connection closed first; nothing was sent.";
const POLL_STOPPED =
  "Studio stopped watching the load because the connection closed; Milvus continues the load on the server.";
const POLL_CANCELLED =
  "Studio stopped watching the load because the call was cancelled; Milvus continues the load on the server.";
const LOCK_WAIT_CANCELLED =
  "This Load waited for another Load on this connection, and the call was cancelled first; nothing was sent.";
const PERCENTAGE = /^[0-9]+$/;

/**
 * GetLoadingProgress at once, then every second for at most 10 seconds and never past the run's deadline, a permit
 * only for each call and none while it sleeps: the poll reads only while a poll step of D is left (time.ts), so no
 * read is cut by the deadline. A Load accepted with less than that left is not watched at all, and says so; a poll
 * stopped before a whole second passed says it read once, so no sentence names 0 seconds watched. Milvus reports only
 * 0, 50 and 100, and continues a load after Studio stops watching it, or after a progress read fails: that Load was
 * accepted, so it reads as accepted, never as a failure to run again. A stop of the run's signal answers one way
 * wherever it lands, during a progress read or during the pause: the session's close and the caller's stop each in
 * their own sentence, and the deadline as the poll stopping watching. A read that fails with no provider failure, and a
 * pause that rejects with anything but the stop's own reason, are defects and are raised as themselves, a stop that
 * lands with them or not.
 */
async function watchLoad(
  client: MilvusMaintenanceClient,
  context: MilvusMaintenanceContext,
  target: MilvusMaintenanceTarget,
): Promise<string> {
  const { database, collection } = target;
  const started = context.now();
  const deadlineComes = () => context.now() + MILVUS_LOAD_POLL_MS >= context.budget.end;
  if (deadlineComes()) {
    return `Load accepted, continues on the server: Studio stopped watching before reading its progress, and collection ${collection} reads Loaded once Milvus finishes.`;
  }
  const stoppedWatching = (percent: number): string => {
    const seconds = Math.floor((context.now() - started) / 1000);
    const watched = seconds === 0 ? "after one progress read" : `after ${seconds} seconds`;
    return `Loading ${percent}%, continues on the server: Studio stopped watching ${watched}, and collection ${collection} reads Loaded once Milvus finishes.`;
  };
  /** The stop of the run's signal: the close, the caller, or the deadline, which stops the watch at `percent`. */
  const stopped = (percent: number | undefined): string => {
    if (context.lifetime.aborted) throw new QueryError(POLL_STOPPED);
    if (!context.budget.stoppedAtDeadline()) throw new QueryCancelledError(POLL_CANCELLED);
    return percent === undefined ? progressUnread(target) : stoppedWatching(percent);
  };
  let percent: number | undefined;
  for (;;) {
    let answer: GetLoadingProgressResponse;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one progress read at a time, each under its own permit.
      answer = await surfaceCall(context, `load progress read of collection ${collection}`, target, (options) =>
        client.getLoadingProgress({ collection_name: collection }, options),
      );
    } catch (error) {
      // Anything that is not a provider failure is a defect and surfaces as itself, a stop that came with it or not.
      if (!isProviderFailure(error)) throw error;
      if (context.budget.signal.aborted) return stopped(percent);
      // Milvus accepted the Load, so a progress read that fails is no failure of the Load and never invites a resend.
      return progressUnread(target);
    }
    if (!PERCENTAGE.test(answer.progress)) {
      throw new QueryError(
        `Milvus answered the load progress of collection ${collection} with no percentage; the load continues on the server.`,
      );
    }
    percent = Number(answer.progress);
    if (percent >= 100) return `Loaded: collection ${collection} of database ${database} is in query-node memory.`;
    if (context.now() - started >= MILVUS_LOAD_WINDOW_MS || deadlineComes()) return stoppedWatching(percent);
    try {
      // oxlint-disable-next-line no-await-in-loop -- the pause between two progress reads, holding no permit.
      await context.sleep(MILVUS_LOAD_POLL_MS, context.budget.signal);
    } catch (error) {
      // Only the run's stop ends the pause as a stop, the pause rejecting with the stop's own reason; any other
      // rejection is a defect and surfaces as itself.
      if (!(context.budget.signal.aborted && error === context.budget.signal.reason)) throw error;
      return stopped(percent);
    }
  }
}

/** A Load Milvus accepted whose progress Studio could not read. */
function progressUnread(target: MilvusMaintenanceTarget): string {
  return `Load accepted: Milvus accepted the Load of collection ${target.collection} of database ${target.database} and continues it on the server, and Studio could not read its progress; do not run it again: the collection reads Loaded once Milvus finishes.`;
}

/**
 * One load at a time on this session: the lock is taken before anything is sent and released when the Load settles,
 * on success, on a refusal, on a lost answer, when the poll ends and on a throw. The load state is read again under
 * the lock, so a collection the server is still loading sends no second LoadCollection. A lost answer is an unknown
 * outcome and is never resent.
 */
async function runLoad(
  client: MilvusMaintenanceClient,
  context: MilvusMaintenanceContext,
  target: MilvusMaintenanceTarget,
): Promise<string> {
  const { collection } = target;
  const named = { collection_name: collection };
  let unlock: () => void;
  try {
    unlock = await context.lock.acquire(context.budget.signal);
  } catch {
    if (context.lifetime.aborted) throw new QueryError(LOCK_WAIT_CLOSED);
    throw context.budget.stoppedAtDeadline()
      ? new TimeoutError(
          `This Load waited for another Load on this connection until its deadline of ${context.budget.ms.toLocaleString("en-US")} ms; nothing was sent.`,
        )
      : new QueryCancelledError(LOCK_WAIT_CANCELLED);
  }
  try {
    const state = await surfaceCall(context, `load state read of collection ${collection}`, target, (options) =>
      client.getLoadState(named, options),
    );
    if (state.state === LOADING) throw new QueryError(STILL_LOADING);
    const operation = `Load of collection ${collection}`;
    const answer = await surfaceCall(
      context,
      operation,
      target,
      (options) => client.loadCollection(named, options),
      true,
    );
    const refused = statusFailure(answer, "LoadCollection");
    if (refused !== undefined) throw toProviderError(refused, surfaceErrorContext(context, operation, target, true));
    return await watchLoad(client, context, target);
  } finally {
    unlock();
  }
}

/** Release is not gated by the lock or by a load in progress, so a collection whose load does not finish can be freed. */
async function runRelease(
  client: MilvusMaintenanceClient,
  context: MilvusMaintenanceContext,
  target: MilvusMaintenanceTarget,
): Promise<string> {
  const { database, collection } = target;
  const operation = `Release of collection ${collection}`;
  const answer = await surfaceCall(
    context,
    operation,
    target,
    (options) => client.releaseCollection({ collection_name: collection }, options),
    true,
  );
  const refused = statusFailure(answer, "ReleaseCollection");
  if (refused !== undefined) throw toProviderError(refused, surfaceErrorContext(context, operation, target, true));
  return `Released: collection ${collection} of database ${database} left query-node memory; every other client's search and query on it now fails with code 101 until it is loaded again.`;
}

/**
 * Runs Load or Release, or refuses before any request: on a read-only connection, for an operation Milvus does not
 * run, with no collection named, and for a name Milvus could not hold. `target` is the collection and `container` its
 * database, the connection's own when the route names none. The Milvus user must hold Milvus's own Load or Release
 * privilege too, which the server enforces.
 */
export async function runMilvusMaintenance(
  client: MilvusMaintenanceClient,
  context: MilvusMaintenanceContext,
  type: MaintenanceOperation,
  target?: string,
  container?: string,
): Promise<MaintenanceRunAnswer> {
  const started = context.now();
  const readOnly = refuseReadOnly(context);
  if (readOnly !== undefined) throw new RefusedBeforeSendError(readOnly);
  if (type !== "load" && type !== "release") throw notRun(type);
  if (target === undefined) throw new QueryError(NO_COLLECTION);
  const where = maintenanceTarget(container === undefined ? [target] : [container, target], context.database);
  const message = type === "load" ? await runLoad(client, context, where) : await runRelease(client, context, where);
  return { success: true, executionTime: context.now() - started, message };
}
