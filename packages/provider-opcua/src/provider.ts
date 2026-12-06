/**
 * OPC UA's provider implementation (#1677): one server endpoint's address space, read only, over the OPC UA library's
 * eight read services.
 *
 * READ ONLY BY CONSTRUCTION, and the construction is three files deep: `client.ts` names eight services and none
 * writes, `library.ts` is the only module that imports the library, and the package's seam guard
 * (tests/unit/seam-guard.test.ts) holds both across every module. No setting can turn writing on, because there is
 * nothing to turn on.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection is `connection-options.ts`, a session's rules `session.ts` over the
 * library bridge, the one held session `session-pool.ts`, the console's request `read-request.ts`, its rows
 * `results.ts`, history `history.ts`, a node's document `objects.ts`, the Keys panel's level page `key-scan.ts`, the
 * overview card `overview.ts`, and the agent's read `agent-statement.ts`, `agent-roots.ts`, `agent-read.ts` and
 * `agent-surface.ts`. What stays here is which read
 * each call makes, on which session, and how its refusals leave the record.
 *
 * THE LIBRARY IS LOADED BY THE FIRST SESSION, NEVER BY THE ENTRY. The record reaches the library through one literal
 * `import("./wire")`, made when the implementation first opens a session and kept for every later one, so the package's
 * entry holds the record, the manifest and the function table, and node-opcua with the hostname guard loads on the
 * first dial (the boot budget rule, build-steps.mjs). A connection its rules refuse loads nothing: it is read before
 * any session is asked for.
 *
 * ONE SESSION PER EDITOR CONNECTION, closed on every path out. A server's session table is shared with the plant's own
 * SCADA clients: measured, OPC PLC allows 100 and the in-process server 10. The open holds one pooled session, and every
 * console, Source, Keys panel and overview read runs on it, a forgotten session replaced once
 * (`OpcuaSessionPool.withSession`).
 *
 * AGENT MODE. A session opened under a read-only policy holds no OPC UA session: its open proves the server answers by
 * opening one session and closing it at once, a failure worded as an agent read's failures are, and every agent read
 * opens its own and closes it when it ends, so nothing of one read reaches the next. Such a session refuses the console, the Source document, the Keys panel,
 * health and the overview with their reasons (`agent-surface.ts`). One opened to be sent statements answers the read-only execute: one
 * read of `agent-statement.ts`'s table (a value read, a history read or a one-level browse), refused before anything is
 * sent when it is not one, then run by `agent-read.ts` through a client that holds the read services only and counts
 * them, only beneath the read roots the open was handed (`agent-roots.ts`): every other node id answers as an id the
 * server does not hold, with nothing sent for it.
 *
 * READ ROOTS ARE THE PACKAGE'S OWN GRAMMAR AT EVERY OPEN. An open handed read roots (`ctx.agentReadRoots`) refuses the
 * first root the package's grammar refuses (`readRootRefusals`), whatever the policy, before anything is dialled; an
 * open to be sent statements under a read-only policy with no roots is refused before anything is dialled, as Studio's
 * core refuses it first.
 *
 * TIME. Every read takes the call's time in whole seconds, floored (`time.ts`): a call with under a second left sends
 * nothing, and a read is answered at once when its time ends or its caller stops it, the agent's read at its time
 * budget and an editor's read at the call's timeout, a caller's stop before the deadline as cancelled. A read so
 * stopped sends no further request: a request already sent is the library's to finish within its own request timeout,
 * and what it answers is dropped.
 *
 * Every refusal leaves the record as the SDK's error of its kind (`toThrown`); a refusal of the call's egress service is
 * Studio's own answer and passes on as the very object.
 */
