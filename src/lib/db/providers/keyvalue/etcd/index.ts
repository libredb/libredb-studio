/**
 * etcd provider (#1089). Read-write key-value browsing over etcd's gRPC API: prefix groups, members,
 * leases, users and roles in the tree, every key in the Keys panel, a subset of etcdctl's command line in
 * the editor, a key's value edited through a guarded transaction, and compaction, defragmentation and
 * alarm disarm for an admin.
 *
 * COMPOSITION AND DELEGATION ONLY (spec 3.1, 3.5). The wire lives in `grpc-client.ts`, the connection
 * rules in `connection-options.ts`, the grammar in `lexer.ts` and `commands.ts`, a command's run in
 * `execute.ts`, the object surface in `objects.ts`, the Keys panel in `key-scan.ts`, the value edit in
 * `edit.ts`, the monitoring reads in `monitoring-reads.ts`, maintenance in `maintenance.ts`, the grants'
 * unions in `permissions.ts`, result shaping in `results.ts` and the error table in `errors.ts`. What stays
 * here is lifecycle, the declarations, the connect sequence of spec 6.1 with the reads of 4.7, which read each
 * surface makes, and each call's AbortSignal and error context.
 *
 * `cancelQuery` exists because a read or a watch can be stopped (spec 5.5), and it answers false for a
 * write already sent. No `getPoolStats` and no transaction methods: each is detected by presence, and neither would
 * do its job here.
 *
 * `queryReadOnly` is the agent's: a closed table of metadata reads (`agent-statement.ts`), each sent only after the
 * server proves the user reads only (`agent-read-only-proof.ts`) and answered through a metadata-only projection
 * (`agent-metadata-read.ts`). Key names count as stored values, so a handle opened for any agent-mode profile lists no
 * key, key prefix or key range on any surface.
 */
import { randomUUID } from "node:crypto";
import { BaseDatabaseProvider } from "@/lib/db/base-provider";
import { connectionFingerprint, NO_DECLARED_FIELDS } from "@/lib/db/connection-fingerprint";
import {
  DatabaseConfigError,
  DatabaseError,
  ExecutionProfileError,
  QueryError,
  RefusedBeforeSendError,
} from "@/lib/db/errors";
import { findKind, kindHasColumns } from "@/lib/db/object-kinds";
import type {
  ActiveSessionDetails,
  Container,
  DatabaseConnection,
  DatabaseObject,
  DatabaseOverview,
  HealthInfo,
  IndexStats,
  KeyScanOptions,
  KeyScanPage,
  KindCount,
  MaintenanceOperation,
  MaintenanceResult,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectEditBuild,
  ObjectEditOutcome,
  ObjectEditPlan,
  ObjectEditRequest,
  ObjectSourceDocument,
  PerformanceMetrics,
  PreparedQuery,
  ProviderCapabilities,
  ProviderExecutionContext,
  ProviderLabels,
  ProviderOptions,
  QueryResult,
  ReadOnlyStatementBudget,
  ReadOnlyStatementMode,
  SlowQueryStats,
  StorageStats,
  TableStats,
  LegacyProviderBuild,
} from "@/lib/db/types";
import { assertReadOnlyBudget } from "@/lib/db/read-only-budget";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import { type EtcdAgentAnswer, ETCD_METADATA_ONLY, etcdAgentFailure, etcdAgentResult } from "./agent-metadata-read";
import { ETCD_PROOF_SENTENCES, etcdAgentUser, proveEtcdReadOnly } from "./agent-read-only-proof";
import { type EtcdAgentPlan, readEtcdAgentStatement } from "./agent-statement";
import { type EtcdAuthStatus, type EtcdClient, type EtcdClientFactory, EtcdError, type EtcdPermission } from "./client";
import { type EtcdParseLimits, parseEtcdCommand } from "./commands";
import {
  buildEtcdConnectionOptions,
  ETCD_DEFAULT_PORT,
  type EtcdConnectionOptions,
  etcdErrorConnection,
} from "./connection-options";
import { applyEtcdValueEdit, buildEtcdValueEdit, refuseValueEditBeforeRead } from "./edit";
import {
  connectStepError,
  type EtcdConnectStep,
  type EtcdErrorConnection,
  type EtcdErrorContext,
  isAuthNotEnabled,
  isUserNameEmpty,
  toProviderError,
} from "./errors";
import { ETCD_READ_BOUNDS, executeCommand } from "./execute";
import { createGrpcEtcdClient } from "./grpc-client";
import { ETCD_KEY_SCAN, readKeyScanOptions, scanEtcdKeysPage } from "./key-scan";
import { ALL_KEYS, fromHexId } from "./keys";
import { ETCD_LABELS } from "./labels";
import { ETCD_SCHEMA_REFRESH_PATTERN } from "./lexer";
import { ETCD_MAINTENANCE_OPERATIONS, ETCD_MAINTENANCE_SPECS, runEtcdMaintenance } from "./maintenance";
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
import { commandResult } from "./results";
import { declareWriteReach } from "@/lib/db/write-reach";

