/**
 * S3 provider: a read-only explorer of S3-compatible object storage. Buckets in the tree, folders and objects
 * in the Keys panel, object metadata and a bounded preview in the Source tab, a closed AWS CLI read subset in the
 * console.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection rules are `connection-options.ts`, the requests `encoding.ts`, the
 * signature `sigv4.ts`, the answers `xml.ts`, `shapes.ts` and `headers.ts`, the operations `client.ts`, every
 * sentence of a failure `errors.ts`, the key space `names.ts`, the object surface `objects.ts`, the Keys panel
 * `key-scan.ts` and `cursor.ts`, the preview seam `preview-adapter.ts`, the probe, health and overview
 * `monitoring-reads.ts`. What stays here is the session's lifecycle, the declarations, the limiter, each call's
 * deadline, the run registry and the one failure path every call takes.
 *
 * One transport per session, built in `connect()` (or in `getHealth()` when no session exists) and closed at
 * `disconnect()`. Only typed keys sign: a blank pair passes no signer, so a request carries no credential at all.
 * The constructor's `deps` are test seams that the factory never passes, and no connection field reaches them, so a
 * user cannot forge time or a transport. No `getPoolStats` and no transaction methods: each is detected by presence.
 *
 * `queryReadOnly` is the agent's: one read of a closed table of metadata reads (`agent-statement.ts`), sent through the
 * agent's client (`S3AgentClient`), which holds those reads alone over a transport that sends GET and HEAD only, and
 * answered through a metadata-only projection (`agent-metadata-read.ts`): bucket names, creation times, existence,
 * regions, locations and versioning status, a whole bucket's object count and total size, and one named object's
 * existence, size, last-modified time and storage class, never an object key, body, ETag, version id, user metadata,
 * tag, owner, ACL, policy or the endpoint. On a handle opened for any agent-mode profile every other surface goes
 * through that client too (`agent-surface.ts`): keys are never listed, an object's or a bucket's source, the console
 * and the Keys panel are refused, and every reading S3 does not report answers its reason. MCP reads the same
 * `queryReadOnly` through `run_s3_read`, under the seed's agent read key alone.
 */
import { BaseDatabaseProvider } from "@/lib/db/base-provider";
import { AuthenticationError, DatabaseConfigError, QueryError, RefusedBeforeSendError } from "@/lib/db/errors";
import { requireEgressDecision } from "@/lib/db/http/egress-policy";
import {
  createNodeByteTransport,
  type NodeByteTransport,
  type NodeByteTransportOptions,
  type RequestSigner,
} from "@/lib/db/http/node-transport";
import { assertReadOnlyBudget } from "@/lib/db/read-only-budget";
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
  MaintenanceResult,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
  ObjectSourcePart,
  PerformanceMetrics,
  PreparedQuery,
  ProviderCapabilities,
  ProviderBuildContext,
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
import {
  createRunRegistry,
  engineLimiter,
  type ProviderLimiter,
  type RunRegistry,
} from "@/lib/db/utils/bounded-limiter";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import type { QueryWarning } from "@/lib/types";
import { runS3AgentRead, S3_METADATA_ONLY, s3AgentFailure, s3AgentResult } from "./agent-metadata-read";
import { readS3AgentStatement } from "./agent-statement";
import {
  agentCountObjects,
  agentHealth,
  agentListObjects,
  agentProbe,
  requireAgentRoot,
  S3_AGENT_WITHHELD,
} from "./agent-surface";
import {
  type BucketListing,
  createS3AgentClient,
  createS3Client,
  limitedS3Client,
  type S3AgentClient,
  type S3CallOptions,
  type S3Client,
  type S3ClientContext,
  type S3Operation,
  type S3Surface,
} from "./client";
import { parseS3Command } from "./console/commands";
import { executeS3Command } from "./console/execute";
import { s3Result } from "./console/results";
import { buildS3ConnectionOptions, type S3ConnectionOptions, s3EndpointText } from "./connection-options";
import { S3_DEFAULT_PORT, S3_HEALTH_DEADLINE_MS, S3_LIMITER_OPTIONS, S3_MAX_SOCKETS, S3_TYPE } from "./constants";
import { toProviderError } from "./errors";
import { S3_RESPONSE_HEADERS } from "./headers";
import { S3_KEY_SCAN, scanS3KeysPage } from "./key-scan";
import { S3_LABELS } from "./labels";
import { probeOperation, probeS3, S3_NO_BUCKETS_WARNING, s3Health, s3Overview } from "./monitoring-reads";
import {
  countS3Objects,
  describeS3Object,
  describeS3Objects,
  listS3Objects,
  readS3ObjectSource,
  requireS3Root,
  S3_OBJECT_KINDS,
  type S3PreviewParts,
} from "./objects";
import { previewObject } from "./preview";
import { rangeReader, toPreviewHead } from "./preview-adapter";
import { previewSourceParts } from "./preview-render";
import { s3Signer } from "./sigv4";
import { noWritePath } from "@/lib/db/write-reach";

