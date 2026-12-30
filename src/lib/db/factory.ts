/**
 * Database Provider Factory
 * The caches every engine's session lives in, the entry points that open them, and the one-shot open. Every engine is a
 * provider package's, and every open runs through its engine's record and the one open function (`openEngine` in
 * @/lib/provider-host/open-engine), which runs the one ordered open check and then the package's own `open`; this
 * module imports no provider module itself.
 *
 * The editor cache (`providerCache`) holds one entry type (`CachedSession`): the engine's record, the package's
 * connected session with its declared environment, the connection, the owner and the frame its key frames, the
 * session's statement timeout, and the idle clock and running count the sweep reads. `getOrCreateEditorSession` is the
 * editor's cached open of any record, through the package's own `open`, keyed by `package\0<package name>\0<frame>`, the
 * frame `frameCacheKey` (./provider-cache-key) answers. A server-level connection's server session and its catalogs'
 * sessions are entries of the editor cache too, under keys derived from that key (`admitCatalog`,
 * `getOrCreateCatalogSession`, and the section on the sessions of a server-level connection). Every open runs through
 * its cache's one open table under the engine's connect budget, and opens a connection's SSH tunnel through the one tunnel pool where
 * the record offers one (`openCachedSession`). The sweep, a removal, the close of the caches and
 * `getProviderCacheStats` read every entry alike; an entry is closed under a cleanup context with no rollback step
 * (`teardownContractSession` in @/lib/provider-host/core/contract-session), under the teardown's deadlines.
 * `openEngineOnce` is the same open without the cache, for Test Connection, the listing of a typed connection's names
 * and the published library.
 * `getOrCreateMetadataSession` is the metadata cache's open of any record in the same way, with the metadata session's
 * pool. The execution-profile cache holds the read-only statement sessions
 * `getOrCreateReadOnlyStatementSession` opens and the read-only metadata sessions
 * `getOrCreateReadOnlyMetadataSession` opens, each under a frame of its own, so none is ever answered for
 * another.
 */

import type { EditorExecutionContext, ProviderExecutionContext } from "./types";
import type { ServerLevel } from "@libredb/provider-sdk/manifest";
import {
  buildPhase,
  ConnectionError,
  connectPhase,
  DatabaseConfigError,
  type ExecutionProfileDenyCode,
  markNotSent,
  PoolExhaustedError,
  StudioProfileRefusal,
  StudioTimeoutRefusal,
} from "./errors";
import { assertCatalogServed, catalogSessionConnection } from "./catalog-scope";
import { objectTree } from "@/lib/api/object-tree";
import { entryTreeTarget } from "@/lib/api/session-target";
import { holdsTransaction, transactionKey } from "@/lib/api/transaction-records";
import { openDeadlineSentence } from "./connect-budget";
import { errorCode, errorKind } from "./error-record";
import { createSSHTunnel, closeSSHTunnel, releaseUnopenedTunnel, tunnelProviderOpened } from "@/lib/ssh/tunnel";
import type { TunnelInfo } from "@/lib/ssh/tunnel";
import { isEnvelopeClaim } from "@/lib/storage/envelope-claim";
import { frameCacheKey, providerCacheKey, providerOwner } from "./provider-cache-key";
import { assertConnectionIsPlainData, isPlainData } from "./provider-connection";
import { hostAtLocalEnd } from "./host-endpoint";
import { decideTunnel, type TunnelDecision } from "./tunnel-decision";
import { egressDecision } from "./egress-decision";
import { registerOwnerRemoval } from "./owner-removal";
import { type SessionCapacity, sessionCapacity } from "./session-capacity";
import { assertStatementsReviewed } from "./statement-review";
import { handedReadRoots } from "./read-roots";
import { connectionStatementTimeout } from "./statement-timeout";
import { IDLE_TIMEOUT_MS, SWEEP_INTERVAL_MS } from "./idle-sweep";
import {
  connectionTextScrub,
  type ProviderTextScrub,
  providerTextScrub,
  withholdProviderError,
} from "./operations/provider-text";
import { type EngineConnection, type EngineRecord, servedEngineRecord, servedPackage } from "./server-catalog";
import {
  assertClaimsGranted,
  assertOpenableBeforeTunnel,
  assertProviderEnabled,
  assertReadOnlyHonoured,
} from "./open-check";
import { type OpenedPackageSession, openEngine } from "@/lib/provider-host/open-engine";
import { teardownContractSession } from "@/lib/provider-host/core/contract-session";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { enabledProviderTypes } from "./enabled-providers";
import { type DatabaseConnection, TUNNEL_FAR_END, type WithTunnelFarEnd } from "@/lib/types";
import { logger } from "@/lib/logger";
import { onProviderCacheClose } from "@/lib/shutdown";
import { callStudioVersion } from "@/lib/app-version";
import {
  createOpenFlights,
  type DiscardedFlight,
  discardFlights,
  type Flight,
  type OpenDeadline,
  openOnce,
  type OpenWait,
} from "@/lib/provider-host/core/open-once";
import { settleWithin, TEARDOWN_CLOSE_MS } from "@/lib/provider-host/core/teardown";
import { callDeadline } from "@/lib/provider-host/core/call-deadline";
import * as path from "path";

// ============================================================================
// Provider Factory
// ============================================================================

/**
 * Strip the control characters a log line's framing is made of, so a caller-supplied value
 * cannot write a line of its own.
 *
 * Every site below that INTERPOLATES a connection id into a message uses it, since `connection.id` is
 * caller-supplied (GHSA-3wh2-8x78-jfw4 - see {@link providerCacheKey}); the ids passed as structured logger
 * FIELDS do not need it, because a field is never parsed as part of the line.
 */