/**
 * Every write path the provider has is refused while read-only mode holds, before any request: every command the
 * guard classes as a write (put, del, a txn that writes, lease grant, lease keep-alive, lease revoke) by
 * `refuseBeforeSend`, and the value edit and the maintenance operations (compact, defragment, disarm) by
 * `refuseReadOnly`, which `refuseBeforeSend` calls first. There is no transaction route.
 */
const ETCD_WRITE_REACH = declareWriteReach({
  editor: {
    reach: "gated",
    gate: { module: "src/lib/db/providers/keyvalue/etcd/write-policy.ts", symbol: "refuseBeforeSend" },
  },
  objectEdit: {
    reach: "gated",
    gate: { module: "src/lib/db/providers/keyvalue/etcd/write-policy.ts", symbol: "refuseReadOnly" },
  },
  maintenance: {
    reach: "gated",
    gate: { module: "src/lib/db/providers/keyvalue/etcd/write-policy.ts", symbol: "refuseReadOnly" },
  },
  transaction: { reach: "absent" },
});

const BOUND_PARAMS_MESSAGE = "Bound params are not supported: an etcdctl command has no placeholders";

const PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";
const NO_ESTIMATE = "etcd composes no estimating plan for the agent";

/**
 * What a surface that would name keys answers on a handle opened for an agent-mode profile: key names count as stored
 * values, so the agent's grounding and the operations workflow are told why they read none.
 */
const KEY_NAMES_WITHHELD =
  "Agent mode on etcd reads metadata only, and key names count as stored values, so no key, key prefix or key range is listed to it.";

/** The refusal of an editor surface that reads keys or values, on a handle opened for an agent-mode profile. */
const PROFILE_SURFACE_REFUSED =
  "An etcd handle opened for agent mode answers only the agent's metadata reads, through queryReadOnly, and lists no key, value or key range.";

/** The kinds whose source names keys or key ranges: a key itself, a role's permissions, a lease's attached keys. */
const KEY_BEARING_SOURCES: ReadonlySet<string> = new Set(["key", "role", "lease"]);

/**
 * The kind that groups keys (spec 4.1): the one the grants scope, whose names end in `*`, and whose listing is
 * the one listing that walks keys (spec 4.7).
 */
const GROUP_KIND = "prefix";

/**
 * One key (spec 4.1): its source is the one source that reads a key (spec 4.7), and it is listed by the Keys
 * panel alone, so its listing walks nothing and is refused by name with no request (spec 4.3).
 */
const KEY_KIND = "key";

/** What this connection may read and write (spec 4.7), or the refusal met reading its grants. */
type EtcdGrants =
  | { readonly state: "read"; readonly readable: AccessScope; readonly writable: AccessScope }
  | { readonly state: "refused"; readonly refusal: Error };

/**
 * Root, or authentication off: every key, and no grant that scopes a surface. Told apart by identity: the
 * grants of a user who is not root and may read every key are another object, and they scope it (spec 4.7).
 */
const EVERY_KEY: EtcdGrants = { state: "read", readable: { kind: "all" }, writable: { kind: "all" } };

/** The scope of a surface whose grants could not be read: no range, so nothing is read outside a grant. */
const NO_KEY: AccessScope = { kind: "ranges", ranges: [] };

/** The one channel of a connected provider and what it learned while connecting (spec E16). */
interface EtcdSession {
  readonly client: EtcdClient;
  readonly options: EtcdConnectionOptions;
  readonly errors: EtcdErrorConnection;
  /** The etcd user the grants belong to; absent where authentication was off at connect. */
  readonly user?: string;
  grants: EtcdGrants;
  /**
   * The AuthStatus answer the grants were taken under (spec 4.7): whether authentication was on, and the auth
   * store's revision. Every session holds one, on an etcd below 3.7 too, which with authentication on answers
   * AuthStatus and Status to the root role alone, whatever the credential: a session there signs in as root, and
   * a user who is not root is refused at connect. With authentication off it answers both to every caller.
   */
  authStatus: EtcdAuthStatus;
}

/** A query in flight under the caller's id, so cancelQuery reaches it (spec 5.5). */
interface RunningQuery {
  readonly controller: AbortController;
  writeSent: boolean;
}

/** One surface call's client, the grants it runs under, and its context (spec 3.5). */
interface SurfaceCall {
  readonly client: EtcdClient;
  readonly grants: EtcdGrants;
  readonly context: EtcdSurfaceContext;
}

/** A connection is one key space with no container level (spec 4.1), so every object is addressed at the root. */
function requireRoot(container: readonly string[]): void {
  if (container.length !== 0) {
    throw new QueryError(`An etcd connection has no container level; received ${JSON.stringify(container)}`, "etcd");
  }
}

/** A surface that reads keys meets the refusal its grants met (spec 4.7), never an empty answer. */
function requireKeysReadable(grants: EtcdGrants): void {
  if (grants.state === "refused") throw grants.refusal;
}

/** A group row is named `<prefix>*` (keys.ts `groupLabel`), so its prefix is its name without the `*`. */
function groupPrefix(group: DatabaseObject): string {
  return group.name.slice(0, -1);
}

