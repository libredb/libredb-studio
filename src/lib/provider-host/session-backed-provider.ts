/**
 * The published library's session-backed providers: what the providers entry's `createDatabaseProvider` and
 * `getOrCreateProvider` (./library-admission, exported by src/exports/providers.ts) answer for an engine a provider
 * package serves. Each is an object of the published `DatabaseProvider` shape (src/lib/db/types.ts) whose members read
 * one session through a hold (`SessionHold`): `createDatabaseProvider`'s holds ONE session of its own, built and not
 * connected, so the caller owns it, connects it and disconnects it; `getOrCreateProvider`'s reads the factory's cached
 * session of the connection, connected.
 *
 * `sessionBackedProvider(connection, engine, execution)`, under Node:
 * 1. refuses an `execution` of `readOnly` with `sendsStatements` for an engine whose record does not offer
 *    `readOnlyStatements`, `FacetNotOfferedError` naming `console.execute`, not-sent, since its package's execute takes
 *    no read-only request and its `queryReadOnly` would be absent;
 * 2. runs the one ordered open check for the connection and `execution`, purpose connect (`assertOpenable` in
 *    src/lib/db/open-check.ts), then reads the connection's statement timeout (`connectionStatementTimeout` in
 *    src/lib/db/statement-timeout.ts), every refusal marked not-sent, so a connection that can never open, or whose
 *    query timeout is no whole number of milliseconds, is refused when the provider is built, as the factory refuses
 *    it;
 * 3. installs the host core once from the `library` composition root (`installHostCoreOf` in ./instance), built only
 *    when none is installed and never at import, so a host that builds no such provider builds and installs none. A
 *    core another root installed first, Studio's server or a test's, is refused by name (`HostCoreBootOrderError`) and
 *    nothing is built; a second library instance, or the other module format's copy, keeps the installed core;
 * 4. answers the provider, frozen.
 *
 * Its `connect()` opens the session through the factory's one-shot open of any record (`openEngineOnce` in
 * src/lib/db/factory.ts), the one open function, under the engine's connect budget (`packageConnectBudget`), handed
 * that statement timeout; the
 * execution context reaches the package's open context (`packageOpenContext` in ./open-context), so `readOnly` with
 * `sendsStatements` opens a read-only statement session, `readOnly` alone a read-only session, and the file-access
 * posture, the owner and its pool share are handed as the open context states them. A second call while connected, or
 * while an open is in flight, answers that open. A failed open is answered as the open's failure, not-sent, and the
 * provider stays unconnected; an open the connect budget ended is answered as Studio's own wait, the factory's
 * `StudioTimeoutRefusal` naming the budget (`openDeadlineSentence` in src/lib/db/connect-budget.ts), not-sent, as Test
 * Connection and the factory's cached opens answer it, and logged as no failure of the package's. `disconnect()`
 * closes the session once under the teardown's deadlines (`teardownContractSession`), which never rejects: a close that
 * failed or was cut is logged by kind and code, as Test Connection logs it, never its text. A `disconnect()` while an
 * open is in flight overtakes it, as a removal overtakes the factory's opens: it stops the open through
 * the open's signal and resolves once the open settled; a session the package answers afterwards is closed (by the host
 * core when the stop reached the open first, by this provider when the answer did), and every waiting `connect()` is
 * refused with a `ConnectionError` naming the disconnect, not-sent. `ProviderOptions` are not read: a provider package's open reads none (the pool
 * is core's, TLS is the connection's `ssl`, the statement timeout the connection's `queryTimeout`, which the open is
 * handed too).
 *
 * Each member reads through the caller facade Studio's route of that call reads through, on a target of the
 * provider's one session (`TargetEntry` in src/lib/api/session-target.ts), so what a facade answers a route it
 * answers here: `query` through `runEditorQuery`, the first result's page as the query route answers it, under the
 * host's page, its `queryId` sent as the run id; `cancelQuery` through `cancelEditorRun`, as `POST /api/db/cancel`
 * cancels, so the package's `console.cancel` is sent the run id `query` sent; `queryReadOnly` through `runReadOnlyExecute`; the tree reads through `objectTree`; `readObjectSource`
 * through `objectSource`; `scanKeysPage` through `keyScanPage`; `getHealth`, `getMonitoringData` and each panel
 * member through `providerMonitoring`; `runMaintenance` and `previewMaintenance` through `providerMaintenance`.
 * `query` and `queryReadOnly` answer no text of a JSON document (`QueryResult.jsonTexts`): a host may mask or drop a cell
 * of the rows it is answered, and the text is that cell as the engine sent it.
 * `getCapabilities` answers what `POST /api/db/provider-meta` answers: for the record before any open (`recordCapabilities`
 * of its declared model, calls and maintenance), and while a session is held, with that session's own run controls
 * (`sessionRunControls`), since its open may withdraw `console.cancel` or state that it runs on the host's thread; `getLabels` the record's declared labels, `engineUser` the engine user the
 * open answered, and `testConnectionWarnings` the cautions it answered (`packageCautions` in src/lib/api/test-connection.ts), read once
 * per open, so a refused list is logged once, as Test Connection logs it, then the cautions of the package's Test
 * Connection check (`packageCheckCautions`), run on each call, since a host calls it for each test a user asks for,
 * under the check's own bound, its failure answered as Studio's caution and never a rejection. `prepareQuery` answers what the query route's
 * page writer prepares: on an engine whose record states that Studio writes its pages (`EngineRecord.paging`), the
 * host's writer (`prepareHostPage` in src/lib/db/host-paging.ts), so a host that prepares a page and sends its query
 * runs the page it asked for, which `query` sends as written; on any other, the statement as written, `wasLimited`
 * false, since the session is sent the page and applies it or not.
 *
 * An optional member of the published shape is present exactly where the session's declared calls offer its call:
 * `readObjectSource` where they offer `objects.source`, `scanKeysPage` `objects.keyScan`, `previewMaintenance`
 * `maintenance.preview`, `cancelQuery` `console.cancel`, so a check for `cancelQuery` answers
 * what `getCapabilities` answers before an open (a held session whose open withdrew the cancel keeps the member, which
 * then refuses, while `getCapabilities` answers `supportsQueryCancel` false), `queryReadOnly` where the record offers `readOnlyStatements`, and `testConnectionWarnings`
 * where it offers `testCautions`. A required member whose call the session does not offer is refused before the
 * package is called, `FacetNotOfferedError` naming the call, not-sent. No member backed by no contract call is present
 * (`connectWarnings`, `hasRunsInFlight`, the agent's readings, `endOpenQueryTransaction`, `inventoryNeedsConfiguration`
 * and `forCatalog`). The object edits (`buildObjectEdit`, `applyObjectEdit`) are not present either, even where the
 * session offers `objects.edit`: the plan's seal and the Studio session it names, read-only mode and the compare of
 * the part's current text before an apply are decisions of the edit routes (`POST /api/db/objects/edit-plan` and
 * `/edit-apply`), which a host with no Studio session and no sealing key cannot make.
 *
 * Named refusals: a member that reads the session before `connect()` answers the base provider's
 * `DatabaseConfigError` "Provider is not connected. Call connect() first.", not-sent; `queryReadOnly` on a provider
 * not built as a read-only statement session answers Studio's `QueryError` sentence (`NOT_READ_ONLY`), not-sent;
 * `getLabels` of an engine that declares no labels answers `PackageEngineUnsupportedError`; `scanKeysPage` with a
 * numbered database answers `FacetNotOfferedError`, not-sent, where the engine's key scan shape states no
 * `database: "numbered"`, and hands the number to the package on its request where it states one;
 * `cancelQuery` on a held session whose open withdrew `console.cancel` answers `FacetNotOfferedError` naming the cancel,
 * not-sent, as `POST /api/db/cancel` refuses it;
 * `runMaintenance` of an operation the record's maintenance does not list answers `FacetNotOfferedError` naming it,
 * not-sent, before any maintenance session is asked for, as `POST /api/db/maintenance` refuses it
 * (`assertMaintenanceOffered`); a `scanKeysPage` cursor outside the spelling the engine's key scan shape states, a
 * count outside the batch sizes it declares, a level other than `true` or asked of a shape that states no levels, or a
 * database that is no non-negative integer, answers a `QueryError` in the key scan route's words
 * (`keyScanCursorRefusal`, `keyScanCountRefusal`, `keyScanLevelRefusal` and `keyScanDatabaseRefusal` in
 * src/lib/api/key-scan.ts), and a
 * `describeObjects` limit that is no positive whole
 * number one in the same words, each not-sent, before the facade, so the caller's value is never Studio's defect. A
 * level asked of a shape that states levels is handed to the package.
 * What is not read: `query`'s scope (the host mints and ends each run's scope itself), the tree reads'
 * billed-read allowance, which only the agent hands, and `readObjectSource`'s part limit.
 *
 * Failures are answered as the routes answer them: a package's own failure, a host defect among them, by the record's
 * grant (`packageFailureAnswer` in src/lib/api/package-errors.ts, through `packageAnswers` for the monitoring and
 * maintenance facades), an open's not-sent; a tree, source or key scan failure only where the session's own read
 * raised it (`recordingRaised`), any other being Studio's own. Then every failure whose text holds a credential of the
 * connection is replaced by the withheld error (`withholdProviderError`), so no member answers a server's words that
 * carry one. The error a failed open is answered with where the package's own open raised it, whatever its class, is
 * recorded as the package's own (`isProviderPackageOpenFailure` in ./package-open-failures.ts, which the providers entry
 * publishes), and Studio's own answer of an open is not. A sentence a package writes in a success answer, a count's
 * `unavailable` or `sampledFrom`, a description's `indexes.unavailable`, a batch's `truncated.reason`, a source part's
 * reasons, a key page's reasons, the overview's `tableCountSampledFrom`, the performance panel's `cacheHitAdvice`, a
 * dashboard's `errors` and a maintenance run's or preview's sentences, reaches the host as the route of that call
 * answers it, under the record's grant of its words (`ProviderWords` in src/lib/db/operations/provider-text.ts): through
 * core's scrub where it is granted, and as Studio's sentence, the words logged once, where it is not. Log lines name
 * the route `library/<member>`.
 *
 * `cachedSessionBackedProvider(connection, engine, execution, wait)`, under Node:
 * 1. refuses an `execution` that names `readOnly` (`CACHED_READ_ONLY`), `DatabaseConfigError`, not-sent, before anything is opened: the editor cache holds writable sessions only;
 * 2. installs the host core from the `library` composition root, as step 3 above, before it acquires the session, so a
 *    core another root installed is refused before any cache entry is read or opened;
 * 3. acquires the editor cache's session of the connection (`getOrCreateEditorSession` in src/lib/db/factory.ts), the
 *    one open per key under the engine's connect budget, through the tunnel pool where the connection's
 *    tunnel is on: the factory's open check of the record and `execution` (`assertOpenableBeforeTunnel`), the key and
 *    the tunnel are its. `wait` ends the caller's wait with its own reason, by reference, and the open goes on and
 *    admits itself. A failed acquisition is answered as the open's failure (`packageFailureAnswer`), not-sent, its
 *    credentials withheld, the overtaken open's `ConnectionError` and the deadline's `StudioTimeoutRefusal` as Studio's
 *    own;
 * 4. answers the provider, frozen, connected.
 *
 * Every caller whose connection frames the same key reads the one session, and each call answers a provider object of
 * its own, holding its caller's connection, so a caller's statement timeout reaches its own statements. The provider
 * holds the session while it is the cache's entry of its key, read before every member: the idle sweep, which keeps a
 * session a member runs on, `removeProvider` and `clearProviderCache` close it as they close any entry, and the
 * provider then answers not connected. `disconnect()` closes the session for every holder through the key-scoped
 * removal (`removeProvider` with the frame of the entry the provider holds), which takes it out of the cache and closes
 * the connection's pooled SSH tunnel once nothing else serves the connection; it runs only while the provider's own
 * entry is the cache's, so a provider whose session already left never closes a session another caller acquired since.
 * A `disconnect()` while the provider's own `connect()` is in flight overtakes it, as a removal overtakes the factory's
 * opens: an open registered under the key of the entry the provider held last is stopped at once, the
 * entry the acquisition answers afterwards, opened by it or held by another caller, is removed as above, and every
 * waiting `connect()` is refused with a `ConnectionError`, not-sent, so nothing it acquired is left open. `connect()` on
 * a provider whose session left the cache acquires the cache's session again, under the key the caller's connection
 * frames when it is called, so a connection whose framed fields the host changed, a rotated password among them, is
 * read and disconnected by its new key; failures are answered as step 3 answers them, and it does nothing while the
 * session is held; no member acquires by itself. `validate()` runs the cached open's check.
 * `queryReadOnly`, where the record offers `readOnlyStatements`, answers Studio's `QueryError` sentence, not-sent, since the cached session is no read-only statement session. `ProviderOptions` are not read.
 *
 * Like the factory's one-shot tunnel, the providers hold no Studio session, listing or review: the embedder's code is the
 * caller. `createDatabaseProvider`'s is in no cache, so no profile, owner removal or idle sweep applies to it. Nothing
 * in Studio's server imports this module.
 */