const sanitize = (v: string) => v.replace(/[\r\n]/g, " ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

/**
 * Take the process's egress decision (`./egress-decision`) before anything is dialled, refusing an invalid
 * `DB_HTTP_BLOCK_PRIVATE_HOSTS` with its `DatabaseConfigError`, on every call.
 *
 * The factory is where a channel with no boot hook, the published package and the VS Code backend, takes the decision:
 * its first call here reads the variable, logs the decision and keeps it for the life of the process (FND-2, LD9). On
 * a standalone server the boot preflight took it already, so this reads the kept outcome. It runs in
 * `withEngineOneShotTunnel`, before the tunnel is dialled; a cached open takes it in its open check
 * (`assertOpenableBeforeTunnel` in ./open-check).
 */
function assertEgressDecided(): void {
  egressDecision();
}

// ============================================================================
// Enabled providers (LIBREDB_ENABLED_PROVIDERS)
// ============================================================================

// Read in ./enabled-providers, which the built-in sample shares; the VS Code backend takes it from the factory.
export { enabledProviderTypes };

// ============================================================================
// SSH tunnel rewrite (#457, X23)
// ============================================================================

/**
 * The connection a package's session is opened with when its traffic goes through an SSH tunnel: `host`
 * and `port` point at the tunnel's LOCAL endpoint, which is where the driver must dial, and the
 * address that endpoint FORWARDS TO, read back off the tunnel, travels with them under
 * `TUNNEL_FAR_END`.
 *
 * The far end is carried because the rewrite alone made the whole tunnelled population unable to
 * edit anything (X23). An object edit plan is sealed with the connection's fingerprint and the edit
 * routes recompute that digest from the record the request resolved, so a connection that says
 * `127.0.0.1:<ephemeral>` and a record that says `db.internal:5432` compared unequal on every attempt:
 * the reader could open the object, could read it, and could never edit it.
 *
 * It is a symbol key rather than a field a caller sets, since a value the seal depends on must not be
 * settable by whoever builds a request - see `TUNNEL_FAR_END` in `src/lib/types.ts` for what stops a
 * stored connection carrying one.
 *
 * `base` is the connection as the caller already holds it - `agentSessionConnection` has substituted the agent
 * credential onto it for a read-only session by the time it gets here - and only `host` and `port` are replaced.
 * The far end is not read off it at all, which is the point of the paragraph below.
 *
 * THE FAR END COMES OFF THE TUNNEL, never off the record, and that is why this helper takes no
 * separate `farEnd` argument (D86). A pooled tunnel is not always the one this call opened, so
 * the address the caller ASKED to forward to and the address the forward reaches are two
 * different facts. MEASURED 2026-09-15 against the live bastion, no mocks: with the pool keyed
 * on the connection id alone, a provider built on the id of a tunnel to `pg-p3fix:5432` with the
 * record changed to `db-elsewhere.invalid:6543` dialled the existing forward, answered
 * `libredb_dev` at `172.23.0.2`, and sealed `db-elsewhere.invalid:6543` - which is exactly what
 * the edit routes recompute, so that plan verified against a machine the statement never reached.
 * Two things closed it: `TunnelInfo` now carries `remoteHost`/`remotePort`, and the pool keys on
 * them and on the bastion route, so a request for a forward nothing has opened opens its own.
 *
 * For an engine whose host is an endpoint URL (`connection.hostEndpoint` of `engine`, its record), `host` becomes the
 * same URL at the tunnel's local end, its scheme and path kept (`hostAtLocalEnd` in ./host-endpoint), while the far end
 * is the URL's host and port the tunnel forwards to. A server fingerprint framed over such a copy would frame the local
 * URL and never match the record's, so it fails closed; no package path frames a tunnelled copy.
 */
function tunnelledConnection<T extends EngineConnection>(
  base: T,
  tunnel: TunnelInfo,
  engine: EngineRecord,
): T & WithTunnelFarEnd {
  return {
    ...base,
    host: hostAtLocalEnd(engine, base.host, { host: tunnel.localHost, port: tunnel.localPort }),
    port: tunnel.localPort,
    [TUNNEL_FAR_END]: { host: tunnel.remoteHost, port: tunnel.remotePort },
  };
}

/**
 * Release the tunnel that an open of a provider package's session was handed for a session that did not open: one its
 * open check or its package refused, or one a removal or a cache close overtook.
 *
 * The tunnel pool decides whether the forward closes (`releaseUnopenedTunnel`): it closes once no other caller is
 * still connecting through it and no provider opened on it. A concurrent connect of the same forward is handed the same
 * forward, so this call alone cannot tell whether a sibling needs it. A forward every caller failed on must be closed
 * here, because nothing else closes it soon. No cache entry holds the session, so the idle sweep never reaches it; only
 * a disconnect of the connection (`removeProvider`, which closes every forward of an id nothing serves) or the eviction
 * of another entry of the same id would, and a `seed:` connection's disconnect removes nothing without governance. A
 * failure to close is logged through `scrub`, the scrub of the connection the session was being opened for, and does
 * not replace the caller's error, which is the one that says why the session did not open.
 */
async function releaseTunnelOfUnopenedProvider(
  tunnel: TunnelInfo,
  connectionId: string,
  scrub: ProviderTextScrub,
): Promise<void> {
  try {
    await releaseUnopenedTunnel(tunnel);
  } catch (error) {
    logger.warn(`[DB] Error closing the SSH tunnel of a provider that did not open`, {
      connectionId,
      error: String(withholdProviderError(scrub, error)),
    });
  }
}

// ============================================================================
// One-shot tunnel scope (#457)
// ============================================================================

/**
 * Run `run` against a connection reachable through its SSH tunnel, then close the
 * tunnel unconditionally.
 *
 * This is the transport for a caller that opens a session outside the caches: Test Connection, which
 * `POST /api/db/test-connection` and the VS Code extension's `connection/test` share, and the listing of a typed
 * connection's names (`POST /api/db/connection-containers`), each inside `withOneShotSession`
 * (src/lib/api/one-shot-session.ts), through the one-shot open (`openEngineOnce`) where the engine's record offers a
 * tunnel. Before #457 Test Connection connected to the raw database host, so a tunnelled connection
 * could never be tested and therefore never be saved at all (the dialog gates its only save button on a
 * passing test).
 *
 * The tunnel is deliberately NOT pooled, unlike a cached session's (`openCachedSession`). These callers
 * cache nothing, so nothing would ever evict a pooled tunnel: `removeProvider` and the
 * idle sweep close the tunnel of a CACHED session, and the connection dialog mints a
 * fresh id for every unsaved build - so each test or list click would strand an SSH client and
 * a listening local server for the life of the process. Ownership sits with this scope
 * instead, which is why `run` is a callback rather than a returned endpoint: the close
 * cannot be forgotten.
 *
 * The callback is NOT named `use`: `react-hooks/rules-of-hooks` reads a call to
 * anything named `use()` as React 19's hook and rejects it outside a component, and
 * inside a try block on top of that.
 *
 * A connection with no tunnel, or with one that is off, passes straight through
 * untouched. A tunnel that is on is decided by core first (`decideTunnel`, the rule the
 * pooled paths apply): one that is malformed, on an engine that takes none, on a
 * connection with no host and port to forward to (a connection-string connection), or
 * whose far end is outside the host form or a link-local or metadata literal is
 * refused before anything is dialled or run.
 *
 * This is the published entry point (`@libredb/studio/providers`), for any engine the server catalog serves: its type
 * is read first, and one that names no engine, or an unavailable one, is
 * refused by name. A package engine's connection is tunnelled for the published library's session-backed provider,
 * whose open hands the package the tunnel's local end and far end (src/lib/provider-host/session-backed-provider.ts).
 * Test Connection and the listing of a typed connection's names run the same scope over any engine's record through
 * `withEngineOneShotTunnel`.
 */
export async function withOneShotTunnel<T>(
  connection: DatabaseConnection,
  run: (effective: DatabaseConnection) => Promise<T>,
): Promise<T> {
  // First, before the tunnel is dialled: a type that names no engine is refused by name (FND-1).
  const engine = servedEngineRecord(connection.type);
  // The scrub reaches every provider of the connection (`"any"`), as the callers build theirs with the connection's own
  // credentials.
  return await withEngineOneShotTunnel(connection, engine, providerTextScrub(connection, "any"), run);
}

/**
 * `withOneShotTunnel`'s scope over `engine`, the record of `connection`'s engine as the server catalog serves it: the
 * tunnel of a one-shot run (`withOneShotSession` in src/lib/api/one-shot-session.ts)
 * for a record that offers one. A package's session, opened by `run` over the tunnelled copy, is handed the tunnel's
 * local end and its far end (`packageOpenContext` in src/lib/provider-host/open-context.ts), and is closed inside `run`
 * before this scope closes the tunnel. A failure to close the tunnel is logged through `scrub`, the caller's scrub of
 * the connection.
 *
 * Every refusal its checks raise before the tunnel is dialled is marked not-sent, as `assertOpenable` marks its own
 * (./open-check): nothing was dialled or opened. So an engine the enabled set leaves out answers the same outcome
 * whether its record offers a tunnel or not.
 */
export async function withEngineOneShotTunnel<C extends EngineConnection, T>(
  connection: C,
  engine: EngineRecord,
  scrub: ProviderTextScrub,
  run: (effective: C) => Promise<T>,
): Promise<T> {
  let tunnelDecision: ReturnType<typeof decideTunnel>;
  try {
    // The checks below read the engine's record (./open-check).
    assertProviderEnabled(engine);
    assertReadOnlyHonoured(engine, connection);
    assertClaimsGranted(engine);
    // Before the callback is handed the record or a copy of it: a copy of a record that is not plain data would reach
    // the build as plain data (assertConnectionIsPlainData in ./provider-connection).
    assertConnectionIsPlainData(connection);
    // Core's decision about the tunnel (./tunnel-decision), before the copy below and before anything is dialled: a
    // malformed tunnel, an engine that takes none, a tunnel with nothing to forward to and a far end the egress
    // policy's always-on rule or the host form rule refuses are refused here.
    tunnelDecision = decideTunnel(connection, engine);
    assertEgressDecided();
  } catch (error) {
    markNotSent(error);
    throw error;
  }
  if (!tunnelDecision.open) {
    return await run(connection);
  }

  const tunnel = await createSSHTunnel(connection.id, tunnelDecision.tunnel, tunnelDecision.host, tunnelDecision.port, {
    shared: false,
  });

  try {
    return await run(tunnelledConnection(connection, tunnel, engine));
  } finally {
    // Logged through the connection's scrub, not rethrown: a failing teardown must not replace the caller's error,
    // which is the one that says why the database connection did not work.
    await tunnel.close().catch((error: unknown) => {
      logger.warn(`[DB] Error closing a one-shot SSH tunnel`, {
        connectionId: connection.id,
        error: String(withholdProviderError(scrub, error)),
      });
    });
  }
}

// ============================================================================
// Provider Cache (for connection reuse)
// ============================================================================

/**
 * What a cache entry holds: the provider package's connected session, with the package's declared environment, as
 * `openEngine` answers it, and the file it holds open with the file-access posture it was opened under: set by
 * `openCachedSession` for a session that may write, of an engine granted a single-writer file, `null` on every other
 * one, and absent on a session no cache holds (the published library's own,
 * src/lib/provider-host/session-backed-provider.ts). A read-only session is no writer, so it records none. The posture
 * is what a one-shot run beside the session opens under (`singleWriterFileHolder`). A package's session renders no
 * text through a scrub: its failures are logged by kind and code.
 */
type HeldSession = OpenedPackageSession & {
  readonly singleWriterFile?: { readonly identity: string; readonly allowExternalFileAccess: boolean } | null;
};

/**
 * An entry of the factory's caches: what its open answered and what its key, the sweep, a removal and the close read
 * of it. The editor cache holds a provider package's editor session (`getOrCreateEditorSession`), the
 * execution-profile cache its read-only statement session and read-only metadata session
 * (`getOrCreateReadOnlyStatementSession`, `getOrCreateReadOnlyMetadataSession`), and the metadata cache its metadata
 * session (`getOrCreateMetadataSession`).
 */
export interface CachedSession {
  readonly opened: HeldSession;
  /** The record of the engine the entry serves. */
  readonly engine: EngineRecord;
  /**
   * The statement timeout the session was opened under (`openCachedSession`), which a call for the connection under
   * another one reopens (`sessionUnder`).
   */
  readonly statementTimeoutMs: number;
  /**
   * The connection this entry serves. It is NOT the cache key - see
   * {@link providerCacheKey} for why the key may not be a string the caller typed. Every
   * "which entries serve connection X" question matches on this field.
   */
  readonly connectionId: string;
  /**
   * The user this entry was opened for (docs/GOVERNANCE.md#per-user-providers), the `owner` its key frames, or
   * undefined for an entry every caller of the connection shares. Recorded for the reason `connectionId` is: the key is
   * a digest and cannot be read back, so "which entries are this user's" matches on this field. An entry with an owner
   * is torn down when it goes (`teardownEntry`), never only disconnected.
   */
  readonly owner?: string;
  /**
   * The frame of the entry's key, the key `editorCacheKey` answers for the record it was opened for (for a package's
   * session, `frameCacheKey`'s answer): a removal's key scope names an entry of every cache by it.
   */
  readonly frame: string;
  lastUsed: number;
  /** How many calls run on the entry now; the idle sweep keeps an entry with one running. */
  running: number;
  /**
   * Which part of a server-level connection the entry serves, in the editor cache: its server session
   * (`PACKAGE_SERVER_PLACE`) or the session of one of its catalogs (`getOrCreateCatalogSession`); absent on every other
   * entry, the connection's own sessions, so `findCachedEditorEntry` reads only those. The server session lists the
   * server's databases; the session of `catalog` serves every request naming that database, opened at the server
   * level `level` the connection serves catalog sessions at (`assertCatalogServed` in ./catalog-scope), which a reader
   * of the entry names the catalog's connection with (`catalogSessionConnection`).
   */
  readonly scope?: { readonly kind: "server" } | CatalogScope;
}

/** The part of a server-level connection a catalog's session serves: the catalog, and the level it was opened at. */
interface CatalogScope {
  readonly kind: "catalog";
  readonly catalog: string;
  readonly level: ServerLevel;
}

const providerCache = new Map<string, CachedSession>();

// ============================================================================
// One open in flight per cache key
// ============================================================================

/** What an open in flight records about itself, so a removal or a cache close can find it and the log can name it. */
interface OpenMeta {
  readonly connectionId: string;
  /** The owner its key frames, or undefined for an entry every caller shares, as `CachedSession.owner`. */
  readonly owner?: string;
  /** The frame of its key, as `CachedSession.frame`, which a removal's key scope names. */
  readonly frame: string;
  /** Its engine's connect budget, the open's deadline from its start. */
  readonly budget: number;
  /** What a cache close names it by when it is still opening at the cut (`sessionName`). */
  readonly name: string;
}

/**
 * Logs an open that failed after every caller stopped waiting for it, by the connection id and the error's kind and
 * code, never its text, which may carry what the provider said. The open admitted nothing, so nothing else is left to
 * do. A caller leaves an open through a wait of its own, `getOrCreateEditorSession`'s `wait`, which the editor's query
 * and cancel pass, and every caller is answered when the open's deadline ends it (`OPEN_DEADLINE`), after which
 * the open, once its connect settles, closes what it opened and fails as overtaken; exported for the tests.
 */
export function logUnclaimedOpen(error: unknown, flight: Flight<OpenMeta>): void {
  const id = flight.meta.connectionId;
  logger.warn(
    `[DB] An open of ${sanitize(id)} failed after every caller stopped waiting for it, so nothing was admitted.`,
    {
      connectionId: id,
      kind: errorKind(error),
      code: errorCode(error),
    },
  );
}

/**
 * What an open its engine's connect budget ended answers every caller still waiting: this bundle's
 * `StudioTimeoutRefusal`, naming the budget, marked not-sent, since no statement was sent.
 */
function openExpired(flight: Flight<OpenMeta>): StudioTimeoutRefusal {
  const error = new StudioTimeoutRefusal(openDeadlineSentence(flight.meta.budget));
  markNotSent(error);
  return error;
}

/**
 * The deadline of every open of every cache: its engine's connect budget from
 * the open's start, which each open records (`packageConnectBudget`). At it every caller still waiting is answered
 * `openExpired`, the next call opens afresh, and the open, once its connect settles, closes what it opened
 * (`openCachedSession`).
 */
const OPEN_DEADLINE: OpenDeadline<OpenMeta> = {
  arm: (meta) => callDeadline(Date.now() + meta.budget),
  expired: openExpired,
};

/**
 * The opens in flight of the writable cache, of the execution-profile cache and of the metadata cache, one table each,
 * by the key the cache holds what they open under (src/lib/provider-host/core/open-once.ts). Module state of this copy
 * of the factory, as the caches are: each Next.js bundle that loads the factory keeps its own caches and its own opens.
 *
 * Concurrent first calls for one key share one open, so a connection is built, connected and cached once whatever the
 * number of callers: two handles on one file of a single-writer engine, the second replacing the first in the cache,
 * lost a committed row when the first closed (measured on that engine's former legacy provider, before its move into
 * its provider package).
 * Each open admits its own session into its cache, and checks after its open whether a removal or a cache close
 * overtook it (`openCachedSession`).
 */
const editorFlights = createOpenFlights<CachedSession, OpenMeta>(logUnclaimedOpen, OPEN_DEADLINE);
const profiledFlights = createOpenFlights<CachedSession, OpenMeta>(logUnclaimedOpen, OPEN_DEADLINE);
const metadataFlights = createOpenFlights<CachedSession, OpenMeta>(logUnclaimedOpen, OPEN_DEADLINE);

/**
 * How many closes of the caches (`closeCaches`) are running. An open that settles while one runs is overtaken as one in
 * flight when it began is: a close states that nothing stays open after it, and its teardown takes up to 15 s, during
 * which a new open would otherwise be admitted and then outlive the close (`openCachedSession`).
 */
let cacheClosesRunning = 0;

/**
 * The overtaken opens that connected and are closing what they opened (`openCachedSession`), so a cache close that
 * cuts its wait for one names the state it is in (`overtakenOpenStillOpening`). Weak, so a settled flight leaves it.
 */
const flightsClosing = new WeakSet<Flight<OpenMeta>>();

/** What a caller whose open a removal or a cache close overtook is answered, as a `ConnectionError` marked not-sent. */
const OVERTAKEN_OPEN =
  "The connection was closed while it was opening: a disconnect, a removal, a change of access or a shutdown closed it before it was ready, so nothing was sent to the database. Try again.";

/** The name a not-closed list gives a provider package's session: its connection id, and its package as its author. */
function sessionName(connectionId: string, engine: EngineRecord): string {
  const served = servedPackage(engine);
  return `${sanitize(connectionId)} (${served.name} ${served.version})`;
}

// ============================================================================
// Single-writer file reuse (#498)
// ============================================================================

/**
 * The identity of a database FILE: the engine type plus the resolved absolute path.
 *
 * The path is what identifies the open handle, not the connection id, because the
 * second opener is usually a different connection record pointing at the same file -
 * which is exactly how D3 reproduced (the built-in "Sample (LibreDB)" holds the file
 * while the dialog tests the edited copy under a fresh id). The type is in the key so
 * two engines can never collide over one path.
 *
 * `null` when the connection carries no file path at all, which is every
 * client-server connection, every connection-string one, and every ANONYMOUS
 * IN-MEMORY one.
 *
 * That last case is not a nicety. `path.resolve(":memory:")` is a path in the working
 * directory, so two unrelated in-memory connections came out with ONE identity and the
 * second was handed the first's open handle (the single-writer borrow Test Connection made while
 * Studio served engines itself) - reading a database nobody pointed it at. It fires on the engines
 * granted a single-writer file: one of them accepts `:memory:` (the other does not). An anonymous in-memory
 * database is per-handle by definition - there is no file to share and no lock to work around, so no
 * stale handle of it is closed and no open beside it is held to read-only.
 *
 * The comparison is EXACT, matching `admittedFile` in `./provider-files`
 * character for character: the admission treats `:memory:` and nothing else as
 * in-memory, and resolves every other spelling - `:MEMORY:`, ` :memory:`, an engine's named
 * in-memory form such as `:memory:named` - as a relative file path, which is the file the provider opens. Two
 * connections spelling one of those the same way really do point at one file, and must
 * keep matching. The narrowing here is only ever as wide as the provider's own reading
 * of the value.
 */
const ANONYMOUS_IN_MEMORY_DATABASE = ":memory:";

function fileIdentity(connection: EngineConnection): string | null {
  if (!connection.database) return null;
  if (connection.database === ANONYMOUS_IN_MEMORY_DATABASE) return null;
  return `${connection.type}::${path.resolve(connection.database)}`;
}

/**
 * The file-access posture of the provider package's editor session the writable cache holds on this connection's file,
 * or `null` when none holds it: an in-memory or file-less connection, a file no session holds, or a session that has
 * closed. A session in the cache holds its file: it is admitted only once its open answered. The posture is the
 * server's record of that session's open, never a caller's request.
 *
 * A caller that would otherwise open its own handle there opens under this posture: a single-writer engine serves one
 * file through one read-write handle per process (one such package shares one database per file and configuration and
 * refuses an open under another configuration while a session holds the file; its engine's former legacy provider kept
 * a second handle's own copy of the catalog and checkpointed it over the file when it closed, which lost the other
 * handle's committed rows on Linux and macOS and was refused outright on Windows). A one-shot run opens its own
 * session under the holder's posture (`src/lib/api/one-shot-session.ts`), which a package of a single-writer file serves
 * from the database of the session that holds the file; a read-only open beside a writer is refused on some platforms
 * (Windows, for one such package), so the run asks for none.
 */
export function singleWriterFileHolder(
  connection: EngineConnection,
): { readonly allowExternalFileAccess: boolean } | null {
  const identity = fileIdentity(connection);
  if (identity === null) return null;
  for (const { opened: held } of providerCache.values()) {
    if (held.singleWriterFile?.identity === identity) {
      return { allowExternalFileAccess: held.singleWriterFile.allowExternalFileAccess };
    }
  }
  return null;
}

/**
 * Tears down every entry of `cache` that holds the file of `connection` for the same connection id under a key other
 * than `cacheKey`, before an open under `cacheKey`: a single-writer engine keeps ONE writable handle per file per
 * process (the reasons are at the call in `openCachedSession`). Each such session is torn down through its own close
 * (`teardownEntry`, which logs a close that failed by kind and code). An entry's `singleWriterFile` is set only for the
 * engines granted a single-writer file, so this is a no-op for the rest without a type-id branch. Entries of a
 * DIFFERENT connection id on the same file are left alone.
 */
async function closeStaleSingleWriterEntries(
  cache: Map<string, CachedSession>,
  cacheKey: string,
  connection: EngineConnection,
): Promise<void> {
  const openFileIdentity = fileIdentity(connection);
  if (openFileIdentity === null) return;
  // Not the key we are about to open under, and only this record on this file.
  const stale = [...cache].filter(
    ([key, entry]) =>
      key !== cacheKey &&
      entry.connectionId === connection.id &&
      entry.opened.singleWriterFile?.identity === openFileIdentity,
  );
  // All of them are closed before the open, side by side.
  await Promise.all(stale.map(([key, entry]) => teardownEntry(cache, key, entry)));
}

// ============================================================================
// Execution-profile cache (#328)
// ----------------------------------------------------------------------------
// Physically separate from providerCache on purpose: a read-only session of an
// agent run or an MCP call must be provably apart from the shared writable cache.
// ============================================================================

const profiledProviderCache = new Map<string, CachedSession>();

/**
 * `key`, a key of the writable cache, with `profile` framed onto it: the key the execution-profile cache holds a
 * read-only session of that frame under (`READ_ONLY_STATEMENT_FRAME`, `READ_ONLY_METADATA_FRAME`), and the key of the
 * metadata session, with `METADATA_FRAME` onto the editor's key, in a cache of its own. Each such entry records the
 * editor's key it framed as its `frame`, by which the key scope of `removeProvider` names it.
 */
function withProfile(profile: string, key: string): string {
  return `${profile.length}:${profile}${key}`;
}

// ============================================================================
// The metadata cache
// ----------------------------------------------------------------------------
// Each connection's metadata session, beside its editor's, so a tree, monitoring or health read, or a kill, never waits
// for the editor's statements (`getOrCreateMetadataSession`).
// Physically separate from both caches above, as the profiled cache is, so `getProviderCacheStats` keeps answering
// the editor cache's sessions only. Keyed by the editor's key with `METADATA_FRAME` framed onto it.
// ============================================================================

const metadataProviderCache = new Map<string, CachedSession>();

/**
 * The frame the metadata session's key carries onto the editor's key (`withProfile`), so it frames the same connection
 * fingerprint, credentials, file-access posture and owner as the editor's entry beside it. No execution profile is
 * named `metadata`, and the caches are separate maps.
 */
const METADATA_FRAME = "metadata";

/**
 * The most sessions a metadata session's pool holds, which opens with `min: 0`, so an idle one holds no database
 * connection, and keeps the pool's other defaults. Measured on one shipped engine at a 50 ms round trip, a warm burst
 * of eight tree reads took 418 ms on one connection, 209 ms on two, 158 ms on three and 106 ms on four: the second
 * connection saves the most, and each further one is a database session per connection per owner. Under governance an
 * owned metadata session opens with this size too, whatever `provider.poolMaxPerUser` says (docs/GOVERNANCE.md): a
 * provider package's metadata session asks its open for this pool (`PACKAGE_METADATA_PLACE`).
 */
const METADATA_POOL_MAX = 2;

/** True when any session, shared, profiled or metadata, still serves this connection. */
function connectionStillServed(connectionId: string): boolean {
  return [providerCache, profiledProviderCache, metadataProviderCache].some((cache) =>
    Array.from(cache.values()).some((entry) => entry.connectionId === connectionId),
  );
}

// ============================================================================
// Teardown of a session under fixed deadlines (docs/GOVERNANCE.md#per-user-providers)
// ============================================================================

/** How the log lines name an entry of each cache: the writable cache's, the profiled cache's and the metadata cache's. */
type CacheNoun = "provider" | "profiled provider" | "metadata provider";

/**
 * Closes `opened`, a provider package's session of `connectionId`, under the teardown's deadlines with no rollback step
 * (`teardownContractSession`), and answers whether it closed: a close cut at the deadline or failed is logged by its
 * connection, kind and code, never its text.
 */
async function teardownSession(connectionId: string, opened: OpenedPackageSession): Promise<boolean> {
  const outcome = await teardownContractSession(opened.session, opened.env, opened.socketEgress, callStudioVersion());
  if (outcome.close === "done") return true;
  logger.warn(
    outcome.close === "timed-out"
      ? `[DB] A provider package's session of ${sanitize(connectionId)} did not close within ${TEARDOWN_CLOSE_MS} ms, so it is given up.`
      : `[DB] A provider package's session of ${sanitize(connectionId)} failed to close.`,
    {
      connectionId,
      ...(outcome.close === "failed" && { kind: errorKind(outcome.closeError), code: errorCode(outcome.closeError) }),
    },
  );
  return false;
}

/**
 * Tears `entry` down through `teardownSession`, its entry deleted from `cache` first, so no request is handed it while
 * it closes, and answers whether it closed completely.
 */
async function teardownEntry(cache: Map<string, CachedSession>, key: string, entry: CachedSession): Promise<boolean> {
  cache.delete(key);
  return teardownSession(entry.connectionId, entry.opened);
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** A connection whose SSH tunnel the idle sweep could not close, with what its close raised. */
interface UnclosedTunnel {
  readonly connectionId: string;
  readonly error: unknown;
}

/**
 * What the idle sweep raises when the SSH tunnel of a connection it evicted did not close: its message, Studio's own,
 * names how many sessions were evicted and each such connection, `connectionIds` are those connections, and its
 * `errors` are what each close raised, in the same order, for a caller that holds the connection to render through
 * its scrub.
 */
export class IdleSweepTunnelError extends AggregateError {
  readonly connectionIds: readonly string[];

  constructor(evicted: number, unclosed: readonly UnclosedTunnel[]) {
    const connectionIds = unclosed.map(({ connectionId }) => sanitize(connectionId));
    super(
      unclosed.map(({ error }) => error),
      `The idle sweep evicted ${evicted} session(s) and could not close the SSH tunnel of ${unclosed.length} connection(s): ${connectionIds.join(", ")}`,
    );
    this.name = "IdleSweepTunnelError";
    this.connectionIds = connectionIds;
  }
}

/**
 * Logs a sweep that raised, for the sweep timer, which has no caller to raise to: the sweep's own error by its
 * sentence and its connections, and any other value by its kind and code. Never a text of what was raised or of what
 * a tunnel's close raised: a cache entry holds no scrub of its connection, so the factory logs such a failure as it
 * logs a session's, by what it knows itself (`logUnclaimedOpen`, `teardownSession`); exported for the tests.
 */
export function logIdleSweepFailure(raised: unknown): void {
  if (raised instanceof IdleSweepTunnelError) {
    logger.warn(`[DB] ${raised.message}`, { connectionIds: raised.connectionIds });
    return;
  }
  logger.warn("[DB] The idle sweep raised", { kind: errorKind(raised), code: errorCode(raised) });
}

/**
 * Evicts the entries of `cache` idle for at least `maxIdleMs` at `now`, and answers how many it evicted. An entry with a
 * call running on it (`running`) is kept for the next sweep. Every evicted entry is torn down (`teardownEntry`), its
 * close cut at its deadline. The connection's SSH tunnel is closed once nothing serves the connection
 * (`connectionStillServed`), since it is shared per connection id by every cache; a tunnel whose close raises is
 * recorded in `unclosed` and the sweep goes on, so one failure strands no other entry, and `evictIdleProviders`
 * raises what was recorded. Each line names the entry by `noun`, with its idle minutes when `showsIdleMinutes`.
 */
async function evictIdleEntries(
  cache: Map<string, CachedSession>,
  noun: CacheNoun,
  showsIdleMinutes: boolean,
  now: number,
  maxIdleMs: number,
  unclosed: UnclosedTunnel[],
): Promise<number> {
  let evicted = 0;
  for (const [key, entry] of cache) {
    if (now - entry.lastUsed < maxIdleMs) continue;
    const id = entry.connectionId;
    const idle = showsIdleMinutes ? ` (idle ${Math.round((now - entry.lastUsed) / 60000)}min)` : "";
    if (entry.running > 0) {
      logger.info(
        `[DB] Keeping idle ${noun} ${sanitize(id)}${idle}: it reports a run in flight, so the next sweep checks it again.`,
      );
      continue;
    }
    logger.info(`[DB] Evicting idle ${noun}: ${sanitize(id)}${idle}`);
    // oxlint-disable-next-line no-await-in-loop -- the tunnel below may close only once this entry has closed.
    await teardownEntry(cache, key, entry);
    // Close the shared tunnel only when nothing serves the connection anymore: a live entry of another cache still
    // needs it, and so does another entry of this connection opened with different credentials.
    if (!connectionStillServed(id)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- the sweep closes one session and tunnel at a time, not a burst.
        await closeSSHTunnel(id);
      } catch (error) {
        unclosed.push({ connectionId: id, error });
      }
    }
    evicted++;
  }
  return evicted;
}

/**
 * Evict providers that have been idle longer than maxIdleMs, from the writable cache, the execution-profile cache and
 * the metadata cache in turn, each on its own idle clock (`evictIdleEntries`).
 * Called by the periodic sweep timer, but also exported for direct testing.
 *
 * @returns number of evicted providers
 * @throws {IdleSweepTunnelError} After every cache was swept and the timer settled, when the SSH tunnel of an evicted
 * entry's connection did not close.
 */
export async function evictIdleProviders(maxIdleMs: number = IDLE_TIMEOUT_MS): Promise<number> {
  const now = Date.now();
  const unclosed: UnclosedTunnel[] = [];
  const editors = await evictIdleEntries(providerCache, "provider", true, now, maxIdleMs, unclosed);
  const profiled = await evictIdleEntries(profiledProviderCache, "profiled provider", false, now, maxIdleMs, unclosed);
  const metadata = await evictIdleEntries(metadataProviderCache, "metadata provider", true, now, maxIdleMs, unclosed);

  // Stop sweeping once every cache is empty
  if (providerCache.size === 0 && profiledProviderCache.size === 0 && metadataProviderCache.size === 0 && sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  const evicted = editors + profiled + metadata;
  if (unclosed.length > 0) throw new IdleSweepTunnelError(evicted, unclosed);
  return evicted;
}

function startIdleSweep(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    // The timer has no caller to raise to, so a sweep that raised is logged; a direct caller of
    // `evictIdleProviders` is raised to.
    evictIdleProviders().catch(logIdleSweepFailure);
  }, SWEEP_INTERVAL_MS);
  // Allow process to exit even if timer is running
  if (sweepTimer && typeof sweepTimer === "object" && "unref" in sweepTimer) {
    sweepTimer.unref();
  }
}