import {
  type CallContext,
  type DatabaseOverview,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type KeyScanAnswer,
  type KeyScanRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadOnlyExecute,
  type SourceRequest,
  sparseRowsSource,
  type Warning,
} from "@libredb/provider-sdk/calls";
import {
  agentFailure,
  boundedAgentClient,
  OPCUA_AGENT_FAILURE_SENTENCES,
  type OpcuaAgentAnswer,
  type OpcuaAgentResult,
  opcuaAgentResult,
  preflight,
  runOpcuaAgentRead,
} from "./agent-read";
import { OPCUA_READ_ROOTS_REQUIRED_SENTENCE, readRootRefusals, readRootSentence } from "./agent-roots";
import { type OpcuaAgentPlan, readOpcuaAgentStatement } from "./agent-statement";
import { OPCUA_AGENT_WITHHELD } from "./agent-surface";
import type { OpcuaReadOnlyClient } from "./client";
import { type OpcuaConnectionOptions, readConnection } from "./connection-options";
import { OPCUA_OBJECTS_FOLDER, OPCUA_SERVER_STATUS } from "./constants";
import { isEgressRefusal } from "./egress";
import {
  OpcuaCancelled,
  OpcuaConfigError,
  OpcuaProfileError,
  OpcuaQueryError,
  OpcuaRefusedBeforeSend,
  OpcuaTimeBudgetRefusal,
  OpcuaTimeout,
  toThrown,
} from "./errors";
import { historyEndSentence, readHistory } from "./history";
import {
  browseLevel,
  childBearingNodes,
  levelPage,
  levelScope,
  levelSlice,
  OPCUA_WHOLE_SPACE_REFUSED,
  resolvePath,
} from "./key-scan";
import { chunked, readChunkSize } from "./limits";
import { pathSegments } from "./node-id";
import { nodeSourceDocument } from "./objects";
import { serverStatusCard } from "./overview";
import type { OpcuaAgentBudget } from "./read-only-budget";
import { readRequest } from "./read-request";
import { emptyResult, historyRows, OPCUA_HISTORY_COLUMNS, type OpcuaResult, valueRows } from "./results";
import { OpcuaSessionPool } from "./session-pool";
import { callTimeMs, stoppedAtDeadline } from "./time";

/** How a session is opened: through the library's bridge in the wire, unless a test hands an opener of its own. */
export type OpcuaSessionOpener = (options: OpcuaConnectionOptions) => Promise<OpcuaReadOnlyClient>;

/** What the record reaches through `import("./wire")`: the library's read-only session opener. */
export interface OpcuaWire {
  readonly openLibrarySession: OpcuaSessionOpener;
}

/**
 * The seams the implementation is built over. Studio's host passes none: sessions are opened through the wire, loaded
 * by the literal `import("./wire")`, and the clock is `Date.now`, the clock Studio's deadlines are written on. A test
 * passes a session opener over a recorded or stated server, a wire of its own, or a fixed clock.
 */
export interface OpcuaSeams {
  readonly loadWire?: () => Promise<OpcuaWire>;
  readonly openSession?: OpcuaSessionOpener;
  readonly now?: () => number;
}

/** What one open holds. */
export interface OpcuaSession {
  readonly options: OpcuaConnectionOptions;
  /** Opened under a read-only policy: no session is held, and the console, Source, health and overview are refused. */
  readonly agentProfile: boolean;
  /** The read roots the open was handed, beneath which every agent read reads; empty where it was handed none. */
  readonly roots: readonly string[];
  /** The one session an editor's open holds; none on an agent-mode session. */
  readonly pool: OpcuaSessionPool | undefined;
}

/** What every call of one implementation shares: how a session is opened and the clock. */
interface Built {
  readonly openSession: OpcuaSessionOpener;
  readonly now: () => number;
}

/** Studio's own refusals on the agent's statement path, made before anything is sent. */
export const OPCUA_PROVIDER_SENTENCES = {
  noEstimate: "OPC UA composes no estimating plan for the agent",
  noTime:
    "The read was not sent: Studio gives an OPC UA agent read a time budget in whole seconds, and the call had less than a second left. Allow it more time.",
  cancelled: "The read was cancelled before it finished, so it was not answered.",
  editorNoTime:
    "The read was not sent: Studio gives an OPC UA read the call's time in whole seconds, and the call had less than a second left. Allow it more time.",
  editorTimeout: (ms: number): string =>
    `The read did not finish within ${ms / 1_000} s, the time the call had, so it was not answered. Read fewer nodes or a narrower window, or allow it more time.`,
  emptyConsole:
    'There is nothing to run. A read request names what to read: { "read": ["ns=3;s=SlowUInt1"] } for ' +
    'current values, or { "history": "ns=3;s=HistorianInt32", "limit": 500 } for raw history.',
} as const;

/** What a server publishes none of, which a figure must not stand for. */
const UNKNOWN = "unknown";

const importWire = (): Promise<OpcuaWire> => import("./wire");