/**
 * No write path on any route: the console's closed command table holds reads only, and the client sends only GET and
 * HEAD.
 */
const S3_WRITE_REACH = noWritePath({
  module: "src/lib/db/providers/objectstore/s3/console/commands.ts",
  symbol: "S3_COMMAND_TABLE",
});

export type { S3Surface } from "./client";

export interface S3ProviderDeps {
  createTransport: (o: NodeByteTransportOptions) => NodeByteTransport;
  clock: () => Date;
  signerWrapper: (s: RequestSigner) => RequestSigner;
}

/** One process-wide table for every S3 provider: 4 calls per provider, 16 per process, a queue of 64. */
const s3Limiter = engineLimiter("s3", S3_LIMITER_OPTIONS);

const DEFAULT_DEPS: S3ProviderDeps = {
  createTransport: createNodeByteTransport,
  clock: () => new Date(),
  signerWrapper: (signer) => signer,
};

/** A command has no binding, and dropping the values would run another command than the one written. */
const S3_PARAMETERS_REFUSAL = "S3 commands take no parameters: write the values in the command.";

const PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";
const NO_ESTIMATE = "S3 composes no estimating plan for the agent";

/** One connected session: its transport, what the connection resolved to, and what every call of it shares. */
interface S3Session {
  readonly transport: NodeByteTransport;
  readonly options: S3ConnectionOptions;
  readonly context: S3ClientContext;
  /** The limited client. */
  readonly client: S3Client;
  /** The agent's client over the same transport and limiter: the agent's reads alone. */
  readonly agentClient: S3AgentClient;
  /** Aborted at disconnect, so no call outlives its session. */
  readonly lifetime: AbortController;
  /** Bucket creation dates the tree read, for the bucket Source part. */
  readonly created: Map<string, string>;
  /**
   * The bucket list the last count read, which the next bucket listing takes once if it comes within the surface
   * deadline: plan grounding counts and then lists the bucket kind, and both are one ListBuckets.
   */
  bucketHandoff: { readonly listing: BucketListing; readonly readAtMs: number } | null;
  warnings: readonly QueryWarning[];
}

/** Ends a session's calls and closes its transport. */
function closeSession(session: S3Session): void {
  session.lifetime.abort();
  session.transport.close();
}

export class S3Provider extends BaseDatabaseProvider {
  private session: S3Session | null = null;
  private readonly limiter: ProviderLimiter = s3Limiter();
  private readonly runs: RunRegistry = createRunRegistry();
  private readonly deps: S3ProviderDeps;