/**
 * The key the editor cache frames an entry of `connection` with for `execution`: {@link providerCacheKey} of the
 * connection, of its file-access posture as a definite boolean, absent read as deny, and of the owner that
 * `providerOwner` answers: the frame a provider package's editor session and its metadata session are cached with
 * (`openPackageEntry`), so a removal by this key names both. A connection without an id is refused before the key
 * frames it.
 *
 * Exported for three callers that must name a cached entry without deriving a second key. The transaction route
 * records the key a governed `begin` resolved, and a later request that resolves another one, because the owner's grant level or the connection's credential changed, has the transaction rolled back on the
 * editor entry {@link findCachedEditorEntry} answers for the connection and the recorded key
 * (docs/GOVERNANCE.md#per-user-providers). And without
 * governance the disconnect route removes only the entries the caller's own record names, its editor entry and its
 * execution-profile entries, by the key scope of `removeProvider` (docs/SECURITY_CONTROLS.md, control 0.9). And provider-meta reads
 * the run controls of the caller's own open editor session (`cachedSessionRunControls` in
 * src/lib/api/session-run-controls.ts). The package does not re-export it.
 */
export async function editorCacheKey(
  connection: EngineConnection,
  execution: EditorExecutionContext = {},
): Promise<string> {
  if (!connection.id) {
    throw new DatabaseConfigError("Connection ID is required");
  }
  return providerCacheKey(
    connection,
    execution.allowExternalFileAccess === true,
    providerOwner(connection, execution.owner),
    execution.confinedAdministrator,
  );
}

