/**
 * etcd's provider implementation (#1089): read-write key-value browsing over etcd's gRPC API. Prefix groups, members,
 * leases, users and roles in the tree, every key in the Keys panel, a subset of etcdctl's command line in the console,
 * a key's value edited through a guarded transaction, compaction, defragmentation and alarm disarm for an admin, and
 * the agent's closed table of metadata reads by a user the server proves read-only.
 *
 * COMPOSITION AND DELEGATION ONLY (spec 3.1, 3.5). The wire is `grpc-client.ts` and the connection rules
 * `connection-options.ts`, both reached through `wire.ts`; the grammar is `lexer.ts` and `commands.ts`, a command's run
 * `execute.ts`, the object surface `objects.ts`, the Keys panel `key-scan.ts`, the value edit `edit.ts`, the monitoring
 * reads `monitoring-reads.ts`, maintenance `maintenance.ts`, the grants' unions `permissions.ts`, result shaping
 * `results.ts`, the error table `errors.ts`, the time `time.ts`, and the agent's rules `agent-statement.ts`,
 * `agent-read-only-proof.ts` and `agent-metadata-read.ts`. What stays here is the session, the connect sequence of spec
 * 6.1 with the reads of 4.7, which read each surface makes over which grants, each call's time, the run registry, and
 * the one edge every failure leaves by (`toThrown`).
 *
 * THE DRIVER LOADS ON THE FIRST OPEN (the boot budget rule, build-steps.mjs): the record reaches the gRPC client, the
 * connection reader, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs and the generated descriptor by one literal
 * `import("./wire")`, made at the first open of the implementation and kept for every later one, before the connection
 * is read; a connection its rules refuse still loads it once. Nothing else of the package imports the wire.
 *
 * A SESSION IS ONE OPEN: its options, its one client over one channel, the grants of 4.7 and the AuthStatus answer
 * they were taken under, the run registry `console.cancel` reaches by run id, and its lifetime, which `close` aborts.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): D is all of the call's time left, for the open,
 * every surface, a console command and the agent's read alike, as the legacy provider gave each of them the
 * connection's query timeout; an open handed a statement timeout caps its D by it (`openCapMs`). D is every request's gRPC deadline (`EtcdCallOptions.deadline`), and its signal is the
 * call's own joined with a timer of D and the session's lifetime, so a caller's stop or the session's close is a
 * cancel and the timer the deadline. A console command's D is also the time a watch's window is capped by, so the
 * window always closes before the call's deadline, and the sentences that name the cap name the time Studio gives the
 * command (`ExecutionBounds.callTimeMs`). A call with under a second left answers its timeout, the agent's read its
 * refusal, before anything is sent.
 *
 * EVERY CHANNEL DIALS THROUGH THE OPEN'S EGRESS SERVICE (`egress.ts`): an open without the service is refused by name
 * before any channel is opened, and a refusal of the service reaches the caller as the very object.
 *
 * A session opened under an execution profile is the agent's: key names count as stored values, so on it no surface
 * lists a key, a key prefix or a key range, and the console's editor commands are refused. A session opened to be sent
 * statements under that profile is the agent read-only profile's: its open refuses a connection that names no user or
 * names root, and proves the user reads only, and its read-only execute proves it again before every command, with no
 * verdict kept. The closed table stays the boundary on top of the proof.
 */