/** A result as the contract carries it: one positional result over the keyed rows, with its warnings and its time. */
function answerOf(
  result: Pick<OpcuaResult | OpcuaAgentResult, "fields" | "rows">,
  warnings: readonly Warning[],
  executionTimeMs: number,
): ExecuteAnswer {
  const fields = result.fields;
  return {
    results: [
      sparseRowsSource(
        fields.map((name) => ({ name })),
        // A member a row lacks is an absent cell, which Studio leaves out of the row as the legacy rows lacked it.
        result.rows.map((row) => fields.map((field) => (Object.hasOwn(row, field) ? row[field] : undefined))),
        result.rows.length,
      ),
    ],
    warnings,
    executionTimeMs,
    pageApplied: false,
  };
}

/**
 * The open: the read roots and the policy first, then the connection's rules, each refused before anything is dialled;
 * then one session. An editor's open holds it in the pool; an agent-mode open closes it at once, and its failure to open
 * that session is worded as an agent read's (`agentFailure`), so it quotes nothing of the library's or the server's
 * text.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<OpcuaSession>> {
  try {
    const roots = ctx.agentReadRoots;
    const [refusal] = roots === undefined ? [] : readRootRefusals(roots);
    if (refusal !== undefined) {
      throw new OpcuaConfigError(`This OPC UA connection's agentReadRoots is refused: ${readRootSentence(refusal)}`);
    }
    if (ctx.policy.readOnly && ctx.policy.sendsStatements && roots === undefined) {
      throw new OpcuaProfileError(OPCUA_READ_ROOTS_REQUIRED_SENTENCE);
    }
    const options = readConnection({
      connection: ctx.connection,
      env: ctx.env,
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.admittedHostPaths === undefined ? {} : { admittedHostPaths: ctx.admittedHostPaths }),
      ...(ctx.stateDirectory === undefined ? {} : { stateDirectory: ctx.stateDirectory }),
      ...(ctx.socketEgress === undefined ? {} : { socketEgress: ctx.socketEgress }),
    });
    if (ctx.policy.readOnly) {
      // Worded as an agent read's failures are, so the open quotes nothing of the library's or the server's text; the
      // egress service's refusal is Studio's own answer and passes on as itself.
      const proof = await built.openSession(options).catch((error: unknown) => {
        throw isEgressRefusal(error) ? error : agentFailure(error, false);
      });
      // The proof is that the session opened. A close the server then refuses fails no open: the session is the
      // server's to drop, and the legacy provider's connect answered the same.
      await proof.close().catch(() => undefined);
      return { handle: { options, agentProfile: true, roots: roots ?? [], pool: undefined } };
    }
    const pool = new OpcuaSessionPool(() => built.openSession(options));
    await pool.acquire();
    return { handle: { options, agentProfile: false, roots: [], pool } };
  } catch (error) {
    throw toThrown(error);
  }
}

/** The editor's one session pool; an agent-mode session holds none and refuses before it is asked. */
function editorPool(session: OpcuaSession, withheld: string): OpcuaSessionPool {
  if (session.agentProfile || session.pool === undefined) throw new OpcuaQueryError(withheld);
  return session.pool;
}

/**
 * One console request of the editor: current values, or raw history for one node.
 *
 * Empty text is refused here rather than in the parser, because "nothing to run" is a different thing from "this is
 * not a request" and a reader should hear the difference. Every request runs through `withSession`, which is what
 * makes the sentence `errors.ts` writes for BadSessionIdInvalid true: a session the server has forgotten is dropped and
 * the read runs once more on a fresh one.
 */