/**
 * The editor cache's entry whose connection is `connectionId` and whose frame is `frame`, which
 * {@link editorCacheKey} answers, or null when it holds none: the idle sweep, a disconnect or a teardown removed it,
 * and closed it on the way out. A lookup, not a use: it opens nothing and leaves the entry's idle clock alone.
 *
 * At most one entry matches. A frame frames the connection's type first (`connectionFingerprint` in
 * ./connection-fingerprint), a type names one record, and an editor entry's key is its package's name and its frame,
 * so one connection id and one frame name one key. The server and catalog sessions of a server-level connection share
 * that frame under keys of their own and state a `scope`, so they are never the entry answered; a catalog's session is
 * found by `findCachedCatalogEntries`. For
 * `cachedEditorConsoleTarget` in src/lib/api/editor-provider.ts, on which the transaction route rolls
 * back a transaction whose owner's credential changed (docs/GOVERNANCE.md#per-user-providers), and for the published
 * library's cached session-backed provider (`cachedSessionBackedProvider` in
 * src/lib/provider-host/session-backed-provider.ts), which reads whether the entry it acquired is still the cache's
 * before every member, and for `cachedSessionRunControls` in src/lib/api/session-run-controls.ts, on which provider-meta
 * answers an open editor session's run controls; the package does not re-export it.
 */
export function findCachedEditorEntry(connectionId: string, frame: string): CachedSession | null {
  for (const entry of providerCache.values()) {
    if (entry.connectionId === connectionId && entry.frame === frame && entry.scope === undefined) return entry;
  }
  return null;
}

/**
 * The editor cache's catalog sessions (`getOrCreateCatalogSession`) whose connection is `connectionId` and whose frame
 * is `frame`, which {@link editorCacheKey} answers, each with the catalog it serves and the server level it was opened
 * at (`CachedSession.scope`), which names the catalog's connection (`catalogSessionConnection` in ./catalog-scope);
 * none for a connection that serves no catalog session. The frame frames the owner, so another owner's sessions of the
 * same connection are never answered. A lookup, as `findCachedEditorEntry` is: it opens nothing and leaves each
 * entry's idle clock alone. For `editorCancelTargets` in src/lib/api/editor-provider.ts and the extension's
 * `query/cancel`, which send a cancel to every session the caller's runs of the record may run on, and for
 * `cachedEditorConsoleTarget` there, which finds the one catalog a transaction ran in; the package does not re-export
 * it.
 */
export function findCachedCatalogEntries(
  connectionId: string,
  frame: string,
): { readonly catalog: string; readonly level: ServerLevel; readonly entry: CachedSession }[] {
  const found: { readonly catalog: string; readonly level: ServerLevel; readonly entry: CachedSession }[] = [];
  for (const entry of providerCache.values()) {
    if (entry.connectionId !== connectionId || entry.frame !== frame || entry.scope?.kind !== "catalog") continue;
    found.push({ catalog: entry.scope.catalog, level: entry.scope.level, entry });
  }
  return found;
}

// ============================================================================
// The editor's session of every record, and the one-shot open
// ============================================================================

/**
 * The editor's session of `engine` for `connection`, the cache's entry, for any record the server serves: the cached one
 * when the editor cache holds it, else the open in flight under its key or a new one.
 * With `wait`, the caller stops waiting when `wait.signal` aborts, with its reason, and the open goes on
 * and admits itself.
 *
 * A provider package's record is checked first (`assertOpenableBeforeTunnel` in ./open-check), keyed by its package's name and the frame
 * `frameCacheKey` answers, and opened through the package's own `open` within the engine's connect budget
 * (`openPackageEntry`).
 *
 * @throws {DatabaseConfigError} Not-sent, for a package's connection with no id, one a check refuses or one naming a
 *   local file core does not admit (`packageOpenContext` in src/lib/provider-host/open-context.ts).
 * @throws {StudioTimeoutRefusal} Not-sent, when the engine's connect budget ended the open.
 * @throws {ConnectionError} Not-sent, when a removal or a cache close overtook the open.
 * @throws The package's error by reference, marked not-sent.
 */