import type {
  CallContext,
  EditAnswer,
  EditRequest,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KeyScanAnswer,
  KeyScanRequest,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import { type EtcdAgentAnswer, etcdAgentFailure, etcdAgentResult } from "./agent-metadata-read";
import { ETCD_PROOF_SENTENCES, etcdAgentUser, proveEtcdReadOnly } from "./agent-read-only-proof";
import { type EtcdAgentPlan, readEtcdAgentStatement } from "./agent-statement";
import { type EtcdAuthStatus, type EtcdCallOptions, type EtcdClient, EtcdError, type EtcdPermission } from "./client";
import { type EtcdParseLimits, parseEtcdCommand } from "./commands";
import type { buildEtcdConnectionOptions, EtcdConnectionOptions, etcdErrorConnection } from "./connection-options";
import { applyEtcdValueEdit, buildEtcdValueEdit, readEtcdValueEditCurrent, refuseValueEditBeforeRead } from "./edit";
import {
  connectStepError,
  type EtcdConnectStep,
  type EtcdErrorConnection,
  type EtcdErrorContext,
  isAuthNotEnabled,
  isUserNameEmpty,
  toEtcdError,
  toProviderError,
} from "./errors";
import { ETCD_READ_BOUNDS, executeCommand } from "./execute";
import type { createGrpcEtcdClient, EtcdWireTransport } from "./grpc-client";
import { readKeyScanOptions, scanEtcdKeysPage } from "./key-scan";
import { ALL_KEYS, fromHexId } from "./keys";
import { isEgressRefusal } from "./egress";
import {
  EtcdFailure,
  ExecutionProfileError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  TimeBudgetRefusal,
  toThrown,
} from "./kinds";
import { runEtcdMaintenance } from "./maintenance";
import { readEtcdHealth, readEtcdOverview, readEtcdStorageStats, readEtcdTableStats } from "./monitoring-reads";
import {
  countEtcdObjects,
  describeEtcdObject,
  describeEtcdObjects,
  ETCD_OBJECT_KINDS,
  type EtcdSurfaceContext,
  keyOfSourcePath,
  listEtcdObjects,
  readEtcdObjectSource,
} from "./objects";
import { type AccessScope, describeScope, ROOT_ROLE, readableScope, writableScope } from "./permissions";
import { type EtcdAgentBudget, TIME_BUDGET_PREFIX } from "./read-only-budget";
import { commandResult, type QueryResult } from "./results";
import { type CallBudget, callBudget, stopError } from "./time";

/** What the record reaches through `import("./wire")`: the connection reader, its error facts and the client. */
export interface EtcdWire {
  readonly buildEtcdConnectionOptions: typeof buildEtcdConnectionOptions;
  readonly etcdErrorConnection: typeof etcdErrorConnection;
  readonly createGrpcEtcdClient: typeof createGrpcEtcdClient;
}

/**
 * The seams the implementation is built over. Studio's host passes none: the wire is the literal `import("./wire")`,
 * its client dials the SDK's gRPC channel, and the clock is `Date.now`, the clock Studio's deadlines are written on. A
 * test passes a recording transport, a wire of its own or a fixed clock, so every figure a sentence names is one it
 * set.
 */
export interface EtcdSeams {
  readonly transport?: EtcdWireTransport;
  readonly loadWire?: () => Promise<EtcdWire>;
  readonly now?: () => number;
}

/** The most rows a console result holds: Studio's default query limit, which bounded the legacy provider's (spec 5.4). */
const ETCD_ROW_LIMIT = 500;

const NO_ESTIMATE = "etcd composes no estimating plan for the agent";
/**
 * The refusal of an agent read whose call floors to no whole second (`callTimeMs`): no request is sent, and the answer
 * says so rather than that one ran out of time.
 */
const NO_WHOLE_SECOND =
  "The read was not sent: Studio gives an etcd request a deadline in whole seconds, and the call had less than a second left. Allow it more time.";
/** The runtime words of a call that had no time left: nothing was sent. */
const NO_TIME_LEFT = "it had no time left and sent nothing";
/** The reason the session's close aborts its lifetime with: a cancel of whatever is in flight, never a deadline. */
const CLOSED = "The connection to etcd was closed.";

/**
 * What a surface that would name keys answers on a session opened for an agent-mode profile: key names count as stored
 * values, so the agent's grounding and the operations workflow are told why they read none.
 */
const KEY_NAMES_WITHHELD =
  "Agent mode on etcd reads metadata only, and key names count as stored values, so no key, key prefix or key range is listed to it.";

/** The refusal of an editor surface that reads keys or values, on a session opened for an agent-mode profile. */
const PROFILE_SURFACE_REFUSED =
  "An etcd handle opened for agent mode answers only the agent's metadata reads, through queryReadOnly, and lists no key, value or key range.";

/** The kinds whose source names keys or key ranges: a key itself, a role's permissions, a lease's attached keys. */
const KEY_BEARING_SOURCES: ReadonlySet<string> = new Set(["key", "role", "lease"]);

/**
 * The kind that groups keys (spec 4.1): the one the grants scope, whose names end in `*`, and whose listing is the one
 * listing that walks keys (spec 4.7).
 */
const GROUP_KIND = "prefix";

/** One key (spec 4.1): its source is the one source that reads a key (spec 4.7). */
const KEY_KIND = "key";

/** What this connection may read and write (spec 4.7), or the refusal met reading its grants. */
type EtcdGrants =
  | { readonly state: "read"; readonly readable: AccessScope; readonly writable: AccessScope }
  | { readonly state: "refused"; readonly refusal: Error };

/**
 * Root, or authentication off: every key, and no grant that scopes a surface. Told apart by identity: the grants of a
 * user who is not root and may read every key are another object, and they scope it (spec 4.7).
 */
const EVERY_KEY: EtcdGrants = { state: "read", readable: { kind: "all" }, writable: { kind: "all" } };

/** The scope of a surface whose grants could not be read: no range, so nothing is read outside a grant. */
const NO_KEY: AccessScope = { kind: "ranges", ranges: [] };

/** A console command in flight under its run id, so `console.cancel` reaches it (spec 5.5). */
interface RunningCommand {
  readonly controller: AbortController;
  writeSent: boolean;
}

/** What the client's hook reports (R13 D10): whether the auth store changed since the grants were last read. */
interface AuthStore {
  changed: boolean;
}

/** What a session learns and changes between its calls: the grants of 4.7 and the answer they were taken under. */
interface Kept {
  grants: EtcdGrants;
  /**
   * The AuthStatus answer the grants were taken under (spec 4.7): whether authentication was on, and the auth store's
   * revision. Every session holds one, on an etcd below 3.7 too, which with authentication on answers AuthStatus and
   * Status to the root role alone, whatever the credential: a session there signs in as root, and a user who is not
   * root is refused at the open. With authentication off it answers both to every caller.
   */
  authStatus: EtcdAuthStatus;
  /** One read of the grants that walks starting together share (`readGrantsAgain`). */
  pendingGrants?: SharedGrantsRead;
}

/**
 * One read of the grants, shared by the walks that start while it runs. It runs under the time of the call that
 * started it and the session's lifetime, never under any call's own stop: each walk waits for it under its own signal
 * (`walkGrants`), so a caller that leaves, or whose deadline passes, ends its own wait and no other.
 */
interface SharedGrantsRead {
  readonly grants: Promise<EtcdGrants>;
  /** The D timer of the call that started the read: the read's own deadline. */
  readonly timer: AbortSignal;
  /** Set when the read failed after that timer fired: it ran out of the starter's time, not of a joiner's. */
  ranOut: boolean;
}

/** What one open holds. */
export interface EtcdSessionHandle {
  readonly client: EtcdClient;
  readonly options: EtcdConnectionOptions;
  /** The facts the error table words a failure with; each call replaces `timeoutMs` with its own D. */
  readonly errors: EtcdErrorConnection;
  /** The etcd user the grants belong to; absent where authentication was off at the open. */
  readonly user?: string;
  readonly kept: Kept;
  /** Set by the client's `onAuthStoreChanged` (R13 D10): the next walk that reads keys reads the grants again. */
  readonly authStore: AuthStore;
  /** The commands `console.cancel` reaches by run id; a command without one is not registered. */
  readonly runs: Map<string, RunningCommand>;
  /** Aborted by `close`: it ends every call in flight. */
  readonly lifetime: AbortController;
  /** Opened under an execution profile: no surface names a key, and the console runs no editor command. */
  readonly profiled: boolean;
  /** Opened to be sent statements under the read-only profile: the agent's session, whose user is proved. */
  readonly proves: boolean;
}

/** What the implementation's calls share: the seams it was built over and its wire. */
interface Built {
  readonly transport?: EtcdWireTransport;
  readonly now: () => number;
  /** The wire, loaded by the first open and kept for every later one. */
  wire(): Promise<EtcdWire>;
}

/** The literal import of the driver's side, the one door to it (the package's seam guard holds it). */
const importWire = (): Promise<EtcdWire> => import("./wire");

/** One surface call's client, the grants it runs under, and its context (spec 3.5). */
interface SurfaceCall {
  readonly client: EtcdClient;
  readonly grants: EtcdGrants;
  readonly context: EtcdSurfaceContext;
}

/**
 * The time of one call: D is all of the call's time left (`callBudget` with no cap of its own), and its signal is the
 * call's joined with the session's lifetime, so the session's close ends whatever the call waits on.
 */
function budgetOf(built: Built, ctx: CallContext, lifetime: AbortSignal, capMs = Number.POSITIVE_INFINITY): CallBudget {
  return callBudget({ deadline: ctx.deadline, signal: AbortSignal.any([ctx.signal, lifetime]) }, capMs, built.now);
}

/**
 * The cap an open's D takes from the statement timeout its caller runs under (`OpenContext.statementTimeoutMs`, which
 * Test Connection hands), as the legacy provider bounded its connect sequence by its query timeout: that timeout in
 * whole seconds, floored as every D is (`time.ts`), and at least one second, since the timeout is no deadline and an
 * open with time left is never refused for it. Handed none, the open's D is its time left alone.
 */
function openCapMs(ctx: OpenContext): number {
  if (ctx.statementTimeoutMs === undefined) return Number.POSITIVE_INFINITY;
  return Math.max(1_000, Math.floor(ctx.statementTimeoutMs / 1_000) * 1_000);
}

/** The options every request of a call carries: the budget's signal and its end, the gRPC deadline (spec 5.3). */
function callOf(budget: CallBudget): EtcdCallOptions {
  return { signal: budget.signal, deadline: budget.end };
}

/** The timeout of a call with no time left, in the error table's words for `command`; nothing was sent. */
function noTimeLeft(errors: EtcdErrorConnection, command: string): Error {
  return toProviderError(new EtcdError("deadline-exceeded", NO_TIME_LEFT), {
    command,
    write: false,
    connection: { ...errors, timeoutMs: 0 },
  });
}

/** "host:port" of the configured endpoint, an IPv6 literal in brackets, for endpoint status and health. */
function endpointText(endpoint: { readonly host: string; readonly port: number }): string {
  return `${endpoint.host.includes(":") ? `[${endpoint.host}]` : endpoint.host}:${endpoint.port}`;
}

/** A connect step's refusal: an etcd answer is worded by errors.ts, a defect surfaces as itself. */
function stepError(step: EtcdConnectStep, error: unknown, context: EtcdErrorContext, commonName?: string): Error {
  return error instanceof EtcdError
    ? connectStepError(step, error, context, commonName)
    : toProviderError(error, context);
}

/** The error context of every call that reads `user`'s grants, AuthStatus's revision among them (spec 4.7). */
function grantsContext(user: string, errors: EtcdErrorConnection): EtcdErrorContext {
  return { command: `read of etcd user ${user}'s grants`, write: false, connection: errors };
}

/**
 * The grants of spec 4.7 for `user`: every key for a user holding the root role, else the READ and READWRITE
 * permissions of its roles as the readable union and the WRITE and READWRITE ones as the writable union. `roles` is
 * step 4's answer where the connect sequence already read it. A refusal is kept for the surfaces to name; any other
 * failure is raised.
 */
async function readGrants(
  client: EtcdClient,
  user: string,
  roles: readonly string[] | undefined,
  errors: EtcdErrorConnection,
  call: EtcdCallOptions,
): Promise<EtcdGrants> {
  const context = grantsContext(user, errors);
  try {
    const held = roles ?? (await client.userGet(user, call));
    if (held.includes(ROOT_ROLE)) return EVERY_KEY;
    // Sent in the order UserGet names the roles, all at once; etcd answers each for a role the caller holds.
    const perRole = await Promise.all(held.map((role) => client.roleGet(role, call)));
    const permissions: readonly EtcdPermission[] = perRole.flat();
    return { state: "read", readable: readableScope(permissions), writable: writableScope(permissions) };
  } catch (error) {
    const mapped = toProviderError(error, context);
    if (error instanceof EtcdError && error.category === "permission-denied") {
      return { state: "refused", refusal: mapped };
    }
    throw mapped;
  }
}

/** A surface that reads keys meets the refusal its grants met (spec 4.7), never an empty answer. */
function requireKeysReadable(grants: EtcdGrants): void {
  if (grants.state === "refused") throw grants.refusal;
}

/**
 * A read of the grants that failed, kept for the one count that met it as a refused read is kept, so the prefix folder
 * carries its sentence and the other kinds are still counted (spec 4.3); a defect is raised.
 */
function unreadGrants(error: unknown): EtcdGrants {
  if (error instanceof EtcdFailure || isEgressRefusal(error)) return { state: "refused", refusal: error };
  throw error;
}

/** A group row is named `<prefix>*` (keys.ts `groupLabel`), so its prefix is its name without the `*`. */
function groupPrefix(name: string): string {
  return name.slice(0, -1);
}

/**
 * The connect sequence of spec 6.1, each step with its own sentence, then the reads of 4.7. The steps run in the order
 * 6.1 numbers them: a password signs in first (1); with no password, AuthStatus runs without a token (2);
 * authentication on with no credential is refused before any other call (3); in certificate mode the Common Name's
 * user is read (4); then Status, AuthStatus unless step 2 answered it, and the grants (5), reusing step 4's roles. A
 * member whose Status names no leader refuses the connection at once (4.7). Every step is one call under the open's
 * one deadline, its gRPC deadline, with no timer of the record's own.
 */
async function openSession(
  client: EtcdClient,
  options: EtcdConnectionOptions,
  errors: EtcdErrorConnection,
  call: EtcdCallOptions,
  proves: boolean,
): Promise<{ readonly user?: string; readonly grants: EtcdGrants; readonly authStatus: EtcdAuthStatus }> {
  const step = (command: string): EtcdErrorContext => ({ command, write: false, connection: errors });
  const { auth, principal } = options;

  if (auth.kind === "password") {
    await client.authenticate(call).catch((error: unknown) => {
      // With authentication off no user is proved, so the agent read-only profile refuses the open in the proof's own
      // sentence rather than as the editor's connection failure, and without etcd's words.
      if (proves && isAuthNotEnabled(error)) {
        throw new ExecutionProfileError(ETCD_PROOF_SENTENCES.authOff, "PROFILE_SERVER_UNENFORCED");
      }
      throw stepError("authenticate", error, step("sign-in"));
    });
  }
  let authStatus: EtcdAuthStatus | undefined;
  let roles: readonly string[] | undefined;
  if (auth.kind !== "password") {
    // Below 3.7, "user name is empty" here means authentication is on, and answers no revision (spec 6.1).
    authStatus = await client.authStatus(call).catch((error: unknown) => {
      if (isUserNameEmpty(error)) return undefined;
      throw toProviderError(error, step("auth status"));
    });
    const enabled = authStatus?.enabled ?? true;
    if (enabled && principal === undefined) throw connectStepError("credential-required", undefined, step("sign-in"));
    if (enabled && principal !== undefined) {
      roles = await client.userGet(principal.name, call).catch((error: unknown) => {
        throw stepError("certificate-user", error, step("user get"), principal.name);
      });
    }
  }
  const status = await client.status(call).catch((error: unknown) => {
    throw toProviderError(error, step("endpoint status"));
  });
  if (status.leader === "0") {
    throw toProviderError(
      new EtcdError("no-leader", "the answering member's Status names no leader"),
      step("endpoint status"),
    );
  }
  // The grants are taken under an AuthStatus answer: step 2's, or one read now, a password's included (spec 4.7).
  if (authStatus === undefined) {
    authStatus = await client.authStatus(call).catch((error: unknown) => {
      throw toProviderError(error, step("auth status"));
    });
  }
  const user = authStatus.enabled ? principal?.name : undefined;
  const grants = user === undefined ? EVERY_KEY : await readGrants(client, user, roles, errors, call);
  return { ...(user === undefined ? {} : { user }), grants, authStatus };
}

/**
 * The open: after the connection's rules, which refuse before any channel exists, the one client, then the connect
 * sequence and, for the agent read-only profile's session, the proof, every step under the open's D. A client that was
 * built holds a channel, so an open that fails after it closes it; the client's close only aborts its own renewal and
 * closes the channel, so it raises nothing over the failure that explains the open.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<EtcdSessionHandle>> {
  let client: EtcdClient | undefined;
  const lifetime = new AbortController();
  try {
    const wire = await built.wire();
    // Refused before any client exists: E1, E2, E5 and the TLS panel check of spec 6.1.
    const options = wire.buildEtcdConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
      executionReadOnly: ctx.policy.readOnly,
      socketEgress: ctx.socketEgress,
    });
    const proves = ctx.policy.readOnly && ctx.policy.sendsStatements;
    // The agent read-only profile proves a user of the agent's own, so one that names none, or root, is refused before
    // any client.
    const agentUser = proves ? etcdAgentUser(options.principal) : undefined;
    const errors = wire.etcdErrorConnection(options, 0);
    const budget = budgetOf(built, ctx, lifetime.signal, openCapMs(ctx));
    if (budget.ms === 0) throw noTimeLeft(errors, "connection");
    const callErrors: EtcdErrorConnection = { ...errors, timeoutMs: budget.ms };
    // The client's hook reports to it from the first call on, the connect sequence's included.
    const authStore: AuthStore = { changed: false };
    client = await wire
      .createGrpcEtcdClient(
        options,
        {
          onAuthStoreChanged: () => {
            authStore.changed = true;
          },
        },
        built.transport,
      )
      .catch((error: unknown) => {
        throw toProviderError(error, { command: "connection", write: false, connection: callErrors });
      });
    const call = callOf(budget);
    const session = await openSession(client, options, callErrors, call, proves);
    if (agentUser !== undefined) await prove(client, agentUser, callErrors, call);
    return {
      handle: {
        client,
        options,
        errors,
        ...(session.user === undefined ? {} : { user: session.user }),
        kept: { grants: session.grants, authStatus: session.authStatus },
        authStore,
        runs: new Map(),
        lifetime,
        profiled: ctx.policy.readOnly,
        proves,
      },
      ...(options.principal === undefined ? {} : { engineUser: options.principal.name }),
    };
  } catch (error) {
    lifetime.abort(new DOMException(CLOSED, "AbortError"));
    await client?.close();
    throw toThrown(error);
  }
}

/**
 * The read-only proof at the open, its answers read now: an etcd failure other than the proof's own refusal is raised
 * in the record's words, as a connect step's is.
 */
async function prove(client: EtcdClient, user: string, errors: EtcdErrorConnection, call: EtcdCallOptions) {
  try {
    await proveEtcdReadOnly(client, user, call);
  } catch (error) {
    if (error instanceof ExecutionProfileError) throw error;
    throw toProviderError(error, grantsContext(user, errors));
  }
}

/** Ends everything in flight, then closes the one channel (spec E16). */
async function close(session: EtcdSessionHandle): Promise<void> {
  session.kept.pendingGrants = undefined;
  // A reason that is a cancel, so a call it stops reads as cancelled, never as its deadline.
  session.lifetime.abort(new DOMException(CLOSED, "AbortError"));
  await session.client.close();
}

/**
 * AuthStatus, then the grants its answer calls for: the ones kept where it is the answer they were taken under and the
 * client reported no change since, every key with no read where authentication is off, and else UserGet and RoleGet
 * read again. The grants and the answer they were taken under replace the ones kept. Walks that start together share
 * the one read (`SharedGrantsRead`), which runs under the D of the call that started it and the session's lifetime,
 * never under that call's own signal, so its cancel stops no other walk.
 */
function readGrantsAgain(session: EtcdSessionHandle, user: string, budget: CallBudget): SharedGrantsRead {
  const { kept, client, authStore } = session;
  const errors = { ...session.errors, timeoutMs: budget.ms };
  const call: EtcdCallOptions = {
    signal: AbortSignal.any([budget.timer, session.lifetime.signal]),
    deadline: budget.end,
  };
  const replace = (): Promise<EtcdGrants> => {
    authStore.changed = false;
    return readGrants(client, user, undefined, errors, call).then(
      (grants) => {
        kept.grants = grants;
        return grants;
      },
      (error: unknown) => {
        // Read again at the next walk: the change it would have read has not been read yet.
        authStore.changed = true;
        throw error;
      },
    );
  };
  const reading = client
    .authStatus(call)
    .catch((error: unknown) => {
      throw toProviderError(error, grantsContext(user, errors));
    })
    .then((status) => {
      const unchanged =
        status.enabled === kept.authStatus.enabled && status.authRevision === kept.authStatus.authRevision;
      if (!authStore.changed && unchanged) return kept.grants;
      if (!status.enabled) {
        // etcd checks no grant with authentication off, so there is none to read (spec 4.7).
        authStore.changed = false;
        kept.grants = EVERY_KEY;
        kept.authStatus = status;
        return EVERY_KEY;
      }
      return replace().then((grants) => {
        kept.authStatus = status;
        return grants;
      });
    })
    .catch((error: unknown) => {
      shared.ranOut = budget.timer.aborted;
      throw error;
    })
    .finally(() => {
      kept.pendingGrants = undefined;
    });
  const shared: SharedGrantsRead = { grants: reading, timer: budget.timer, ranOut: false };
  kept.pendingGrants = shared;
  return shared;
}

/**
 * `read`'s grants, or the stop of `budget`'s own signal in the words of the read of `user`'s grants, as the client
 * words a call whose signal stopped: a cancel, or the deadline of this call's own D.
 */
function untilStopped(
  read: Promise<EtcdGrants>,
  budget: CallBudget,
  user: string,
  errors: EtcdErrorConnection,
): Promise<EtcdGrants> {
  const { signal } = budget;
  return new Promise((resolve, reject) => {
    const stop = () =>
      reject(
        toProviderError(toEtcdError(signal.reason, signal), grantsContext(user, { ...errors, timeoutMs: budget.ms })),
      );
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    read.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * The grants a walk that reads keys runs under (spec 4.7): AuthStatus first, then every key where an admin has turned
 * authentication off, or the user's grants read again where it is on and its answer is not the one they were taken
 * under. etcd checks its default simple token at the auth store's revision as it stands, so no call made after an
 * auth change meets "revision of auth store is old" and reaches the client's hook, and AuthStatus is what tells the
 * walk: its `enabled` as well as its revision, since an auth enable moves no revision. The one session that reads
 * nothing before its walks is one that opened with authentication off, which has no user whose grants to read: if an
 * admin turns authentication on, etcd's own refusal answers its walks until it opens again. Walks that start together
 * share one read, and each waits for it under its own signal, so a walk stops on its own cancel or deadline only.
 */
async function walkGrants(session: EtcdSessionHandle, budget: CallBudget): Promise<EtcdGrants> {
  const { user, kept } = session;
  if (user === undefined) return kept.grants;
  for (;;) {
    const shared = kept.pendingGrants ?? readGrantsAgain(session, user, budget);
    try {
      // oxlint-disable-next-line no-await-in-loop -- a walk reads again only after the shared read it waited for ended.
      return await untilStopped(shared.grants, budget, user, session.errors);
    } catch (failure) {
      // A shared read that ran out of its starter's time, while this walk still has time of its own, ended on a bound
      // that was not this walk's: it reads the grants again under its own D, or joins the read another such walk
      // started, rather than raising a timeout it never reached (as the client's renewal does).
      if (!shared.ranOut || budget.signal.aborted) throw failure;
    }
  }
}

/**
 * The client and the context of one surface call over `grants`: the call's D, the user the connection signs in as,
 * and whether the grants scope it (spec 3.5, 4.7).
 */
function surfaceOver(built: Built, session: EtcdSessionHandle, grants: EtcdGrants, budget: CallBudget): SurfaceCall {
  const scopes = grants.state === "read" ? grants : { readable: NO_KEY, writable: NO_KEY };
  const { principal, readOnly } = session.options;
  return {
    client: session.client,
    grants,
    context: {
      readable: scopes.readable,
      writable: scopes.writable,
      ...(session.profiled ? { rangesCounted: true as const } : {}),
      // Named wherever the connection names a user, root included, since grants last read as root's can be stale and
      // etcd's refusal of a listing or of maintenance then names who signs in (spec 4.3, 7.2). EVERY_KEY, root's and
      // auth off's, scopes nothing; any other grants scope the user, a refused read of them included (spec 4.7).
      ...(principal === undefined ? {} : { principal }),
      ...(grants === EVERY_KEY ? { unscoped: true as const } : {}),
      ...(readOnly === undefined ? {} : { readOnly }),
      signal: budget.signal,
      deadline: budget.end,
      now: built.now,
      errors: { ...session.errors, timeoutMs: budget.ms },
    },
  };
}

/** The call's D, or its timeout in the words of `command` where the call has no time left. */
function budgetFor(built: Built, session: EtcdSessionHandle, ctx: CallContext, command: string): CallBudget {
  const budget = budgetOf(built, ctx, session.lifetime.signal);
  if (budget.ms === 0) throw noTimeLeft(session.errors, command);
  return budget;
}

/**
 * One call of a surface that walks no key, over the grants as they stand: they decide none of its requests, so nothing
 * is read before the surface's own. They word its refusals, which name the user and what it may read as the grants
 * were last read, until the next walk reads them again (spec 4.7).
 */
function standing(built: Built, session: EtcdSessionHandle, budget: CallBudget): SurfaceCall {
  return surfaceOver(built, session, session.kept.grants, budget);
}

/** One walk that reads keys, over the grants read again first where they changed (spec 4.7). */
async function walking(built: Built, session: EtcdSessionHandle, budget: CallBudget): Promise<SurfaceCall> {
  return surfaceOver(built, session, await walkGrants(session, budget), budget);
}

/** `work`, leaving as the record throws. */
async function answered<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toThrown(error);
  }
}

/** One console result as the contract carries it: one positional result, its warnings and its time. */
function answerOf(result: QueryResult): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        result.fields.map((name) => ({ name })),
        result.rows.map((row) => result.fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: (result.warnings ?? []).map((warning) => ({ message: warning.message })),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
    ...(result.pagination?.wasLimited === true ? { boundApplied: true as const } : {}),
  };
}

/** The bounds a command is parsed under (spec 5.1.2, 5.1.4, 5.3, 5.4), the time Studio gives it `callTimeMs`. */
function parseLimits(callTimeMs: number): EtcdParseLimits {
  return {
    maxLimit: ETCD_ROW_LIMIT,
    txnRangeLimit: ETCD_READ_BOUNDS.firstPageSize,
    maxCommandTimeoutMs: callTimeMs,
    maxWatchWindowMs: Math.max(0, callTimeMs - ETCD_READ_BOUNDS.watchMarginMs),
  };
}

/**
 * One typed command, sent as written over the grants as they stand (spec 4.7): nothing is read before its own
 * requests, so a command that needs no leader, a serializable get among them, still answers during a lost quorum after
 * an auth-store change. executeCommand gives E6's refusal and E8's prefix and key half first, with no request. The
 * grants only word a refusal etcd gives. The manifest honours no `params`, so Studio's host sends a command none
 * (`checkExecuteRequest`), and an etcdctl command has no placeholders to bind them to.
 */
async function execute(
  built: Built,
  session: EtcdSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  return answered(async () => {
    if (session.profiled) throw new RefusedBeforeSendError(PROFILE_SURFACE_REFUSED);
    const budget = budgetFor(built, session, ctx, "command");
    const parsed = parseEtcdCommand(request.statement, parseLimits(budget.ms));
    if (!parsed.ok) throw new QueryError(parsed.refusal.message);
    const run: RunningCommand = { controller: new AbortController(), writeSent: false };
    const { runId } = request;
    if (runId !== undefined) session.runs.set(runId, run);
    try {
      const { grants } = session.kept;
      // Read grants of a user who is not root, whatever they read; EVERY_KEY is root's and auth off's (spec 4.7, 5.6).
      const readable =
        session.user !== undefined && grants.state === "read" && grants !== EVERY_KEY
          ? { user: session.user, ranges: describeScope(grants.readable) }
          : undefined;
      const started = built.now();
      const outcome = await executeCommand(session.client, parsed.parsed, {
        ...(session.options.readOnly === undefined ? {} : { readOnly: session.options.readOnly }),
        bounds: { ...ETCD_READ_BOUNDS, rowLimit: ETCD_ROW_LIMIT, callTimeMs: budget.ms },
        signal: AbortSignal.any([run.controller.signal, budget.signal]),
        deadline: budget.end,
        endpoint: endpointText(session.options.endpoint),
        now: built.now,
        setTimer: (ms, fn) => {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
        errors: { ...session.errors, timeoutMs: budget.ms },
        ...(readable === undefined ? {} : { readable }),
        onWriteSent: () => {
          run.writeSent = true;
        },
      });
      return answerOf(
        commandResult(outcome, { executionTime: built.now() - started, cellLimit: ETCD_READ_BOUNDS.cellLimit }),
      );
    } finally {
      if (runId !== undefined && session.runs.get(runId) === run) session.runs.delete(runId);
    }
  });
}

/**
 * Stops a read or a watch in flight and answers true (spec 5.5). A write already sent answers false: aborting the call
 * cannot undo a request etcd may have applied.
 */
function cancel(session: EtcdSessionHandle, runId: string): boolean {
  const run = session.runs.get(runId);
  if (run === undefined || run.writeSent) return false;
  run.controller.abort(new DOMException("The query was cancelled", "AbortError"));
  return true;
}

/**
 * One agent command (the read-only execute), read by `readEtcdAgentStatement` against the closed table and refused
 * before anything is sent when it is not one of the metadata reads. Its budget is the read-only execute's rows and
 * bytes and the time the call has left, in whole seconds; a call with under a second left is refused before anything
 * is sent. Then, with that time's signal and deadline on every call, the server is asked again to prove the user
 * reads only, with no verdict kept from the open or the command before, and the read's one fixed request is sent: no
 * revision, range end, limit or header of the request's own, only the connection's token. Its answer is the
 * metadata-only projection, refused past the row or byte budget rather than cut; an etcd failure is worded by its
 * category alone, a deadline is the time budget's refusal, and a caller's stop or the session's close is a cancel.
 * Studio's host refuses a read-only execute on a session that is not the agent's, and a budget out of range, before it
 * reaches the record (`checkReadOnlyRequest`).
 */
async function readOnlyExecute(
  built: Built,
  session: EtcdSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  return answered(async () => {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readEtcdAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const time = budgetOf(built, ctx, session.lifetime.signal);
    const budget: EtcdAgentBudget = {
      statementTimeoutMs: time.ms,
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    if (budget.statementTimeoutMs === 0) throw new RefusedBeforeSendError(NO_WHOLE_SECOND);
    const started = built.now();
    const call = callOf(time);
    try {
      // The open proved this user, so its session names one.
      const user = etcdAgentUser(session.options.principal);
      // Not through `prove`, so a failed proof read reaches `etcdAgentFailure` as etcd's own error and is worded by its
      // category and the request's budget, as the read's own failure is.
      await proveEtcdReadOnly(session.client, user, call);
      const answer = await agentRead(session.client, reading.plan, call);
      return answerOf(etcdAgentResult(answer, budget, built.now() - started));
    } catch (error) {
      if (error instanceof ExecutionProfileError) throw error;
      if (time.signal.aborted && error instanceof EtcdError) {
        // A stop of the read's own signal: the deadline is the time budget's refusal, any other stop a cancel.
        throw stopError(
          time,
          () => new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`),
          () => new QueryCancelledError("The read was cancelled before etcd answered."),
        );
      }
      throw etcdAgentFailure(error, budget) ?? error;
    }
  });
}

/** The one fixed request of `plan`, and its answer as the projection reads it. */
async function agentRead(client: EtcdClient, plan: EtcdAgentPlan, call: EtcdCallOptions): Promise<EtcdAgentAnswer> {
  switch (plan.op) {
    case "endpoint status":
      return { op: plan.op, status: await client.status(call) };
    case "member list":
      return { op: plan.op, members: (await client.memberList({ linearizable: true }, call)).members };
    case "alarm list":
      return { op: plan.op, alarms: await client.alarmList(call) };
    case "auth status":
      return { op: plan.op, auth: await client.authStatus(call) };
    case "lease list":
      return { op: plan.op, ids: (await client.leaseLeases(call)).ids };
    case "lease timetolive": {
      // The reader admitted a lease id of at most 16 hexadecimal digits, which always reads back.
      const id = fromHexId(plan.leaseHex) as string;
      return { op: plan.op, lease: await client.leaseTimeToLive(id, false, call) };
    }
    case "key count":
      return { op: plan.op, count: (await client.range({ ...ALL_KEYS, limit: 1, countOnly: true }, call)).count };
    case "key metadata": {
      const answer = await client.range({ key: plan.key, limit: 1 }, call);
      return { op: plan.op, kv: answer.kvs[0] };
    }
  }
}

/** Whether `kind` states columns, so its describe-many reads its listing (spec 4.2). */
function kindHasColumns(kind: string): boolean {
  return ETCD_OBJECT_KINDS.some((spec) => spec.id === kind && spec.hasColumns);
}

/**
 * The kinds' count (spec 4.3). The grants scope the prefix count alone, so a read of them that fails is kept for that
 * folder, and the other kinds are counted all the same: the members, which a lost quorum still serves, among them. On
 * an agent-mode session the group folder is never walked, since a group's name is a key's leading bytes.
 */
async function count(built: Built, session: EtcdSessionHandle, budget: CallBudget) {
  const grants = await walkGrants(session, budget).catch(unreadGrants);
  const { client, context } = surfaceOver(built, session, grants, budget);
  const counts = await countEtcdObjects(client, context, session.profiled ? { [GROUP_KIND]: KEY_NAMES_WITHHELD } : {});
  if (session.profiled) return counts;
  // A refused read of the grants is the group folder's own sentence (spec 4.7), never a count of no range.
  return grants.state === "refused" ? { ...counts, [GROUP_KIND]: { unavailable: grants.refusal.message } } : counts;
}

/** One kind's objects: the group listing walks keys under the grants, every other kind is read as they stand. */
async function list(built: Built, session: EtcdSessionHandle, kind: string, budget: CallBudget) {
  const walks = kind === GROUP_KIND;
  if (walks && session.profiled) return [];
  const { client, grants, context } = walks ? await walking(built, session, budget) : standing(built, session, budget);
  if (walks) requireKeysReadable(grants);
  return listEtcdObjects(client, context, kind);
}

/**
 * One tree request. A connection is one key space with no container level (spec 4.1), as the manifest's object model
 * states, so Studio's host sends a request at the root, with a kind it declares, and refuses any other before it
 * reaches the record (`checkTreeRequest`). A group's columns are fixed, so a describe reads nothing (spec 4.2).
 */
async function tree(
  built: Built,
  session: EtcdSessionHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  return answered(async () => {
    switch (request.action) {
      case "containers":
        return { containers: [] };
      case "count":
        return { counts: await count(built, session, budgetFor(built, session, ctx, "object count")) };
      case "list":
        return {
          objects: await list(built, session, request.kind, budgetFor(built, session, ctx, "object listing")),
        };
      case "describe":
        return { detail: describeEtcdObject(request.path, request.kind) };
      case "describeMany": {
        // One listing and no per-object read (spec 4.2); a kind with no columns is not listed at all.
        if (!kindHasColumns(request.kind)) return describeEtcdObjects(request.kind, [], request.limit);
        const budget = budgetFor(built, session, ctx, "object listing");
        return describeEtcdObjects(request.kind, await list(built, session, request.kind, budget), request.limit);
      }
    }
  });
}

/** A kind's Source (spec 4.4); a key's walks the grants, and an agent-mode session reads no source that names keys. */
async function source(
  built: Built,
  session: EtcdSessionHandle,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  return answered(async () => {
    const { path, kind } = request;
    if (session.profiled && KEY_BEARING_SOURCES.has(kind)) throw new QueryError(PROFILE_SURFACE_REFUSED);
    const walks = kind === KEY_KIND;
    // A path that names no key is refused before the walk reads the grants, so it sends nothing (spec 4.4, 5.6).
    if (walks) keyOfSourcePath(path);
    const budget = budgetFor(built, session, ctx, "Source read");
    const { client, grants, context } = walks
      ? await walking(built, session, budget)
      : standing(built, session, budget);
    if (walks) requireKeysReadable(grants);
    return readEtcdObjectSource(client, context, path, kind);
  });
}

/**
 * One Keys panel page (spec 4.6). The options are read before the walk reads the grants, so a refusal they meet sends
 * nothing (spec 4.6, 5.6); an agent-mode session lists no key. The cursor crossed the browser, so `key-scan.ts` reads
 * it as untrusted: one it did not write is refused, and the walk's scope is the request's pattern on every page.
 */
async function keyScan(
  built: Built,
  session: EtcdSessionHandle,
  request: KeyScanRequest,
  ctx: CallContext,
): Promise<KeyScanAnswer> {
  return answered(async () => {
    readKeyScanOptions(request);
    if (session.profiled) throw new QueryError(PROFILE_SURFACE_REFUSED);
    const { client, grants, context } = await walking(
      built,
      session,
      budgetFor(built, session, ctx, "Keys panel page"),
    );
    requireKeysReadable(grants);
    return scanEtcdKeysPage(client, context, request);
  });
}

/**
 * The value edit, by the request's action (spec 4.5). A plan's refusals that need no read, a read-only connection's
 * (E6) and a protected key's (E8) among them, are given before the walk reads the grants, so they send nothing, the
 * auth store's revision included; then the walk, then the build's one read. The current read and the apply read no
 * grant: the grants only word a refusal etcd gives, and a read of them that failed would be thrown before the apply's
 * send, which Studio answers as an edit whose outcome is unknown (R13 D10). On a read-only connection the apply is
 * refused before any request (E6) while the current read, a read, answers. A session opened under an execution profile
 * is refused the current read before any request, since it answers a key's value.
 */
async function edit(
  built: Built,
  session: EtcdSessionHandle,
  request: EditRequest,
  ctx: CallContext,
): Promise<EditAnswer> {
  return answered(async () => {
    switch (request.action) {
      case "plan": {
        const refused = refuseValueEditBeforeRead(session.options, request);
        if (refused !== undefined) return refused;
        const { client, grants, context } = await walking(built, session, budgetFor(built, session, ctx, "value edit"));
        requireKeysReadable(grants);
        return buildEtcdValueEdit(client, context, request);
      }
      case "current": {
        // A key's value is a stored value, which no surface of an agent-mode session answers.
        if (session.profiled) throw new QueryError(PROFILE_SURFACE_REFUSED);
        const { client, context } = standing(built, session, budgetFor(built, session, ctx, "get"));
        return readEtcdValueEditCurrent(client, context, request);
      }
      case "apply": {
        const { client, context } = standing(built, session, budgetFor(built, session, ctx, "value edit"));
        return applyEtcdValueEdit(client, context, request);
      }
    }
  });
}

/**
 * The overview, Tables and storage panels, the three the manifest offers. The overview and the Tables panel walk keys;
 * the Tables panel is one count per listed group over its readable intersection (spec 7.1), and an agent-mode session
 * is refused it, since a group's name is a key's leading bytes.
 */
async function panel(
  built: Built,
  session: EtcdSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  return answered(async () => {
    switch (request.panel) {
      case "overview": {
        const { client, grants, context } = await walking(built, session, budgetFor(built, session, ctx, "overview"));
        requireKeysReadable(grants);
        return { overview: await readEtcdOverview(client, context) };
      }
      case "tables": {
        if (session.profiled) throw new QueryError(KEY_NAMES_WITHHELD);
        const budget = budgetFor(built, session, ctx, "table statistics");
        const { client, grants, context } = await walking(built, session, budget);
        requireKeysReadable(grants);
        const groups = await listEtcdObjects(client, context, GROUP_KIND);
        return {
          tables: await readEtcdTableStats(
            client,
            context,
            groups.map((group) => groupPrefix(group.name)),
          ),
        };
      }
      case "storage": {
        const { client, context } = standing(built, session, budgetFor(built, session, ctx, "storage statistics"));
        return { storage: await readEtcdStorageStats(client, context) };
      }
      default:
        // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
        // another one is a caller that skipped that check. It is refused as they refuse it, with the SDK's call refusal
        // of the panel rule, so the package and the SDK answer one request one way; it is no provider error kind.
        throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
    }
  });
}

/** Health, over the grants as they stand: Status, then the alarms and the members it reads (spec 7.1). */
async function health(built: Built, session: EtcdSessionHandle, ctx: CallContext): Promise<HealthInfo> {
  return answered(async () => {
    const { client, context } = standing(built, session, budgetFor(built, session, ctx, "health check"));
    return readEtcdHealth(client, context);
  });
}

/**
 * Compaction, defragmentation and alarm disarm (spec 7.2), each declared global and never per entity, so Studio's
 * maintenance route refuses a target for them before this is reached; a read-only connection is refused before any
 * request (E6).
 */
async function run(
  built: Built,
  session: EtcdSessionHandle,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  return answered(async () => {
    const { client, context } = standing(built, session, budgetFor(built, session, ctx, "maintenance"));
    return runEtcdMaintenance(client, context, request.operation);
  });
}

/**
 * The implementation over `seams`, the literal import of the wire, the SDK's gRPC channel and the system clock unless a
 * test hands others. Studio's host calls this once, through the package's entry.
 */
export function etcdProviderImpl(seams: EtcdSeams = {}): ProviderImpl<EtcdSessionHandle> {
  const loadWire = seams.loadWire ?? importWire;
  let wire: Promise<EtcdWire> | undefined;
  const built: Built = {
    ...(seams.transport === undefined ? {} : { transport: seams.transport }),
    now: seams.now ?? Date.now,
    wire: () => {
      wire ??= loadWire();
      return wire;
    },
  };
  return {
    open: (ctx) => open(built, ctx),
    close: (session) => close(session),
    health: (session, ctx) => health(built, session, ctx),
    console: {
      execute: (session, request, ctx) => execute(built, session, request, ctx),
      cancel: async (session, request) => ({ cancelled: cancel(session, request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(built, session, request, ctx),
      source: (session, request, ctx) => source(built, session, request, ctx),
      keyScan: (session, request, ctx) => keyScan(built, session, request, ctx),
      edit: (session, request, ctx) => edit(built, session, request, ctx),
    },
    maintenance: { run: (session, request, ctx) => run(built, session, request, ctx) },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
  };
}