async function editorExecute(
  built: Built,
  session: OpcuaSession,
  text: string,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (session.agentProfile) throw new OpcuaRefusedBeforeSend(OPCUA_AGENT_WITHHELD.query);
  const trimmed = text.trim();
  if (trimmed === "") throw new OpcuaQueryError(OPCUA_PROVIDER_SENTENCES.emptyConsole);
  const request = readRequest(trimmed);
  const started = built.now();
  if (request.kind === "read") {
    const result = await editorRead(built, session, ctx, OPCUA_AGENT_WITHHELD.query, async (client) => {
      const limits = await client.limits();
      const values = [];
      // Chunked by our own bound first: two of the four servers measured publish a limit they do not enforce, and one
      // publishes zero.
      for (const batch of chunked(request.nodeIds, readChunkSize(limits))) {
        // oxlint-disable-next-line no-await-in-loop -- one chunk at a time keeps a read inside the server's operation limit.
        values.push(...(await client.read(batch)));
      }
      return valueRows(request.nodeIds, values);
    });
    return answerOf(result, [], built.now() - started);
  }
  const history = await editorRead(built, session, ctx, OPCUA_AGENT_WITHHELD.query, (client) =>
    readHistory(client, request),
  );
  /*
   * The read's own account of itself travels with it, EMPTY OR NOT: a page of nothing is where the sentence matters
   * most. Measured, a node that keeps no history and a node that does not exist both answer zero values, and the
   * server's own code is the only thing that tells them apart. It travels as a warning, the one channel a result has,
   * with the status code as the warning's code where the server gave one.
   */
  const warnings: Warning[] = [
    {
      message: historyEndSentence(history.end, history.values.length, history.statusCode),
      ...(history.statusCode === undefined ? {} : { code: history.statusCode }),
    },
  ];
  const result =
    history.values.length === 0 ? emptyResult(OPCUA_HISTORY_COLUMNS) : historyRows(history.nodeId, history.values);
  return answerOf(result, warnings, built.now() - started);
}

/** What a read answers when it is stopped: at its deadline, or at its caller's stop before the deadline. */
interface StopAnswers {
  readonly timedOut: () => Error;
  readonly cancelled: () => Error;
}

/**
 * `work` raced against `ms` of the call's time and the caller's stop, `ctx.signal`. At the stop the read is answered at
 * once, with `answers.timedOut` where it was the deadline (`stoppedAtDeadline`) and `answers.cancelled` otherwise;
 * `work` is handed the stop's signal, so it sends nothing after it, and whatever it still answers is dropped.
 */
async function raceStop<T>(
  work: (stop: AbortSignal) => Promise<T>,
  ms: number,
  ctx: CallContext,
  now: () => number,
  answers: StopAnswers,
): Promise<T> {
  const timer = AbortSignal.timeout(ms);
  const stop = AbortSignal.any([timer, ctx.signal]);
  let onStop: () => void = () => {};
  const stopped = new Promise<never>((_, reject) => {
    onStop = () => reject(stoppedAtDeadline(timer, ctx, now) ? answers.timedOut() : answers.cancelled());
  });
  if (stop.aborted) onStop();
  else stop.addEventListener("abort", onStop, { once: true });
  try {
    return await Promise.race([work(stop), stopped]);
  } finally {
    stop.removeEventListener("abort", onStop);
  }
}

/**
 * `client` as a stopped read reaches it: every request is refused once `stop` has aborted, so nothing more is sent, and
 * a continuation point a refused BrowseNext or continued HistoryRead was handed is given back first, so the server's
 * slot is not held for the session's life. The releases themselves always pass: they hand a slot back.
 */
function stoppingClient(client: OpcuaReadOnlyClient, stop: AbortSignal): OpcuaReadOnlyClient {
  const due = (): void => {
    if (stop.aborted) throw new OpcuaCancelled(OPCUA_AGENT_FAILURE_SENTENCES.stopped);
  };
  return Object.freeze({
    endpoints: async () => {
      due();
      return client.endpoints();
    },
    limits: async () => {
      due();
      return client.limits();
    },
    browse: async (nodeIds: readonly string[]) => {
      due();
      return client.browse(nodeIds);
    },
    browseNext: async (points: readonly Uint8Array[]) => {
      if (stop.aborted) await client.releaseBrowseContinuationPoints(points);
      due();
      return client.browseNext(points);
    },
    releaseBrowseContinuationPoints: (points: readonly Uint8Array[]) => client.releaseBrowseContinuationPoints(points),
    read: async (nodeIds: readonly string[], list?: Parameters<OpcuaReadOnlyClient["read"]>[1]) => {
      due();
      return list === undefined ? client.read(nodeIds) : client.read(nodeIds, list);
    },
    historyRead: async (options: Parameters<OpcuaReadOnlyClient["historyRead"]>[0]) => {
      due();
      return client.historyRead(options);
    },
    historyReadNext: async (options: Parameters<OpcuaReadOnlyClient["historyReadNext"]>[0]) => {
      if (stop.aborted) await client.releaseHistoryContinuationPoint(options);
      due();
      return client.historyReadNext(options);
    },
    releaseHistoryContinuationPoint: (options: Parameters<OpcuaReadOnlyClient["releaseHistoryContinuationPoint"]>[0]) =>
      client.releaseHistoryContinuationPoint(options),
    close: () => client.close(),
  });
}