import type { KeyScanRequest } from "@libredb/provider-sdk/calls";
import { callDeadline } from "@/lib/provider-host/core/call-deadline";
import { callStudioVersion } from "@/lib/app-version";
import { cancelEditorRun, runEditorQuery } from "@/lib/api/editor-query";
import { assertObjectProfileOffered, objectProfile } from "@/lib/api/object-profile";
import { withoutJsonTexts } from "@/lib/api/json-texts";
import { type ObjectTree, objectTree } from "@/lib/api/object-tree";
import { objectSource } from "@/lib/api/object-source";
import {
  keyScanCountRefusal,
  keyScanCursorRefusal,
  keyScanDatabaseRefusal,
  keyScanLevelRefusal,
  keyScanPage,
} from "@/lib/api/key-scan";
import {
  isPackageFailure,
  type PackageCall,
  packageAnswers,
  packageFailureAnswer,
  packageOpenFailureAnswer,
} from "@/lib/api/package-errors";
import { type ProviderMaintenance, providerMaintenance } from "@/lib/api/provider-maintenance";
import { type ProviderMonitoring, providerMonitoring } from "@/lib/api/provider-monitoring";
import { runReadOnlyExecute } from "@/lib/api/read-only-execute";
import {
  entryConsoleTarget,
  entryMonitoringTarget,
  entryReadOnlyTarget,
  entrySourceTarget,
  entryTreeTarget,
  type ObjectRead,
  packageMaintenanceOpening,
  recordingRaised,
  type SessionTarget,
  type TargetEntry,
} from "@/lib/api/session-target";
import { packageCautions, packageCheckCautions, studioCautionOnce } from "@/lib/api/test-connection";
import { recordCapabilities, sessionRunControls, withSessionRunControls } from "@/lib/db/client-capabilities";
import { errorCode, errorKind } from "@/lib/db/error-record";
import {
  buildPhase,
  ConnectionError,
  DatabaseConfigError,
  FacetNotOfferedError,
  markNotSent,
  PackageEngineUnsupportedError,
  QueryError,
  StudioTimeoutRefusal,
} from "@/lib/db/errors";
import { openDeadlineSentence } from "@/lib/db/connect-budget";
import { connectionStatementTimeout } from "@/lib/db/statement-timeout";
import { assertMaintenanceOffered } from "@/lib/db/engine-facets/maintenance";
import { prepareHostPage } from "@/lib/db/host-paging";
import {
  type CachedSession,
  findCachedEditorEntry,
  getOrCreateEditorSession,
  openEngineOnce,
  removeProvider,
} from "@/lib/db/factory";
import { assertOpenable, assertOpenableBeforeTunnel } from "@/lib/db/open-check";
import type { QueryCancelProvider } from "@/lib/db/query-cancel";
import {
  providerSentence,
  type ProviderTextScrub,
  type ProviderWords,
  providerTextScrub,
  scrubKeyScanPage,
  scrubKindCounts,
  scrubMaintenancePreview,
  scrubMaintenanceResult,
  scrubMonitoringData,
  scrubObjectDetail,
  scrubProviderWarnings,
  scrubSourceDocument,
  withheldProviderError,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import { declaredKeyScan, declaredSessionModel, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import type {
  DatabaseConnection,
  DatabaseProvider,
  EditorExecutionContext,
  KeyScanOptions,
  KeyScanPage,
  MonitoringOptions,
  ObjectProfileInput,
  ProviderExecutionContext,
  QueryWarning,
} from "@/lib/db/types";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import type { ProfileData } from "@/lib/export/data-profile";
import { logger } from "@/lib/logger";
import type { ObjectsSession } from "./core/objects";
import { HostDefectError } from "./access";
import { teardownContractSession } from "./core/contract-session";
import { createHostCore } from "./core/host-core";
import type { OpenWait } from "./core/open-once";
import { installHostCoreOf } from "./instance";
import { packageConnectBudget } from "./open-context";
import { recordPackageOpenFailure } from "./package-open-failures";

/** The base provider's sentence for a member called before `connect()`. */
const NOT_CONNECTED = "Provider is not connected. Call connect() first.";

/** Studio's sentence for a read-only statement on a provider not opened as a read-only statement session. */
const NOT_READ_ONLY = "Read-only execution requires a provider opened under the agent read-only profile";

/** Studio's sentence for an execution context of `getOrCreateProvider` that names `readOnly`. */
const CACHED_READ_ONLY =
  "getOrCreateProvider takes no readOnly in its execution context: it caches writable providers, so a read-only one would be served to every later request. Build a read-only provider with createDatabaseProvider instead.";

/** Studio's sentence for a `connect()` a `disconnect()` overtook while its open was in flight. */
const OVERTAKEN_OPEN =
  "The provider was disconnected while it was opening, so the session was closed and nothing was sent to the database. Connect again.";

/** Studio's sentence for a provider built to send statements on a read-only session of a package that takes none. */
const NO_READ_ONLY_EXECUTE =
  "This connection's provider package takes no read-only execute (its console.execute does not honour readOnly), so Studio builds no provider that sends statements on a read-only session of it.";

/**
 * Studio's sentence for a `describeObjects` limit that is no positive whole number, worded as the key scan route words
 * its count (`keyScanCountRefusal` in src/lib/api/key-scan.ts). A limit above every answer's bound bounds nothing more,
 * so none is refused for its size.
 */
const LIMIT_NOT_POSITIVE = '"limit" must be a positive integer';

/**
 * Studio's sentence for `cancelQuery` on a session whose open withdrew `console.cancel`, which its record offers: the
 * refusal the cancel route answers for the same session (a cancel not offered, nothing cancelled), in words of its own.
 */
const CANCEL_WITHDRAWN =
  "This connection's provider package session does not offer a cancel, so nothing was cancelled and nothing was sent.";

/** Studio's sentence for `getLabels` of an engine whose declaration states no labels. */
const NO_LABELS =
  "This connection's provider package declares no presentation labels for its engine, so the provider answers none.";

/** Studio's sentence for a key scan naming a numbered database to an engine whose key scan shape states none. */
const KEY_SCAN_DATABASE_NOT_TAKEN =
  "This connection's provider package walks one key space, so Studio sends no numbered database.";

/** The limits a single slow query or active session panel read asks for when its caller names none: the dashboard's. */
const SLOW_QUERY_LIMIT = 10;
const SESSION_LIMIT = 50;

/** The signal of a read whose caller handed none: it never aborts. */
const NEVER_ABORTED = new AbortController().signal;

/** The route each member's log lines name. */
const route = (member: string): string => `library/${member}`;

/** A not-sent error: `error` marked, then answered. */
function notSent<E extends Error>(error: E): E {
  markNotSent(error);
  return error;
}

/**
 * The cautions each open session answered, by the session they were read from: read once per open, so a refused list
 * is logged once, however many providers read the session.
 */
const CAUTIONS = new WeakMap<TargetEntry, QueryWarning[]>();

/** `error`, a failure of `call` in `member`, answered as the routes answer it, its credentials withheld. */
type Answered = (call: PackageCall, error: unknown, member: string) => unknown;

/**
 * The failures of `engine`'s calls answered as the routes answer them, through `scrub`, each logged under its member.
 * A failed open the package's own open raised (`isPackageFailure`) is recorded as the package's own
 * (`recordPackageOpenFailure` in ./package-open-failures.ts) on the very error answered, after any credential was
 * withheld from it; Studio's own answer of an open is never recorded.
 */
function answeredBy(engine: EngineRecord, scrub: ProviderTextScrub): Answered {
  return (call, error, member) => {
    if (call !== "open" || !isPackageFailure(error)) {
      return withholdProviderError(scrub, packageFailureAnswer(engine, call, error, scrub, route(member)));
    }
    const opened = packageOpenFailureAnswer(engine, error, scrub, route(member));
    const answer = withheldProviderError(scrub, opened) ?? opened;
    recordPackageOpenFailure(answer);
    return answer;
  };
}

/**
 * The session a provider of this module reads and its lifecycle: the members of the published shape read the session
 * through `entry()`, and `validate`, `connect`, `disconnect` and `isConnected` are the hold's own.
 */
interface SessionHold {
  /** The held session, or the not-connected refusal, not-sent. */
  readonly entry: () => TargetEntry;
  /** The held session, or null while none is held. */
  readonly held: () => TargetEntry | null;
  readonly validate: () => void;
  readonly connect: () => Promise<void>;
  readonly disconnect: () => Promise<void>;
  readonly isConnected: () => boolean;
}

/**
 * The session-backed provider of `connection`, of `engine`, a record a provider package serves, built for `execution`;
 * see the module's docblock.
 *
 * @throws {FacetNotOfferedError} Not-sent, for a read-only statement session of an engine that offers none.
 * @throws {DatabaseConfigError} Not-sent, when the open check refuses the connection, or its query timeout is no whole
 *   number of milliseconds from 1 to 2147483647.
 * @throws {HostCoreBootOrderError} When another composition root installed the process's host core.
 */
export async function sessionBackedProvider(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: ProviderExecutionContext,
): Promise<DatabaseProvider> {
  const readOnlyStatementSession = execution.readOnly === true && execution.sendsStatements === true;
  const statementTimeoutMs = await buildPhase(async () => {
    if (readOnlyStatementSession && !engine.offers.readOnlyStatements) {
      throw new FacetNotOfferedError(NO_READ_ONLY_EXECUTE, undefined, "console", "execute");
    }
    assertOpenable(engine, connection, execution, "connect");
    return connectionStatementTimeout(connection);
  });
  installHostCoreOf(createHostCore, "library");
  const scrub = providerTextScrub(connection, "any");
  const hold = ownSessionHold(connection, engine, execution, statementTimeoutMs, answeredBy(engine, scrub));
  return providerOver(connection, engine, scrub, hold, readOnlyStatementSession);
}

/**
 * The hold of ONE session of the provider's own: `connect()` opens it through `openEngineOnce` under the engine's
 * connect budget, handed `statementTimeoutMs`, and `disconnect()` closes it under the teardown's deadlines; see the
 * module's docblock.
 */
function ownSessionHold(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: ProviderExecutionContext,
  statementTimeoutMs: number,
  answered: Answered,
): SessionHold {
  /** The provider's one session, held while connected. */
  let held: TargetEntry | null = null;
  /** The open in flight: what a second `connect()` answers, and the stop a `disconnect()` overtakes it with. */
  let opening: { readonly settled: Promise<void>; readonly stop: AbortController } | null = null;

  /** Closes `current`'s session under the teardown's deadlines, logging a close that failed or was cut. */
  const close = async (current: TargetEntry): Promise<void> => {
    const session = current.opened;
    const outcome = await teardownContractSession(
      session.session,
      session.env,
      session.socketEgress,
      callStudioVersion(),
    );
    if (outcome.close !== "done") {
      logger.warn("The published library's session of a provider package did not close", {
        route: route("disconnect"),
        close: outcome.close,
        ...(outcome.close === "failed" && {
          kind: errorKind(outcome.closeError),
          code: errorCode(outcome.closeError),
        }),
      });
    }
  };

  /** Opens the session under the engine's connect budget, or until `stop`, a `disconnect()`, overtakes the open. */
  const open = async (stop: AbortSignal): Promise<void> => {
    const budget = packageConnectBudget(engine);
    const deadline = Date.now() + budget;
    const opening = callDeadline(deadline, stop);
    const { signal } = opening;
    let current: TargetEntry;
    try {
      const opened = await openEngineOnce(connection, engine, execution, { deadline, signal }, statementTimeoutMs);
      current = { opened, engine, lastUsed: Date.now(), running: 0 };
    } catch (error) {
      // A stop the disconnect or the deadline caused is Studio's answer, no failure of the package's.
      if (stop.aborted) throw notSent(new ConnectionError(OVERTAKEN_OPEN));
      if (signal.aborted) throw notSent(new StudioTimeoutRefusal(openDeadlineSentence(budget)));
      throw answered("open", error, "connect");
    } finally {
      opening.release();
    }
    if (stop.aborted) {
      await close(current);
      throw notSent(new ConnectionError(OVERTAKEN_OPEN));
    }
    held = current;
  };

  return {
    entry: () => {
      if (held === null) throw notSent(new DatabaseConfigError(NOT_CONNECTED));
      return held;
    },
    held: () => held,
    validate: () => assertOpenable(engine, connection, execution, "connect"),
    connect: async () => {
      if (held !== null) return;
      if (opening === null) {
        const stop = new AbortController();
        const settled = open(stop.signal).finally(() => {
          opening = null;
        });
        opening = { settled, stop };
      }
      await opening.settled;
    },
    disconnect: async () => {
      const inFlight = opening;
      if (inFlight !== null) {
        // The open is overtaken: it holds nothing once settled, and its connect() is refused.
        inFlight.stop.abort();
        await Promise.allSettled([inFlight.settled]);
      }
      const current = held;
      if (current === null) return;
      held = null;
      await close(current);
    },
    isConnected: () => held !== null,
  };
}

/**
 * The cached session-backed provider of `connection`, of `engine`, a record a provider package serves, over the editor
 * cache's session of the connection under `execution`, connected; `wait` ends the caller's wait for the first
 * acquisition. See the module's docblock.
 *
 * @throws {DatabaseConfigError} Not-sent, for an `execution` that names `readOnly`, and when the open check refuses
 *   the connection.
 * @throws {HostCoreBootOrderError} When another composition root installed the process's host core.
 * @throws The open's failure as the routes answer it, not-sent, or `wait`'s reason by reference.
 */
export async function cachedSessionBackedProvider(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<DatabaseProvider> {
  await buildPhase(async () => {
    // The cache holds writable sessions only, as the factory's cache holds writable providers.
    if ((execution as ProviderExecutionContext).readOnly !== undefined) {
      throw new DatabaseConfigError(CACHED_READ_ONLY, connection.type);
    }
  });
  installHostCoreOf(createHostCore, "library");
  const scrub = providerTextScrub(connection, "any");
  const hold = await cachedSessionHold(connection, engine, execution, answeredBy(engine, scrub), wait);
  return providerOver(connection, engine, scrub, hold, false);
}

/**
 * The data profile of the object `input` names, read on the editor cache's session of `connection` under `execution`,
 * as `POST /api/db/profile` reads it (`objectProfile` in src/lib/api/object-profile.ts), for the providers entry's
 * `readObjectProfile`:
 * 1. refuses an `execution` that names `readOnly` (`CACHED_READ_ONLY`), as `cachedSessionBackedProvider` does, then a
 *    statement timeout the host cannot wait on and an engine whose record offers no column profile
 *    (`assertObjectProfileOffered`), each before anything is opened;
 * 2. installs the host core from the `library` composition root, as `cachedSessionBackedProvider` does;
 * 3. acquires the editor cache's session of the connection (`getOrCreateEditorSession`) within the engine's connect
 *    budget and while `signal` stays, and reads the profile on its console target, each read under `signal`.
 *
 * The session is acquired directly, as the profile route's `editorTarget` acquires it, and not through a
 * `cachedSessionHold`: a hold serves a provider object that outlives the call, with a `connect()` and a `disconnect()`
 * to overtake, and this read holds the session for the call alone. Nothing is held to release: the cache owns the
 * session, and each read marks itself running on the entry only while it runs (`markedCall` in
 * src/lib/api/session-target.ts), so the idle sweep may close the session once the profile ended, refused, failed or
 * stopped. No query event is recorded: there is no Studio session to record it under, and the host owns its audit.
 * Every failure leaves with the connection's credentials withheld, the open's and the reads' answered as the routes
 * answer them, logged under `library/readObjectProfile`.
 *
 * @throws {DatabaseConfigError} Not-sent, for an `execution` that names `readOnly`, and when the open check refuses
 *   the connection.
 * @throws {HostCoreBootOrderError} When another composition root installed the process's host core.
 * @throws Every refusal and failure `objectProfile` throws, as it answers it.
 */
export async function cachedSessionProfile(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  input: ObjectProfileInput,
  signal: AbortSignal = NEVER_ABORTED,
): Promise<ProfileData> {
  const scrub = providerTextScrub(connection, "any");
  try {
    await buildPhase(async () => {
      if ((execution as ProviderExecutionContext).readOnly !== undefined) {
        throw new DatabaseConfigError(CACHED_READ_ONLY, connection.type);
      }
    });
    assertObjectProfileOffered(engine, connection);
    installHostCoreOf(createHostCore, "library");
    const answered = answeredBy(engine, scrub);
    return await objectProfile({
      engine,
      connection,
      path: input.path,
      columns: input.columns,
      caller: signal,
      route: route("readObjectProfile"),
      scrub,
      answer: (call, error) => answered(call, error, "readObjectProfile"),
      open: async (wait) =>
        entryConsoleTarget(await getOrCreateEditorSession(connection, engine, execution, wait), connection),
      recorded: (_statement, run) => run(),
    });
  } catch (error) {
    throw withholdProviderError(scrub, error);
  }
}

/**
 * The hold of the editor cache's session of `connection` under `execution`, acquired once before it is answered (with
 * `wait`) and again by a `connect()` after the session left the cache. The session is held while it is the cache's
 * entry of its key, read before every member (`findCachedEditorEntry` of the connection and the entry's frame), so a
 * session the idle sweep, a removal, a cache close or a reopen under another statement timeout took out reads as not
 * connected. `disconnect()` is the key-scoped
 * removal (`removeProvider` with the entry's frame), run only while this hold's entry is the cache's; one that finds
 * its own acquisition in flight marks it overtaken, so it binds nothing and removes the entry it answers, and stops an
 * open in flight under the last entry's key when the cache holds no entry there. So it never closes a session another
 * caller acquired after this one's left, except the one its own acquisition answered. See the module's docblock.
 */
async function cachedSessionHold(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  answered: Answered,
  wait: OpenWait | undefined,
): Promise<SessionHold> {
  /**
   * The `connect()` acquisition in flight, which every concurrent `connect()` shares, and its overtake mark, which a
   * `disconnect()` sets.
   */
  let acquiring: { readonly attempt: { overtaken: boolean }; readonly settled: Promise<void> } | null = null;

  /**
   * Acquires the cache's session, its failure answered as the open's under `member`, a caller's own wait as itself. An
   * acquisition whose `attempt` a `disconnect()` overtook answers nothing: the entry it acquired is removed by its key
   * while it is the cache's, and it is refused, not-sent.
   */
  const acquire = async (
    member: string,
    own: OpenWait | undefined,
    attempt: { readonly overtaken: boolean } | null,
  ): Promise<CachedSession> => {
    let answer: CachedSession;
    try {
      answer = await getOrCreateEditorSession(connection, engine, execution, own);
    } catch (error) {
      if (own !== undefined && own.signal.aborted && error === own.signal.reason) throw error;
      throw answered("open", error, member);
    }
    if (attempt?.overtaken === true) {
      if (findCachedEditorEntry(connection.id, answer.frame) === answer) {
        await removeProvider(connection.id, { key: answer.frame });
      }
      throw notSent(new ConnectionError(OVERTAKEN_OPEN));
    }
    return answer;
  };

  /**
   * The entry this hold acquired last. Its frame is the key it was acquired under, framed from the caller's connection
   * as it stood then, so a connection whose framed fields changed since is acquired under its new key and read by it.
   */
  let bound = await acquire("getOrCreateProvider", wait, null);

  /** The bound entry while it is the cache's, else null. */
  const live = (): CachedSession | null => (findCachedEditorEntry(connection.id, bound.frame) === bound ? bound : null);

  return {
    entry: () => {
      const current = live();
      if (current === null) throw notSent(new DatabaseConfigError(NOT_CONNECTED));
      return current;
    },
    held: live,
    // The cache opens the tunnel, so the connection's tunnel is taken unopened.
    validate: () => assertOpenableBeforeTunnel(engine, connection, execution),
    connect: async () => {
      if (live() !== null) return;
      if (acquiring === null) {
        const attempt = { overtaken: false };
        const settled = acquire("connect", undefined, attempt)
          .then((answer) => {
            bound = answer;
          })
          .finally(() => {
            acquiring = null;
          });
        acquiring = { attempt, settled };
      }
      await acquiring.settled;
    },
    disconnect: async () => {
      const inFlight = acquiring;
      if (inFlight !== null) {
        // The acquisition is overtaken: it binds nothing and removes what it acquired. An open registered under the
        // bound entry's key is stopped now, by the removal's synchronous part, with nothing awaited before it. An entry
        // the cache holds under that key is another holder's, which the acquisition acquires and then removes, so it is
        // not removed here before the acquisition answered it.
        inFlight.attempt.overtaken = true;
        if (findCachedEditorEntry(connection.id, bound.frame) === null) {
          await removeProvider(connection.id, { key: bound.frame });
        }
        await Promise.allSettled([inFlight.settled]);
      }
      // An acquisition that answered before the overtake bound its entry, which is closed as any bound entry is.
      const current = live();
      if (current === null) return;
      await removeProvider(connection.id, { key: current.frame });
    },
    isConnected: () => live() !== null,
  };
}

/**
 * The provider of the published shape over `hold`'s session, of `connection` of `engine`; `readOnlyStatementSession`
 * says whether the session is a read-only statement session, which `queryReadOnly` runs on. See the module's docblock.
 */
function providerOver(
  connection: DatabaseConnection,
  engine: EngineRecord,
  scrub: ProviderTextScrub,
  hold: SessionHold,
  readOnlyStatementSession: boolean,
): DatabaseProvider {
  const served = servedPackage(engine);
  const { calls } = served.session;

  /** How a sentence the package writes in an answer of `member` reaches the host, as the routes answer it. */
  const words = (member: string): ProviderWords => ({ scrub, ownWords: engine.grants.ownWords, route: route(member) });

  /** `error`, a failure of `call`, answered as the routes answer it, its credentials withheld. */
  const answered = answeredBy(engine, scrub);

  /** The held session, or the not-connected refusal. */
  const { entry } = hold;

  /** The session as the open answered it. */
  const opened = (current: TargetEntry) => current.opened;

  /**
   * `read` on a target of the held session whose session raises values `recordingRaised` names: a value the session's
   * own read raised, or a host defect, answered as `call`'s failure; any other failure, Studio's own, as raised; each
   * withheld where its text holds a credential.
   */
  const objectRead = async <T, Target extends SessionTarget<ObjectsSession>>(
    member: string,
    call: Extract<PackageCall, ObjectRead>,
    target: (current: TargetEntry) => Target,
    read: (target: Target) => Promise<T>,
  ): Promise<T> => {
    const raised = new Map<unknown, ObjectRead>();
    try {
      return await read(recordingRaised(target(entry()), raised));
    } catch (error) {
      if (raised.has(error) || error instanceof HostDefectError) throw answered(call, error, member);
      throw withholdProviderError(scrub, error);
    }
  };

  /** `read` on the object tree of the held session. */
  const treeRead = <T>(member: string, read: (tree: ObjectTree) => Promise<T>): Promise<T> =>
    objectRead(
      member,
      "tree read",
      (current) => entryTreeTarget(current, connection),
      (target) => read(objectTree(target, NEVER_ABORTED, route(member))),
    );

  /** `read` on the monitoring of the held session, its failures answered by the request's record. */
  const monitoringRead = async <T>(
    member: string,
    read: (monitoring: ProviderMonitoring) => Promise<T>,
  ): Promise<T> => {
    try {
      const target = entryMonitoringTarget(entry(), connection);
      return await read(providerMonitoring(target, packageAnswers(engine, scrub, route(member)), NEVER_ABORTED));
    } catch (error) {
      throw withholdProviderError(scrub, error);
    }
  };

  /** `read` on the maintenance of the held session, its failures answered by the request's record. */
  const maintenanceRead = async <T>(
    member: string,
    read: (maintenance: ProviderMaintenance) => Promise<T>,
  ): Promise<T> => {
    try {
      const current = entry();
      const target = await packageMaintenanceOpening(current, opened(current), connection).target();
      return await read(providerMaintenance(target, packageAnswers(engine, scrub, route(member)), NEVER_ABORTED));
    } catch (error) {
      throw withholdProviderError(scrub, error);
    }
  };

  /** The member of one panel, read by one panel call. */
  const panel = <P extends Parameters<ProviderMonitoring["readPanel"]>[0]>(member: string, request: P) =>
    monitoringRead(member, (monitoring) => monitoring.readPanel(request));

  const provider: DatabaseProvider & Partial<QueryCancelProvider> = {
    type: connection.type,
    config: connection,
    // The hold's members, which read no `this`.
    validate: hold.validate,
    connect: hold.connect,
    disconnect: hold.disconnect,
    isConnected: hold.isConnected,
    query: async (sql, params, queryId) => {
      try {
        const { body } = await runEditorQuery(entryConsoleTarget(entry(), connection), {
          statement: sql,
          options: {},
          withoutJsonTexts: true,
          ...(params === undefined ? {} : { params }),
          ...(queryId === undefined ? {} : { queryId }),
          signal: NEVER_ABORTED,
          route: route("query"),
          scrub,
        });
        return body;
      } catch (error) {
        throw answered("execute", error, "query");
      }
    },
    ...(calls.console.cancel === "offered" && {
      cancelQuery: async (queryId: string): Promise<boolean> => {
        const current = entry();
        let answer: Awaited<ReturnType<typeof cancelEditorRun>>;
        try {
          answer = await cancelEditorRun(
            entryConsoleTarget(current, connection),
            queryId,
            NEVER_ABORTED,
            route("cancelQuery"),
          );
        } catch (error) {
          throw answered("cancel", error, "cancelQuery");
        }
        // The member is present where the record offers console.cancel; a session's open may withdraw it, and then the
        // cancel is refused, where the cancel route refuses it too, and getCapabilities answers supportsQueryCancel false.
        if (!answer.offered) throw notSent(new FacetNotOfferedError(CANCEL_WITHDRAWN, undefined, "console", "cancel"));
        return answer.cancelled;
      },
    }),
    prepareQuery: (query, options = {}) =>
      engine.paging === null
        ? { query, wasLimited: false, limit: options.limit ?? DEFAULT_QUERY_LIMIT, offset: options.offset ?? 0 }
        : prepareHostPage(engine.paging, query, options),
    ...(engine.offers.readOnlyStatements && {
      queryReadOnly: async (statement, budget, mode) => {
        const current = entry();
        if (!readOnlyStatementSession) throw notSent(new QueryError(NOT_READ_ONLY, undefined, statement));
        try {
          const answer = await runReadOnlyExecute(entryReadOnlyTarget(current, connection, scrub), {
            type: engine.id,
            statement,
            budget,
            ...(mode === undefined ? {} : { mode }),
            caller: NEVER_ABORTED,
            route: route("queryReadOnly"),
          });
          return withoutJsonTexts(answer);
        } catch (error) {
          throw withholdProviderError(scrub, error);
        }
      },
    }),
    listContainers: (parent) => treeRead("listContainers", async (tree) => [...(await tree.listContainers(parent))]),
    countObjects: (container) =>
      treeRead("countObjects", async (tree) =>
        scrubKindCounts(words("countObjects"), await tree.countObjects(container)),
      ),
    listObjects: (container, kind) =>
      treeRead("listObjects", async (tree) => [...(await tree.listObjects(container, kind))]),
    describeObject: (path, kind) =>
      treeRead("describeObject", async (tree) =>
        scrubObjectDetail(words("describeObject"), await tree.describeObject(path, kind)),
      ),
    describeObjects: async (container, kind, limit, options) => {
      if (limit !== undefined && !(Number.isSafeInteger(limit) && limit >= 1)) {
        throw notSent(new QueryError(LIMIT_NOT_POSITIVE));
      }
      return await treeRead("describeObjects", async (tree) => {
        const batch = await tree.describeObjects(
          container,
          kind,
          limit,
          options?.defaultSql === true ? { defaultSql: true } : undefined,
        );
        const said = words("describeObjects");
        return {
          details: batch.details.map((detail) => scrubObjectDetail(said, detail)),
          ...(batch.truncated === undefined
            ? {}
            : { truncated: { limit: batch.truncated.limit, reason: providerSentence(said, batch.truncated.reason) } }),
        };
      });
    },
    ...(calls.objects.source === "offered" && {
      readObjectSource: (path: readonly string[], kind: string) =>
        objectRead(
          "readObjectSource",
          "source read",
          (current) => entrySourceTarget(current, connection),
          async (target) =>
            scrubSourceDocument(
              words("readObjectSource"),
              await objectSource(target, NEVER_ABORTED, route("readObjectSource")).read(path, kind),
            ),
        ),
    }),
    ...(calls.objects.keyScan === "offered" && {
      scanKeysPage: async (options: KeyScanOptions): Promise<KeyScanPage> => {
        const shape = declaredKeyScan(engine);
        if (options.database !== undefined && shape.database !== "numbered") {
          throw notSent(new FacetNotOfferedError(KEY_SCAN_DATABASE_NOT_TAKEN, undefined, "objects", "keyScan"));
        }
        const databaseRefusal = keyScanDatabaseRefusal(options.database);
        if (databaseRefusal !== undefined) throw notSent(new QueryError(databaseRefusal));
        const cursorRefusal = keyScanCursorRefusal(shape, options.cursor);
        if (cursorRefusal !== undefined) throw notSent(new QueryError(cursorRefusal));
        const countRefusal = keyScanCountRefusal(options.count, shape.maxCount);
        if (countRefusal !== undefined) throw notSent(new QueryError(countRefusal));
        const levelRefusal = keyScanLevelRefusal(engine.id, shape.levels !== undefined, options.level);
        if (levelRefusal !== undefined) throw notSent(new QueryError(levelRefusal));
        const request: KeyScanRequest = {
          cursor: options.cursor,
          ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
          count: options.count,
          ...(options.level === true ? { level: true } : {}),
          ...(options.database === undefined ? {} : { database: options.database }),
        };
        return await objectRead(
          "scanKeysPage",
          "key scan",
          (current) => entryTreeTarget(current, connection),
          async (target) =>
            scrubKeyScanPage(
              words("scanKeysPage"),
              await keyScanPage(target, request, NEVER_ABORTED, route("scanKeysPage")),
            ),
        );
      },
    }),
    getHealth: async () => {
      const health = await monitoringRead("getHealth", (monitoring) => monitoring.readHealth());
      return { ...health, slowQueries: [...health.slowQueries], activeSessions: [...health.activeSessions] };
    },
    getMonitoringData: async (options: MonitoringOptions = {}) =>
      scrubMonitoringData(
        words("getMonitoringData"),
        await monitoringRead("getMonitoringData", (monitoring) => monitoring.readDashboard(options)),
      ),
    getOverview: async () => {
      const overview = await panel("getOverview", { panel: "overview" });
      const sampled = overview.tableCountSampledFrom;
      return sampled === undefined
        ? overview
        : { ...overview, tableCountSampledFrom: providerSentence(words("getOverview"), sampled) };
    },
    getPerformanceMetrics: async () => {
      const performance = await panel("getPerformanceMetrics", { panel: "performance" });
      const advice = performance.cacheHitAdvice;
      return advice === undefined
        ? performance
        : { ...performance, cacheHitAdvice: providerSentence(words("getPerformanceMetrics"), advice) };
    },
    getSlowQueries: async (options) => [
      ...(await panel("getSlowQueries", { panel: "slowQueries", limit: options?.limit ?? SLOW_QUERY_LIMIT })),
    ],
    getActiveSessions: async (options) => [
      ...(await panel("getActiveSessions", { panel: "activeSessions", limit: options?.limit ?? SESSION_LIMIT })),
    ],
    getTableStats: async (options) => [
      ...(await panel(
        "getTableStats",
        options?.schema === undefined ? { panel: "tables" } : { panel: "tables", schema: options.schema },
      )),
    ],
    getIndexStats: async (options) => [
      ...(await panel(
        "getIndexStats",
        options?.schema === undefined ? { panel: "indexes" } : { panel: "indexes", schema: options.schema },
      )),
    ],
    getStorageStats: async () => [...(await panel("getStorageStats", { panel: "storage" }))],
    runMaintenance: async (type, target, container) => {
      assertMaintenanceOffered(engine, type);
      return maintenanceRead("runMaintenance", async (maintenance) => {
        const outcome = await maintenance.run(type, target, container);
        // A run refused before the call, or stopped while it ran, is thrown as its error.
        if (outcome.kind !== "answered") throw outcome.error;
        const { rows, fields, ...result } = scrubMaintenanceResult(words("runMaintenance"), outcome.result);
        return {
          ...result,
          ...(rows === undefined ? {} : { rows: [...rows] }),
          ...(fields === undefined ? {} : { fields: [...fields] }),
        };
      });
    },
    ...(calls.maintenance.preview === "offered" && {
      previewMaintenance: (type: Parameters<ProviderMaintenance["preview"]>[0], path: readonly string[]) =>
        maintenanceRead("previewMaintenance", async (maintenance) =>
          scrubMaintenancePreview(words("previewMaintenance"), await maintenance.preview(type, path)),
        ),
    }),
    engineUser: () => {
      const current = hold.held();
      return current === null ? undefined : opened(current).engineUser;
    },
    ...(engine.offers.testCautions && {
      async testConnectionWarnings() {
        const current = entry();
        // The cautions are the open's answer, so a refused list is logged under the open's route, once per open, as
        // Test Connection logs it once per test, whichever provider of the session asks.
        let warnings = CAUTIONS.get(current);
        if (warnings === undefined) {
          warnings = packageCautions(opened(current), scrub, route("connect"));
          CAUTIONS.set(current, warnings);
        }
        // The package's check runs on each call, with no wait of the caller's: its own bound ends it. Studio's caution that a check did not finish is shown once.
        const checked = await packageCheckCautions(opened(current), engine, scrub, route("testConnectionCheck"));
        return scrubProviderWarnings(scrub, studioCautionOnce([...warnings, ...checked]));
      },
    }),
    getCapabilities: () => {
      const capabilities = recordCapabilities(engine, declaredSessionModel(engine), served.session);
      const current = hold.held();
      // While a session is held, its own run controls answer, as POST /api/db/provider-meta answers them after an open.
      return current === null
        ? capabilities
        : withSessionRunControls(
            capabilities,
            sessionRunControls(entryConsoleTarget(current, connection).session, engine),
          );
    },
    getLabels: () => {
      const labels = engine.presentation?.labels;
      if (labels === undefined) throw new PackageEngineUnsupportedError(NO_LABELS, engine.id);
      return labels;
    },
  };
  return Object.freeze(provider);
}
