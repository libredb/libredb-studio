/**
 * The published library's session-backed provider: what the providers entry's `createDatabaseProvider`
 * (./library-admission, exported by src/exports/providers.ts) answers for an engine a provider package serves. It is an
 * object of the published `DatabaseProvider` shape (src/lib/db/types.ts) over ONE session of its own, built and not
 * connected, as the factory answers a legacy engine's provider built and not connected: the caller owns it, connects
 * it and disconnects it.
 *
 * `sessionBackedProvider(connection, engine, execution)`, under Node:
 * 1. refuses an `execution` of `readOnly` with `sendsStatements` for an engine whose record does not offer
 *    `readOnlyStatements`, `FacetNotOfferedError` naming `console.execute`, not-sent, since its package's execute takes
 *    no read-only request and its `queryReadOnly` would be absent;
 * 2. runs the one ordered open check for the connection and `execution`, purpose connect (`assertOpenable` in
 *    src/lib/db/open-check.ts), every refusal marked not-sent, so a connection that can never open is refused when the
 *    provider is built, as the factory refuses it;
 * 3. installs the host core once from the `library` composition root (`installHostCoreOf` in ./instance), built only
 *    when none is installed and never at import, so a host that builds no such provider builds and installs none. A
 *    core another root installed first, Studio's server or a test's, is refused by name (`HostCoreBootOrderError`) and
 *    nothing is built; a second library instance, or the other module format's copy, keeps the installed core;
 * 4. answers the provider, frozen.
 *
 * `connect()` opens the session through the factory's one-shot open of any record (`openEngineOnce` in
 * src/lib/db/factory.ts), the one open function, under the engine's connect budget (`packageConnectBudget`); the
 * execution context reaches the package's open context (`packageOpenContext` in ./open-context), so `readOnly` with
 * `sendsStatements` opens a read-only statement session, `readOnly` alone a read-only session, and the file-access
 * posture, the owner and its pool share are handed as the open context states them. A second call while connected, or
 * while an open is in flight, answers that open. A failed open is answered as the open's failure, not-sent, and the
 * provider stays unconnected; an open the connect budget ended is answered as Studio's own wait, the factory's
 * `StudioTimeoutRefusal` naming the budget (`openDeadlineSentence` in src/lib/db/connect-budget.ts), not-sent, as Test
 * Connection and the factory's cached opens answer it, and logged as no failure of the package's. `disconnect()`
 * closes the session once under the teardown's deadlines (`teardownContractSession`), which never rejects: a close that
 * failed or was cut is logged by kind and code, as Test Connection logs it, never its text. A `disconnect()` while an
 * open is in flight overtakes it, as a removal overtakes the factory's opens (clause C-44): it stops the open through
 * the open's signal and resolves once the open settled; a session the package answers afterwards is closed (by the host
 * core when the stop reached the open first, by this provider when the answer did), and every waiting `connect()` is
 * refused with a `ConnectionError` naming the disconnect, not-sent. `ProviderOptions` are not read: a provider package's open reads none (the pool
 * is core's, TLS is the connection's `ssl`, the statement timeout the connection's `queryTimeout`).
 *
 * Each member reads through the caller facade Studio's route of that call reads through, on a target of the
 * provider's one session (`TargetEntry` in src/lib/api/session-target.ts), so what a facade answers a route it
 * answers here: `query` through `runEditorQuery`, the first result's page as the query route answers it, under the
 * host's page, its `queryId` sent as the run id; `cancelQuery` through `cancelEditorRun`, as `POST /api/db/cancel`
 * cancels, so the package's `console.cancel` is sent the run id `query` sent; `queryReadOnly` through `runReadOnlyExecute`; the tree reads through `objectTree`; `readObjectSource`
 * through `objectSource`; `scanKeysPage` through `keyScanPage`; `getHealth`, `getMonitoringData` and each panel
 * member through `providerMonitoring`; `runMaintenance` and `previewMaintenance` through `providerMaintenance`.
 * `getCapabilities` answers what `POST /api/db/provider-meta` answers for the record (`recordCapabilities` of its
 * declared model and calls), `getLabels` the record's declared labels, `engineUser` the engine user the open answered,
 * and `testConnectionWarnings` the cautions it answered (`packageCautions` in src/lib/api/test-connection.ts), read once
 * per open, so a refused list is logged once, as Test Connection logs it. `prepareQuery` answers what the query route's
 * page writer prepares: on an engine whose record states that Studio writes its pages (`EngineRecord.paging`), the
 * host's writer (`prepareHostPage` in src/lib/db/host-paging.ts), so a host that prepares a page and sends its query
 * runs the page it asked for, which `query` sends as written; on any other, the statement as written, `wasLimited`
 * false, since the session is sent the page and applies it or not.
 *
 * An optional member of the published shape is present exactly where the session's declared calls offer its call:
 * `readObjectSource` where they offer `objects.source`, `scanKeysPage` `objects.keyScan`, `previewMaintenance`
 * `maintenance.preview`, `cancelQuery` `console.cancel`, so `supportsQueryCancel` (src/lib/db/query-cancel.ts) answers
 * what `getCapabilities` answers, `queryReadOnly` where the record offers `readOnlyStatements`, and `testConnectionWarnings`
 * where it offers `testCautions`. A required member whose call the session does not offer is refused before the
 * package is called, `FacetNotOfferedError` naming the call, not-sent. No member backed by no contract call is present
 * (`connectWarnings`, `hasRunsInFlight`, the agent's readings, `endOpenQueryTransaction`, `inventoryNeedsConfiguration`,
 * the object edits and `forCatalog`).
 *
 * Named refusals: a member that reads the session before `connect()` answers the base provider's
 * `DatabaseConfigError` "Provider is not connected. Call connect() first.", not-sent; `queryReadOnly` on a provider
 * not built as a read-only statement session answers the legacy providers' `QueryError` sentence, not-sent;
 * `getLabels` of an engine that declares no labels answers `PackageEngineUnsupportedError`; `scanKeysPage` with a
 * numbered database or a level answers `FacetNotOfferedError`, not-sent, since a package's key scan takes neither; a
 * `scanKeysPage` count outside the batch sizes the engine declares answers a `QueryError` in the key scan route's
 * words (`keyScanCountRefusal` in src/lib/api/key-scan.ts), and a `describeObjects` limit that is no positive whole
 * number one in the same words, each not-sent, before the facade, so the caller's value is never Studio's defect.
 * What is not read: `query`'s scope (the host mints and ends each run's scope itself, clause C-60), the tree reads'
 * billed-read allowance, which only the agent hands, and `readObjectSource`'s part limit.
 *
 * Failures are answered as the routes answer them: a package's own failure, a host defect among them, by the record's
 * grant (`packageFailureAnswer` in src/lib/api/package-errors.ts, through `packageAnswers` for the monitoring and
 * maintenance facades), an open's not-sent; a tree, source or key scan failure only where the session's own read
 * raised it (`recordingRaised`), any other being Studio's own. Then every failure whose text holds a credential of the
 * connection is replaced by the withheld error (`withholdProviderError`), so no member answers a server's words that
 * carry one. A sentence a package writes in a success answer, a count's `unavailable` or `sampledFrom`, a description's
 * `indexes.unavailable`, a batch's `truncated.reason`, a source part's reasons, a key page's reasons, the overview's
 * `tableCountSampledFrom`, the performance panel's `cacheHitAdvice`, a dashboard's `errors` and a maintenance run's or
 * preview's sentences, reaches the host as the route of that call answers it, under the record's grant of its words
 * (`ProviderWords` in src/lib/db/operations/provider-text.ts): through core's scrub where it is granted, and as
 * Studio's sentence, the words logged once, where it is not. Log lines name the route `library/<member>`.
 *
 * Like the factory's entry points, the provider holds no Studio session, listing or review: the embedder's code is the
 * caller, and it is in no cache, so no profile, owner removal or idle sweep applies to it. Nothing in Studio's server
 * imports this module.
 */