  /**
   * Validates nothing and opens nothing: the connection's rules run in `connect()`, so a provider built only for its
   * declarations (the factory's census, `POST /api/db/provider-meta`) touches no socket.
   */
  constructor(
    config: DatabaseConnection,
    options: ProviderOptions = {},
    private readonly execution: ProviderBuildContext = {},
    deps: Partial<S3ProviderDeps> = {},
  ) {
    super(config, options);
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  /**
   * Whether this handle was opened for the agent read-only profile by an acquisition that sends statements
   * (`sendsStatements`). Only then does `queryReadOnly` answer; the operations profile's acquisitions send no statement.
   */
  private get readOnlyProfile(): boolean {
    return this.execution.readOnly === true && this.execution.sendsStatements === true;
  }

  /**
   * Whether this handle was opened for any agent-mode profile: every execution profile opens `readOnly` and no editor
   * handle does. On such a handle every surface reads through the agent's client; the editor's own handles keep every
   * read.
   */
  private get agentProfile(): boolean {
    return this.execution.readOnly === true;
  }

  /**
   * One agent-mode surface over the agent's client under the surface deadline, whose failure is worded by its category
   * alone; Studio's own refusals pass as they are.
   */
  private async agentRead<T>(
    work: (client: S3AgentClient, call: S3CallOptions, session: S3Session) => Promise<T>,
  ): Promise<T> {
    const session = this.requireSession();
    const timeoutMs = session.options.surfaceTimeoutMs;
    try {
      return await work(session.agentClient, this.callFor(session, timeoutMs), session);
    } catch (error) {
      throw s3AgentFailure(error, { statementTimeoutMs: timeoutMs }) ?? error;
    }
  }

  /** The refusal of a surface an agent-mode handle does not read, after the connection check every surface makes. */
  private agentWithheld(sentence: string): never {
    this.ensureConnected();
    throw new QueryError(sentence, S3_TYPE);
  }

  // ==========================================================================
  // Declarations
  // ==========================================================================

  /** Every member written out: the base's defaults are SQL's, so each flag here is a decision. */
  public override getCapabilities(): ProviderCapabilities {
    return {
      // One AWS CLI read command per run, declared as Oxia declares its command line: "json" means only "not SQL".
      queryLanguage: "json",
      queryDialect: "s3",
      supportsExplain: false,
      supportsExternalQueryLimiting: false,
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      supportsResultPagination: false,
      supportsTransactions: false,
      declaresForeignKeys: false,
      tablesAreDerivedGroupings: false,
      // Read-only whatever the flag says: the client has only GET and HEAD operations.
      writeReach: S3_WRITE_REACH,
      supportsMaintenance: false,
      maintenanceOperations: [],
      supportsConnectionString: false,
      defaultPort: S3_DEFAULT_PORT,
      statementTerminator: "none",
      containerLevels: [],
      objectKinds: S3_OBJECT_KINDS,
      keyScan: S3_KEY_SCAN,
      // Nothing a read runs changes the tree.
      schemaRefreshPattern: "(?!)",
      // Object keys, bodies, metadata, tags, ETags and version ids are stored values: an agent read answers names,
      // counts and flags.
      metadataOnly: S3_METADATA_ONLY,
      // An agent key is an access key ID and secret of its own: one equal to the connection's own names the same key,
      // so the narrowing would be false, and it is refused at open.
      agentCredential: "dedicated-user",
    };
  }

  public override getLabels(): ProviderLabels {
    return { ...S3_LABELS };
  }

  /** The command carries its own bound: no limit is added, and there is no page two. */
  public override prepareQuery(query: string): PreparedQuery {
    return { query, wasLimited: false, limit: DEFAULT_QUERY_LIMIT, offset: 0 };
  }

  // ==========================================================================
  // Object surface, answered by objects.ts
  // ==========================================================================

  public async listContainers(): Promise<Container[]> {
    return [];
  }

  /** The bucket list this count reads is kept for the next bucket listing (`bucketHandoff`). */
  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    if (this.agentProfile) {
      requireAgentRoot(container);
      return this.agentRead((client, call, session) =>
        agentCountObjects(client, container, session.options.pinnedBucket, call),
      );
    }
    requireS3Root(container);
    const session = this.requireSession();
    session.bucketHandoff = null;
    return this.read(
      (surface, call) =>
        countS3Objects(
          {
            ...surface,
            client: {
              ...surface.client,
              listBuckets: async (options) => {
                const listing = await surface.client.listBuckets(options);
                session.bucketHandoff = { listing, readAtMs: this.deps.clock().getTime() };
                return listing;
              },
            },
          },
          call,
        ),
      "ListBuckets",
    );
  }

