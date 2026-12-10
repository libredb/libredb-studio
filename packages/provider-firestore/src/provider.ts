/**
 * Firestore's provider implementation: a read-only explorer of one Cloud Firestore database in Native mode over the
 * REST v1 API. Top-level collections in the tree, documents and subcollections at any depth in the Keys panel, a
 * document's data in the Source tab, and a parsed subset of the Admin SDK query chain in the console, which the package
 * compiles to one REST request and never runs as JavaScript.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection rules are `connection-options.ts`, the credential and emulator
 * policy `credential-policy.ts`, the requests `requests.ts` behind `transport.ts`, the console `console/`, the tree
 * and the Source tab `objects.ts`, the Keys panel `key-scan.ts`, every failure sentence `errors.ts` and the classes
 * `kinds.ts`. What stays here is the session's lifecycle, the connect probe and the calls that answer with no request.
 *
 * A SESSION IS ONE OPEN. The open reads the connection's fields, then whether this server sends Firestore to the
 * emulator (`FIRESTORE_EMULATOR_HOST`, read through the call's `ctx.env`), then the credential, and builds the client,
 * whose every lane dials through the open's egress service (`ctx.socketEgress`), but the metadata server's, which dials
 * through the open's metadata egress service (`ctx.metadataEgress`) where Studio hands one. It probes the database resource
 * (database metadata, no document read), or one collection id page on the emulator, which serves no database resource.
 * The client bounds every request by the open's statement timeout (`ctx.statementTimeoutMs`, Studio's default when the
 * open states none), which the session keeps for its later calls, plus 5 seconds; every call also stops on its own
 * signal. A statement runs under the run registry, so `console.cancel` aborts it by its run id and the run answers the
 * cancel. Each session keeps the credential's kind and secret forms, which every request's error context carries, so
 * no Google message quoting the credential reaches a user. Read-only whatever a profile asks: the closed request table
 * admits reads only.
 *
 * TEST CONNECTION. What the probe found, a pasted token's hour, the emulator and an emulator that listed no
 * collection, is kept on the session and answered by the Test Connection check (`testConnection.check`), which sends
 * nothing: the emulator's sentence names its address, which no declared caution can carry.
 *
 * AGENT MODE. The read-only execute is the agent's: one read of a closed table of four metadata reads
 * (`agent-statement.ts`), sent through the agent's client (`FirestoreAgentClient`), which holds those requests alone and
 * charges each one to the call's read allowance (`ctx.readAllowance`) before it is sent, and answered through a
 * metadata-only projection (`agent-metadata-read.ts`): collection ids, a whole collection's or collection group's
 * document count, and a named document's existence and create and update times, never a document id or path, a field
 * name or a field value. On a session opened under a read-only policy every other surface goes through that client too
 * (`agent-surface.ts`): collections are listed with `__name__` alone and only within the call's allowance, which
 * Studio's host hands a read-only execute and each tree call of an agent run's grounding walk, so the grounding lists
 * the collection ids within the run's allowance and a tree call that carries none answers its reason and sends
 * nothing; fields are never sampled, the console, the Keys panel and the Source tab are refused, and every reading Firestore does not report
 * answers its reason. MCP read stays closed on this engine.
 */