/** "host:port" of the configured endpoint (C4's `endpoint`), an IPv6 literal in brackets, for endpoint status and health. */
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
 * permissions of its roles as the readable union and the WRITE and READWRITE ones as the writable union.
 * `roles` is step 4's answer where the connect sequence already read it. A refusal is kept for the surfaces
 * to name; any other failure is raised.
 */
async function readGrants(
  client: EtcdClient,
  user: string,
  roles: readonly string[] | undefined,
  errors: EtcdErrorConnection,
  signal: () => AbortSignal,
): Promise<EtcdGrants> {
  const context = grantsContext(user, errors);
  try {
    const held = roles ?? (await client.userGet(user, { signal: signal() }));
    if (held.includes(ROOT_ROLE)) return EVERY_KEY;
    // Sent in the order UserGet names the roles, all at once; etcd answers each for a role the caller holds.
    const perRole = await Promise.all(held.map((role) => client.roleGet(role, { signal: signal() })));
    const permissions: readonly EtcdPermission[] = perRole.flat();
    return { state: "read", readable: readableScope(permissions), writable: writableScope(permissions) };
  } catch (error) {
    const mapped = toProviderError(error, context);
    if (error instanceof EtcdError && error.category === "permission-denied")
      return { state: "refused", refusal: mapped };
    throw mapped;
  }
}

/**
 * AuthStatus as it answers now (spec 4.7), whether authentication is on and the auth store's revision, a
 * failure raised as the read of the grants.
 */
async function readAuthStatus(
  client: EtcdClient,
  user: string,
  errors: EtcdErrorConnection,
  signal: AbortSignal,
): Promise<EtcdAuthStatus> {
  try {
    return await client.authStatus({ signal });
  } catch (error) {
    throw toProviderError(error, grantsContext(user, errors));
  }
}

/**
 * A read of the grants that failed, kept for the one count that met it as a refused read is kept, so the
 * prefix folder carries its sentence and the other kinds are still counted (spec 4.3); a defect is raised.
 */
function unreadGrants(error: unknown): EtcdGrants {
  if (error instanceof DatabaseError) return { state: "refused", refusal: error };
  throw error;
}

export class EtcdProvider extends BaseDatabaseProvider {
  private session: EtcdSession | null = null;
  /** Set by the adapter's `onAuthStoreChanged` (R13 D10): the next walk that reads keys reads the grants again. */
  private grantsStale = false;
  /** One read of the grants that walks starting together share. */
  private pendingGrants: Promise<EtcdGrants> | undefined;
  private readonly running = new Map<string, RunningQuery>();

  /**
   * Whether this handle was opened for the agent read-only profile by an acquisition that sends statements
   * (`sendsStatements`). Only then does `connect()` refuse a connection that names no user or names root and prove the
   * user reads only, and does `queryReadOnly` answer. The operations profile's acquisitions send no statement, so they
   * open unproved, as an editor connection does, and plan mode keeps grounding on any user.
   */
  private get readOnlyProfile(): boolean {
    return this.execution.readOnly === true && this.execution.sendsStatements === true;
  }

  /**
   * Whether this handle was opened for any agent-mode profile: every execution profile opens `readOnly` and no editor
   * handle does. On such a handle no surface names a key, a key prefix or a key range, and the editor's command path is
   * refused; the editor's own handles keep every read.
   */
  private get agentProfile(): boolean {
    return this.execution.readOnly === true;
  }

  /**
   * Validates nothing and opens nothing (spec 3.1): the connection's rules of E1, E2 and E5 run in
   * `connect()`, before the factory, so a provider built only for its declarations (the factory's census,
   * `POST /api/db/provider-meta`, a route refusing an unconnected request) touches no socket.
   */
  constructor(
    config: DatabaseConnection,
    options: ProviderOptions = {},
    private readonly execution: ProviderExecutionContext = {},
    private readonly createClient: EtcdClientFactory<EtcdConnectionOptions> = createGrpcEtcdClient,
  ) {
    super(config, options);
  }

  // ==========================================================================
  // Declarations (spec 6.2, 6.3)
  // ==========================================================================

  /** Every member written out: the base's defaults are SQL's, so each flag here is a decision (spec 6.2). */
  public override getCapabilities(): ProviderCapabilities {
    return {
      // An etcdctl command line, declared as Redis declares its commands: "json" means only "not SQL" (spec 3.3).
      queryLanguage: "json",
      queryDialect: "etcd",
      supportsExplain: false,
      supportsTransactions: false,
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      supportsResultPagination: false,
      supportsExternalQueryLimiting: false,
      supportsConnectionString: false,
      declaresForeignKeys: false,
      supportsMaintenance: true,
      maintenanceOperations: [...ETCD_MAINTENANCE_OPERATIONS],
      maintenanceOperationSpecs: ETCD_MAINTENANCE_SPECS,
      // A key-prefix group is derived from the key space's shape, not held by the server (spec 4.1).
      tablesAreDerivedGroupings: true,
      statementTerminator: "none",
      defaultPort: ETCD_DEFAULT_PORT,
      containerLevels: [],
      objectKinds: ETCD_OBJECT_KINDS,
      keyScan: ETCD_KEY_SCAN,
      writeReach: ETCD_WRITE_REACH,
      // Key names and values are stored values: the agent's answers carry the cluster's metadata, counts and sizes.
      metadataOnly: ETCD_METADATA_ONLY,
      schemaRefreshPattern: ETCD_SCHEMA_REFRESH_PATTERN,
    };
  }

