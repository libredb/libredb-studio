/**
 * BigQuery's provider calls: GoogleSQL jobs over BigQuery's REST API v2, no Google SDK, every request through the
 * transport the open builds (`transport.ts`), so this module never names an endpoint, a header or an envelope field.
 *
 * Connection fields: `database` = project id, `schema` = optional default dataset, `location` = optional job location,
 * `password` = service-account key JSON, authorized-user JSON or access token; an operator-seeded connection may leave
 * it empty to use the server's own identity. Which credential a connection uses, and when, is `credential-policy.ts`.
 *
 * COMPOSITION AND DELEGATION ONLY. The object tree lives in `objects.ts`, the panels and health in `monitoring.ts`,
 * the error kinds in `errors.ts`. What stays here is the session's lifecycle, the shape of a console answer, and the
 * mapping of BigQuery's and the transport's failures to their kinds.
 *
 * The open keeps the legacy connect: the project id checked, the credential resolved under the open's policy
 * (`managed`, `literalSeedFile`) and its environment snapshot, the datasets listed for the job location (unless the
 * connection names one), and `SELECT 1` sent there, each request bounded by the statement timeout plus the client
 * grace (`CLIENT_GRACE_MS`) and by the open's signal. The session keeps the statement timeout as every later job's
 * timeout. An execute takes one optional field, `plan` (the manifest honours it alone, so Studio's host refuses bound
 * parameters, an offset and a scope before the package is called): a statement sent with it is sent as a dry-run job,
 * which validates it and reports the bytes it would process without running or billing anything, and is answered as
 * the legacy provider answered its dry run, one row of `bytes_processed` and `bytes_processed_human`, the explain
 * format `bigquery-dryrun` the manifest declares. Any other statement is a job that runs.
 *
 * EVERY SOCKET GOES THROUGH THE CALL'S EGRESS SERVICE: the transport the open builds resolves each host it dials
 * through the lookup the open's `ctx.socketEgress` answers, and an open with no service is refused by name before any
 * transport is built; the metadata server alone is dialled through the open's `ctx.metadataEgress`, where Studio
 * hands one (`google-token-source.ts`).
 *
 * A copy of the legacy provider (src/lib/db/providers/sql/bigquery/index.ts at 99045ca7a), its connect, its query and
 * its error mapping unchanged but where the contract differs: the legacy was a class of Studio's provider hierarchy;
 * this is the record's implementation over a session handle.
 */