import {
  type CallContext,
  CallRefusalError,
  type Column,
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
  type ReadAllowance,
  type ReadOnlyExecute,
  type SourceRequest,
  sparseRowsSource,
  type TestConnectionCheckAnswer,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { createFirestoreAgentClient, type FirestoreAgentClient } from "./agent-client";
import { firestoreAgentFailure, firestoreAgentResult, runFirestoreAgentRead } from "./agent-metadata-read";
import { readFirestoreAgentStatement } from "./agent-statement";
import {
  agentCountObjects,
  agentDescribeObjects,
  agentListObjects,
  FIRESTORE_AGENT_WITHHELD,
  type FirestoreAgentSurfaceCall,
} from "./agent-surface";
import { firestoreTargetOf } from "./connection-options";
import { type ConsoleRunResult, executeStatement, planStatement } from "./console/execute";
import { type EmulatorAddress, type FirestoreAuth, resolveFirestoreAuth } from "./credential-policy";
import { databaseResourceRefusal, ERROR_SENTENCES, googleErrorOf } from "./errors";
import { googleCredentialSecrets } from "./google/credentials";
import { scanFirestoreLevel } from "./key-scan";
import { DatabaseConfigError, QueryCancelledError, QueryError, RefusedBeforeSendError, toThrown } from "./kinds";
import { createRunRegistry, type RunRegistry } from "./limiter";
import {
  type CallBase,
  callContext,
  countFirestoreObjects,
  describeFirestoreObject,
  describeFirestoreObjects,
  isRecord,
  listFirestoreObjects,
  readFirestoreSource,
} from "./objects";
import type { FirestoreAgentBudget } from "./read-only-budget";
import { type FirestoreSeams, resolveSeams } from "./seams";
import { secretForms } from "./server-text";
import { createFirestoreClient, DEFAULT_QUERY_TIMEOUT_MS, type FirestoreClient } from "./transport";

export const FIRESTORE_PROVIDER_SENTENCES = Object.freeze({
  emulator: (display: string): string =>
    `Connected to the Firestore emulator at ${display}, not to Google; FIRESTORE_EMULATOR_HOST is set on this server`,
  emptyEmulator:
    "The emulator listed no collection: it creates any project and database on demand, so the project id must match the one the data was written under",
  pastedToken:
    "A pasted access token lasts about an hour and Studio never refreshes it: paste a new one when Firestore refuses it, or use a service-account key",
  profileRequired: "Read-only execution requires a provider opened under the agent read-only profile",
  noEstimate: "Firestore composes no estimating plan for the agent",
  noAllowance:
    "Firestore bills every read, so an agent read needs the run's read allowance, and this one carries none: nothing was sent",
});

const S = FIRESTORE_PROVIDER_SENTENCES;
const W = FIRESTORE_AGENT_WITHHELD;

const EDITIONS: Readonly<Record<string, string>> = { STANDARD: "Standard", ENTERPRISE: "Enterprise" };

/**
 * The ids the Test Connection check names its cautions by, each in a declared caution id's form, which Studio logs and
 * never shows.
 */
const CAUTION_IDS = Object.freeze({
  emulator: "emulator",
  emptyEmulator: "empty-emulator",
  pastedToken: "pasted-token",
});

/** One caution the probe found: its id and its sentence. */
interface Caution {
  readonly id: string;
  readonly text: string;
}

/** What one open holds. */
export interface FirestoreSession {
  readonly client: FirestoreClient;
  /** The agent's client over the same Firestore client: the agent's reads alone, each charged before it is sent. */
  readonly agentClient: FirestoreAgentClient;
  readonly base: CallBase;
  /** Aborted at the close, so no request outlives its session. */
  readonly lifetime: AbortController;
  /** The seams the session was opened over: the call's environment, the clock and the deadlines. */
  readonly seams: FirestoreSeams;
  /** The open's statement timeout, which the client bounds every request by and the agent's wording names. */
  readonly queryTimeoutMs: number;
  /** Opened under a read-only policy: every surface reads through the agent's client or answers its reason. */
  readonly agentProfile: boolean;
  /** Opened under a read-only policy to be sent statements: the one session that answers the read-only execute. */
  readonly readOnlyStatements: boolean;
  /** The console's runs, which `console.cancel` reaches by run id. */
  readonly runs: RunRegistry;
  readonly cautions: readonly Caution[];
  readonly version: string;
}

interface Probed {
  readonly cautions: readonly Caution[];
  readonly version: string;
}

/** The credential's kind and the forms of every secret it holds, for the error context of each request (S7). */
export function sessionBase(auth: FirestoreAuth): CallBase {
  if (auth.mode === "emulator") return { credential: "emulator", secretForms: [] };
  const credentials = auth.credentials;
  return { credential: credentials.type, secretForms: secretForms(googleCredentialSecrets(credentials)) };
}

/** The database resource: proves the credential and the database; errors.ts names the mode and access refusals. */
async function probeGoogle(
  client: FirestoreClient,
  base: CallBase,
  pastedToken: boolean,
  signal: AbortSignal,
): Promise<Probed> {
  const answer = await client.send({ kind: "database" }, { signal, context: callContext(client, base, "connect") });
  const refusal = databaseResourceRefusal(answer);
  if (refusal !== null) throw refusal;
  // databaseResourceRefusal refuses every answer that is not an object.
  const edition = EDITIONS[String((answer as Readonly<Record<string, unknown>>).databaseEdition)] as string | undefined;
  return {
    version: edition === undefined ? "Cloud Firestore" : `Cloud Firestore, ${edition} edition`,
    cautions: pastedToken ? [{ id: CAUTION_IDS.pastedToken, text: S.pastedToken }] : [],
  };
}

/** One collection id page: the emulator serves no database resource. */
async function probeEmulator(
  client: FirestoreClient,
  base: CallBase,
  emulator: EmulatorAddress,
  signal: AbortSignal,
): Promise<Probed> {
  const answer = await client.send(
    { kind: "listCollectionIds", parent: [], pageSize: 1 },
    { signal, context: callContext(client, base, "connect") },
  );
  if (!isRecord(answer)) throw new DatabaseConfigError(`${ERROR_SENTENCES.probeUnreadable}.`);
  const listed = Array.isArray(answer.collectionIds) && answer.collectionIds.length > 0;
  return {
    version: `Firestore emulator at ${emulator.display}`,
    cautions: [
      { id: CAUTION_IDS.emulator, text: S.emulator(emulator.display) },
      ...(listed ? [] : [{ id: CAUTION_IDS.emptyEmulator, text: S.emptyEmulator }]),
    ],
  };
}

function probe(client: FirestoreClient, base: CallBase, auth: FirestoreAuth, signal: AbortSignal): Promise<Probed> {
  return auth.mode === "emulator"
    ? probeEmulator(client, base, auth.emulator, signal)
    : probeGoogle(client, base, auth.credentials.type === "access_token", signal);
}

/** The credential field as the connection carries it: absent, or the text a person pasted. */
function credentialOf(ctx: OpenContext): string | undefined {
  const value = ctx.connection.password;
  return value === undefined ? undefined : String(value);
}

/**
 * The open: the connection's rules, the emulator switch and the credential policy, each before any transport exists,
 * then the client and the probe; a session is kept only after its probe answered, and a client that was built is
 * closed on a failure. On a read-only open a Google refusal of the probe is worded by its category alone, since Google's
 * words are not passed on to agent mode; Studio's own sentences, and every failure of an editor's open, pass as they
 * are.
 */
async function open(
  partial: Partial<Omit<FirestoreSeams, "env">>,
  ctx: OpenContext,
): Promise<OpenAnswer<FirestoreSession>> {
  const agentProfile = ctx.policy.readOnly;
  const queryTimeoutMs = ctx.statementTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  let client: FirestoreClient | undefined;
  const lifetime = new AbortController();
  try {
    const target = firestoreTargetOf(ctx.connection);
    const seams = resolveSeams(ctx.env, partial);
    const auth = resolveFirestoreAuth(credentialOf(ctx), ctx.policy, seams);
    const base = sessionBase(auth);
    client = createFirestoreClient(target, auth, seams, {
      queryTimeoutMs,
      egress: ctx.socketEgress,
      metadataEgress: ctx.metadataEgress,
    });
    let probed: Probed;
    try {
      probed = await probe(client, base, auth, AbortSignal.any([lifetime.signal, ctx.signal]));
    } catch (error) {
      if (!agentProfile || googleErrorOf(error) === undefined) throw error;
      throw firestoreAgentFailure(error, { statementTimeoutMs: queryTimeoutMs }, false) as QueryError;
    }
    const session: FirestoreSession = {
      client,
      agentClient: createFirestoreAgentClient(client),
      base,
      lifetime,
      seams,
      queryTimeoutMs,
      agentProfile,
      readOnlyStatements: agentProfile && ctx.policy.sendsStatements,
      runs: createRunRegistry(),
      ...probed,
    };
    return { handle: session };
  } catch (error) {
    lifetime.abort();
    client?.close();
    throw toThrown(error);
  }
}

/** The close: every request of the session ends, then the client's lanes are closed. */
function close(session: FirestoreSession): Promise<void> {
  session.lifetime.abort();
  session.client.close();
  return Promise.resolve();
}

/** The signal of one call on `session`: it aborts at the close and when the call's own signal does. */
function callSignal(session: FirestoreSession, ctx: CallContext): AbortSignal {
  return AbortSignal.any([session.lifetime.signal, ctx.signal]);
}

/** One call, leaving as the record throws. */
async function recorded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toThrown(error);
  }
}