export async function getOrCreateEditorSession(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<CachedSession> {
  return openPackageEntry(connection, engine, execution, wait, PACKAGE_EDITOR_PLACE);
}

/**
 * The connection's metadata session of `engine`, the cache's entry, for any record the server serves:
 * the session its tree reads run on, beside the editor's, so a tree read
 * never waits for the editor's statements.
 *
 * - A provider package's record whose connection serves one session (`sessionCapacity`, from its register row, or an
 *   in-memory database where its record grants a local file): the editor's session, as `getOrCreateEditorSession`
 *   answers it. The class is read first, so a name the file admission refuses is refused there by the admission's
 *   sentence, not-sent and naming no provider (`packageSessionCapacity`).
 * - Every other provider package's record: a session of its own, opened through its package as the editor's is
 *   (`openPackageEntry`), cached in the metadata cache under the editor's key with the metadata frame, its entry's
 *   frame the editor's, so every removal that names the editor's entry names it too, and opened with a pool of at most
 *   `METADATA_POOL_MAX` sessions that opens none until a read asks, shared or owned alike.
 *
 * A caller that waits for its open with a signal of its own, an MCP call, hands it as `wait`: the open releases that
 * caller with the wait's reason when its signal aborts, and goes on for every other caller; the object routes
 * hand none. It opens once per key, leaves with the idle sweep, which keeps it while a read runs on it
 * (`running`), and with every removal that names its connection, its owner or its record's key, and is torn down with
 * the caches under the teardown's deadlines.
 *
 * @throws As `getOrCreateEditorSession` throws for the same record.
 */
export async function getOrCreateMetadataSession(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<CachedSession> {
  if (packageSessionCapacity(connection) === "one")
    return getOrCreateEditorSession(connection, engine, execution, wait);
  return openPackageEntry(connection, engine, execution, wait, PACKAGE_METADATA_PLACE);
}

/**
 * The metadata session `getOrCreateMetadataSession` would answer for `connection` of `engine` under `execution` when the
 * cache already holds it, opened under the connection's statement timeout; null otherwise. A lookup, as
 * `findCachedEditorEntry` is: it opens nothing and leaves the entry's idle clock alone, so a reader that only looks
 * (fleet health's auto-refresh, src/app/api/admin/fleet-health/route.ts) never keeps a session from the idle sweep
 * (#3534).
 *
 * @throws As `getOrCreateMetadataSession` throws for a connection with no id or one whose statement timeout is
 *   malformed.
 */
export async function findCachedMetadataEntry(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
): Promise<CachedSession | null> {
  if (!connection.id) throw refused("Connection ID is required");
  const statementTimeoutMs = connectionStatementTimeout(connection);
  const place = packageSessionCapacity(connection) === "one" ? PACKAGE_EDITOR_PLACE : PACKAGE_METADATA_PLACE;
  const { editorKey } = await packageEditorKey(connection, engine, execution);
  const entry = place.cache.get(place.key(editorKey));
  return entry !== undefined && entry.statementTimeoutMs === statementTimeoutMs ? entry : null;
}

/** The route a late failure of a catalog admission's listing is logged under. */
const CATALOG_ADMISSION_ROUTE = "catalog admission";

/**
 * Admits `catalog` on `connection`, a server-level connection of `engine`: refuses a catalog on a connection that
 * serves no catalog session (`assertCatalogServed` in ./catalog-scope), then lists the server's databases on the
 * record's server session (`PACKAGE_SERVER_PLACE`, opened once per key with `serverLevel` and a pool of one) through
 * the object tree's facade (`objectTree` in src/lib/api/object-tree.ts), and refuses a name that listing does not
 * hold at its top level, before any session opens in it: the package's own listing is what says which databases the
 * connection may open, so a database it leaves out, such as a template, is never opened. `wait` is the caller's wait
 * for the open, whose signal the listing's read also stops on; without one, the listing waits for its own deadline.
 *
 * @throws {DatabaseConfigError} Not-sent, for a catalog the connection does not serve or the server does not list.
 * @throws As `getOrCreateEditorSession` throws for the record, and as a tree read throws.
 */
export async function admitCatalog(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  catalog: string,
  wait?: OpenWait,
): Promise<void> {
  assertCatalogServed(engine, connection, catalog);
  const server = await openPackageEntry(connection, engine, execution, wait, PACKAGE_SERVER_PLACE);
  const caller = wait?.signal ?? new AbortController().signal;
  const databases = await objectTree(
    entryTreeTarget(server, connection),
    caller,
    CATALOG_ADMISSION_ROUTE,
  ).listContainers();
  if (databases.some(({ path: [name, ...below] }) => name === catalog && below.length === 0)) return;
  throw refused(`"${catalog}" is not a database this connection can open`);
}

/**
 * The server session of `connection`, a server-level connection of `engine`, the editor cache's entry
 * (`PACKAGE_SERVER_PLACE`, opened once per record key with `serverLevel` and a pool of one), on which its databases are
 * listed: the root of its object tree and of its source and edit reads (`serverTreeTarget`, `serverSourceTarget` in
 * src/lib/api/session-target.ts), whose requests below the databases run on the catalogs' sessions. Its callers hand
 * only a connection that serves catalog sessions (`servesCatalogSessions` in ./catalog-scope); the package refuses a
 * server session's open whose connection names a database. `wait` is the caller's wait for the open, as
 * `getOrCreateEditorSession` takes it.
 *
 * @throws As `getOrCreateEditorSession` throws for the record.
 */
export async function getOrCreateServerSession(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<CachedSession> {
  return openPackageEntry(connection, engine, execution, wait, PACKAGE_SERVER_PLACE);
}

/** The keys of catalog sessions admitted under the bound whose opens have not answered yet. */
const catalogOpensAdmitted = new Set<string>();

/**
 * The keys of the catalog sessions held under the record key `editorKey`, in the order they were cached: the entries
 * of the editor cache, the opens in flight and the opens admitted under the bound, each once.
 */
function catalogKeysOf(editorKey: string): string[] {
  const prefix = `${editorKey}${CATALOG_KEY_INFIX}`;
  const keys = new Set<string>();
  for (const key of [...providerCache.keys(), ...editorFlights.entries.keys(), ...catalogOpensAdmitted]) {
    if (key.startsWith(prefix)) keys.add(key);
  }
  return [...keys];
}

/** Whether a catalog session is held under `key`: cached, opening, or admitted to open. */
function catalogKeyHeld(key: string): boolean {
  return providerCache.has(key) || editorFlights.entries.has(key) || catalogOpensAdmitted.has(key);
}

/**
 * The catalog session of the record key `editorKey` that a further catalog closes, or undefined while fewer than
 * `CATALOG_SESSIONS_MAX` are held: the one used least recently among the cached ones that run no call, were last
 * handed out at least `CATALOG_LEASE_GRACE_MS` ago and hold no open transaction on the transaction route's record
 * (`holdsTransaction` in src/lib/api/transaction-records.ts, keyed by the connection, the catalog and the owner).
 *
 * @throws {PoolExhaustedError} Not-sent, naming the held catalogs, when the bound is reached and none may close.
 */
function catalogSessionToClose(editorKey: string): [string, CachedSession] | undefined {
  const held = catalogKeysOf(editorKey);
  if (held.length < CATALOG_SESSIONS_MAX) return undefined;
  const now = Date.now();
  let chosen: [string, CachedSession] | undefined;
  for (const key of held) {
    const entry = providerCache.get(key);
    if (entry?.scope?.kind !== "catalog" || entry.running > 0) continue;
    if (now - entry.lastUsed < CATALOG_LEASE_GRACE_MS) continue;
    if (holdsTransaction(transactionKey(entry.connectionId, entry.scope.catalog, entry.owner))) continue;
    if (chosen === undefined || entry.lastUsed < chosen[1].lastUsed) chosen = [key, entry];
  }
  if (chosen !== undefined) return chosen;
  const names = held.map((key) => key.slice(editorKey.length + CATALOG_KEY_INFIX.length));
  const error = new PoolExhaustedError(
    `This connection already has ${CATALOG_SESSIONS_MAX} databases open and every one is in use (${names.join(", ")}); finish or cancel the work in one of them first`,
    undefined,
    CATALOG_SESSIONS_MAX,
  );
  markNotSent(error);
  throw error;
}

/**
 * The session of `catalog` of `connection`, a server-level connection of `engine`, the editor cache's entry: the one
 * every request naming that database runs on, opened with the connection naming it (`catalogSessionConnection` in
 * ./catalog-scope), under a key derived from the record's editor key, with the record's frame and a pool of at most
 * `CATALOG_SESSION_POOL_MAX` that opens none until a call asks. In order:
 * 1. a catalog on a connection that serves no catalog session is refused (`assertCatalogServed`), not-sent, and on
 *    one that serves them the server level it answers is the one the session opens at (`packageCatalogPlace`);
 * 2. a session held under the catalog's key, cached or opening, is answered through `openPackageEntry`, which runs
 *    every check of an open and joins the open in flight;
 * 3. otherwise the catalog is admitted on the server session's listing (`admitCatalog`);
 * 4. at `CATALOG_SESSIONS_MAX` sessions held under the record key, the idle one used least recently is closed first,
 *    or the catalog is refused (`catalogSessionToClose`), the count taken and the key admitted with nothing awaited
 *    between, so two requests for two new catalogs never both pass the bound;
 * 5. the session is opened (`openPackageEntry`).
 * A caller that waits with a signal of its own hands it as `wait`, as `getOrCreateEditorSession` takes it.
 *
 * @throws {DatabaseConfigError} Not-sent, for a catalog the connection does not serve or the server does not list.
 * @throws {PoolExhaustedError} Not-sent, when the bound is reached and every catalog session is in use.
 * @throws As `getOrCreateEditorSession` throws for the record.
 */
export async function getOrCreateCatalogSession(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  catalog: string,
  wait?: OpenWait,
): Promise<CachedSession> {
  const level = assertCatalogServed(engine, connection, catalog);
  if (!connection.id) throw refused("Connection ID is required");
  const place = packageCatalogPlace(level, catalog);
  const { editorKey } = await packageEditorKey(connection, engine, execution);
  const key = place.key(editorKey);
  if (catalogKeyHeld(key)) return openPackageEntry(connection, engine, execution, wait, place);
  await admitCatalog(connection, engine, execution, catalog, wait);
  if (catalogKeyHeld(key)) return openPackageEntry(connection, engine, execution, wait, place);
  const idle = catalogSessionToClose(editorKey);
  catalogOpensAdmitted.add(key);
  try {
    if (idle !== undefined) await teardownEntry(providerCache, idle[0], idle[1]);
    return await openPackageEntry(connection, engine, execution, wait, place);
  } finally {
    catalogOpensAdmitted.delete(key);
  }
}

/**
 * The session capacity class of a provider package's connection (`sessionCapacity`), read in the package form: a
 * refusal of the name it reads names no provider, and is marked not-sent, since nothing reached the package.
 *
 * @throws {DatabaseConfigError} Not-sent, for a name the file admission refuses.
 */
function packageSessionCapacity(connection: EngineConnection): SessionCapacity {
  try {
    return sessionCapacity(connection, undefined);
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}

/** Where a provider package's session is cached and opened: its cache, its opens in flight, its key and its pool. */
interface PackagePlace {
  readonly cache: Map<string, CachedSession>;
  readonly flights: typeof editorFlights;
  /** The key the session caches under, from the package's editor key. */
  readonly key: (editorKey: string) => string;
  /** The pool the open asks for, or undefined for core's defaults and the owner's share. */
  readonly pool: { readonly min: 0; readonly max: number } | undefined;
  /**
   * What the open adds to the caller's execution context: `readOnly` and `sendsStatements` both for a read-only
   * statement session, `readOnly` alone for a read-only metadata session, so its package is handed that session's
   * policy (`packageOpenContext`), and nothing otherwise.
   */
  readonly execution: Pick<ProviderExecutionContext, "readOnly" | "sendsStatements">;
  /**
   * The part of a server-level connection the place's session serves, recorded on its entry (`CachedSession.scope`):
   * the server session is opened with `serverLevel`, a catalog's session with the connection naming that catalog
   * (`catalogSessionConnection`); absent on every other place.
   */
  readonly scope?: CachedSession["scope"];
}

/** The editor's session of a provider package's record. */
const PACKAGE_EDITOR_PLACE: PackagePlace = {
  cache: providerCache,
  flights: editorFlights,
  key: (editorKey) => editorKey,
  pool: undefined,
  execution: {},
};

/** The metadata session of a provider package's record. */
const PACKAGE_METADATA_PLACE: PackagePlace = {
  cache: metadataProviderCache,
  flights: metadataFlights,
  key: (editorKey) => withProfile(METADATA_FRAME, editorKey),
  pool: { min: 0, max: METADATA_POOL_MAX },
  execution: {},
};

/*
 * THE SESSIONS OF A SERVER-LEVEL CONNECTION, host policy whose numbers the one legacy provider that held catalog
 * sessions kept (`CatalogSessions`, src/lib/db/utils/catalog-sessions.ts at 704cd08d5), named by no engine: a connection that serves catalog sessions
 * (`servesCatalogSessions` in ./catalog-scope) keeps its own editor and metadata sessions as any connection does, and
 * gains two kinds of entry in the editor cache, each under a key derived from the record's editor key and with the
 * record's frame, so every removal that names the record's key, its owner or its connection, the idle sweep and the
 * close of the caches reach them as they reach the editor's entry:
 * - the server session (`PACKAGE_SERVER_PLACE`), opened with `serverLevel` and a pool of one, which lists the server's
 *   databases and admits a catalog (`admitCatalog`);
 * - a catalog's session (`packageCatalogPlace`), opened with the connection naming that catalog and a pool of at most
 *   `CATALOG_SESSION_POOL_MAX`, which serves every request naming it. At most `CATALOG_SESSIONS_MAX` are held per
 *   record key, and a further catalog closes the idle one used least recently whose lease grace ran out
 *   (`CATALOG_LEASE_GRACE_MS`), or is refused (`getOrCreateCatalogSession`). Each record and owner may so hold
 *   1 + 5 x 3 database sessions beside its editor's and metadata's pools.
 */

/** The most catalog sessions a server-level connection holds per record key at once. */
const CATALOG_SESSIONS_MAX = 5;

/** The most database sessions the pool of one catalog session holds; it opens with none. */
const CATALOG_SESSION_POOL_MAX = 3;

/** How long after it was last handed out a catalog session is never closed for another, so it can borrow a client. */
const CATALOG_LEASE_GRACE_MS = 30_000;

/** What a server session's key carries after the record's editor key. */
const SERVER_KEY_SUFFIX = "\u0000server";

/** What a catalog session's key carries after the record's editor key, before the catalog's name. */
const CATALOG_KEY_INFIX = "\u0000catalog\u0000";

/** The server session of a server-level connection's record. */
const PACKAGE_SERVER_PLACE: PackagePlace = {
  cache: providerCache,
  flights: editorFlights,
  key: (editorKey) => `${editorKey}${SERVER_KEY_SUFFIX}`,
  pool: { min: 0, max: 1 },
  execution: {},
  scope: { kind: "server" },
};

/** The session of `catalog` of a server-level connection's record, served at the server level `level`. */
function packageCatalogPlace(level: ServerLevel, catalog: string): PackagePlace {
  return {
    cache: providerCache,
    flights: editorFlights,
    key: (editorKey) => `${editorKey}${CATALOG_KEY_INFIX}${catalog}`,
    pool: { min: 0, max: CATALOG_SESSION_POOL_MAX },
    execution: {},
    scope: { kind: "catalog", catalog, level },
  };
}

/**
 * The frame a provider package's read-only statement session's key carries onto the editor's key (`withProfile`) in the
 * profiled cache, so it frames the same connection fingerprint, credentials, file-access posture and owner as the
 * editor's entry beside it. The profiled cache's removal, idle sweep and teardown read the entry by its `frame`, the
 * editor's key, as every profiled entry's.
 */
const READ_ONLY_STATEMENT_FRAME = "read-only-statements";

/**
 * The read-only statement session of a provider package's record: in the
 * profiled cache, keyed by the editor's key with `READ_ONLY_STATEMENT_FRAME`, with core's pool, opened under the
 * read-only statement policy.
 */
const PACKAGE_READ_ONLY_STATEMENT_PLACE: PackagePlace = {
  cache: profiledProviderCache,
  flights: profiledFlights,
  key: (editorKey) => withProfile(READ_ONLY_STATEMENT_FRAME, editorKey),
  pool: undefined,
  execution: { readOnly: true, sendsStatements: true },
};

/**
 * The frame a provider package's read-only metadata session's key carries onto the editor's key (`withProfile`) in the
 * profiled cache, as `READ_ONLY_STATEMENT_FRAME` frames the read-only statement session's: the profiled cache's
 * removal, idle sweep and teardown read the entry by its `frame`, the editor's key.
 */
const READ_ONLY_METADATA_FRAME = "read-only-metadata";

/**
 * The read-only metadata session of a provider package's record: in the
 * profiled cache, keyed by the editor's key with `READ_ONLY_METADATA_FRAME`, with core's pool, opened under the
 * read-only policy that sends no statement.
 */
const PACKAGE_READ_ONLY_METADATA_PLACE: PackagePlace = {
  cache: profiledProviderCache,
  flights: profiledFlights,
  key: (editorKey) => withProfile(READ_ONLY_METADATA_FRAME, editorKey),
  pool: undefined,
  execution: { readOnly: true, sendsStatements: false },
};

/** A not-sent execution profile refusal with `sentence` and `code`: nothing was opened. */
function notSentRefusal(sentence: string, code: ExecutionProfileDenyCode): StudioProfileRefusal {
  const refusal = new StudioProfileRefusal(sentence, code);
  markNotSent(refusal);
  return refusal;
}

/**
 * A provider package's read-only statement session of `engine` for `connection`,
 * the cache's entry: the session agent mode and MCP's statement tools send read-only executes through
 * (`readOnlyStatementSession` in src/lib/api/editor-provider.ts, the one caller). It is opened through the
 * package's own `open` as the editor's session is (`openPackageEntry`), with the editor's checks and key, under the
 * read-only statement policy, both `readOnly` and `sendsStatements` (`packageOpenContext` in
 * src/lib/provider-host/open-context.ts), so the session takes read-only executes only. One session per package and
 * frame serves every caller: a package's session carries no profile of its own, and the budget travels in each request.
 * It is cached in the profiled cache (`PACKAGE_READ_ONLY_STATEMENT_PLACE`), beside the editor's session and never
 * answered for it, counted by `getExecutionProfileCacheStats`, opened once per key, kept by the idle sweep while
 * a call runs on it (`running`), and leaves with the sweep, with every removal that names its connection, its owner or
 * its record's key, and with the caches' teardown under the teardown's deadlines. A caller that waits with a
 * signal of its own hands it as `wait`, as `getOrCreateEditorSession` takes it.
 *
 * Each engine it cannot open one for is refused by name before any cache read or open, every refusal marked not-sent,
 * in this order:
 * 1. a package that takes no read-only execute (its record does not offer `readOnlyStatements`),
 *    `PROFILE_UNSUPPORTED_BY_PROVIDER`;
 * 2. an engine whose record does not grant agent execution (`assertStatementsReviewed`), `PROFILE_ENGINE_NOT_REVIEWED`;
 * 3. then, as for every read-only session (`openPackageEntry`): a connection with no id, a connection that is not plain
 *    data, an agent credential the record's grant does not take (`agentSessionConnection`), the read roots
 *    (`handedReadRoots` in ./read-roots: for an engine read only beneath the read roots a seed declares,
 *    `grants.readRootsRequired`, a connection that declares none, `READ_ROOTS_REQUIRED`, and roots that are not a
 *    well-formed list), and core's one ordered open check on the connection the package is handed.
 *
 * The session opens as the seed's agent credential where the connection states one (`agentSessionConnection`), so a
 * connection with two faults is refused for its agent credential before its read roots and the open check's first
 * step. Its open is handed the connection's read roots where the engine's grant requires them (`packageOpenContext`
 * in src/lib/provider-host/open-context.ts).
 *
 * An engine whose connections serve one session (`grants.servesOneSession`) gets one here as any other engine does,
 * beside the editor's session, since that class names only the session the editor's tree, monitoring and health reads
 * run on.
 *
 * A fourth refusal comes after the open and before the cache: a session whose open's refinement withdrew `readOnly`
 * from the request fields execute honours, which the record's offer, composed from the manifest, cannot show, is closed
 * under the teardown's deadlines and refused, `PROFILE_UNSUPPORTED_BY_PROVIDER`, marked not-sent; nothing is cached, so
 * the next call opens again and is refused again (`openCachedSession`).
 *
 * @throws {StudioProfileRefusal} Not-sent, for each refusal above, the fourth included, for an agent credential the
 * record's grant does not take, and for a connection that declares no read roots where the record's grant requires
 * them.
 * @throws As `getOrCreateEditorSession` throws for a provider package's record.
 */
export async function getOrCreateReadOnlyStatementSession(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<CachedSession> {
  if (!engine.offers.readOnlyStatements) {
    throw notSentRefusal(
      `The provider package of ${engine.displayName} takes no read-only execute (it does not list readOnly among the request fields it honours), so Studio opens no read-only statement session on it.`,
      "PROFILE_UNSUPPORTED_BY_PROVIDER",
    );
  }
  try {
    assertStatementsReviewed(engine.id);
  } catch (error) {
    markNotSent(error);
    throw error;
  }
  return openPackageEntry(connection, engine, execution, wait, PACKAGE_READ_ONLY_STATEMENT_PLACE);
}

/**
 * A provider package's read-only metadata session of `engine` for `connection`,
 * the cache's entry: the session agent mode's grounding walk and curated readings and MCP's
 * `inspect_schema` read a package engine on without sending a statement (`readOnlyMetadataSession` in
 * src/lib/api/editor-provider.ts, the one caller). It is opened through the package's own `open` as the editor's
 * session is (`openPackageEntry`), with the editor's checks and key, under the read-only policy that does not send the
 * model's statements, `readOnly` without `sendsStatements` (`packageOpenContext` in src/lib/provider-host/open-context.ts), so
 * the package may answer these reads less than it answers the editor, and the session takes no read-only execute.
 * It is cached in the profiled cache (`PACKAGE_READ_ONLY_METADATA_PLACE`), beside the editor's, the metadata and the
 * read-only statement sessions and never answered for any of them, counted by `getExecutionProfileCacheStats`,
 * opened once per key, kept by the idle sweep while a read runs on it (`running`), and leaves with the sweep,
 * with every removal that names its connection, its owner or its record's key, and with the caches' teardown under the
 * teardown's deadlines. A caller that waits with a signal of its own hands it as `wait`, as
 * `getOrCreateEditorSession` takes it. On a connection of either session capacity class (`sessionCapacity`) it opens
 * beside the editor's session.
 *
 * It gates no statement review, and refuses no connection for declaring no read roots, since the session is sent no
 * statement a model or a caller wrote, only the statements the engine's own dialect composed. Where the engine's grant requires read roots and the connection declares them, its open
 * is handed them as the read-only statement session's is, and roots that are not a well-formed list are refused
 * (`handedReadRoots` in ./read-roots). It opens as the seed's agent credential where the connection
 * states one, as the read-only statement session does (`agentSessionConnection`). Each connection it cannot open one
 * for is refused by name before any cache read or open, every refusal marked not-sent, as for every read-only session
 * (`openPackageEntry`), in this order: a connection with no id, a connection that is not plain data, an agent
 * credential the record's grant does not take (`agentSessionConnection`), read roots that are not a well-formed list
 * (`handedReadRoots`), and core's one ordered open check on the connection the package is handed.
 *
 * @throws {StudioProfileRefusal} Not-sent, for an agent credential the record's grant does not take.
 * @throws As `getOrCreateEditorSession` throws for a provider package's record.
 */
export async function getOrCreateReadOnlyMetadataSession(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<CachedSession> {
  return openPackageEntry(connection, engine, execution, wait, PACKAGE_READ_ONLY_METADATA_PLACE);
}

/**
 * The session of a provider package's record that `place` caches, the cache's entry: the cached one, else the open in
 * flight under its key or a new one (`openCachedSession`). A catalog's place (`packageCatalogPlace`) opens as the
 * connection naming its catalog (`catalogSessionConnection`), keyed as the connection as given. A place whose policy is
 * read-only opens as the connection `agentSessionConnection` answers, the seed's agent credential where the connection
 * states one, and every other place as the connection as given. A read-only place then reads the read roots its open would be handed (`handedReadRoots` in
 * ./read-roots), the rule `packageOpenContext` runs again at the open, so a connection it refuses reads no cache and
 * dials no tunnel. The connection the package is handed is checked next (`assertOpenableBeforeTunnel` in
 * ./open-check, which takes a tunnel that is on and not yet opened), then the statement timeout the open is handed,
 * the connection's query timeout or Studio's default (`connectionStatementTimeout` in ./statement-timeout), which
 * refuses a malformed one by name, not-sent, before the tunnel, the cache and the open. The entry is keyed by its
 * package's name and the frame `frameCacheKey` answers for the connection as given, which is the entry's frame, the
 * editor's key, and frames the tunnel's route; that frame's credentials digest frames the agent
 * credential too, so a connection that differs only in it opens an entry of its own. An entry under the key whose open
 * was handed another statement timeout is closed and opened again (`sessionUnder`).
 */
async function openPackageEntry(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait: OpenWait | undefined,
  place: PackagePlace,
): Promise<CachedSession> {
  if (!connection.id) throw refused("Connection ID is required");
  // A catalog's session opens in its catalog, keyed as the record it serves.
  const scope = place.scope;
  const inPlace =
    scope?.kind === "catalog" ? catalogSessionConnection(scope.level, connection, scope.catalog) : connection;
  // Derived from the policy itself, so no place of this cache can state a read-only policy and open as the connection's
  // own login; the library's one-shot open (`openEngineOnce`) is no place and hands the connection as given.
  const opensAs = place.execution.readOnly === true ? agentSessionConnection(engine, inPlace) : inPlace;
  // The rule the open context runs, run here too so a connection it refuses is refused before the cache and the tunnel.
  handedReadRoots(engine, opensAs, place.execution);
  // The file access posture as a definite boolean, absent read as denied: the check, the key and the open all read
  // this one, so a record whose grant refuses a denied
  // posture refuses an absent one here too. A context that is not plain data is checked as given and refused at its
  // step, since a copy of it could answer differently from the object the caller handed.
  const allowExternalFileAccess = execution.allowExternalFileAccess === true;
  const framed: EditorExecutionContext = isPlainData(execution) ? { ...execution, allowExternalFileAccess } : execution;
  assertOpenableBeforeTunnel(engine, opensAs, framed);
  // The statement timeout the package's open is handed, the connection's own or Studio's default; a malformed one is
  // refused by name here, before the tunnel, the cache and the open.
  const statementTimeoutMs = connectionStatementTimeout(connection);
  // Pure, and already passed by the check above, which refused every tunnel this would refuse.
  const tunnelDecision = decideTunnel(opensAs, engine);
  const { owner, frame, editorKey } = await packageEditorKey(connection, engine, execution);
  const key = place.key(editorKey);
  const meta: OpenMeta = {
    connectionId: connection.id,
    owner,
    frame,
    budget: packageConnectBudget(engine),
    name: sessionName(connection.id, engine),
  };
  // The open is handed the posture the check above read, so the open check `openEngine` runs reads the same one, and
  // `packageOpenContext` hands it to the package. The place adds the read-only statement policy for a read-only
  // statement session, the read-only policy for a read-only metadata session, and nothing for any other.
  const opened: ProviderExecutionContext = {
    allowExternalFileAccess,
    ...(execution.confinedAdministrator === true && { confinedAdministrator: true }),
    ...(owner !== undefined && { owner, ownerPoolMax: execution.ownerPoolMax }),
    ...place.execution,
  };
  const open = () =>
    openOnce(
      place.flights,
      key,
      meta,
      (flight) =>
        openCachedSession(connection, opensAs, engine, opened, flight, place, tunnelDecision, statementTimeoutMs),
      wait,
    );
  const entry = await sessionUnder(place.cache, key, statementTimeoutMs, open);
  if (entry.statementTimeoutMs === statementTimeoutMs) return entry;
  // A caller that joined an open under another statement timeout takes the timeout path once more, after the shared
  // open, and then opens at most once more, so no caller loops.
  return sessionUnder(place.cache, key, statementTimeoutMs, open);
}

/**
 * The editor key of `connection`'s record of `engine` for `execution`, from which every place derives its key
 * (`PackagePlace.key`): its package's name and the frame `frameCacheKey` answers for the connection as given, with the
 * owner that frame names, none for an engine granted a single-writer file, and the file-access posture as a definite
 * boolean, absent read as denied.
 */
async function packageEditorKey(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
): Promise<{ readonly owner: string | undefined; readonly frame: string; readonly editorKey: string }> {
  const owner = engine.grants.singleWriterFile ? undefined : execution.owner;
  const frame = await frameCacheKey(connection, {
    readsPosture: engine.grants.readsFileAccessPosture,
    declaredKeyFields: engine.connection.cacheKeyFields,
    fingerprintFields: engine.connection.fingerprintFields,
    allowExternalFileAccess: execution.allowExternalFileAccess === true,
    confinedAdministrator: execution.confinedAdministrator,
    owner,
  });
  return { owner, frame, editorKey: `package\u0000${servedPackage(engine).name}\u0000${frame}` };
}

/**
 * The session `cache` holds under `key` when its open was handed `statementTimeoutMs`, else `open`'s answer. An entry
 * opened under another statement timeout is torn down first (`teardownEntry`: out of the cache, then closed under the
 * teardown's deadlines, a close that failed logged by kind and code), and awaited, so the caller that tore it down
 * opens only after the old handle is closed, and the cache is read again: a saved timeout change reaches the next call
 * while the connection is open. Another caller that finds the key empty while the old close still runs may open beside it, the same window
 * `removeProvider` and the idle sweep have. A call still running on the torn-down session fails as on a removal. The
 * values compared are the resolved ones, so a connection that clears a timeout equal to Studio's default keeps its
 * session.
 */
async function sessionUnder(
  cache: Map<string, CachedSession>,
  key: string,
  statementTimeoutMs: number,
  open: () => Promise<CachedSession>,
): Promise<CachedSession> {
  const cached = cache.get(key);
  if (cached === undefined) return open();
  if (cached.statementTimeoutMs === statementTimeoutMs) {
    cached.lastUsed = Date.now();
    return cached;
  }
  await teardownEntry(cache, key, cached);
  return sessionUnder(cache, key, statementTimeoutMs, open);
}

/** A not-sent configuration error with `sentence`: nothing was opened. */
function refused(sentence: string): DatabaseConfigError {
  const error = new DatabaseConfigError(sentence);
  markNotSent(error);
  return error;
}

/**
 * The open `openPackageEntry` shares under `flight.key` for a provider package's record: it opens the session as
 * `opensAs`, the connection or the copy `agentSessionConnection` answers for a read-only session, through the one open
 * function within the engine's connect budget, with the flight's signal as the open's stop, `statementTimeoutMs`, the
 * connection's statement timeout, as the open's, and `place`'s pool, and admits it into `place`'s cache, unless a
 * removal or a cache close overtook it (`flight.signal`, or a close of the caches still running, `cacheClosesRunning`), in which case it closes what it opened under the teardown's deadlines
 * and fails as overtaken, admitting nothing. A stop of the package's open by the flight's signal fails as overtaken
 * too. Nothing is awaited between the check and the admission. A read-only statement session whose open's refinement
 * withdrew `readOnly` from execute's honours takes no read-only execute: it is closed under the teardown's deadlines
 * and refused by name, admitting nothing. Every failure is marked not-sent (`connectPhase`).
 *
 * The deadline is taken first, the open's start plus the engine's connect budget, so the SSH tunnel's
 * own open counts against it. Where `tunnelDecision` opens a tunnel, it is opened through the tunnel pool
 * (`createSSHTunnel`, pooled by connection id, bastion route, tunnel credential, pinned host key and far end), and the
 * package is opened with the copy `tunnelledConnection` makes of `opensAs`, its `host` and `port` the tunnel's local end and its far end read off the tunnel (`packageOpenContext` in
 * src/lib/provider-host/open-context.ts hands both). The pool is told exactly once how the open fared: opened
 * (`tunnelProviderOpened`) right before the admission, with nothing awaited between, and released
 * (`releaseTunnelOfUnopenedProvider`) on every other path, the forward closing once no other caller connects or is
 * served through it. A session admitted with its tunnel keeps the forward open while any cache entry of its connection
 * id is served, and the forward closes with the last one (the idle sweep and `removeProvider` close it by id).
 */
async function openCachedSession(
  connection: EngineConnection,
  opensAs: EngineConnection,
  engine: EngineRecord,
  execution: ProviderExecutionContext,
  flight: Flight<OpenMeta>,
  place: PackagePlace,
  tunnelDecision: TunnelDecision,
  statementTimeoutMs: number,
): Promise<CachedSession> {
  // A session that may write the file of an engine granted a single-writer file records it, and the stale session of
  // the same connection on the file under another key is closed before this open, leaving this open as the file's only
  // writable handle: a single-writer engine keeps ONE writable handle per file per process. A record's key changes
  // while its handle is open whenever an operator edits a seed's roles across the admin-only line while Studio runs,
  // which flips the file-access posture of an engine that reads it, or an edit changes what the key frames (the
  // fingerprint, the credentials, the read-only mode) and keeps the file. One such package shares one database per
  // file and configuration and refuses an open under another configuration while a session holds the file, and its
  // engine's former legacy provider, given a second read-write handle, checkpointed its own catalog over the file when
  // it closed and lost the first handle's committed rows. The session state on a closed handle (temporary tables, SET
  // values) goes with it. A read-only session is no writer and does neither. The record keeps the posture the session
  // opens under, which a one-shot run beside it opens under (`singleWriterFileHolder`), so the package serves that run
  // from this session's database.
  const identity =
    engine.grants.singleWriterFile && place.execution.readOnly !== true ? fileIdentity(connection) : null;
  const singleWriterFile =
    identity === null ? null : { identity, allowExternalFileAccess: execution.allowExternalFileAccess === true };
  if (singleWriterFile !== null) await closeStaleSingleWriterEntries(place.cache, flight.key, connection);
  const deadline = Date.now() + flight.meta.budget;
  let admitted: CachedSession | undefined;
  await connectPhase(async () => {
    let tunnel: TunnelInfo | null = null;
    let reported = false;
    try {
      if (tunnelDecision.open) {
        tunnel = await createSSHTunnel(connection.id, tunnelDecision.tunnel, tunnelDecision.host, tunnelDecision.port);
      }
      const effective = tunnel === null ? opensAs : tunnelledConnection(opensAs, tunnel, engine);
      let opened: OpenedPackageSession;
      try {
        opened = await openEngine(engine, {
          connection: effective,
          execution,
          purpose: "connect",
          statementTimeoutMs,
          within: { deadline, signal: flight.signal },
          ...(place.pool !== undefined && { pool: place.pool }),
          ...(place.scope?.kind === "server" && { serverLevel: true as const }),
        });
      } catch (error) {
        if (flight.signal.aborted && error === flight.signal.reason) throw new ConnectionError(OVERTAKEN_OPEN);
        throw error;
      }
      if (opened.session.readOnlyStatements && !opened.session.calls.console.execute.honours.includes("readOnly")) {
        flightsClosing.add(flight);
        await teardownSession(connection.id, opened);
        throw notSentRefusal(
          `The provider package of ${engine.displayName} withdrew readOnly from the request fields its session honours when it opened, so Studio opens no read-only statement session on it.`,
          "PROFILE_UNSUPPORTED_BY_PROVIDER",
        );
      }
      if (!flight.signal.aborted && cacheClosesRunning === 0) {
        admitted = {
          opened: { ...opened, singleWriterFile },
          engine,
          statementTimeoutMs,
          connectionId: connection.id,
          ...(flight.meta.owner !== undefined && { owner: flight.meta.owner }),
          frame: flight.meta.frame,
          lastUsed: Date.now(),
          running: 0,
          ...(place.scope !== undefined && { scope: place.scope }),
        };
        if (tunnel !== null) tunnelProviderOpened(tunnel);
        reported = true;
        place.cache.set(flight.key, admitted);
        return;
      }
      flightsClosing.add(flight);
      await teardownSession(connection.id, opened);
      throw new ConnectionError(OVERTAKEN_OPEN);
    } catch (error) {
      if (tunnel !== null && !reported) {
        await releaseTunnelOfUnopenedProvider(tunnel, connection.id, connectionTextScrub(connection, undefined, "any"));
      }
      throw error;
    }
  });
  startIdleSweep();
  return admitted as CachedSession;
}

/**
 * Opens `engine` for `connection` once, never cached, for the runs of `withOneShotSession`, Test Connection and the
 * listing of a typed connection's names, and for the published library's own session
 * (`sessionBackedProvider` in src/lib/provider-host/session-backed-provider.ts): the one open function, which runs the
 * one ordered open check first, with the open's deadline and the signal that stops it, `within`, the caller's own, and
 * the statement timeout the caller states, `statementTimeoutMs` (`EngineOpen.statementTimeoutMs`): those runs'
 * own, the library's the connection's. `serverLevel` (`EngineOpen.serverLevel`) is stated only by a run of
 * `withOneShotSession` (src/lib/api/one-shot-session.ts) that opens the server's own session. It answers the package's
 * connected session, its open handed that statement timeout, and a session the package answers after the stop is
 * closed by the host core. Every failure is marked not-sent (`buildPhase`): nothing was sent.
 *
 * @throws {DatabaseConfigError} Not-sent, when the open check refuses the connection, or when it names a local file
 *   core does not admit (`packageOpenContext` in src/lib/provider-host/open-context.ts).
 * @throws The package's error by reference, marked not-sent; a stop answers the signal's reason.
 */
export async function openEngineOnce(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: ProviderExecutionContext,
  within: { readonly deadline: number; readonly signal: AbortSignal },
  statementTimeoutMs?: number,
  serverLevel?: true,
): Promise<OpenedPackageSession> {
  return await buildPhase(() =>
    openEngine(engine, {
      connection,
      execution,
      purpose: "connect",
      within,
      ...(statementTimeoutMs !== undefined && { statementTimeoutMs }),
      ...(serverLevel === true && { serverLevel }),
    }),
  );
}

// ============================================================================
// The agent credential of a read-only session (#328)
// ============================================================================

/**
 * Resolves the optional least-privilege agent credential from the connection.
 * `agentPassword` is used as written: a seed delivers it as plaintext or a
 * resolved reference, and a value sealed by the server store opens only in
 * that store, for the record and field it was sealed for, so none is opened
 * here. Fail closed on every misconfiguration:
 *
 * - both fields absent → null (the profile runs under the connection's own
 *   credentials, still on a read-only statement path under a declared
 *   boundary: the engine's own read-only session, or on a cluster API Studio's
 *   request allowlist with the connection token's RBAC);
 * - only one field present → deny, unless the engine's granted
 *   `policy.agentCredentialForm` is a secret-only form, `"token"` or
 *   `"service-account-key"`, and the field is `agentPassword`: that engine
 *   takes the agent's bearer token or service-account key alone, and refuses
 *   an `agentUser` beside it. A half-configured credential must not silently
 *   degrade to the more privileged default. The form is decided by
 *   `assertAgentCredentialForm` once the provider is built and before it
 *   connects; this function only reads what the fields hold;
 * - a password shaped like a storage envelope (`isEnvelopeClaim`) → deny,
 *   without opening it and never as a plaintext fallback;
 * - combined with a connection string → deny: buildPoolConfig ignores
 *   user/password fields when a connection string is present, so the
 *   credential would be silently dropped and the agent would run as the more
 *   privileged embedded user.
 */
function resolveAgentCredential(connection: AgentCredentialFields): { user?: string; password?: string } | null {
  const { agentUser, agentPassword } = connection;
  if (agentUser === undefined && agentPassword === undefined) return null;
  if (connection.connectionString) {
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures an agent credential alongside a connection string; the credential cannot be applied, so acquisition is refused`,
      "AGENT_CREDENTIAL_WITH_CONNECTION_STRING",
    );
  }
  if (!agentPassword) return { user: agentUser };
  if (isEnvelopeClaim(agentPassword)) {
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures an agent credential that cannot be resolved`,
      "AGENT_CREDENTIAL_UNRESOLVABLE",
    );
  }
  return { user: agentUser, password: agentPassword };
}

/**
 * Refuses an agent credential in a form the engine does not take, before the provider connects. The forms are
 * `AgentCredentialForm` in `src/lib/db/types.ts`: null takes `agentUser` and `agentPassword` together, `"token"`
 * and `"service-account-key"` take `agentPassword` alone, `"dedicated-user"` takes both with a user other than the
 * connection's own, and `"none"` takes nothing. The form is the engine's record's `grants.agentCredentialForm`,
 * Studio's grant of the claim, never the package's own declaration of it. `password` is the agent secret
 * `resolveAgentCredential` resolved, never echoed.
 */
function assertAgentCredentialForm(
  engine: EngineRecord,
  connection: AgentCredentialFields,
  password: string | undefined,
): void {
  const { agentUser, agentPassword } = connection;
  const form = engine.grants.agentCredentialForm;
  if (form === "none") {
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures an agent credential, and this engine takes none: it has no user for the agent to sign in as, so clear the agent user and password`,
      "AGENT_CREDENTIAL_UNRESOLVABLE",
    );
  }
  const secretOnly = form === "token" || form === "service-account-key";
  if (secretOnly) {
    const secret = form === "token" ? "token" : "service-account key";
    if (agentUser !== undefined) {
      throw new StudioProfileRefusal(
        `Connection "${connection.id}" configures an agent user, and this engine takes the agent's ${secret} alone: clear the agent user`,
        "AGENT_CREDENTIAL_UNRESOLVABLE",
      );
    }
    if (!agentPassword) {
      throw new StudioProfileRefusal(
        `Connection "${connection.id}" configures an incomplete agent credential: this engine takes the agent's ${secret} alone, and it is empty`,
        "AGENT_CREDENTIAL_UNRESOLVABLE",
      );
    }
  } else if (!agentPassword || !agentUser) {
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures an incomplete agent credential (user and password are both required)`,
      "AGENT_CREDENTIAL_UNRESOLVABLE",
    );
  }
  if (form === "service-account-key" && !isServiceAccountKey(password)) {
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures an agent password that is not a service-account key, and this engine takes only a service-account key, whose access scope Studio requests itself`,
      "AGENT_CREDENTIAL_UNRESOLVABLE",
    );
  }
  if (form === "dedicated-user" && sameUser(agentUser, connection.user)) {
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures the connection's own user as the agent user, and this engine takes only an agent user of its own: name a dedicated agent user`,
      "AGENT_CREDENTIAL_UNRESOLVABLE",
    );
  }
}

/**
 * Refuses an agent user on an engine that refuses a user name (its record's `connection.refused`): without this the
 * agent would sign in with its password alone and the agent user would be dropped with no error. It runs after
 * `assertAgentCredentialForm`, whose sentence answers first on an engine that takes the agent's token alone. It names
 * no type id: the declaration is the record's.
 */
function assertAgentUserTaken(
  engine: EngineRecord,
  connection: AgentCredentialFields,
  credential: { readonly user?: string },
): void {
  if (credential.user === undefined || !("user" in engine.connection.refused)) return;
  throw new StudioProfileRefusal(
    `Connection "${connection.id}" configures an agent user, and this engine takes no user name: clear the agent user`,
    "AGENT_CREDENTIAL_UNRESOLVABLE",
  );
}

/**
 * The fields of a connection the agent credential's rules read (`resolveAgentCredential`, `assertAgentCredentialForm`,
 * `assertAgentUserTaken`).
 */
type AgentCredentialFields = Pick<EngineConnection, "id" | "user" | "connectionString" | "agentUser" | "agentPassword">;

/**
 * Refuses a half of the agent credential that a provider package's engine declares no field for:
 * a package is handed only the fields its declaration names
 * (`packageOpenContext` in src/lib/provider-host/open-context.ts), so a half with no field to go in would be dropped
 * and the session would open with whatever else the connection carries, so a package's read-only session refuses it
 * by name, naming the field and never a value. Runs after `assertAgentUserTaken`, whose sentence
 * answers first for an engine that refuses a user name.
 *
 * @throws {StudioProfileRefusal} `AGENT_CREDENTIAL_UNRESOLVABLE`, naming the first field, `password` then `user`, that
 * the credential holds a value for and the declaration does not name.
 */
function assertAgentCredentialFieldsDeclared(
  engine: EngineRecord,
  connection: AgentCredentialFields,
  credential: { readonly user?: string; readonly password?: string },
): void {
  for (const field of ["password", "user"] as const) {
    if (credential[field] === undefined || engine.connection.fields.includes(field)) continue;
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" configures an agent credential, and this engine's provider package declares no ${field} field to receive the agent's ${field}, so no session opens as the agent: clear the agent credential`,
      "AGENT_CREDENTIAL_UNRESOLVABLE",
    );
  }
}