import { deadlineSignal, type KeyScanRequest } from "@libredb/provider-sdk/calls";
import { cancelEditorRun, runEditorQuery } from "@/lib/api/editor-query";
import { type ObjectTree, objectTree } from "@/lib/api/object-tree";
import { objectSource } from "@/lib/api/object-source";
import { keyScanCountRefusal, keyScanPage } from "@/lib/api/key-scan";
import { type PackageCall, packageAnswers, packageFailureAnswer } from "@/lib/api/package-errors";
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
import { packageCautions } from "@/lib/api/test-connection";
import { recordCapabilities } from "@/lib/db/client-capabilities";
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
import { prepareHostPage } from "@/lib/db/host-paging";
import { openEngineOnce } from "@/lib/db/factory";
import { assertOpenable } from "@/lib/db/open-check";
import type { QueryCancelProvider } from "@/lib/db/query-cancel";
import { quoteTypeId } from "@/lib/db/type-id";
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
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import { declaredSessionModel, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import type {
  DatabaseConnection,
  DatabaseProvider,
  KeyScanOptions,
  KeyScanPage,
  MonitoringOptions,
  ProviderExecutionContext,
  QueryWarning,
} from "@/lib/db/types";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import { logger } from "@/lib/logger";
import type { ObjectsSession } from "./core/objects";
import { HostDefectError } from "./access";
import { teardownContractSession } from "./core/contract-session";
import { createHostCore } from "./core/host-core";
import { installHostCoreOf } from "./instance";
import { packageConnectBudget } from "./open-context";
import { openedSession } from "./open-engine";

/** The base provider's sentence for a member called before `connect()`. */
const NOT_CONNECTED = "Provider is not connected. Call connect() first.";

/** The legacy providers' sentence for a read-only statement on a provider not opened as a read-only statement session. */
const NOT_READ_ONLY = "Read-only execution requires a provider opened under the agent read-only profile";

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

/** Studio's sentence for `getLabels` of an engine whose declaration states no labels. */
const NO_LABELS =
  "This connection's provider package declares no presentation labels for its engine, so the provider answers none.";

/** Studio's sentence for a key scan naming a numbered database or a level, which a package's key scan takes neither of. */
const KEY_SCAN_FIELDS_NOT_TAKEN =
  "This connection's provider package walks one key space at one level, so Studio sends no numbered database and no level.";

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

/** `error`, a failure of `call` in `member`, answered as the routes answer it, its credentials withheld. */
type Answered = (call: PackageCall, error: unknown, member: string) => unknown;

/** The failures of `engine`'s calls answered as the routes answer them, through `scrub`, each logged under its member. */
function answeredBy(engine: EngineRecord, scrub: ProviderTextScrub): Answered {
  return (call, error, member) =>
    withholdProviderError(scrub, packageFailureAnswer(engine, call, error, scrub, route(member)));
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
 * @throws {DatabaseConfigError} Not-sent, when the open check refuses the connection.
 * @throws {HostCoreBootOrderError} When another composition root installed the process's host core.
 */
export async function sessionBackedProvider(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: ProviderExecutionContext,
): Promise<DatabaseProvider> {
  const readOnlyStatementSession = execution.readOnly === true && execution.sendsStatements === true;
  await buildPhase(async () => {
    if (readOnlyStatementSession && !engine.offers.readOnlyStatements) {
      throw new FacetNotOfferedError(NO_READ_ONLY_EXECUTE, undefined, "console", "execute");
    }
    assertOpenable(engine, connection, execution, "connect");
  });
  installHostCoreOf(createHostCore, "library");
  const scrub = providerTextScrub(connection, "any");
  const hold = ownSessionHold(connection, engine, execution, answeredBy(engine, scrub));
  return providerOver(connection, engine, scrub, hold, readOnlyStatementSession);
}

/**
 * The hold of ONE session of the provider's own: `connect()` opens it through `openEngineOnce` under the engine's
 * connect budget and `disconnect()` closes it under the teardown's deadlines; see the module's docblock.
 */
function ownSessionHold(
  connection: DatabaseConnection,
  engine: EngineRecord,
  execution: ProviderExecutionContext,
  answered: Answered,
): SessionHold {
  /** The provider's one session, held while connected. */
  let held: TargetEntry | null = null;
  /** The open in flight: what a second `connect()` answers, and the stop a `disconnect()` overtakes it with. */
  let opening: { readonly settled: Promise<void>; readonly stop: AbortController } | null = null;

  /** Closes `current`'s session under the teardown's deadlines, logging a close that failed or was cut. */
  const close = async (current: TargetEntry): Promise<void> => {
    const session = openedSession(current.opened);
    const outcome = await teardownContractSession(session.session, session.env, session.socketEgress);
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
    const signal = deadlineSignal(deadline, stop);
    let current: TargetEntry;
    try {
      const answer = await openEngineOnce(connection, engine, execution, { deadline, signal }, {});
      current = { opened: { form: "session", ...openedSession(answer) }, engine, lastUsed: Date.now(), running: 0 };
    } catch (error) {
      // A stop the disconnect or the deadline caused is Studio's answer, no failure of the package's.
      if (stop.aborted) throw notSent(new ConnectionError(OVERTAKEN_OPEN));
      if (signal.aborted) throw notSent(new StudioTimeoutRefusal(openDeadlineSentence(budget)));
      throw answered("open", error, "connect");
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

  /** The cautions of the session they were read from: read once per open, so a refused list is logged once. */
  let cautions: { readonly of: TargetEntry; readonly warnings: QueryWarning[] } | null = null;

  /** The held session, or the not-connected refusal. */
  const { entry } = hold;

  /** The session's package form, as the open answered it. */
  const opened = (current: TargetEntry) => openedSession(current.opened);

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
    validate: () => hold.validate(),
    connect: () => hold.connect(),
    disconnect: () => hold.disconnect(),
    isConnected: () => hold.isConnected(),
    query: async (sql, params, queryId) => {
      try {
        const { body } = await runEditorQuery(entryConsoleTarget(entry(), connection), {
          statement: sql,
          options: {},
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
        // The member is present only where the session offers console.cancel, so a cancel not offered is a defect.
        if (!answer.offered) {
          throw new Error(
            `The engine ${quoteTypeId(engine.id)} offers console.cancel and its session refused the cancel as not offered: a host defect.`,
          );
        }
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
          return await runReadOnlyExecute(entryReadOnlyTarget(current, connection, scrub), {
            type: engine.id,
            statement,
            budget,
            ...(mode === undefined ? {} : { mode }),
            caller: NEVER_ABORTED,
            route: route("queryReadOnly"),
          });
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
        if (options.database !== undefined || options.level !== undefined) {
          throw notSent(new FacetNotOfferedError(KEY_SCAN_FIELDS_NOT_TAKEN, undefined, "objects", "keyScan"));
        }
        // Admission requires a key scan shape of every engine whose package offers the key scan (clause C-117).
        const shape = declaredSessionModel(engine)?.keyScan ?? null;
        if (shape === null) {
          throw new Error(
            `The engine ${quoteTypeId(engine.id)} offers the key scan and its declaration states no key scan shape, which admission refuses: a host defect.`,
          );
        }
        const countRefusal = keyScanCountRefusal(options.count, shape.maxCount);
        if (countRefusal !== undefined) throw notSent(new QueryError(countRefusal));
        const request: KeyScanRequest = {
          cursor: options.cursor,
          ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
          count: options.count,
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
    runMaintenance: (type, target, container) =>
      maintenanceRead("runMaintenance", async (maintenance) => {
        const outcome = await maintenance.run(type, target, container);
        // A run refused before the call, or stopped while it ran, is thrown as its error.
        if (outcome.kind !== "answered") throw outcome.error;
        const { rows, fields, ...result } = scrubMaintenanceResult(words("runMaintenance"), outcome.result);
        return {
          ...result,
          ...(rows === undefined ? {} : { rows: [...rows] }),
          ...(fields === undefined ? {} : { fields: [...fields] }),
        };
      }),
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
        // Test Connection logs it once per test.
        if (cautions?.of !== current) {
          cautions = { of: current, warnings: packageCautions(opened(current), scrub, route("connect")) };
        }
        return scrubProviderWarnings(scrub, cautions.warnings);
      },
    }),
    getCapabilities: () => recordCapabilities(engine, declaredSessionModel(engine), calls),
    getLabels: () => {
      const labels = engine.presentation?.labels;
      if (labels === undefined) throw new PackageEngineUnsupportedError(NO_LABELS, engine.id);
      return labels;
    },
  };
  return Object.freeze(provider);
}