/**
 * One editor's read over the connection's one session, within the call's time in whole seconds and stopped by its
 * caller (`raceStop`); an agent-mode session holds none and is refused with `withheld` before anything is sent.
 */
async function editorRead<T>(
  built: Built,
  session: OpcuaSession,
  ctx: CallContext,
  withheld: string,
  read: (client: OpcuaReadOnlyClient) => Promise<T>,
): Promise<T> {
  const pool = editorPool(session, withheld);
  const ms = callTimeMs(ctx.deadline, built.now);
  if (ms === 0) throw new OpcuaRefusedBeforeSend(OPCUA_PROVIDER_SENTENCES.editorNoTime);
  return raceStop((stop) => pool.withSession((client) => read(stoppingClient(client, stop))), ms, ctx, built.now, {
    timedOut: () => new OpcuaTimeout(OPCUA_PROVIDER_SENTENCES.editorTimeout(ms)),
    cancelled: () => new OpcuaCancelled(OPCUA_PROVIDER_SENTENCES.cancelled),
  });
}

/**
 * One agent read over a session opened for it alone, raced against its time budget and the caller's stop. The session
 * is closed on every path out, the deadline's included: a read still running when the budget ends meets the deadline
 * at its next request, and its session is closed then.
 */
async function agentRead(
  built: Built,
  session: OpcuaSession,
  plan: OpcuaAgentPlan,
  budget: OpcuaAgentBudget,
  ctx: CallContext,
  started: number,
): Promise<OpcuaAgentAnswer> {
  const ms = budget.statementTimeoutMs;
  let opened = false;
  const work = async (stop: AbortSignal) => {
    const client = await built.openSession(session.options);
    opened = true;
    try {
      const bounded = boundedAgentClient(client, {
        deadlineAt: started + ms,
        timeoutMs: ms,
        now: built.now,
        signal: stop,
      });
      return await runOpcuaAgentRead(bounded, plan, budget, session.roots);
    } finally {
      // The answer, or the failure, is the read's; a close the server refuses changes neither.
      await client.close().catch(() => undefined);
    }
  };
  try {
    return await raceStop(work, ms, ctx, built.now, {
      timedOut: () => new OpcuaTimeBudgetRefusal(OPCUA_AGENT_FAILURE_SENTENCES.time(ms)),
      cancelled: () => new OpcuaCancelled(OPCUA_PROVIDER_SENTENCES.cancelled),
    });
  } catch (error) {
    // Studio's own answers pass on as they are: the egress service's refusal, and a caller's stop.
    if (isEgressRefusal(error) || error instanceof OpcuaCancelled) throw error;
    throw agentFailure(error, opened);
  }
}

/**
 * One agent read (the read-only execute): an estimating plan, a request the reader refuses, a value read naming more
 * nodes than the row budget and a call with no whole second left are refused before anything is sent. The read then
 * runs over its own session within the call's time in whole seconds, and its answer is refused past the row, byte or
 * time budget rather than cut. A failure is worded by its category, never in the server's text.
 */
async function readOnlyExecute(
  built: Built,
  session: OpcuaSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new OpcuaRefusedBeforeSend(OPCUA_PROVIDER_SENTENCES.noEstimate);
  }
  const reading = readOpcuaAgentStatement(statement);
  if (!reading.ok) throw new OpcuaRefusedBeforeSend(reading.message);
  const started = built.now();
  const budget: OpcuaAgentBudget = {
    statementTimeoutMs: callTimeMs(ctx.deadline, () => started),
    maxResultRows: readOnly.budget.maxRows,
    maxResultBytes: readOnly.budget.maxBytes,
  };
  const early = preflight(reading.plan, budget);
  if (early !== undefined) throw new OpcuaRefusedBeforeSend(early);
  if (budget.statementTimeoutMs === 0) throw new OpcuaRefusedBeforeSend(OPCUA_PROVIDER_SENTENCES.noTime);
  const answer = await agentRead(built, session, reading.plan, budget, ctx, started);
  const result = opcuaAgentResult(answer, budget, built.now() - started);
  return answerOf(result, result.warnings ?? [], result.executionTime);
}