/**
 * The connection a provider package's read-only session of `engine` opens with:
 * `connection` itself where it states no agent credential, else a copy whose `password`,
 * and `user` where the credential holds one, are the seed's agent credential in place of the connection's own. Read by
 * `openPackageEntry` for every place whose policy is read-only, the read-only statement session and the read-only
 * metadata session, and for no other, so the editor's sessions and the one-shot runs open as the connection's own login.
 * The library's one-shot open (`openEngineOnce`, which `createDatabaseProvider` of src/exports/providers.ts reaches
 * through the session-backed provider) reads none of it: an embedder's connection is handed as given under whatever
 * policy the embedder states.
 *
 * The rules are read from the record: the connection is held to plain data first,
 * since a copy of anything else could answer differently from what the rules read (`assertConnectionIsPlainData`);
 * then the credential is resolved (`resolveAgentCredential`: one beside a connection string, and a password shaped
 * like a storage envelope, are refused), held to the form the record's grant takes (`assertAgentCredentialForm`), to a
 * user name the engine takes (`assertAgentUserTaken`), and to a field the engine's declaration names for each half
 * (`assertAgentCredentialFieldsDeclared`). The copy keeps the agent credential's own fields, which no package is handed
 * (`packageOpenContext` hands only declared fields).
 *
 * Every refusal is marked not-sent and thrown before the entry's key is framed, before any tunnel opens and before
 * core's open check, so it names no value the open check would have read.
 *
 * @throws {DatabaseConfigError} Not-sent, for a connection that is not plain data.
 * @throws {StudioProfileRefusal} Not-sent, `AGENT_CREDENTIAL_WITH_CONNECTION_STRING` or
 * `AGENT_CREDENTIAL_UNRESOLVABLE`, for an agent credential the rules above refuse.
 */
