/**
 * NETCONF's provider implementation: one device, read only, over the SSH session a handle's link holds, opened again
 * when the session under it ended (`device-link.ts`).
 *
 * COMPOSITION AND DELEGATION ONLY. The dial, the host key pin and the egress rule live in `dial.ts`, the framing and the
 * message matching in `session.ts`, which request answers which question in `reader.ts`, the console's read request
 * in `read-request.ts`, the connection's reading in `connection-options.ts`, the call's time in `time.ts` and the
 * error kinds in `kinds.ts`. What stays here is which read each call makes, within which deadline, and how its
 * refusals leave the record.
 *
 * READ ONLY IS STRUCTURAL, NOT A MODE: the request builder (`requests.ts`) writes four read operations and
 * close-session and no edit-config, so nothing a call here asks can be a write.
 *
 * THE DRIVER IS REACHED LAZILY. The session is opened through one literal `import("./wire")`, the only way the record
 * reaches the dial, ssh2 and the socket, so importing the package's entry loads no driver (the build holds it).
 *
 * A HANDLE KEEPS ANSWERING. Studio's host holds a handle until its own idle sweep or a removal, and a device ends a
 * session on its own idle timeout. So every call that reads the device resolves its reader through the handle's link
 * first, which opens a new session through the call's own egress service when the one under it ended, and uses that
 * reader to its end; a call in flight when its session ended fails with that ending and is never sent again. The
 * tree's containers, health and the overview answer from the facts of the last open and send nothing.
 *
 * Three kinds of answer appear below and the difference is deliberate:
 *   a read this engine performs            the device is asked and rows come back
 *   a question this engine has none of     an empty answer, which is the truthful one
 *   a question it cannot answer, or an     a stated refusal, never an empty answer, because an empty answer draws
 *   action it will not perform             "none" where the truth is "not applicable to this engine"
 *
 * AGENT MODE. A session opened under a read-only policy is an agent-mode session: its console, a node's source or a
 * key's raw XML, and its overview answer their reason (`agent-surface.ts`), since each would pass a device's answer,
 * or a figure the record filled in, past the withheld-node check; its tree, its key levels and its health answer names
 * and facts only, as on every session. One opened to be sent statements under it answers the read-only execute: one
 * request of the agent's reader (`agent-statement.ts`), refused before anything is sent when it is not one of agent
 * mode's reads, then read over a session opened for that read alone, dialled through the execute call's own egress
 * service, which reads the device's YANG modules and decides what is withheld before the read is sent, and closed when
 * it ends (`agent-read.ts`).
 *
 * TIME IS THE CALL'S (`time.ts`): every request waits the shorter of its own cap and what its call has left, on the
 * clock and timer seam the implementation is built with, `Date.now` and `setTimeout` unless a test hands its own. An
 * agent read's time budget is what its execute call has left.
 */