/** One console execute: a read-only request is the agent's read, any other the editor's. */
async function execute(
  built: Built,
  session: OpcuaSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) {
      return await readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
    }
    return await editorExecute(built, session, request.statement, ctx);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One node's value and attributes, which is what clicking a key opens. Studio's host refuses an empty path and a kind
 * the object model does not state before the record is called.
 */
async function source(
  built: Built,
  session: OpcuaSession,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  try {
    // An agent-mode session is refused with its reason before the path is read.
    editorPool(session, OPCUA_AGENT_WITHHELD.keys);
    const { path, kind } = request;
    const segments = path.flatMap((part) => pathSegments(part));
    /*
     * A PATH OF EMPTY STRINGS NAMES NO NODE, and it used to be answered as the Objects folder: `pathSegments("")` is
     * `[]` and `resolvePath(client, [])` is `i=85`, both correct on their own, and together they turned `[""]` into a
     * document for the folder under a key the caller sees as empty.
     */
    if (segments.length === 0) {
      throw new OpcuaConfigError(
        `This path names no node: ${JSON.stringify(path)}. A node is named by its browse path from the Objects ` +
          "folder, as the Keys panel writes it.",
      );
    }
    const { nodeId, value } = await editorRead(built, session, ctx, OPCUA_AGENT_WITHHELD.keys, async (client) => {
      const found = await resolvePath(client, segments);
      // One Read brings the value and every attribute the document shows, in one round trip.
      const [read] = await client.read([found]);
      return { nodeId: found, value: read };
    });
    const attributes = {
      ...(value?.dataTypeId === undefined ? {} : { dataType: value.dataTypeId }),
      ...(value?.valueRank === undefined ? {} : { valueRank: value.valueRank }),
      ...(value?.arrayDimensions === undefined ? {} : { arrayDimensions: value.arrayDimensions }),
      ...(value?.accessLevel === undefined ? {} : { accessLevel: value.accessLevel }),
      ...(value?.userAccessLevel === undefined ? {} : { userAccessLevel: value.userAccessLevel }),
      ...(value?.historizing === undefined ? {} : { historizing: value.historizing }),
      ...(value?.description === undefined ? {} : { description: value.description }),
    };
    return {
      path,
      kind,
      parts: [
        {
          id: "node",
          // The server's own word for what this is, which is the node class.
          label: "Node",
          // The node class is the server's answer, not an assumption: the same panel lists Objects and Methods.
          text: nodeSourceDocument(nodeId, value?.nodeClass ?? "Unspecified", value, attributes),
          language: "json",
          // Complete: every attribute this package reads is in it, and there is no second half.
          form: "complete",
          // Rendered, not stored: a server keeps no text for a node; this is a structured definition the package prints.
          origin: "rendered",
          // A node's value cannot be submitted back: this provider has no code that can write.
          edit: { offered: false, reason: "This provider has no code that can write to an OPC UA server." },
        },
      ],
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One Keys panel page: one level of the address space, the level the pattern names, from the cursor the request sent
 * back. Studio's host holds the request to the manifest's key scan shape before the record is called and the page to
 * the level page's rule after; a request for the walk of keys is refused, since a level is the only listing an address
 * space has (`OPCUA_WHOLE_SPACE_REFUSED`). A pattern the package refuses costs no request: it is read before the
 * session is asked for.
 */
async function keyScan(
  built: Built,
  session: OpcuaSession,
  request: KeyScanRequest,
  ctx: CallContext,
): Promise<KeyScanAnswer> {
  try {
    // An agent-mode session is refused with its reason before the request is read.
    editorPool(session, OPCUA_AGENT_WITHHELD.keys);
    if (request.level !== true) throw new OpcuaConfigError(OPCUA_WHOLE_SPACE_REFUSED);
    const pattern = request.pattern ?? "";
    // The pattern's own level, which is the pattern itself for a folder the reader opened and the level above it for
    // text typed in the filter box.
    const scope = levelScope(pattern);
    return await editorRead(built, session, ctx, OPCUA_AGENT_WITHHELD.keys, async (client) => {
      const nodeId = scope.path === "" ? OPCUA_OBJECTS_FOLDER : await resolvePath(client, scope.segments);
      const references = await browseLevel(client, nodeId);
      /*
       * THE PAGE IS CHOSEN FIRST AND MEASURED SECOND, because the measurement costs a Browse per row: one extra Browse
       * round over the page's own rows draws a row as a folder only where the server answered children for it, and
       * asking about the whole level instead cost 501 requests to answer 200 rows of a level 10,000 wide, every page.
       */
      const slice = levelSlice(pattern, references, { cursor: request.cursor, count: request.count });
      const folders = await childBearingNodes(client, slice.rows, await client.limits());
      return levelPage(slice, folders);
    });
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * Health, which Test Connection reads after a good open. A server publishes no size, no cache a client can read and
 * no query log, so each reads "unknown" or empty; an agent-mode session answers its reason instead, since those
 * figures would read as the server's own answer.
 */
async function health(session: OpcuaSession): Promise<HealthInfo> {
  if (session.agentProfile) throw toThrown(new OpcuaQueryError(OPCUA_AGENT_WITHHELD.health));
  return { databaseSize: UNKNOWN, cacheHitRatio: UNKNOWN, slowQueries: [], activeSessions: [] };
}

/**
 * A duration as the panels show it: milliseconds under a second, then seconds, minutes and hours to two places. A copy
 * of Studio's own formatter, which a package imports nothing of Studio to reach.
 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(2)}m`;
  return `${(ms / 3600000).toFixed(2)}h`;
}

/**
 * The Overview card, from the one node that answers it: `Server/ServerStatus` (Part 5, mandatory) holds the product
 * name, the software version, the start time and the server's own clock, one Read of `i=2256`.
 *
 * WHAT STAYS UNKNOWN STAYS UNKNOWN. A server publishes no size, and `CurrentSessionCount` is not portable, so neither is
 * guessed at; OPC UA publishes no connection ceiling, which the overview writes as 0, none published. A server that
 * refuses `ServerStatus` answers the card it drew before rather than failing the dashboard: the card is a readout, and
 * an engine that will not say is not an engine that is broken.
 */
async function panel(
  built: Built,
  session: OpcuaSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  if (request.panel !== "overview") {
    // The host sends only a panel the manifest offers, so another one is a defect of the caller.
    throw new Error(`The OPC UA package offers no ${request.panel} panel.`);
  }
  try {
    // An agent-mode session is refused with its reason here, since the card's own read answers every failure below.
    editorPool(session, OPCUA_AGENT_WITHHELD.overview);
  } catch (error) {
    throw toThrown(error);
  }
  const unknown: DatabaseOverview = {
    version: UNKNOWN,
    uptime: UNKNOWN,
    maxConnections: 0,
    databaseSize: UNKNOWN,
    tableCount: 0,
    indexCount: 0,
  };
  try {
    const status = await editorRead(built, session, ctx, OPCUA_AGENT_WITHHELD.overview, async (client) => {
      const [answer] = await client.read([OPCUA_SERVER_STATUS]);
      return answer?.statusCode === "Good" ? serverStatusCard(answer.value, formatDuration) : undefined;
    });
    return { overview: { ...unknown, ...status } };
  } catch (error) {
    // The call's own answers pass on: no time to send, its timeout and its caller's stop are not the server's.
    if (error instanceof OpcuaRefusedBeforeSend || error instanceof OpcuaTimeout || error instanceof OpcuaCancelled) {
      throw toThrown(error);
    }
    // The dashboard reads this beside its other panels; a server that will not answer one node is not a reason to
    // take the others away.
    return { overview: unknown };
  }
}

/**
 * The implementation over `seams`. Studio's host calls this once, through the package's entry, so the wire is loaded
 * once per process, by the first session any connection opens.
 */
export function opcuaProviderImpl(seams: OpcuaSeams = {}): ProviderImpl<OpcuaSession> {
  const loadWire = seams.loadWire ?? importWire;
  let wire: Promise<OpcuaWire> | undefined;
  const built: Built = {
    openSession:
      seams.openSession ??
      (async (options) => {
        wire ??= loadWire();
        return (await wire).openLibrarySession(options);
      }),
    now: seams.now ?? Date.now,
  };
  return {
    open: (ctx) => open(built, ctx),
    // The pool closes its session once and never throws: a close that threw would leave the caller unable to finish
    // disconnecting, and the session would then be the thing left behind.
    close: async (session) => {
      await session.pool?.close();
    },
    health: (session) => health(session),
    console: { execute: (session, request, ctx) => execute(built, session, request, ctx) },
    objects: {
      source: (session, request, ctx) => source(built, session, request, ctx),
      keyScan: (session, request, ctx) => keyScan(built, session, request, ctx),
    },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
  };
}
