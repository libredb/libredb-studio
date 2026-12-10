/**
 * Kubernetes' provider implementation: a read-only browser for one cluster over the API server's REST API.
 * Namespaces and the `Cluster` pseudo-container in the tree, each kind's objects under them, a YAML view of every
 * built-in object, a kubectl read subset in the console, the overview panel, Test Connection's check, and the agent's
 * read of one kubectl statement and its two curated readings on a session opened for it.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection rules are `connection-options.ts`, every request passes
 * `request-policy.ts` inside `client.ts`, discovery and its cache `discovery.ts`, the tree `objects.ts`, the YAML view
 * `source.ts`, health and the overview `monitoring.ts`, Test Connection's warnings `cautions.ts`, the console
 * `console/`, the agent's read `machine-read.ts`, its curated readings `readings.ts`, the runs `limiter.ts`, and every
 * failure sentence `errors.ts`. What stays here is the session, each call's time, and the one failure path every call
 * takes (`toThrown`).
 *
 * READ ONLY WHATEVER A POLICY SAYS: no request path writes (the editor write path's proof in the manifest), and no
 * maintenance is offered.
 *
 * A SESSION IS ONE OPEN: its endpoint, its client over one SDK text transport, which dials every socket through the
 * open's egress service, the discovery cache, the explain cache, the run registry `console.cancel` reaches by run id,
 * whether the open's namespace list was refused, and its lifetime, which `close` aborts before it closes the
 * transport. The open reads discovery (which also proves the credential), holds the 1.28 floor, and reads the
 * namespace list, then names the capped list and the dropped discovery entries as cautions. The six reviews of the
 * credential warning are sent by Test Connection's check alone, never on an open. A stop of the open's call aborts its
 * reads, and an open that fails closes what it built.
 *
 * TIME. The session keeps the statement timeout its open was handed (`OpenContext.statementTimeoutMs`), as the legacy
 * provider kept its query timeout, or, where the open was handed none, the time the open itself had: every request is
 * bounded by it, and every call's requests stop with the call's signal and the session's lifetime. A console statement
 * takes one deadline at its start, the kept timeout or the call's time left if shorter, and each of its requests the
 * time left before it (`statementCall`), so pages, reads and log streams of one statement share it. Within a call, a
 * request of the tree, the YAML view, a panel, health or the check takes the kept timeout or the call's time left if
 * shorter. Discovery, which every caller of the session shares, reads under the kept timeout and the session's
 * lifetime alone. The agent's read takes the call's time left as its statement time (`read-only-budget.ts`).
 *
 * A session opened under the agent read-only profile to be sent statements (`policy.readOnly` and
 * `policy.sendsStatements`) is the agent's: its read-only execute, which Studio's host sends only to such a session,
 * runs one statement in the machine context (`machine-read.ts`): the profile, the budget's rows and bytes refused and
 * never cut, the statement time with discovery inside it, and the masked projection; its curated readings run in the
 * same context (`readings.ts`). The editor's execute is never
 * masked.
 *
 * THE PAGE. The manifest honours `offset`: on the console's execute a bounded page is written into the statement as
 * legacy's paging line where legacy's prepare wrote it (`prepareKubectlQuery`, the list form of a single-type get), and
 * the answer says whether it was (`pageApplied`); a page of every row sends the statement as written. A command that
 * bounded its own answer, an unpaged list past 5,000 rows, answers `boundApplied`. The agent's read is never paged, as
 * legacy's `queryReadOnly` took no page: its statement is sent as written under a page from the first row, and it
 * answers `pageApplied` false; a non-zero offset is refused before anything is sent, in the words legacy's read-only
 * bridge refused an offset its prepare did not apply with, since the first rows would be answered as that page.
 */