function agentSessionConnection(engine: EngineRecord, connection: EngineConnection): EngineConnection {
  try {
    assertConnectionIsPlainData(connection);
    const credential = resolveAgentCredential(connection);
    if (credential === null) return connection;
    assertAgentCredentialForm(engine, connection, credential.password);
    assertAgentUserTaken(engine, connection, credential);
    assertAgentCredentialFieldsDeclared(engine, connection, credential);
    return {
      ...connection,
      ...(credential.user === undefined ? {} : { user: credential.user }),
      ...(credential.password === undefined ? {} : { password: credential.password }),
    };
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}

/** A service-account key JSON, the one Google credential whose token Studio mints itself, at the scope it asks for. */
function isServiceAccountKey(secret: string | undefined): boolean {
  try {
    const parsed: unknown = JSON.parse(secret ?? "");
    return typeof parsed === "object" && parsed !== null && (parsed as { type?: unknown }).type === "service_account";
  } catch {
    return false;
  }
}

/**
 * Whether two user names name one user, compared without case or surrounding space: wider than any one engine's own
 * folding, so a name the engine would fold onto the connection's own user is refused, fail closed.
 */
function sameUser(agentUser: string | undefined, user: string | undefined): boolean {
  return agentUser?.trim().toLowerCase() === user?.trim().toLowerCase();
}

/**
 * Remove the cached sessions of `connectionId` and close them, from the editor cache, the read-only cache and the
 * metadata cache alike: a deleted or re-credentialed connection must not leave a stale agent session running under the
 * old configuration. The scope decides which entries of the connection go, and no scope ever reaches another
 * connection's:
 *
 * - Without a scope, every entry of the connection in every cache, and then its SSH tunnel, as before owners existed.
 * - With an owner scope, every entry of any cache opened for `scope.owner`, and no other. Under governance every
 *   user's providers are their own (docs/GOVERNANCE.md#per-user-providers), so one user's disconnect must not tear down
 *   another user's pool, session state or transaction. An engine that keeps one handle per file records no owner on it
 *   (`providerOwner`), so its one handle, which every owner shares, is left to the removal without a scope.
 * - With a key scope, every entry whose frame is `scope.key`, which {@link editorCacheKey} answers for one record of the
 *   connection: the entry the editor cache holds under that key, the entries the read-only cache holds under that key
 *   with a frame carried onto it (`withProfile`), the record's own read-only sessions, and the entry the metadata cache
 *   holds under that key with the metadata frame, the record's own metadata session.
 *   No other entry goes: one opened with another record of the same id, or under another file-access
 *   posture, is cached under another key. Without governance every caller of a connection shares its provider, so a disconnect may remove only
 *   what the caller's own record names (docs/SECURITY_CONTROLS.md, control 0.9). The key frames the server and the credentials, so
 *   naming a connection id reaches nothing.
 *
 * The SSH tunnel serves every entry of the connection, so a scoped removal closes it only once no entry of any cache
 * still serves the connection, as the idle sweep does. A scope that names neither an owner nor a key as a string, or
 * names both, is refused before anything is removed: matching on a missing owner would remove the entries every caller
 * shares.
 *
 * Every entry is torn down (`teardownEntry`): each leaves the cache first and its session's close is cut at the close
 * deadline, so the removal of a user's providers, which the governance loader asks for when a grant is taken away or
 * changed (`src/lib/db/owner-removal.ts`), ends within 10 s. They are torn down at once, and before the tunnel goes.
 *
 * An open still in flight that the scope names, by its connection, its owner or its key as the entries are named, is
 * overtaken: once it has connected it closes the session it opened and admits
 * nothing, and its callers are answered a not-sent `ConnectionError` saying the connection was closed while it was
 * opening. A removal states that what it names must not stay open, so an open it overtook is not admitted after it.
 * The removal does not wait for such an open; it closes itself.
 */
export async function removeProvider(
  connectionId: string,
  scope?: { owner: string; key?: never } | { key: string; owner?: never },
): Promise<void> {
  const owner: unknown = scope?.owner;
  const scopedKey: unknown = scope?.key;
  const byKey = typeof scopedKey === "string" && owner === undefined;
  if (scope !== undefined && !byKey && !(typeof owner === "string" && scopedKey === undefined)) {
    throw new DatabaseConfigError(
      "removeProvider takes a scope only with the owner whose providers it removes or the cache key of the record whose providers it removes, as a string, and never with both.",
    );
  }
  // A key scope names every entry and open of the record by its frame, the record's editor key: its writable entry, its
  // profiled entries and its metadata session alike.
  const removes = (entry: { connectionId: string; owner?: string; frame: string }): boolean =>
    entry.connectionId === connectionId &&
    (scope === undefined || (byKey ? entry.frame === scopedKey : entry.owner === owner));
  const teardowns: Promise<boolean>[] = [];

  // An open in flight the scope names is overtaken first: it closes what it opens and admits nothing
  // (`openCachedSession`), so a removal is never undone by an open that was still connecting when it ran.
  for (const flights of [editorFlights, profiledFlights, metadataFlights]) {
    discardFlights(flights, (flight) => removes(flight.meta), "removeProvider");
  }

  // A connection can hold more than one entry in a cache, one per distinct server-and-credentials it was opened with,
  // so this removes every entry serving it, each torn down beside the others.
  for (const cache of [providerCache, profiledProviderCache, metadataProviderCache]) {
    for (const [key, entry] of cache) {
      if (removes(entry)) teardowns.push(teardownEntry(cache, key, entry));
    }
  }
  await Promise.all(teardowns);

  // The entries the scope left, another owner's or another record's, keep the tunnel they reach the connection through.
  if (scope !== undefined && connectionStillServed(connectionId)) return;

  // Close SSH tunnel if exists
  try {
    await closeSSHTunnel(connectionId);
  } catch (error) {
    logger.warn(`Error closing SSH tunnel for ${sanitize(connectionId)}`, { connectionId, error: String(error) });
  }
}

// Every copy of this module a process loads registers its owner-scoped removal, because the governance loader runs in
// another Next.js bundle than the route handlers that fill these caches (src/lib/db/owner-removal.ts).
registerOwnerRemoval(removeProvider);

/**
 * Waits for an open a cache close overtook at most the teardown's close deadline, and answers its name when it was
 * still opening at the cut, logged with the state it was in, or null once it settled. An overtaken open closes what it
 * opened itself (`openCachedSession`), so one still connecting at the cut closes later, if its connect ever
 * answers, and one that connected and is still closing at the cut is cut by its own close deadline.
 */
async function overtakenOpenStillOpening(overtaken: DiscardedFlight<OpenMeta>): Promise<string | null> {
  if ((await settleWithin(overtaken.settled, TEARDOWN_CLOSE_MS)).state === "done") return null;
  const { connectionId: id, name } = overtaken.flight.meta;
  const opening = `[DB] The open of ${sanitize(id)} was still`;
  const cut = `when the caches closed, after ${TEARDOWN_CLOSE_MS} ms`;
  logger.warn(
    flightsClosing.has(overtaken.flight)
      ? `${opening} closing the provider it opened ${cut}; its close is cut at its own deadline.`
      : `${opening} connecting ${cut}; it closes itself if its connect answers.`,
    { connectionId: id },
  );
  return name;
}

/**
 * Closes every cached session (editor, read-only and metadata), all at once, and answers the names (`sessionName`) of
 * those that did not close completely: one whose close failed or was cut, and an open in flight still connecting at the
 * close deadline. Every entry, owned (docs/GOVERNANCE.md#per-user-providers) or shared alike, is torn down
 * (`teardownEntry`): its entry leaves the cache and it is closed within 10 s with no rollback step, so the close ends
 * whatever the databases do. A close that fails is logged by its connection,
 * kind and code (`teardownSession`). Every open in flight, one its own deadline ended that is
 * still connecting included, is overtaken first, so none is admitted after the caches closed, and each is
 * waited for at most the teardown's close deadline. An open
 * that starts while the close runs and settles before it ended is overtaken alike (`cacheClosesRunning`): it closes
 * what it opened and admits nothing, so no provider is left in a cache, or dropped from one without a close, when the
 * close answers.
 */
async function closeCaches(): Promise<string[]> {
  cacheClosesRunning += 1;
  try {
    return await closeEveryProvider();
  } finally {
    cacheClosesRunning -= 1;
  }
}

/**
 * The body of `closeCaches`, which runs it with every open that settles meanwhile overtaken. Each entry leaves its cache
 * when its teardown starts, and no open is admitted until the close ended, so the caches are empty when it answers.
 */
async function closeEveryProvider(): Promise<string[]> {
  // Stop idle sweep
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  const closes: Promise<string | null>[] = [
    ...discardFlights(editorFlights, () => true, "closeCaches"),
    ...discardFlights(profiledFlights, () => true, "closeCaches"),
    ...discardFlights(metadataFlights, () => true, "closeCaches"),
  ].map(overtakenOpenStillOpening);
  /** Answers the entry's name when its close did not complete, so the caller lists it, and null when it did. */
  const notClosed = (entry: CachedSession) => (closed: boolean) =>
    closed ? null : sessionName(entry.connectionId, entry.engine);

  for (const cache of [providerCache, profiledProviderCache, metadataProviderCache]) {
    for (const [key, entry] of cache) {
      closes.push(teardownEntry(cache, key, entry).then(notClosed(entry)));
    }
  }

  return (await Promise.all(closes)).filter((id): id is string => id !== null);
}

/**
 * Clear all cached providers and sessions (shared, execution-profile and metadata), all at once (`closeCaches`), within
 * 15 s. An entry whose close fails or is cut is logged, and the clear still resolves.
 * At a shutdown Studio's handler owns, the handler (src/lib/shutdown-handler.ts) closes the caches through the shutdown
 * registry, where each copy of this module registers `closeCachesAtShutdown` below; importing this module adds no
 * process listener, so an embedder of the package that wants its pools closed on a signal calls this from its own
 * handler.
 */
export async function clearProviderCache(): Promise<void> {
  await closeCaches();
}

/**
 * The close each copy of this module registers for the shutdown: `closeCaches`, rejecting with the names of the
 * sessions that did not close completely, each as `<connection id> (<package> <version>)`, so the shutdown counts them as
 * a failed close and does not exit with 0.
 */
async function closeCachesAtShutdown(): Promise<void> {
  const unclosed = await closeCaches();
  if (unclosed.length > 0) throw new Error(`Providers not closed: ${unclosed.join(", ")}`);
}

// Every copy of this module a process loads registers the close of its own caches, as it registers its owner-scoped
// removal above: the shutdown handler lives in the instrumentation bundle and reaches the route handlers' copies only
// through this registry (src/lib/shutdown.ts).
onProviderCacheClose(closeCachesAtShutdown);

/**
 * The editor cache's statistics: how many entries it holds, a provider package's sessions among them, and the
 * connections they serve.
 */
export function getProviderCacheStats(): { size: number; connections: string[] } {
  return {
    size: providerCache.size,
    // The ids, never the keys: a key is a digest, and this is observability for
    // "which connections are open".
    connections: Array.from(providerCache.values(), (entry) => entry.connectionId),
  };
}

/**
 * Execution-profile cache statistics (observability for the isolation
 * invariant: an agent's sessions must never appear in getProviderCacheStats): the provider packages' read-only
 * statement sessions (`getOrCreateReadOnlyStatementSession`) it holds, and the connections they serve.
 */
export function getExecutionProfileCacheStats(): { size: number; connections: string[] } {
  return {
    size: profiledProviderCache.size,
    connections: Array.from(profiledProviderCache.values(), (entry) => entry.connectionId),
  };
}