  public override getLabels(): ProviderLabels {
    return { ...ETCD_LABELS };
  }

  /** The command carries its own bounds (spec 5.4): no limit is added, and there is no page two. */
  public override prepareQuery(query: string): PreparedQuery {
    return { query, wasLimited: false, limit: DEFAULT_QUERY_LIMIT, offset: 0 };
  }

  // ==========================================================================
  // Lifecycle (spec 6.1, 4.7, E16)
  // ==========================================================================

  public async connect(): Promise<void> {
    let client: EtcdClient | undefined;
    this.grantsStale = false;
    this.pendingGrants = undefined;
    try {
      // Refused before any client exists: E1, E2, E5 and the TLS panel check of spec 6.1.
      const options = buildEtcdConnectionOptions(this.config, {
        executionReadOnly: this.execution.readOnly === true,
        queryTimeout: this.queryTimeout,
      });
      const errors = etcdErrorConnection(options);
      // The agent read-only profile proves a user of the agent's own, so one that names none, or root, is refused
      // before any socket.
      const agentUser = this.readOnlyProfile ? etcdAgentUser(options.principal) : undefined;
      client = await this.createClient(options, {
        onAuthStoreChanged: () => {
          this.grantsStale = true;
        },
      }).catch((error: unknown) => {
        throw toProviderError(error, { command: "connection", write: false, connection: errors });
      });
      const session = await this.openSession(client, options, errors);
      if (agentUser !== undefined) await this.prove(session, agentUser, this.callSignal());
      this.session = session;
    } catch (error) {
      // A client that was built holds a channel, so a connect that fails after it closes it (spec E16). A
      // close that fails too is logged, never thrown over the failure that explains the connect.
      await client?.close().catch((closeError: unknown) => this.logError("connect cleanup", closeError));
      // Every failure above is an Error: the mapping throws DatabaseConfigError, and the factory's and each
      // step's pass through the error table, which answers an Error for any thrown value.
      this.setError(error as Error);
      throw error;
    }
    this.setConnected(true);
  }

  /** Closes the one channel (spec E16). */
  public async disconnect(): Promise<void> {
    const session = this.session;
    this.session = null;
    this.grantsStale = false;
    this.pendingGrants = undefined;
    this.setConnected(false);
    await session?.client.close();
  }

  /** The deadline of a surface's or a command's calls, the connection's query timeout (spec 5.3). */
  private callSignal(): AbortSignal {
    return AbortSignal.timeout(this.queryTimeout);
  }