import type {
  AgentReadingAnswer,
  AgentReadingRequest,
  CallContext,
  CheckCaution,
  ExecuteAnswer,
  ExecuteRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  PageBound,
  ProviderImpl,
  ReadOnlyExecute,
  TreeAnswer,
  TreeRequest,
  Warning,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import { kubernetesCheckCautions, kubernetesOpenCautions } from "./cautions";
import {
  createKubernetesClient,
  DEFAULT_KUBERNETES_SEAMS,
  type KubernetesCall,
  type KubernetesClient,
  type KubernetesSeams,
} from "./client";
import { type ClusterEndpoint, readClusterEndpoint } from "./connection-options";
import { ExplainCache, type KubectlResult, resultOf, statementCall } from "./console/context";
import { EXPLAIN_CACHE_ENTRIES } from "./console/explain";
import { runKubectl } from "./console/run";
import { DiscoveryCache, readDiscovery, requireSupportedServer } from "./discovery";
import { QueryCancelledError, RefusedBeforeSendError, toThrown } from "./failures";
import { createRunRegistry, type RunRegistry } from "./limiter";
import { type MachineSession, readKubectlForMachine } from "./machine-read";
import { kubernetesHealth, kubernetesOverview } from "./monitoring";
import {
  countKubernetesObjects,
  describeKubernetesObject,
  describeKubernetesObjects,
  type KubernetesSurface,
  listKubernetesContainers,
  listKubernetesObjects,
  listNamespaces,
} from "./objects";
import { prepareKubectlQuery } from "./paging";
import { answerKubernetesReading } from "./readings";
import { readKubernetesSource } from "./source";
import { KubernetesTransportFailure } from "./transport-failures";

/** The refusal of an open whose call was stopped before it began: a request that did not complete, as a stop's is. */
const OPEN_STOPPED_SENTENCE = "The open was stopped before anything was sent to the API server.";

/** What one open holds. */
export interface KubernetesSession {
  readonly endpoint: ClusterEndpoint;
  readonly client: KubernetesClient;
  readonly discovery: DiscoveryCache;
  /** The bound of every request: the open's statement timeout, or the time the open had where it was handed none. */
  readonly keptMs: number;
  /** Aborted by `close`, so no request outlives its session. */
  readonly lifetime: AbortController;
  /** The OpenAPI group documents `explain` read, kept for this session only. */
  readonly explainCache: ExplainCache;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /** Opened under the agent read-only profile to be sent statements: the only session whose read-only execute reads. */
  readonly machineProfile: boolean;
  /** Whether the open's namespace list was refused, for Test Connection's namespace notice. */
  readonly namespacesForbidden: boolean;
}

/** Aborts every request of a session and closes its transport; a second call changes nothing. */
function closeSession(session: Pick<KubernetesSession, "lifetime" | "client">): void {
  // Aborted and closed go together, so an aborted session is already closed.
  if (session.lifetime.signal.aborted) return;
  session.lifetime.abort();
  session.client.close();
}

/** The surface a call reads through: each request bounded by the kept timeout or the call's time left if shorter. */
function surfaceFor(session: KubernetesSession, ctx: CallContext, now: () => number): KubernetesSurface {
  const signal = AbortSignal.any([session.lifetime.signal, ctx.signal]);
  const call = (): KubernetesCall => ({
    signal,
    timeoutMs: Math.max(0, Math.min(session.keptMs, ctx.deadline - now())),
  });
  return { client: session.client, discovery: session.discovery, endpoint: session.endpoint, call };
}

/**
 * The open: refused before it builds anything where its call was stopped before it began, since an aborted signal
 * never fires its abort again; the endpoint and the client, refused before any transport where the connection is;
 * then discovery, the 1.28 floor and the namespace list, all stopped by a stop of the open's call; and the cautions
 * the open names.
 */
async function open(seams: KubernetesSeams, ctx: OpenContext): Promise<OpenAnswer<KubernetesSession>> {
  if (ctx.signal.aborted) throw toThrown(new KubernetesTransportFailure("aborted", OPEN_STOPPED_SENTENCE));
  const endpoint = readClusterEndpoint(ctx);
  const keptMs = endpoint.callTimeoutMs ?? ctx.deadline - seams.now();
  const client = createKubernetesClient(endpoint, ctx.socketEgress, seams);
  const lifetime = new AbortController();
  const shared = (): KubernetesCall => ({ signal: lifetime.signal, timeoutMs: keptMs });
  const discovery = new DiscoveryCache(() => readDiscovery(client, shared()), seams.now);
  const stop = () => closeSession({ lifetime, client });
  ctx.signal.addEventListener("abort", stop, { once: true });
  try {
    const index = await discovery.refresh();
    requireSupportedServer(index);
    const reading: KubernetesSession = {
      endpoint,
      client,
      discovery,
      keptMs,
      lifetime,
      explainCache: new ExplainCache(EXPLAIN_CACHE_ENTRIES),
      runs: createRunRegistry(),
      machineProfile: ctx.policy.readOnly && ctx.policy.sendsStatements,
      namespacesForbidden: false,
    };
    const namespaces = await listNamespaces(surfaceFor(reading, ctx, seams.now));
    const cautions = kubernetesOpenCautions(namespaces, index);
    return {
      handle: { ...reading, namespacesForbidden: namespaces.forbidden },
      ...(cautions.length === 0 ? {} : { cautions }),
    };
  } catch (error) {
    closeSession({ lifetime, client });
    throw toThrown(error);
  } finally {
    ctx.signal.removeEventListener("abort", stop);
  }
}

/** One call over the session's surface, leaving as the record throws. */
async function surfaceCall<T>(
  seams: KubernetesSeams,
  session: KubernetesSession,
  ctx: CallContext,
  work: (surface: KubernetesSurface) => Promise<T>,
): Promise<T> {
  try {
    return await work(surfaceFor(session, ctx, seams.now));
  } catch (error) {
    throw toThrown(error);
  }
}

/** The text a page sends and whether the page was written into it: legacy's paging line where its prepare wrote it. */
function pagedStatement(statement: string, page: PageBound): { readonly query: string; readonly wasLimited: boolean } {
  if ("unlimited" in page) return { query: statement, wasLimited: false };
  return prepareKubectlQuery(statement, { limit: page.limit, offset: page.offset });
}

/**
 * The refusal of a non-zero offset on the agent's read, which is never paged: the sentence legacy's read-only bridge
 * refused an offset the provider's prepare did not apply with, before anything was sent.
 */
function unappliedOffsetRefusal(offset: number): RefusedBeforeSendError {
  return new RefusedBeforeSendError(
    `The "kubernetes" provider did not apply offset ${offset} to this statement, so Studio did not send it: its first rows would have been answered as the page that offset names.`,
  );
}

/** One warning as the contract carries it: its message, and its code and severity where it states them. */
function contractWarning({ message, code, severity }: Warning): Warning {
  return { message, ...(code === undefined ? {} : { code }), ...(severity === undefined ? {} : { severity }) };
}

/**
 * One console result as the contract carries it: one positional result whose columns carry their types, its warnings,
 * its time, whether the page was written into the statement, and `boundApplied` where the command bounded its answer.
 */
function answerOf(result: KubectlResult, pageApplied: boolean): ExecuteAnswer {
  const fields = result.fields;
  const types = result.columnTypes ?? {};
  return {
    results: [
      rowsSource(
        fields.map((name) => ({ name, ...(Object.hasOwn(types, name) ? { type: types[name] as string } : {}) })),
        result.rows.map((row) => fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: (result.warnings ?? []).map(contractWarning),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied,
    ...(result.pagination?.wasLimited === true ? { boundApplied: true as const } : {}),
  };
}

/**
 * The console's run of one statement under the run registry: a cancel aborts its requests and answers the cancel
 * sentence, whatever the aborted request raised. The manifest honours no `params`, so Studio's host sends none.
 */
async function execute(
  seams: KubernetesSeams,
  session: KubernetesSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(seams, session, request, request.readOnly, ctx);
  const prepared = pagedStatement(request.statement, request.page);
  let run: ReturnType<RunRegistry["begin"]>;
  try {
    run = session.runs.begin(request.runId, AbortSignal.any([session.lifetime.signal, ctx.signal]));
  } catch (error) {
    throw toThrown(error);
  }
  const started = seams.now();
  const timeMs = Math.min(session.keptMs, ctx.deadline - started);
  try {
    const grid = await runKubectl(
      {
        surface: surfaceFor(session, ctx, seams.now),
        call: statementCall(run.signal, started + timeMs, seams.now),
        now: seams.now,
        explainCache: session.explainCache,
        queryTimeoutMs: timeMs,
        appVersion: ctx.studioVersion ?? null,
      },
      prepared.query,
    );
    return answerOf(resultOf(grid, seams.now() - started), prepared.wasLimited);
  } catch (error) {
    // A cancelled run answers the cancel, whatever the aborted request raised.
    if (run.signal.aborted && run.signal.reason instanceof QueryCancelledError) throw toThrown(run.signal.reason);
    throw toThrown(error);
  } finally {
    run.end();
  }
}

/** The session as the agent's reads see it: its surface for the call, its explain cache, and both lifetimes. */
function machineSession(seams: KubernetesSeams, session: KubernetesSession, ctx: CallContext): MachineSession {
  return {
    surface: surfaceFor(session, ctx, seams.now),
    explainCache: session.explainCache,
    lifetime: AbortSignal.any([session.lifetime.signal, ctx.signal]),
  };
}

/**
 * One agent read (the read-only execute), with the call's time left as its statement time and the request's rows and
 * bytes as its budget, on the session's profile, which `readKubectlForMachine` refuses unless the session was opened
 * for it. The read is never paged, as legacy's `queryReadOnly` took no page: the statement is sent as written and the
 * answer says no page was applied. Studio's host sends this session one row past the row budget from the first row
 * (`readOnlySessionPage` in src/lib/api/read-only-execute.ts), its probe of an answer past the budget, which the
 * machine read already refuses past `maxRows`; a paging line the statement itself carries is still refused, and so
 * is a non-zero offset, before anything is sent (`unappliedOffsetRefusal`).
 */
async function readOnlyExecute(
  seams: KubernetesSeams,
  session: KubernetesSession,
  request: ExecuteRequest,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (!("unlimited" in request.page) && request.page.offset > 0) throw unappliedOffsetRefusal(request.page.offset);
    const result = await readKubectlForMachine(
      machineSession(seams, session, ctx),
      request.statement,
      {
        statementTimeoutMs: ctx.deadline - seams.now(),
        maxResultRows: readOnly.budget.maxRows,
        maxResultBytes: readOnly.budget.maxBytes,
      },
      readOnly.mode,
      { readOnly: session.machineProfile, seams, appVersion: ctx.studioVersion ?? null },
    );
    return answerOf(result, false);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One curated reading (`readings.ts`), with the call's time left as its whole time and the request's rows and bytes as
 * its budget, on the session's profile, which the machine context refuses unless the session was opened for it.
 */
async function reading(
  seams: KubernetesSeams,
  session: KubernetesSession,
  request: AgentReadingRequest,
  ctx: CallContext,
): Promise<AgentReadingAnswer> {
  try {
    return await answerKubernetesReading(machineSession(seams, session, ctx), request, ctx.deadline - seams.now(), {
      readOnly: session.machineProfile,
      seams,
      appVersion: ctx.studioVersion ?? null,
    });
  } catch (error) {
    throw toThrown(error);
  }
}

/** One tree request: the containers, a container's counts, a kind's objects, and descriptions, which read nothing. */
function tree(
  seams: KubernetesSeams,
  session: KubernetesSession,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return surfaceCall(seams, session, ctx, async (surface) => ({
        containers: await listKubernetesContainers(surface, request.parent),
      }));
    case "count":
      return surfaceCall(seams, session, ctx, async (surface) => ({
        counts: await countKubernetesObjects(surface, request.container),
      }));
    case "list":
      return surfaceCall(seams, session, ctx, async (surface) => ({
        objects: await listKubernetesObjects(surface, request.container, request.kind),
      }));
    case "describe":
      return Promise.resolve({ detail: describeKubernetesObject(request.path, request.kind) });
    case "describeMany":
      return Promise.resolve(describeKubernetesObjects(request.container, request.kind));
  }
}

/** The overview panel, the one the manifest offers. */
async function panel(
  seams: KubernetesSeams,
  session: KubernetesSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  if (request.panel !== "overview") {
    // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
    // another one is a caller that skipped that check, refused as they refuse it; it is no provider error kind.
    throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
  return { overview: await surfaceCall(seams, session, ctx, kubernetesOverview) };
}

/** Test Connection's check: the six reviews and the namespace notice, in legacy's words (`cautions.ts`). */
function check(
  seams: KubernetesSeams,
  session: KubernetesSession,
  ctx: CallContext,
): Promise<{ readonly cautions: readonly CheckCaution[] }> {
  return surfaceCall(seams, session, ctx, async (surface) => ({
    cautions: await kubernetesCheckCautions(surface, { forbidden: session.namespacesForbidden }),
  }));
}

/**
 * The implementation over `seams`, the SDK's text transport, the system clock, its timer and randomness unless a test
 * hands others. Studio's host calls this once, through the package's entry.
 */
export function kubernetesProviderImpl(overrides: Partial<KubernetesSeams> = {}): ProviderImpl<KubernetesSession> {
  const seams: KubernetesSeams = { ...DEFAULT_KUBERNETES_SEAMS, ...overrides };
  return {
    open: (ctx) => open(seams, ctx),
    close: async (session) => closeSession(session),
    // `/readyz`, then `/version`.
    health: (session, ctx) => surfaceCall(seams, session, ctx, kubernetesHealth),
    console: {
      execute: (session, request, ctx) => execute(seams, session, request, ctx),
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(seams, session, request, ctx),
      source: (session, request, ctx) =>
        surfaceCall(seams, session, ctx, (surface) => readKubernetesSource(surface, request.path, request.kind)),
    },
    monitoring: { panel: (session, request, ctx) => panel(seams, session, request, ctx) },
    testConnection: { check: (session, ctx) => check(seams, session, ctx) },
    agent: { reading: (session, request, ctx) => reading(seams, session, request, ctx) },
  };
}