  /** Takes the count's bucket list once when it is younger than the surface deadline; otherwise reads its own. */
  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    if (this.agentProfile) {
      requireAgentRoot(container);
      return this.agentRead((client, call, session) =>
        agentListObjects(client, container, kind, session.options.pinnedBucket, call),
      );
    }
    requireS3Root(container);
    const session = this.requireSession();
    const handoff = session.bucketHandoff;
    session.bucketHandoff = null;
    const kept: BucketListing | undefined =
      handoff !== null && this.deps.clock().getTime() - handoff.readAtMs <= session.options.surfaceTimeoutMs
        ? handoff.listing
        : undefined;
    return this.read(
      (surface, call) =>
        listS3Objects(
          kept === undefined ? surface : { ...surface, client: { ...surface.client, listBuckets: async () => kept } },
          kind,
          call,
          session.created,
        ),
      "ListBuckets",
    );
  }

  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    return describeS3Object(path, kind);
  }

  public async describeObjects(container: readonly string[], kind: string): Promise<ObjectDetailBatch> {
    requireS3Root(container);
    return describeS3Objects(kind);
  }

  /** A bucket's three parts, or an object's Metadata part and its preview parts. */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.source);
    return this.read(
      (surface, call) =>
        readS3ObjectSource(surface, path, kind, limit, call, {
          created: this.requireSession().created,
          previewParts: (input) => this.previewParts(surface, input),
        }),
      kind === "bucket" ? "GetBucketLocation" : "HeadObject",
    );
  }

  /**
   * The object preview after the HEAD, through the one adapter: no second HEAD, every ranged GET under the call's one
   * deadline and its own permit. A refusal is the Preview part's sentence; anything else fails the document.
   */
  private async previewParts(
    surface: S3Surface,
    input: Parameters<S3PreviewParts>[0],
  ): Promise<readonly ObjectSourcePart[]> {
    const head = toPreviewHead(input.head, input.bucket, input.key);
    if (typeof head === "string") return [{ id: "preview", label: "Preview", unavailable: head }];
    try {
      const preview = await previewObject({
        head,
        reader: rangeReader(surface.client, input.bucket, input.key, input.call),
        request: {},
        purpose: "source",
        signal: input.call.signal,
      });
      return previewSourceParts(preview, {
        bucket: input.bucket,
        key: input.key,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      });
    } catch (error) {
      const failure = surface.fail(error, "GetObject");
      if (
        failure instanceof QueryError ||
        failure instanceof AuthenticationError ||
        failure instanceof DatabaseConfigError
      )
        return [{ id: "preview", label: "Preview", unavailable: failure.message }];
      throw failure;
    }
  }

  // ==========================================================================
  // Keys panel, answered by key-scan.ts
  // ==========================================================================

  /** Options and cursor are refused by key-scan.ts before any request; a page is one server call at most. */
  public async scanKeysPage(options: KeyScanOptions): Promise<KeyScanPage> {
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.keys);
    return this.read((surface, call) => scanS3KeysPage(surface, options, call), "ListObjectsV2");
  }

  // ==========================================================================
  // Query path (the grammar and the run are the console part's)
  // ==========================================================================

  /**
   * One console command: re-parsed here with the connection's own context, so the server is the authority whatever
   * the browser sent, then run under the run registry and the query timeout. Every request of the run shares the
   * run's signal and one deadline; each takes its own permit.
   */
  public async query(text: string, params?: unknown[], queryId?: string): Promise<QueryResult> {
    if (params !== undefined && params.length > 0) throw new DatabaseConfigError(S3_PARAMETERS_REFUSAL, S3_TYPE);
    const session = this.requireSession();
    // The console lists keys and previews objects, whose names and cells are stored values: never on an agent handle.
    if (this.agentProfile) throw new RefusedBeforeSendError(S3_AGENT_WITHHELD.query, S3_TYPE, text);
    const { options } = session;
    const pin = options.pinnedBucket === undefined ? {} : { pinnedBucket: options.pinnedBucket };
    const parsed = parseS3Command(text, {
      endpoint: s3EndpointText(options),
      region: options.region,
      ...pin,
      // The mode is named while it holds, whatever set it.
      readOnly: options.readOnly !== undefined,
    });
    if (!parsed.ok) throw new QueryError(parsed.refusal.message, S3_TYPE);
    const run = this.runs.begin(queryId, session.lifetime.signal);
    const timeoutMs = options.callTimeoutMs;
    const surface = this.surfaceFor(session, timeoutMs, run.signal);
    try {
      const started = Date.now();
      const outcome = await executeS3Command(surface, parsed.parsed, {
        call: this.callFor(session, timeoutMs, run.signal),
        ...pin,
      });
      return s3Result(outcome, parsed.parsed, Date.now() - started);
    } catch (error) {
      // The console words each call's failure with its own operation; what reaches here is already a DatabaseError
      // (row E0a) or a defect (row E0d), neither of which reads the operation named.
      throw surface.fail(error, "ListBuckets");
    } finally {
      run.end();
    }
  }

  /**
   * One agent command. Only on a handle opened under the agent read-only profile; the command is read by
   * `readS3AgentStatement` with the connection's pinned bucket and refused before anything is sent when it is not one
   * read of the closed table. Then the read runs over the agent's client under the request's time budget and the
   * session's lifetime, with nothing kept from one call for the next, and its answer is the metadata-only projection,
   * refused past the row or byte budget rather than cut. A failure is worded by its category, never by the server's
   * words.
   */
  public async queryReadOnly(
    statement: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyStatementMode = "execute",
  ): Promise<QueryResult> {
    const session = this.requireSession();
    if (!this.readOnlyProfile) throw new RefusedBeforeSendError(PROFILE_REQUIRED, S3_TYPE, statement);
    assertReadOnlyBudget(budget, S3_TYPE);
    if (mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE, S3_TYPE, statement);
    const pin = session.options.pinnedBucket === undefined ? {} : { pinnedBucket: session.options.pinnedBucket };
    const reading = readS3AgentStatement(statement, pin);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message, S3_TYPE, statement);
    const started = Date.now();
    try {
      const call = this.callFor(session, budget.statementTimeoutMs);
      const answer = await runS3AgentRead(session.agentClient, reading.plan, { budget, call, ...pin });
      return s3AgentResult(answer, budget, statement, Date.now() - started);
    } catch (error) {
      throw s3AgentFailure(error, budget, statement) ?? error;
    }
  }

  /** Stops a running or queued run by its id and answers true; an id that names no run answers false. */
  public async cancelQuery(queryId: string): Promise<boolean> {
    return this.runs.cancel(queryId);
  }

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  /**
   * The options, the transport, and the probe; a session is kept only after its probe parsed as S3 XML. A session a
   * sessionless health check stored while the probe ran is replaced and closed, so one session stays open.
   */
  public async connect(): Promise<void> {
    if (this.session !== null) await this.disconnect();
    const session = this.openSession();
    await this.probe(session);
    const replaced = this.session;
    this.session = session;
    this.setConnected(true);
    if (replaced !== null) closeSession(replaced);
  }

  public async disconnect(): Promise<void> {
    const session = this.session;
    this.session = null;
    this.setConnected(false);
    if (session !== null) closeSession(session);
  }

  /** The no-bucket notice of an unpinned probe that listed none; [] before a connect and after disconnect. */
  public connectWarnings(): QueryWarning[] {
    return this.session === null ? [] : [...this.session.warnings];
  }

  /** The options, the transport and the limited client, with no request: connect and health share it. */
  private openSession(): S3Session {
    // Refused before any transport exists: every connection rule, already worded.
    const egress = requireEgressDecision(this.execution.egress);
    const options = buildS3ConnectionOptions(this.config, {
      executionReadOnly: this.execution.readOnly === true,
      queryTimeout: this.queryTimeout,
      egress,
    });
    const signer =
      options.credentials === null
        ? undefined
        : this.deps.signerWrapper(s3Signer(options.credentials, options.region, this.deps.clock));
    const transport = this.deps.createTransport({
      origin: options.origin,
      tls: options.tls,
      maxSockets: S3_MAX_SOCKETS,
      egress,
      headers: {},
      requestHeaderNames: ["range"],
      responseHeaders: S3_RESPONSE_HEADERS,
      ...(signer === undefined ? {} : { signer }),
    });
    return {
      transport,
      options,
      context: {
        region: options.region,
        signs: options.credentials !== null,
        clock: this.deps.clock,
        secretForms: options.secretForms,
        endpointText: s3EndpointText(options),
      },
      client: limitedS3Client(createS3Client(transport), this.limiter),
      agentClient: createS3AgentClient(transport, this.limiter),
      lifetime: new AbortController(),
      created: new Map(),
      bucketHandoff: null,
      warnings: [],
    };
  }

  /** Connect's probe under the surface deadline; a failure is worded, then the session's transport is closed. */
  private async probe(session: S3Session): Promise<void> {
    const timeoutMs = session.options.surfaceTimeoutMs;
    const surface = this.surfaceFor(session, timeoutMs);
    try {
      const call = this.callFor(session, timeoutMs);
      // An agent-mode handle probes through the agent's client, so even its connect sends nothing outside the table.
      const { listedBuckets } = this.agentProfile
        ? await agentProbe(session.agentClient, session.options.pinnedBucket, call)
        : await probeS3(surface, call);
      session.warnings = listedBuckets === 0 ? [{ message: S3_NO_BUCKETS_WARNING }] : [];
    } catch (error) {
      // Worded before the lifetime ends, so a defect is never turned into the closed-connection sentence.
      const failure = this.probeFailure(error, surface, session, timeoutMs);
      closeSession(session);
      throw failure;
    }
  }

  /**
   * A probe's failure: on an agent-mode handle worded by its category alone, since the server's words can name a key or
   * a bucket and the probe's sentence the endpoint; on an editor handle the error table's sentence.
   */
  private probeFailure(error: unknown, surface: S3Surface, session: S3Session, timeoutMs: number): unknown {
    if (this.agentProfile) {
      const worded = s3AgentFailure(error, { statementTimeoutMs: timeoutMs });
      if (worded !== undefined) return worded;
    }
    return surface.fail(error, probeOperation(session.options));
  }

  // ==========================================================================
  // The surface every module reads through
  // ==========================================================================

  private requireSession(): S3Session {
    this.ensureConnected();
    // Set before setConnected(true) and cleared with setConnected(false), so a connected provider has one.
    return this.session as S3Session;
  }

  /** One session's limited client and the failure path of a call that ran under `timeoutMs` and `signal`. */
  private surfaceFor(session: S3Session, timeoutMs: number, signal?: AbortSignal): S3Surface {
    return {
      client: session.client,
      options: session.options,
      fail: (error, operation) =>
        toProviderError(error, operation, session.context, {
          lifetime: session.lifetime.signal,
          timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        }),
    };
  }

  /** A call's signal carries the session's lifetime (or a run's signal) and the deadline, so a permit wait counts inside it. */
  private callFor(session: S3Session, timeoutMs: number, signal: AbortSignal = session.lifetime.signal): S3CallOptions {
    return { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), deadline: Date.now() + timeoutMs };
  }

  /** A surface read under the surface deadline; a failure the module did not word is worded with `operation`. */
  private async read<T>(
    work: (surface: S3Surface, call: S3CallOptions) => Promise<T>,
    operation?: S3Operation,
  ): Promise<T> {
    const session = this.requireSession();
    const timeoutMs = session.options.surfaceTimeoutMs;
    const surface = this.surfaceFor(session, timeoutMs);
    try {
      return await work(surface, this.callFor(session, timeoutMs));
    } catch (error) {
      throw surface.fail(error, operation ?? probeOperation(session.options));
    }
  }

  // ==========================================================================
  // Monitoring, answered by monitoring-reads.ts
  // ==========================================================================

  /**
   * The probe under the health deadline. A provider with no session builds one without the connect probe, keeps it
   * when health answers and closes it when health fails, Oxia's rule; when another caller stored a session while this
   * one read, that session stays and this one is closed.
   */
  public async getHealth(): Promise<HealthInfo> {
    const opened = this.session === null;
    const session = this.session ?? this.openSession();
    const timeoutMs = Math.min(S3_HEALTH_DEADLINE_MS, session.options.callTimeoutMs);
    const surface = this.surfaceFor(session, timeoutMs);
    try {
      const call = this.callFor(session, timeoutMs);
      const health = this.agentProfile
        ? await agentHealth(session.agentClient, session.options.pinnedBucket, call)
        : await s3Health(surface, call);
      if (opened && this.session === null) {
        this.session = session;
        this.setConnected(true);
      } else if (opened) closeSession(session);
      return health;
    } catch (error) {
      const failure = this.probeFailure(error, surface, session, timeoutMs);
      if (opened) closeSession(session);
      throw failure;
    }
  }

  public async getOverview(): Promise<DatabaseOverview> {
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.overview);
    return this.read((surface, call) => s3Overview(surface, call));
  }

  /** S3 reports no storage figure Studio could chart. */
  public async getStorageStats(): Promise<StorageStats[]> {
    // On an agent-mode handle an empty answer would read as the server's own; the reason is answered instead.
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.storage);
    this.ensureConnected();
    return [];
  }

  /** S3 has no tables, and the panel is not offered (`ENGINE_FACETS`), so core never reads this and nothing draws it. */
  public async getTableStats(): Promise<TableStats[]> {
    // On an agent-mode handle an empty answer would read as the server's own; the reason is answered instead.
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.tableStats);
    this.ensureConnected();
    return [];
  }

  public async getIndexStats(): Promise<IndexStats[]> {
    // On an agent-mode handle an empty answer would read as the server's own; the reason is answered instead.
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.indexStats);
    this.ensureConnected();
    return [];
  }

  /** S3 keeps no query log. */
  public async getSlowQueries(): Promise<SlowQueryStats[]> {
    // On an agent-mode handle an empty answer would read as the server's own; the reason is answered instead.
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.slowQueries);
    this.ensureConnected();
    return [];
  }

  /** S3 does not list client sessions. */
  public async getActiveSessions(): Promise<ActiveSessionDetails[]> {
    // On an agent-mode handle an empty answer would read as the server's own; the reason is answered instead.
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.sessions);
    this.ensureConnected();
    return [];
  }

  /** Nothing is measured, so every optional figure is absent; refused before connect, as every other panel is. */
  public async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    // On an agent-mode handle an empty answer would read as the server's own; the reason is answered instead.
    if (this.agentProfile) this.agentWithheld(S3_AGENT_WITHHELD.performance);
    this.ensureConnected();
    return {};
  }

  /** `supportsMaintenance: false`: nothing sends maintenance, and a direct call is refused in the label's words. */
  public async runMaintenance(): Promise<MaintenanceResult> {
    throw new QueryError(S3_LABELS.vacuumGlobalDesc, S3_TYPE);
  }
}

/**
 * The `s3` provider build, which the legacy adapter's open loads through the generated legacy provider index and calls
 * with the connection's copy, the options, the build context and core's host: it constructs a `S3Provider`,
 * unconnected. The execution context rides along, so an execution profile opens it read-only, as Qdrant's does.
 */
export const S3_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new S3Provider(connection, options, context);