import {
  type CallContext,
  type Column,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  rowsSource,
  type SocketEgress,
  type TreeAnswer,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { grammarFromFacts, readLeadingKeyword } from "@libredb/provider-sdk/sql";
import { formatBytes } from "@libredb/provider-sdk/values";
import manifest from "../libredb-provider.json" with { type: "json" };
import {
  type BigQueryCredentials,
  bigQueryCredentialIo,
  bigQueryEnvironment,
  resolveBigQueryCredential,
} from "./credential-policy";
import { requireEgress } from "./egress";
import { AuthenticationError, DatabaseConfigError, QueryError, TimeoutError, toThrown } from "./errors";
import type { GoogleCredentialIo } from "./google-credentials";
import { BIGQUERY_HEALTH, BigQueryMonitoring } from "./monitoring";
import { BigQueryCatalog, CLIENT_GRACE_MS, columnType } from "./objects";
import type { AuthEnv } from "./server-identity-gate";
import {
  BigQueryApiError,
  type BigQueryDatasetRef,
  type BigQueryQueryResult,
  type BigQueryTransport,
} from "./transport";
import { BigQueryTransportFailure } from "./transport-failures";

/**
 * The statement timeout a session runs its jobs under when the open is handed none: Studio's default query timeout,
 * which bounded every legacy job where the connection set none. Studio's host hands one on every open.
 */
const DEFAULT_STATEMENT_TIMEOUT_MS = 60_000;

/**
 * The most rows one statement's answer carries: the legacy provider's bound for an unlimited run (Studio's
 * `MAX_UNLIMITED_ROWS`). A paged run already carries Studio's LIMIT, which the manifest's paging states.
 */
const STATEMENT_MAX_ROWS = 100_000;

/** The leading keywords that change the schema, so the session's cached catalog and listings are dropped. */
const SCHEMA_MODIFYING_KEYWORDS: ReadonlySet<string> = new Set(["CREATE", "DROP", "ALTER", "TRUNCATE"]);

/** BigQuery's SQL grammar facts, as the manifest states them. */
const GRAMMAR_FACTS = (manifest as unknown as ProviderManifest).engines[0].sqlText?.grammar;
if (GRAMMAR_FACTS === undefined || GRAMMAR_FACTS === null) throw new Error("The manifest states no SQL grammar.");

/** BigQuery's SQL grammar, compiled from the manifest's facts, which the leading keyword is read with. */
const BIGQUERY_GRAMMAR = grammarFromFacts(GRAMMAR_FACTS);

/**
 * How a session's transport is built: `createBigQueryTransport` in the record, a test's fake otherwise, with the open's
 * socket egress service and its metadata egress service, undefined where the open holds none.
 */
export type OpenBigQueryTransport = (
  project: string,
  creds: BigQueryCredentials,
  socketEgress: SocketEgress,
  metadataEgress: SocketEgress | undefined,
  env: AuthEnv,
) => BigQueryTransport;

/** One open session: its transport, its project, the job location the open chose, and its caches. */
export interface BigQuerySession {
  readonly transport: BigQueryTransport;
  readonly project: string;
  /** The connection's default dataset, every statement's `defaultDataset`. */
  readonly defaultDataset: string | undefined;
  /** Where every job runs; absent, BigQuery infers it from the referenced tables. */
  readonly location: string | undefined;
  /** The statement timeout the open was handed, every job's `jobTimeoutMs`. */
  readonly jobTimeoutMs: number;
  readonly catalog: BigQueryCatalog;
  readonly monitoring: BigQueryMonitoring;
}

/**
 * The location every job is sent to: the default dataset's, else the one most datasets share. A query that names no
 * table (a probe, a half-typed statement) would otherwise run in US and miss an EU project.
 */
export function jobLocation(datasets: readonly BigQueryDatasetRef[], defaultDataset?: string): string | undefined {
  const own = datasets.find((d) => d.id === defaultDataset)?.location;
  if (own) return own;
  const counts = new Map<string, number>();
  for (const d of datasets) if (d.location) counts.set(d.location, (counts.get(d.location) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * A failure as its kind: BigQuery's 401 an authentication failure and any other answer of the API a refused statement
 * or read, both in BigQuery's own words; a transport deadline a timeout; anything else (the package's own failures, a
 * refusal of the egress service, a defect) as itself.
 */
function mapBigQueryError(error: unknown): unknown {
  if (error instanceof BigQueryApiError) {
    return error.status === 401 ? new AuthenticationError(error.message) : new QueryError(error.message);
  }
  if (error instanceof BigQueryTransportFailure && error.failureKind === "timeout") {
    return new TimeoutError(error.message);
  }
  return error;
}

/** A connection field as text, or undefined where it is absent or empty, as the legacy provider read its config. */
function field(ctx: OpenContext, name: string): string | undefined {
  const value = ctx.connection[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A signal that ends at `ms` plus the client grace, or when the call's own signal ends, whichever is first. */
function within(ctx: CallContext, ms: number): AbortSignal {
  return AbortSignal.any([ctx.signal, AbortSignal.timeout(ms + CLIENT_GRACE_MS)]);
}

/**
 * Opens one session over the transport `openTransport` builds, the credential resolved with the IO `credentialIo`
 * answers for the open's environment snapshot.
 */
async function openSession(
  openTransport: OpenBigQueryTransport,
  credentialIo: (env: AuthEnv) => GoogleCredentialIo,
  ctx: OpenContext,
): Promise<OpenAnswer<BigQuerySession>> {
  try {
    const project = field(ctx, "database");
    if (project === undefined) throw new DatabaseConfigError("BigQuery requires a project id in the database field");
    // Refused by name before any transport is built: a call without the service dials nothing.
    const egress = requireEgress(ctx.socketEgress);
    const env = bigQueryEnvironment(ctx.env);
    // An empty password on a connection that is not operator-seeded is refused here, by the policy's gate.
    const password = ctx.connection.password;
    const creds = resolveBigQueryCredential(
      {
        ...(typeof password === "string" ? { password } : {}),
        managed: ctx.policy.managed,
        literalSeedFile: ctx.policy.literalSeedFile,
      },
      credentialIo(env),
    );
    const transport = openTransport(project, creds, egress, ctx.metadataEgress, env);
    const jobTimeoutMs = ctx.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
    const defaultDataset = field(ctx, "schema");
    let location: string | undefined;
    try {
      // Without datasets.list the job location is left to BigQuery to infer; bad credentials still fail here.
      location =
        field(ctx, "location")?.trim() ||
        jobLocation(
          await transport.listDatasets(within(ctx, jobTimeoutMs)).catch((error: unknown) => {
            if (error instanceof AuthenticationError || (error instanceof BigQueryApiError && error.status === 401)) {
              throw error;
            }
            return [];
          }),
          defaultDataset,
        );
      await transport.query("SELECT 1", {
        jobTimeoutMs,
        maxRows: 1,
        ...(location ? { location } : {}),
        signal: within(ctx, jobTimeoutMs),
      });
    } catch (error) {
      transport.close();
      throw mapBigQueryError(error);
    }
    return {
      handle: {
        transport,
        project,
        defaultDataset,
        location,
        jobTimeoutMs,
        catalog: new BigQueryCatalog(transport, project, defaultDataset),
        monitoring: new BigQueryMonitoring(transport, project, location),
      },
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/** Releases the session's transport, which aborts its requests, and drops its caches. */
async function closeSession(session: BigQuerySession): Promise<void> {
  session.transport.close();
  session.catalog.invalidate();
  session.monitoring.clear();
}

/** The bytes a job processed and billed, and whether the cache answered it, as one note. */
function bytesWarning(result: BigQueryQueryResult): Warning[] {
  if (result.totalBytesProcessed === null) return [];
  const billed = result.totalBytesBilled === null ? "" : `, billed ${formatBytes(result.totalBytesBilled)}`;
  const cache = result.cacheHit ? " (cache hit)" : "";
  return [{ message: `Processed ${formatBytes(result.totalBytesProcessed)}${billed}${cache}`, severity: "info" }];
}

/**
 * A job's result as console execute answers it: one result set, positional under its columns, each typed with its
 * GoogleSQL type; a DML answer, which carries the table's schema, as no columns and the affected-row count, so the
 * grid shows the count.
 */
function executeAnswer(result: BigQueryQueryResult): ExecuteAnswer {
  const columns: Column[] =
    result.affectedRows === null ? result.fields.map((f) => ({ name: f.name, type: columnType(f) })) : [];
  const rows = result.rows.map((row) => columns.map((column) => row[column.name]));
  return {
    results: [rowsSource(columns, rows, result.affectedRows ?? result.rows.length)],
    warnings: bytesWarning(result),
    executionTimeMs: Math.round(result.executionTimeMs),
    pageApplied: false,
  };
}

/**
 * A dry run's answer as console execute answers it, the legacy provider's dry-run result: one row of the bytes the job
 * would process, as a number and in words, a job that reports none read as zero.
 */
function dryRunAnswer(result: BigQueryQueryResult): ExecuteAnswer {
  const bytes = result.totalBytesProcessed ?? 0;
  return {
    results: [
      rowsSource([{ name: "bytes_processed" }, { name: "bytes_processed_human" }], [[bytes, formatBytes(bytes)]], 1),
    ],
    warnings: [],
    executionTimeMs: Math.round(result.executionTimeMs),
    pageApplied: false,
  };
}

/**
 * Runs one statement as one job, in the session's location and default dataset, under its statement timeout; a
 * statement sent with `plan` as a dry-run job, which runs nothing and so drops no catalog.
 */
async function execute(session: BigQuerySession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  const sql = request.statement;
  const dryRun = request.plan === true;
  try {
    const result = await session.transport.query(sql, {
      jobTimeoutMs: session.jobTimeoutMs,
      maxRows: STATEMENT_MAX_ROWS,
      ...(dryRun ? { dryRun } : {}),
      ...(session.defaultDataset ? { defaultDataset: session.defaultDataset } : {}),
      ...(session.location ? { location: session.location } : {}),
      signal: within(ctx, session.jobTimeoutMs),
    });
    return dryRun ? dryRunAnswer(result) : executeAnswer(result);
  } catch (error) {
    throw toThrown(mapBigQueryError(error));
  } finally {
    const keyword = readLeadingKeyword(sql, BIGQUERY_GRAMMAR)?.keyword;
    if (!dryRun && keyword !== undefined && SCHEMA_MODIFYING_KEYWORDS.has(keyword)) session.catalog.invalidate();
  }
}

/** The object tree: the datasets, each kind's count, a kind's objects, and one object's or a dataset's columns. */
async function tree(session: BigQuerySession, request: TreeRequest): Promise<TreeAnswer> {
  const catalog = session.catalog;
  try {
    switch (request.action) {
      case "containers":
        return { containers: await catalog.listContainers(request.parent) };
      case "count":
        return { counts: await catalog.countObjects(request.container) };
      case "list":
        return { objects: await catalog.listObjects(request.container, request.kind) };
      case "describe":
        return { detail: await catalog.describeObject(request.path, request.kind) };
      case "describeMany":
        return await catalog.describeObjects(request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(mapBigQueryError(error));
  }
}

/** One monitoring panel. */
async function panel(session: BigQuerySession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  try {
    return await session.monitoring.panel(request);
  } catch (error) {
    throw toThrown(mapBigQueryError(error));
  }
}

/** The session's health: BigQuery's fixed answer, since it reports nothing of a server's. */
async function health(): Promise<HealthInfo> {
  return BIGQUERY_HEALTH;
}

/**
 * The implementation the package's record serves, every session's transport built by `openTransport` and its
 * credential resolved with the IO `credentialIo` answers: the REST transport over the SDK's text transport and the
 * process's own files in the record, fakes in a test.
 */
export function bigqueryProviderImpl(
  openTransport: OpenBigQueryTransport,
  credentialIo: (env: AuthEnv) => GoogleCredentialIo = bigQueryCredentialIo,
): ProviderImpl<BigQuerySession> {
  return {
    open: (ctx) => openSession(openTransport, credentialIo, ctx),
    close: closeSession,
    health,
    console: { execute },
    objects: { tree },
    monitoring: { panel },
  };
}