import type {
  CallContext,
  DatabaseOverview,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KindCount,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
  ObjectSourcePart,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { type ReadOnlyExecute, rowsSource } from "@libredb/provider-sdk/calls";
import type { NetconfAgentClient } from "./agent-client";
import { netconfAgentResult, runNetconfAgentReadWithin } from "./agent-read";
import { readNetconfAgentStatement } from "./agent-statement";
import { NETCONF_AGENT_WITHHELD } from "./agent-surface";
import { type NetconfConnection, readConnection } from "./connection-options";
import { DeviceLink, type OpenedReader } from "./device-link";
import { keyScanPage } from "./key-scan";
import { parseKeyPath, type LevelEntry, type PathNode } from "./keypath";
import { QueryError, RefusedBeforeSendError, TimeoutError, toThrown } from "./kinds";
import type { NetconfAgentBudget } from "./read-only-budget";
import type { OpenCall } from "./open";
import { asReadError } from "./read-failures";
import { parseReadRequest } from "./read-request";
import type { DeviceFacts, ReaderRows, TopLevelNode } from "./reader";
import { type CallTime, type Clock, type Schedule, stoppedError, SYSTEM_SCHEDULE } from "./time";

/** What the record needs from the layer that talks to the device: the reader's surface, each read on a call's time. */
export interface DeviceReader {
  readonly facts: DeviceFacts;
  topLevelNodes(datastore: string, module: string, time: CallTime): Promise<readonly TopLevelNode[]>;
  children(datastore: string, path: readonly PathNode[], time: CallTime): Promise<readonly LevelEntry[]>;
  rows(datastore: string, path: readonly PathNode[], limit: number, time: CallTime): Promise<ReaderRows>;
  moduleText(module: string, time: CallTime): Promise<string>;
  sourceXml(datastore: string, path: readonly PathNode[], time: CallTime): Promise<string>;
  close(time: CallTime): Promise<void>;
}

/**
 * What one open holds: the link to the device's reader, which opens the next session when one ended, the connection
 * it was opened with, and whether it is agent-mode.
 */
export interface NetconfHandle {
  readonly link: DeviceLink;
  readonly connection: NetconfConnection;
  /** Opened under a read-only policy: the console, Source and the overview answer their reason. */
  readonly agentMode: boolean;
}

/** What the implementation is built over: the clock and the timer seam every call's time runs on, and the opener. */
export interface NetconfSeams {
  readonly now: Clock;
  readonly schedule: Schedule;
  /**
   * The console's reader over one session, and whether that session ended: through `wire.ts`'s node ports unless a
   * test hands its own. The open, and every reopen of a session that ended.
   */
  readonly openReader: (connection: NetconfConnection, call: OpenCall) => Promise<OpenedReader>;
  /** One agent read's own session and client: through `wire.ts`'s node ports unless a test hands its own. */
  readonly openAgent: (connection: NetconfConnection, call: OpenCall) => Promise<NetconfAgentClient>;
}

/** Studio's own refusal on the agent's statement path, made before anything is sent. */
export const NETCONF_PROVIDER_SENTENCES = Object.freeze({
  noEstimate: "NETCONF composes no estimating plan for the agent",
});

const SENTENCES = Object.freeze({
  twoLevels: "A NETCONF connection names a datastore and then a module, so a container is one or two names.",
  keysPanel:
    "Keys are listed by the Keys panel, one level at a time, and not by this listing. Open the node and use Browse Keys.",
  readsOnly:
    "This provider reads a device and does not write to it: it sends get, get-config, get-data, get-schema and close-session, and nothing else. A read request names a datastore and a path.",
  sourceNodePath: "A node's source is addressed by its datastore, its module and the node, so the path is three names.",
  sourceKeyPath:
    "A key's source is addressed by its key path, which begins with the datastore, so the path is one name.",
  cutListing: "This listing was cut to the limit the caller asked for.",
});

/** The words a write looks like, so a user who types one is told what this provider is. */
const WRITE_WORDS =
  /\b(edit-config|copy-config|delete-config|commit|lock|unlock|discard-changes|kill-session|set|write|create|update|delete)\b/i;

/** Whether `statement` is plainly a read request, so a word like "delete" inside its data is not read as a write. */
function looksLikeReadRequest(statement: string): boolean {
  const text = statement.trim();
  return text.startsWith("{") && text.includes('"datastore"') && text.includes('"path"');
}

/** The console's reader through the driver chunk, opened by the one literal dynamic import of `wire.ts`. */
async function openReaderThroughWire(connection: NetconfConnection, call: OpenCall): Promise<OpenedReader> {
  const wire = await import("./wire");
  return wire.openReader(connection, call);
}

/** One agent read's session and client through the driver chunk, by the same literal dynamic import of `wire.ts`. */
async function openAgentThroughWire(connection: NetconfConnection, call: OpenCall): Promise<NetconfAgentClient> {
  const wire = await import("./wire");
  return wire.openAgent(connection, call);
}

/** One call's time on the implementation's clock and timer seam. */
function timeOf(seams: NetconfSeams, ctx: CallContext): CallTime {
  return { deadline: ctx.deadline, signal: ctx.signal, now: seams.now, schedule: seams.schedule };
}

/**
 * The reader one call reads through, resolved once at its start: the handle's current one, or a newly opened one
 * when the session under it ended, opened through this call's egress service and on its time.
 */
function readerFor(seams: NetconfSeams, handle: NetconfHandle, ctx: CallContext): Promise<DeviceReader> {
  return handle.link.reader({ egress: ctx.socketEgress, time: timeOf(seams, ctx) });
}

/** The datastore and module a container names, or the refusal of a container that names fewer. */
function requireModule(container: readonly string[]): readonly [string, string] {
  const [datastore, moduleName] = container;
  if (!datastore || !moduleName) throw new QueryError(SENTENCES.twoLevels);
  return [datastore, moduleName];
}

/** A kind this engine lists, or the refusal naming it. */
function requireKind(kind: string): "node" | "key" {
  if (kind !== "node" && kind !== "key") throw new QueryError(`This engine has no object kind named ${kind}.`);
  return kind;
}

/**
 * The open: the connection read and checked before anything is dialled, then one session and the device's YANG
 * library read on it, within the open's time.
 */
async function open(seams: NetconfSeams, ctx: OpenContext): Promise<OpenAnswer<NetconfHandle>> {
  try {
    const connection = readConnection(ctx);
    const opened = await seams.openReader(connection, { egress: ctx.socketEgress, time: timeOf(seams, ctx) });
    return {
      handle: {
        link: new DeviceLink(opened, connection, seams.openReader),
        connection,
        agentMode: ctx.policy.readOnly,
      },
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The console's run of one read request.
 *
 * It PARSES first and refuses second, so a user who types a write is told what this provider is rather than what its
 * parser could not read, and nothing is sent for either.
 *
 * `request.page` is not read: the manifest's console execute honours `readOnly` alone, so a read answers its rows in
 * one result, up to its own limit, and declares no page applied.
 */
async function execute(
  seams: NetconfSeams,
  handle: NetconfHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await agentRead(seams, handle, request.statement, request.readOnly, ctx);
    // On an agent-mode session the agent reads through the read-only execute; the console, which reads any path and
    // answers every value, is refused before anything is sent.
    if (handle.agentMode) throw new RefusedBeforeSendError(NETCONF_AGENT_WITHHELD.query);
    if (WRITE_WORDS.test(request.statement) && !looksLikeReadRequest(request.statement)) {
      throw new QueryError(SENTENCES.readsOnly);
    }
    const read = parseReadRequest(request.statement);
    const started = seams.now();
    const reader = await readerFor(seams, handle, ctx);
    const rows = await reader.rows(read.datastore, read.path, read.limit, timeOf(seams, ctx));
    return {
      results: [
        rowsSource(
          rows.fields.map((name) => ({ name })),
          rows.rows.map((row) => rows.fields.map((field) => row[field])),
          rows.rowCount,
        ),
      ],
      warnings: [],
      executionTimeMs: seams.now() - started,
      pageApplied: false,
    };
  } catch (error) {
    throw toThrown(asReadError(error));
  }
}

/**
 * One agent read: an estimating plan and a request the agent's reader refuses are refused before anything is sent,
 * and a call with no time left sends nothing; then the read runs over a session opened for it alone, dialled through
 * this execute call's own egress service and closed when the read ends, so nothing of one read reaches the next, with
 * what the call has left as the read's time budget. Its answer is refused past the row, byte or time budget rather
 * than cut, and a failure is worded by its category (`agent-read.ts`).
 */
async function agentRead(
  seams: NetconfSeams,
  handle: NetconfHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new RefusedBeforeSendError(NETCONF_PROVIDER_SENTENCES.noEstimate);
  }
  const reading = readNetconfAgentStatement(statement);
  if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
  const time = timeOf(seams, ctx);
  const left = Math.floor(ctx.deadline - seams.now());
  if (left <= 0 || ctx.signal.aborted) throw stoppedError(time, "read");
  const budget: NetconfAgentBudget = {
    statementTimeoutMs: left,
    maxResultRows: readOnly.budget.maxRows,
    maxResultBytes: readOnly.budget.maxBytes,
  };
  const started = seams.now();
  const answer = await runNetconfAgentReadWithin(
    () => seams.openAgent(handle.connection, { egress: ctx.socketEgress, time }),
    reading.plan,
    budget,
    seams.schedule,
  );
  const result = netconfAgentResult(answer, budget, seams.now() - started);
  return {
    results: [
      rowsSource(
        result.fields.map((name) => ({ name })),
        result.rows.map((row) => result.fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: result.warnings ?? [],
    executionTimeMs: result.executionTime,
    pageApplied: false,
  };
}

/**
 * The count of top-level nodes of one module in one datastore. The `key` kind is not counted: the Keys panel
 * enumerates it, so counting it would put every key in the tree and in plan mode's prompt.
 *
 * A refused read is `{ unavailable }`, never 0: a zero would draw an empty module where the truth is that the read was
 * refused. Which failures answer here and which rise is decided by scope: a refusal of this one read, or its wait
 * running out, answers for this kind alone, while one that spoils the whole connection rises, or every module would
 * read "unavailable" while the connection itself still looked healthy, and a defect of this package rises as itself
 * rather than being drawn in the tree as the module's count. A reader that cannot be opened again spoils the whole
 * connection too, so it is resolved before the read and its failure rises.
 */
async function count(
  reader: () => Promise<DeviceReader>,
  container: readonly string[],
  time: CallTime,
): Promise<Record<string, KindCount>> {
  const [datastore, moduleName] = requireModule(container);
  const device = await reader();
  try {
    const nodes = await device.topLevelNodes(datastore, moduleName, time);
    return { node: { count: nodes.length } };
  } catch (failure) {
    const error = asReadError(failure);
    if (error instanceof QueryError || error instanceof TimeoutError) return { node: { unavailable: error.message } };
    throw error;
  }
}

async function list(reader: () => Promise<DeviceReader>, container: readonly string[], kind: string, time: CallTime) {
  const [datastore, moduleName] = requireModule(container);
  if (requireKind(kind) === "key") throw new QueryError(SENTENCES.keysPanel);
  const nodes = await (await reader()).topLevelNodes(datastore, moduleName, time);
  return nodes.map((node) => ({ path: [datastore, moduleName, node.name], name: node.name, kind: "node" }));
}

/**
 * A node's shape, with no value in it: a description is built from names and never from what the device returned,
 * since the read-only account that cannot write still reads password hashes and keystore entries.
 */
function describe(path: readonly string[], kind: string): ObjectDetail {
  requireKind(kind);
  return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
}

async function tree(
  seams: NetconfSeams,
  handle: NetconfHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  const time = timeOf(seams, ctx);
  const reader = (): Promise<DeviceReader> => readerFor(seams, handle, ctx);
  const { facts } = handle.link;
  switch (request.action) {
    case "containers": {
      const parent = request.parent ?? [];
      if (parent.length === 0) {
        return { containers: facts.datastores.map((name) => ({ path: [name], name, level: 0 })) };
      }
      if (parent.length === 1) {
        return {
          containers: facts.modules.map((name) => ({ path: [...parent, name], name, level: 1, kinds: ["node"] })),
        };
      }
      throw new QueryError(SENTENCES.twoLevels);
    }
    case "count":
      return { counts: await count(reader, request.container, time) };
    case "list":
      return { objects: await list(reader, request.container, request.kind, time) };
    case "describe":
      return { detail: describe(request.path, request.kind) };
    case "describeMany": {
      const objects = await list(reader, request.container, request.kind, time);
      const taken = request.limit === undefined ? objects : objects.slice(0, request.limit);
      const details = taken.map((object) => describe(object.path, request.kind));
      const batch: ObjectDetailBatch =
        taken.length === objects.length
          ? { details }
          : { details, truncated: { limit: taken.length, reason: SENTENCES.cutListing } };
      return batch;
    }
  }
}

/**
 * One part of a source document. `stored` is a claim this package can defend: the YANG text is the module's own text
 * as `<get-schema>` served it, and the XML is the bytes the device sent, sliced rather than re-printed from a parsed
 * tree. Neither is a reconstruction, which is what `regenerated` would have to say.
 */
function part(id: string, text: string, language: "plaintext" | "xml"): ObjectSourcePart {
  return { id, label: id, text, language, form: "complete", origin: "stored" };
}

/**
 * The Source tab's text. A node answers its module's YANG text, which the editor does not highlight, so it is
 * `plaintext` rather than an invented language id; a key answers the entry's own XML as the device sent it, or, where
 * the device answered no data for it, the engine's statement naming the datastore and the path below it, since a
 * source part is never empty. The paths differ because the two kinds are addressed differently: a node is
 * `[datastore, module, node]`, and a key is ONE segment, the key path, which begins with the datastore because the key
 * scan's prefix has nowhere else to carry it.
 */
async function source(
  seams: NetconfSeams,
  handle: NetconfHandle,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  const { path, kind } = request;
  // A node's source and a key's raw XML are the device's own text, past the withheld-node check.
  if (handle.agentMode) throw new QueryError(NETCONF_AGENT_WITHHELD.source);
  const time = timeOf(seams, ctx);
  if (kind === "node") {
    const [datastore, moduleName, node] = path;
    if (datastore === undefined || moduleName === undefined || node === undefined || path.length !== 3) {
      throw new QueryError(SENTENCES.sourceNodePath);
    }
    const text = await (await readerFor(seams, handle, ctx)).moduleText(moduleName, time);
    return { path: [...path], kind, parts: [part(`${moduleName}.yang`, text, "plaintext")] };
  }
  if (kind !== "key") throw new QueryError(`This engine publishes no source text for the kind ${kind}.`);
  const [keyPath] = path;
  if (keyPath === undefined || path.length !== 1) throw new QueryError(SENTENCES.sourceKeyPath);
  const [datastore, ...rest] = keyPath.split("/");
  if (datastore === undefined || datastore === "" || rest.length === 0) throw new QueryError(SENTENCES.sourceKeyPath);
  const below = rest.join("/");
  const text = await (await readerFor(seams, handle, ctx)).sourceXml(datastore, parseKeyPath(below), time);
  if (text.trim() === "") {
    const unavailable = `The ${datastore} datastore holds no data at ${below}.`;
    return { path: [...path], kind, parts: [{ id: keyPath, label: keyPath, unavailable, statement: true }] };
  }
  return { path: [...path], kind, parts: [part(keyPath, text, "xml")] };
}

/**
 * Health, from the facts the open read and nothing beside them: a device publishes no cache figure a NETCONF client
 * can read, so "unknown" is the honest value rather than a fabricated 0, and no figure repeats the module list, which
 * RFC 8525 section 6 calls sensitive.
 */
function health(handle: NetconfHandle): HealthInfo {
  return {
    databaseSize: `${handle.link.facts.modules.length} modules in the YANG library`,
    cacheHitRatio: "unknown",
    slowQueries: [],
    activeSessions: [],
  };
}

/**
 * The overview: only the capabilities that change how a read is built, and the counts of datastores and modules,
 * never the module list itself. A device has no tables and no indexes: its data is a YANG tree, which the object
 * browser walks.
 */
function overview(handle: NetconfHandle): DatabaseOverview {
  const { facts } = handle.link;
  return {
    version: facts.nmda ? "NETCONF with NMDA (get-data)" : "NETCONF without NMDA",
    uptime: "unknown",
    maxConnections: 0,
    databaseSize: `${facts.datastores.length} datastores, ${facts.modules.length} modules`,
    tableCount: 0,
    indexCount: 0,
  };
}

async function panel(handle: NetconfHandle, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  // The host sends only a panel the manifest offers, so another one is a defect of the caller.
  if (request.panel !== "overview") throw new Error(`The NETCONF package offers no ${request.panel} panel.`);
  // On an agent-mode session the zeros of the overview would read as the device's own figures; the reason is answered.
  if (handle.agentMode) throw new QueryError(NETCONF_AGENT_WITHHELD.overview);
  return { overview: overview(handle) };
}

/** `run`, its failures converted as a read's and then thrown as the record throws them. */
async function answered<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toThrown(asReadError(error));
  }
}

/**
 * The implementation over `seams`, the wall clock, the runtime's timers and the node ports unless a test hands its
 * own. Studio's host calls this once, through the package's entry; nothing is shared between sessions but the seams.
 */
export function netconfProviderImpl(seams: Partial<NetconfSeams> = {}): ProviderImpl<NetconfHandle> {
  const built: NetconfSeams = {
    now: seams.now ?? Date.now,
    schedule: seams.schedule ?? SYSTEM_SCHEDULE,
    openReader: seams.openReader ?? openReaderThroughWire,
    openAgent: seams.openAgent ?? openAgentThroughWire,
  };
  return {
    open: (ctx) => open(built, ctx),
    close: (handle, ctx) => answered(() => handle.link.close(timeOf(built, ctx))),
    health: (handle) => answered(() => health(handle)),
    console: { execute: (handle, request, ctx) => execute(built, handle, request, ctx) },
    objects: {
      tree: (handle, request, ctx) => answered(() => tree(built, handle, request, ctx)),
      source: (handle, request, ctx) => answered(() => source(built, handle, request, ctx)),
      keyScan: (handle, request, ctx) =>
        answered(async () => keyScanPage(await readerFor(built, handle, ctx), request, timeOf(built, ctx))),
    },
    monitoring: { panel: (handle, request) => answered(() => panel(handle, request)) },
  };
}