  /**
   * The connect sequence of spec 6.1, each step with its own sentence, then the reads of 4.7. The steps run
   * in the order 6.1 numbers them: a password signs in first (1); with no password, AuthStatus runs without
   * a token (2); authentication on with no credential is refused before any other call (3); in certificate
   * mode the Common Name's user is read (4); then Status, AuthStatus unless step 2 answered it, and the grants
   * (5), reusing step 4's roles. A member whose Status names no leader refuses the connection at once (4.7).
   *
   * Each step is one call, and its deadline is the gRPC deadline the adapter sets on every call, the same query
   * timeout (spec 5.3), with no timer of the provider's own: grpc-js words that deadline by whether the call was
   * still waiting for its connection, a connection error (spec 5.6).
   */
  private async openSession(
    client: EtcdClient,
    options: EtcdConnectionOptions,
    errors: EtcdErrorConnection,
  ): Promise<EtcdSession> {
    const step = (command: string): EtcdErrorContext => ({ command, write: false, connection: errors });
    const steps = new AbortController();
    const signal = () => steps.signal;
    const { auth, principal } = options;

    if (auth.kind === "password") {
      await client.authenticate({ signal: signal() }).catch((error: unknown) => {
        // With authentication off no user is proved, so the agent read-only profile refuses the open in the proof's
        // own sentence rather than as the editor's connection failure, and without etcd's words.
        if (this.readOnlyProfile && isAuthNotEnabled(error)) {
          throw new ExecutionProfileError(ETCD_PROOF_SENTENCES.authOff, "PROFILE_SERVER_UNENFORCED");
        }
        throw stepError("authenticate", error, step("sign-in"));
      });
    }
    let authStatus: EtcdAuthStatus | undefined;
    let roles: readonly string[] | undefined;
    if (auth.kind !== "password") {
      // Below 3.7, "user name is empty" here means authentication is on, and answers no revision (spec 6.1).
      authStatus = await client.authStatus({ signal: signal() }).catch((error: unknown) => {
        if (isUserNameEmpty(error)) return undefined;
        throw toProviderError(error, step("auth status"));
      });
      const enabled = authStatus?.enabled ?? true;
      if (enabled && principal === undefined) throw connectStepError("credential-required", undefined, step("sign-in"));
      if (enabled && principal !== undefined) {
        roles = await client.userGet(principal.name, { signal: signal() }).catch((error: unknown) => {
          throw stepError("certificate-user", error, step("user get"), principal.name);
        });
      }
    }
    const status = await client.status({ signal: signal() }).catch((error: unknown) => {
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
      authStatus = await client.authStatus({ signal: signal() }).catch((error: unknown) => {
        throw toProviderError(error, step("auth status"));
      });
    }
    const user = authStatus.enabled ? principal?.name : undefined;
    const grants = user === undefined ? EVERY_KEY : await readGrants(client, user, roles, errors, signal);
    return { client, options, errors, ...(user === undefined ? {} : { user }), grants, authStatus };
  }

  /**
   * The read-only proof at open on `session`'s channel, its answers read now: an etcd failure other than the proof's
   * own refusal is raised in the provider's words, as a connect step's is.
   */
  private async prove(session: EtcdSession, user: string, signal: AbortSignal): Promise<void> {
    try {
      await proveEtcdReadOnly(session.client, user, signal);
    } catch (error) {
      if (error instanceof ExecutionProfileError) throw error;
      throw toProviderError(error, grantsContext(user, session.errors));
    }
  }

  private requireSession(): EtcdSession {
    this.ensureConnected();
    // Set before setConnected(true) and cleared with setConnected(false), so a connected provider has one.
    return this.session!;
  }

  /**
   * The grants a walk that reads keys runs under (spec 4.7): AuthStatus first, then every key where an admin has
   * turned authentication off, as a connect with it off reads them, or the user's grants read again where it is
   * on and its answer is not the one they were taken under. etcd checks its default simple token at the auth
   * store's revision as it stands, so no call made after an auth change meets "revision of auth store is old"
   * and reaches the adapter's hook, and AuthStatus is what tells the walk: its `enabled` as well as its revision,
   * since an auth enable moves no revision. The one session that reads nothing before its walks is one that
   * connected with authentication off, which has no user whose grants to read: if an admin turns authentication
   * on, etcd's own refusal answers its walks until it connects again. Every other session holds an AuthStatus
   * answer to compare, on an etcd below 3.7 too, where only root connects with authentication on
   * (`EtcdSession.authStatus`).
   */
  private async walkGrants(session: EtcdSession): Promise<EtcdGrants> {
    if (this.pendingGrants !== undefined) return this.pendingGrants;
    if (session.user === undefined) return session.grants;
    return this.readGrantsAgain(session, session.user);
  }

  /**
   * AuthStatus, then the grants its answer calls for: the ones kept where it is the answer they were taken under
   * and the adapter reported no change since, every key with no read where authentication is off, and else
   * UserGet and RoleGet read again. The grants and the answer they were taken under replace the ones kept. Walks
   * that start together share the one read.
   */
  private readGrantsAgain(session: EtcdSession, user: string): Promise<EtcdGrants> {
    const signal = () => this.callSignal();
    const replace = (): Promise<EtcdGrants> => {
      this.grantsStale = false;
      return readGrants(session.client, user, undefined, session.errors, signal).then(
        (grants) => {
          session.grants = grants;
          return grants;
        },
        (error: unknown) => {
          // Read again at the next walk: the change it would have read has not been read yet.
          this.grantsStale = true;
          throw error;
        },
      );
    };
    const reading = readAuthStatus(session.client, user, session.errors, signal())
      .then((status) => {
        const kept = session.authStatus;
        const unchanged = status.enabled === kept.enabled && status.authRevision === kept.authRevision;
        if (!this.grantsStale && unchanged) return session.grants;
        if (!status.enabled) {
          // etcd checks no grant with authentication off, so there is none to read (spec 4.7).
          this.grantsStale = false;
          session.grants = EVERY_KEY;
          session.authStatus = status;
          return EVERY_KEY;
        }
        return replace().then((grants) => {
          session.authStatus = status;
          return grants;
        });
      })
      .finally(() => {
        this.pendingGrants = undefined;
      });
    this.pendingGrants = reading;
    return reading;
  }

  /**
   * One call of a surface that walks no key, over the grants as they stand: they decide none of its requests, so
   * nothing is read before the surface's own. They word its refusals, which name the user and what it may read as
   * the grants were last read, so after an auth-store change a refusal can name a range the user has lost, or
   * leave out one it gained, until the next walk reads them again (spec 4.7).
   */
  private standingSurface(): SurfaceCall {
    const session = this.requireSession();
    return this.surfaceOver(session, session.grants);
  }

  /** One walk that reads keys, over the grants read again first where they changed (spec 4.7). */
  private async walkSurface(): Promise<SurfaceCall> {
    const session = this.requireSession();
    return this.surfaceOver(session, await this.walkGrants(session));
  }

  /**
   * The client and the context of one surface call over `grants`: its own deadline, the user the connection signs
   * in as, and whether the grants scope it (spec 3.5, 4.7).
   */
  private surfaceOver(session: EtcdSession, grants: EtcdGrants): SurfaceCall {
    const scopes = grants.state === "read" ? grants : { readable: NO_KEY, writable: NO_KEY };
    const { principal, readOnly } = session.options;
    return {
      client: session.client,
      grants,
      context: {
        readable: scopes.readable,
        writable: scopes.writable,
        ...(this.agentProfile ? { rangesCounted: true as const } : {}),
        // Named wherever the connection names a user, root included, since grants last read as root's can be
        // stale and etcd's refusal of a listing or of maintenance then names who signs in (spec 4.3, 7.2).
        // EVERY_KEY, root's and auth off's, scopes nothing; any other grants scope the user, a refused read of
        // them included (spec 4.7).
        ...(principal === undefined ? {} : { principal }),
        ...(grants === EVERY_KEY ? { unscoped: true as const } : {}),
        ...(readOnly === undefined ? {} : { readOnly }),
        signal: this.callSignal(),
        now: () => Date.now(),
        errors: session.errors,
      },
    };
  }

  // ==========================================================================
  // Query path (spec 5)
  // ==========================================================================

  /** The bounds a command is parsed under (spec 5.1.2, 5.1.4, 5.3, 5.4). */
  private parseLimits(): EtcdParseLimits {
    return {
      maxLimit: DEFAULT_QUERY_LIMIT,
      txnRangeLimit: ETCD_READ_BOUNDS.firstPageSize,
      maxCommandTimeoutMs: this.queryTimeout,
      maxWatchWindowMs: Math.max(0, this.queryTimeout - ETCD_READ_BOUNDS.watchMarginMs),
    };
  }

  /**
   * One typed command, sent as written over the grants as they stand (spec 4.7): nothing is read before its own
   * requests, so a command that needs no leader, a serializable get among them, still answers during a lost quorum
   * after an auth-store change. executeCommand gives E6's refusal and E8's prefix and key half first, with no
   * request; E8's lease half reads the lease's keys first, with one LeaseTimeToLive with keys, and its content rule
   * reads the command's single-key write targets first, so those refusals follow that read (spec E8). The grants
   * only word a refusal etcd gives, which names what the user may read as they were last read, as a surface that
   * walks no key does (`standingSurface`), until the next walk reads them again.
   */
  public async query(text: string, params?: unknown[], queryId?: string): Promise<QueryResult> {
    // An etcdctl command has no binding, and dropping the values would run another command than the one
    // the caller built. An empty list binds nothing and is not a refusal (spec 5.4).
    if (params !== undefined && params.length > 0) throw new DatabaseConfigError(BOUND_PARAMS_MESSAGE, this.type);
    const session = this.requireSession();
    if (this.agentProfile) throw new RefusedBeforeSendError(PROFILE_SURFACE_REFUSED, this.type, text);
    const parsed = parseEtcdCommand(text, this.parseLimits());
    if (!parsed.ok) throw new QueryError(parsed.refusal.message, this.type);

    const run: RunningQuery = { controller: new AbortController(), writeSent: false };
    if (queryId !== undefined) this.running.set(queryId, run);
    try {
      const { grants } = session;
      // Read grants of a user who is not root, whatever they read; EVERY_KEY is root's and auth off's (spec 4.7, 5.6).
      const readable =
        session.user !== undefined && grants.state === "read" && grants !== EVERY_KEY
          ? { user: session.user, ranges: describeScope(grants.readable) }
          : undefined;
      const started = Date.now();
      const outcome = await executeCommand(session.client, parsed.parsed, {
        ...(session.options.readOnly === undefined ? {} : { readOnly: session.options.readOnly }),
        bounds: { ...ETCD_READ_BOUNDS, rowLimit: DEFAULT_QUERY_LIMIT, queryTimeoutMs: this.queryTimeout },
        signal: AbortSignal.any([run.controller.signal, this.callSignal()]),
        endpoint: endpointText(session.options.endpoint),
        now: () => Date.now(),
        setTimer: (ms, fn) => {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
        errors: session.errors,
        ...(readable === undefined ? {} : { readable }),
        onWriteSent: () => {
          run.writeSent = true;
        },
      });
      return commandResult(outcome, { executionTime: Date.now() - started, cellLimit: ETCD_READ_BOUNDS.cellLimit });
    } finally {
      if (queryId !== undefined && this.running.get(queryId) === run) this.running.delete(queryId);
    }
  }

  /**
   * One agent command. Only on a handle opened under the agent read-only profile; the command is read by
   * `readEtcdAgentStatement` against the closed table and refused before anything is sent when it is not one of the
   * metadata reads. Then, with the request's deadline on every call, the server is asked again to prove the user reads
   * only, with no verdict kept from the open or the command before, and the read's one fixed request is sent: no
   * revision, range end, limit or header of the request's own, only the connection's token. Its answer is the
   * metadata-only projection, refused past the row or byte budget rather than cut, and an etcd failure is worded by its
   * category alone.
   */
  public async queryReadOnly(
    statement: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyStatementMode = "execute",
  ): Promise<QueryResult> {
    const session = this.requireSession();
    if (!this.readOnlyProfile) throw new RefusedBeforeSendError(PROFILE_REQUIRED, this.type, statement);
    assertReadOnlyBudget(budget, this.type);
    if (mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE, this.type, statement);
    const reading = readEtcdAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message, this.type, statement);
    const started = Date.now();
    const signal = AbortSignal.timeout(budget.statementTimeoutMs);
    try {
      // Set at open from a principal `etcdAgentUser` admitted, so a read-only profile's session always names one.
      // Called directly, not through `prove`, so a failed proof read reaches `etcdAgentFailure` as etcd's own error
      // and is worded by its category and the request's budget, as the read's own failure is.
      await proveEtcdReadOnly(session.client, session.options.principal!.name, signal);
      const answer = await this.agentRead(session.client, reading.plan, signal);
      return etcdAgentResult(answer, budget, statement, Date.now() - started);
    } catch (error) {
      if (error instanceof ExecutionProfileError) throw error;
      throw etcdAgentFailure(error, budget, statement) ?? error;
    }
  }

  /** The one fixed request of `plan`, and its answer as the projection reads it. */
  private async agentRead(client: EtcdClient, plan: EtcdAgentPlan, signal: AbortSignal): Promise<EtcdAgentAnswer> {
    const options = { signal };
    switch (plan.op) {
      case "endpoint status":
        return { op: plan.op, status: await client.status(options) };
      case "member list":
        return { op: plan.op, members: (await client.memberList({ linearizable: true }, options)).members };
      case "alarm list":
        return { op: plan.op, alarms: await client.alarmList(options) };
      case "auth status":
        return { op: plan.op, auth: await client.authStatus(options) };
      case "lease list":
        return { op: plan.op, ids: (await client.leaseLeases(options)).ids };
      case "lease timetolive": {
        // The parser admitted a lease id of at most 16 hexadecimal digits, which always reads back.
        const id = fromHexId(plan.leaseHex)!;
        return { op: plan.op, lease: await client.leaseTimeToLive(id, false, options) };
      }
      case "key count":
        return { op: plan.op, count: (await client.range({ ...ALL_KEYS, limit: 1, countOnly: true }, options)).count };
      case "key metadata": {
        const answer = await client.range({ key: plan.key, limit: 1 }, options);
        return { op: plan.op, kv: answer.kvs[0] };
      }
    }
  }

  /**
   * Stops a read or a watch in flight and answers true (spec 5.5). A write already sent answers false:
   * aborting the call cannot undo a request etcd may have applied, and the cancel route passes that on.
   */
  public async cancelQuery(queryId: string): Promise<boolean> {
    const run = this.running.get(queryId);
    if (run === undefined || run.writeSent) return false;
    run.controller.abort(new DOMException("The query was cancelled", "AbortError"));
    return true;
  }

  // ==========================================================================
  // Object surface (spec 4), answered by objects.ts, key-scan.ts and edit.ts
  // ==========================================================================

  public async listContainers(): Promise<Container[]> {
    this.ensureConnected();
    return [];
  }

  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    requireRoot(container);
    const session = this.requireSession();
    // The grants scope the prefix count alone, so a read of them that fails is kept for that folder, and the
    // other kinds are counted all the same: the members, which a lost quorum still serves, among them (spec 4.3).
    const grants = await this.walkGrants(session).catch(unreadGrants);
    const { client, context } = this.surfaceOver(session, grants);
    // On an agent-mode handle the group folder is never walked: a group's name is a key's leading bytes.
    const counts = await countEtcdObjects(
      client,
      context,
      this.agentProfile ? { [GROUP_KIND]: KEY_NAMES_WITHHELD } : {},
    );
    if (this.agentProfile) return counts;
    // A refused read of the grants is the group folder's own sentence (spec 4.7), never a count of no range.
    return grants.state === "refused" ? { ...counts, [GROUP_KIND]: { unavailable: grants.refusal.message } } : counts;
  }

  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    requireRoot(container);
    const walks = kind === GROUP_KIND;
    if (walks && this.agentProfile) {
      this.ensureConnected();
      return [];
    }
    const { client, grants, context } = walks ? await this.walkSurface() : this.standingSurface();
    if (walks) requireKeysReadable(grants);
    return listEtcdObjects(client, context, kind);
  }

  /** A group's columns are fixed, so no read is made (spec 4.2). */
  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    this.ensureConnected();
    return describeEtcdObject(path, kind);
  }

  /** One listing and no per-object read (spec 4.2); a kind with no columns is not listed at all. */
  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    requireRoot(container);
    if (!kindHasColumns(findKind(this.getCapabilities(), kind))) {
      this.ensureConnected();
      return describeEtcdObjects(kind, [], limit);
    }
    return describeEtcdObjects(kind, await this.listObjects(container, kind), limit);
  }

  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    const walks = kind === KEY_KIND;
    if (this.agentProfile && KEY_BEARING_SOURCES.has(kind)) {
      this.ensureConnected();
      throw new QueryError(PROFILE_SURFACE_REFUSED, this.type);
    }
    // A path that names no key is refused before the walk reads the grants, so it sends nothing (spec 4.4, 5.6).
    if (walks) keyOfSourcePath(path);
    const { client, grants, context } = walks ? await this.walkSurface() : this.standingSurface();
    if (walks) requireKeysReadable(grants);
    return readEtcdObjectSource(client, context, path, kind, limit);
  }

  public async scanKeysPage(options: KeyScanOptions): Promise<KeyScanPage> {
    // The options are read before the walk reads the grants, so a refusal they meet sends nothing (spec 4.6, 5.6).
    readKeyScanOptions(options);
    if (this.agentProfile) {
      this.ensureConnected();
      throw new QueryError(PROFILE_SURFACE_REFUSED, this.type);
    }
    const { client, grants, context } = await this.walkSurface();
    requireKeysReadable(grants);
    return scanEtcdKeysPage(client, context, options);
  }

  /**
   * The stamp is the composition root's (spec 4.5): the fingerprint both edit routes compare with the
   * connection they resolved, a fresh id the apply's audit files it under, and the time, as Redis stamps.
   * A refusal the build gives with no read, a read-only connection's (E6) and a protected key's (E8) among
   * them, is given before the walk reads the grants, so it sends nothing, the auth store's revision included.
   */
  public async buildObjectEdit(request: ObjectEditRequest): Promise<ObjectEditBuild> {
    const session = this.requireSession();
    const refused = refuseValueEditBeforeRead(session.options, request);
    if (refused !== undefined) return refused;
    const grants = await this.walkGrants(session);
    requireKeysReadable(grants);
    const { client, context } = this.surfaceOver(session, grants);
    return buildEtcdValueEdit(client, context, request, {
      type: this.type,
      connectionFingerprint: await connectionFingerprint(this.config, NO_DECLARED_FIELDS),
      planId: randomUUID(),
      issuedAt: new Date().toISOString(),
    });
  }

  /**
   * The plan the build made, sent as its one Txn; a read-only provider answers `refused` (spec 4.5, E6). Nothing
   * is read before the Txn, the grants after an auth-store change included, which the next walk reads (R13 D10):
   * here they only name what a refusal says the user may read, and a read of them that failed would be thrown
   * before the send, which the apply route reports as an edit whose outcome is unknown.
   */
  public async applyObjectEdit(plan: ObjectEditPlan): Promise<ObjectEditOutcome> {
    const session = this.requireSession();
    const { client, context } = this.surfaceOver(session, session.grants);
    return applyEtcdValueEdit(client, context, plan);
  }

  // ==========================================================================
  // Monitoring and maintenance (spec 7), answered by monitoring-reads.ts and maintenance.ts
  // ==========================================================================

  public async getHealth(): Promise<HealthInfo> {
    const { client, context } = this.standingSurface();
    return readEtcdHealth(client, context);
  }

  public async getOverview(): Promise<DatabaseOverview> {
    const { client, grants, context } = await this.walkSurface();
    requireKeysReadable(grants);
    return readEtcdOverview(client, context);
  }

  public async getStorageStats(): Promise<StorageStats[]> {
    const { client, context } = this.standingSurface();
    return readEtcdStorageStats(client, context);
  }

  /** One count per listed group, over its readable intersection, read when the panel opens (spec 7.1). */
  public async getTableStats(): Promise<TableStats[]> {
    if (this.agentProfile) {
      this.ensureConnected();
      throw new QueryError(KEY_NAMES_WITHHELD, this.type);
    }
    const { client, grants, context } = await this.walkSurface();
    requireKeysReadable(grants);
    const groups = await listEtcdObjects(client, context, GROUP_KIND);
    return readEtcdTableStats(client, context, groups.map(groupPrefix));
  }

  /** Every metric is optional, so an empty object is the honest answer: etcd's API reports none (spec 7.1). */
  public async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    this.ensureConnected();
    return {};
  }

  /** Empty: etcd keeps no query log, and the panel is not offered (`ENGINE_FACETS`), so core never reads this and nothing draws it. */
  public async getSlowQueries(): Promise<SlowQueryStats[]> {
    this.ensureConnected();
    return [];
  }

  /** Empty: etcd does not report client sessions, and the panel is not offered (`ENGINE_FACETS`), so core never reads this and nothing draws it. */
  public async getActiveSessions(): Promise<ActiveSessionDetails[]> {
    this.ensureConnected();
    return [];
  }

  /** Empty: etcd has no index. */
  public async getIndexStats(): Promise<IndexStats[]> {
    this.ensureConnected();
    return [];
  }

  /**
   * Compaction, defragmentation and alarm disarm (spec 7.2), each declared global and never per entity, so
   * the maintenance route refuses a target for them before this is reached (`maintenanceControl`).
   */
  public async runMaintenance(type: MaintenanceOperation): Promise<MaintenanceResult> {
    const { client, context } = this.standingSurface();
    return runEtcdMaintenance(client, context, type);
  }
}

/**
 * The `etcd` provider build, which the legacy adapter's open loads through the generated legacy provider index and
 * calls with the connection's copy, the options, the build context and core's host: it constructs an `EtcdProvider`,
 * unconnected. The execution context rides along, so an execution profile opens it read-only (#1089 E6).
 */
export const ETCD_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new EtcdProvider(connection, options, context);