/** The columns of one console answer: each field with the type and the vector shape the shaper wrote for it. */
function columnsOf(result: ConsoleRunResult): Column[] {
  return result.fields.map((name) => {
    const type = result.columnTypes?.[name];
    const vector = result.vectorColumns?.[name];
    return { name, ...(type === undefined ? {} : { type }), ...(vector === undefined ? {} : { vector }) };
  });
}

/** What an answer is made of: the shaped or projected rows, their fields and columns, the time and the notices. */
interface Answered {
  readonly fields: readonly string[];
  readonly columns: readonly Column[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly executionTime: number;
  readonly warnings?: readonly { readonly message: string }[];
}

/**
 * One answer as the contract carries it: one positional result whose rows are sparse, since a document holds only
 * the fields it holds, and every notice of the console or the agent's read.
 */
function answerOf(result: Answered): ExecuteAnswer {
  return {
    results: [
      sparseRowsSource(
        result.columns,
        result.rows.map((row) => result.fields.map((field) => (Object.hasOwn(row, field) ? row[field] : undefined))),
        result.rows.length,
      ),
    ],
    warnings: (result.warnings ?? []).map((warning) => ({ message: warning.message })),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
  };
}

/**
 * One console execute. A read-only request is the agent's read; a plain request on an agent-mode session is refused
 * before anything is sent, since the console reads documents, whose ids, fields and values are stored values; any other
 * is the editor's statement, re-parsed and compiled by `console/execute.ts` under the run registry: a cancel aborts its
 * request and the run answers the registry's cancel, whatever the aborted request raised; a statement sent with `plan`
 * is planned there, never run, and answers its plan row (`planStatement`). The manifest honours no `params` and no page,
 * so Studio's host sends a request neither, and the statement carries its own bound.
 */
async function execute(session: FirestoreSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(session, request.statement, request.readOnly, ctx);
  return recorded(async () => {
    if (session.agentProfile) throw new RefusedBeforeSendError(W.query);
    const run = session.runs.begin(request.runId, callSignal(session, ctx));
    try {
      // `...base` gives ExecuteDeps its credential and its secret forms.
      const result = await (request.plan === true ? planStatement : executeStatement)(request.statement, {
        client: session.client,
        signal: run.signal,
        now: () => session.seams.now(),
        ...session.base,
      });
      return answerOf({ ...result, columns: columnsOf(result) });
    } catch (error) {
      if (run.signal.aborted && run.signal.reason instanceof QueryCancelledError) throw run.signal.reason;
      throw error;
    } finally {
      run.end();
    }
  });
}

/**
 * One agent read (the read-only execute). Only on a session opened to be sent statements under a read-only policy, and
 * only with the call's read allowance; the statement is read by `readFirestoreAgentStatement` and refused before
 * anything is sent when it is not one read of the closed table. Then the read runs over the agent's client, each
 * request charged to the allowance before it is sent, under the call's time left as its time budget and the session's
 * lifetime, with nothing kept from one call for the next, and its answer is the metadata-only projection, refused past
 * the row or byte budget rather than cut. A failure is worded by its category, never by Google's words.
 */
async function readOnlyExecute(
  session: FirestoreSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  return recorded(async () => {
    if (!session.readOnlyStatements) throw new RefusedBeforeSendError(S.profileRequired);
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(S.noEstimate);
    const allowance = ctx.readAllowance;
    if (allowance === undefined) throw new RefusedBeforeSendError(S.noAllowance);
    const reading = readFirestoreAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const { seams } = session;
    const budget: FirestoreAgentBudget = {
      statementTimeoutMs: Math.max(0, ctx.deadline - seams.now()),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    const deadline = seams.timeoutSignal(budget.statementTimeoutMs);
    const signal = AbortSignal.any([callSignal(session, ctx), deadline]);
    const started = seams.now();
    try {
      const answer = await runFirestoreAgentRead(session.agentClient, reading.plan, {
        budget,
        call: { signal, base: session.base, allowance },
      });
      const result = firestoreAgentResult(answer, budget, seams.now() - started);
      return answerOf({ ...result, columns: result.fields.map((name) => ({ name })) });
    } catch (error) {
      throw firestoreAgentFailure(error, budget, deadline.aborted) ?? error;
    }
  });
}

/**
 * One agent-mode surface over the agent's client, under the call's read allowance, whose failure is worded by its
 * category alone; Studio's own refusals pass as they are.
 */
async function agentRead<T>(
  session: FirestoreSession,
  ctx: CallContext,
  work: (client: FirestoreAgentClient, call: FirestoreAgentSurfaceCall) => Promise<T>,
): Promise<T> {
  const allowance: ReadAllowance | undefined = ctx.readAllowance;
  const call: FirestoreAgentSurfaceCall = { signal: callSignal(session, ctx), base: session.base, allowance };
  try {
    return await work(session.agentClient, call);
  } catch (error) {
    throw firestoreAgentFailure(error, { statementTimeoutMs: session.queryTimeoutMs }, false) ?? error;
  }
}

/**
 * One tree request, answered by `objects.ts`, or on an agent-mode session by `agent-surface.ts`. The manifest's object
 * model states no container level, so the database root is the only container, and a field expand of an agent-mode
 * session answers its reason, since it samples documents, whose field names and values are stored values.
 */
function tree(session: FirestoreSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  return recorded(async () => {
    const signal = callSignal(session, ctx);
    const { client, base } = session;
    switch (request.action) {
      case "containers":
        return { containers: [] };
      case "count":
        return {
          counts: session.agentProfile
            ? await agentRead(session, ctx, (agent, call) => agentCountObjects(agent, request.container, call))
            : await countFirestoreObjects(client, request.container, signal, base),
        };
      case "list":
        return {
          objects: session.agentProfile
            ? await agentRead(session, ctx, (agent, call) =>
                agentListObjects(agent, request.container, request.kind, call),
              )
            : await listFirestoreObjects(client, request.container, request.kind, signal, base),
        };
      case "describe":
        if (session.agentProfile) throw new QueryError(W.fields);
        return { detail: await describeFirestoreObject(client, request.path, request.kind, signal, base) };
      case "describeMany":
        return session.agentProfile
          ? agentRead(session, ctx, (agent, call) =>
              agentDescribeObjects(agent, request.container, request.kind, request.limit, call),
            )
          : describeFirestoreObjects(client, request.container, request.kind, request.limit, signal, base);
    }
  });
}

/** A document's Source tab; an agent-mode session answers its reason, since the tab holds the document's fields. */
function source(session: FirestoreSession, request: SourceRequest, ctx: CallContext): Promise<ObjectSourceDocument> {
  return recorded(async () => {
    if (session.agentProfile) throw new QueryError(W.source);
    return readFirestoreSource(
      session.client,
      request.path,
      request.kind,
      undefined,
      callSignal(session, ctx),
      session.base,
    );
  });
}

/** One Keys panel page; an agent-mode session answers its reason, since the panel lists document ids. */
function keyScan(session: FirestoreSession, request: KeyScanRequest, ctx: CallContext): Promise<KeyScanAnswer> {
  return recorded(async () => {
    if (session.agentProfile) throw new QueryError(W.keys);
    return scanFirestoreLevel(request, session.client, callSignal(session, ctx), session.base);
  });
}

/**
 * Health, with no request, because every read is billed. On an agent-mode session the size Firestore does not report
 * is its reason, not a reading.
 */
function health(session: FirestoreSession): Promise<HealthInfo> {
  return Promise.resolve({
    databaseSize: session.agentProfile ? W.databaseSize : "N/A",
    cacheHitRatio: "N/A",
    slowQueries: [],
    activeSessions: [],
  });
}

/**
 * The overview panel, the one panel the manifest offers: what the connect probe found, with nothing read for it. On an
 * agent-mode session its zeros would read as the server's own figures, so its reason is answered instead.
 */
function panel(session: FirestoreSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  if (request.panel !== "overview") {
    // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
    // another one is a caller that skipped that check, refused as they refuse it, with the SDK's call refusal.
    return Promise.reject(new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]));
  }
  return recorded(async () => {
    if (session.agentProfile) throw new QueryError(W.overview);
    return {
      overview: {
        version: session.version,
        uptime: "N/A",
        maxConnections: 0,
        databaseSize: "N/A",
        tableCount: 0,
        indexCount: 0,
      },
    };
  });
}

/** The Test Connection check: the cautions the probe found, in the order it found them; nothing is sent. */
function check(session: FirestoreSession): Promise<TestConnectionCheckAnswer> {
  return Promise.resolve({ cautions: session.cautions.map(({ id, text }) => ({ id, text })) });
}

/**
 * The implementation over `seams`, the SDK's text transport, the system clock and timers unless a test hands others;
 * the environment is always the call's (`ctx.env`). Studio's host calls this once, through the package's entry.
 */
export function firestoreProviderImpl(
  seams: Partial<Omit<FirestoreSeams, "env">> = {},
): ProviderImpl<FirestoreSession> {
  return {
    open: (ctx) => open(seams, ctx),
    close: (session) => close(session),
    health: (session) => health(session),
    console: {
      execute: (session, request, ctx) => execute(session, request, ctx),
      // Stops a running statement by its run id and answers true; an id that names no run answers false.
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(session, request, ctx),
      source: (session, request, ctx) => source(session, request, ctx),
      keyScan: (session, request, ctx) => keyScan(session, request, ctx),
    },
    monitoring: { panel: (session, request) => panel(session, request) },
    testConnection: { check: (session) => check(session) },
  };
}
