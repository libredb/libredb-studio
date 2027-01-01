/**
 * The open of a session on an admitted provider package, part of
 * the provider host core.
 *
 * `openContractSession` calls a package's `open` with the context core built and answers a record of how it ended, in
 * this order:
 * 1. `checkCallStart` refuses an open whose deadline passed or whose signal aborted, `called` false, and the package is
 *    never called.
 * 2. The context is frozen in place (`freezeContext`), so the caller builds it fresh for each open.
 * 3. The open is waited for with `awaitWithin` until the context's signal. A wait the signal ends answers a stop with the
 *    signal's reason by reference and `settled`. An open that answers after the stop is never admitted: its handle, when
 *    it has one, is closed once under a cleanup context of its own, and a failure of that close, or of
 *    the open itself after the stop, reaches the caller's `late` port.
 * 4. The answer is read by own data property, never through a getter: an answer that is no plain record, or holds no own
 *    data `handle`, throws a `TypeError` naming the package's defect, and the call fails alone. An answer
 *    with a handle whose `serverVersion` or `engineUser` is present and no text throws the same way, once its handle is
 *    closed.
 * 5. The refinement it answered is read against the manifest's calls (`checkRefinement`), the engine's maintenance
 *    (`sessionMaintenance`) and the engine's explain formats (`sessionExplainFormat`): a refusal closes the handle under a cleanup context and answers `called` true with the
 *    refusals, before its cautions are read, so a refused refinement is the first refusal, as `serve`
 *    answers it.
 * 6. The cautions it answered, where it answered any, are read by own data property, an own `undefined` read as
 *    absent and an accessor refused at `/cautions`, and checked against the cautions the engine's declaration states
 *    (`checkOpenCautions`). The record carries the check, named cautions or refusals: a refused list
 *    never refuses the open, since only Test Connection reads it and answers it with Studio's caution that a check did
 *    not finish.
 * 7. The session's calls are `sessionCalls` of the manifest's calls and the refinement, its maintenance
 *    `sessionMaintenance` of the engine's, and it is a read-only statement session exactly when the open policy says
 *    `readOnly` and `sendsStatements`. A session that offers `objects.tree`, `objects.source`,
 *    `objects.keyScan`, `objects.edit`, `objects.content` or `objects.upload` states the object model the engine's admitted
 *    declaration states, by
 *    reference, or, where its refinement names kinds its engine states as served only where an open names them
 *    (`objectKinds`), that model with those kinds served (`sessionObjectModel`, refused at step 5 as
 *    `refinement-widens` for a kind it does not state so), which the host core holds every tree, source, key scan,
 *    edit, content and upload call to;
 *    one that offers none of them states none, since nothing reads it. A session opened under a `readOnly`
 *    policy that offers `objects.tree`, on an engine whose object model states an agent walk scope of `none`, withholds
 *    its inventory (`withholdsInventory`), and the host core refuses a tree answer of it that lists or counts an entry.
 *    A read-only statement session states the metadata-only operations the declaration states, by reference, which
 *    the host core holds every read-only execute answer to; any other session, and one whose declaration states none,
 *    states none. A session whose refinement states that its statements run on the host's own thread
 *    (`runsStatements`) states `runsStatementsOnHostThread`, and no other session does. A session whose refinement states
 *    an explain format (`explain`) states it as `explainFormat`, read against the formats its engine declares
 *    (`sessionExplainFormat`, refused at step 5 as `refinement-widens` for one it does not), null where it withdraws
 *    Explain, and no other session states one. A session whose refinement withdraws the guarantee that a ROLLBACK undoes
 *    its DDL (`transactionalDdl`) states `transactionalDdlNotGuaranteed`, and no other session does.
 *
 * `teardownContractSession` tears a session down under the teardown's deadlines: its close under a cleanup
 * context with the package's environment, waited for at most the close deadline, with no rollback step, since a contract
 * session holds no transaction the host reads. The provider factory (src/lib/db/factory.ts) tears its cached sessions
 * down with it, and a one-shot run (`withOneShotSession` in src/lib/api/one-shot-session.ts) its one session.
 *
 * The session (`ContractSession`) is the object the host core's calls take: frozen, each facet member present exactly
 * when its calls offer it, the agent reading (`agentReading`) among them, each calling the package's own function as a
 * method of the object that holds it, with the handle first, as a served module calls `open` as a method of its
 * implementation. `execute`, `health` and `close` are always present, and so are the curated readings its engine is
 * granted (`readings`), which the agent reading call holds every request to, and the Test Connection check
 * (`testConnectionCheck`), held as offered with its function, called the same way, or as not offered with the refusals
 * its calls answer (`testConnectionCheckMember`). The
 * host core's calls check every call against the session's `calls` before it is made, so a facet the package does not
 * offer is refused as a record and the package is never called.
 *
 * Core imports only the SDK's public subpaths other than `testing`, Node built-ins and its own files, constructs no
 * class and keeps no module state (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import {
  awaitWithin,
  type CallContext,
  type CallRefusal,
  CallRefusalError,
  CLEANUP_DEADLINE_MS,
  checkAgentFacet,
  checkCallStart,
  checkConsoleFacet,
  checkMaintenanceFacet,
  checkMonitoringFacet,
  checkObjectsFacet,
  OBJECTS_FACETS,
  checkOpenCautions,
  checkRefinement,
  type EngineMaintenance,
  type EnvReader,
  type TestConnectionCheckAnswer,
  freezeContext,
  type LateOutcome,
  type OpenCautionsCheck,
  type OpenContext,
  type ProviderImpl,
  type Refinement,
  runsStatementsOnHostThread,
  sessionCalls,
  sessionExplainFormat,
  type SocketEgress,
  sessionMaintenance,
  sessionObjectModel,
  transactionalDdlNotGuaranteed,
} from "@libredb/provider-sdk/calls";
import type {
  ComposedAgentCuratedReading,
  Caution,
  ComposedCalls,
  MetadataOnlyOperation,
  ComposedObjectModel,
  MonitoringPanels,
} from "@libredb/provider-sdk/manifest";
import { withCleanupContext } from "./call-deadline";
import {
  type ConsoleSession,
  type RefusedRecord,
  type StoppedRecord,
  settledOf,
  startCall,
  stoppedBy,
} from "./console";
import type { AgentSession } from "./curated-reading";
import type { MaintenanceSession } from "./maintenance";
import type { HealthSession, MonitoringSession } from "./monitoring";
import type { ObjectsSession } from "./objects";
import { type TestConnectionSession, testConnectionCheckMember } from "./test-connection";
import {
  settleWithin,
  TEARDOWN_CLOSE_MS,
  TEARDOWN_ROLLBACK_MS,
  type TeardownDeadlines,
  type TeardownOutcome,
  teardownWithin,
} from "./teardown";

/** A session of an admitted package as the host core's calls take it, and its close. */
export interface ContractSession
  extends
    ConsoleSession,
    ObjectsSession,
    MaintenanceSession,
    MonitoringSession,
    HealthSession,
    TestConnectionSession,
    AgentSession {
  /** Closes the session's handle; called once, under a cleanup context. */
  close(ctx: CallContext): Promise<void>;
}

/** What the package's manifest declares for the engine the session opens as. */
export interface DeclaredSession {
  /**
   * The package's calls, composed with each member they may leave out at its absent reading (`composeCalls`, where
   * src/lib/db/server-catalog-compose.ts builds the declared session).
   */
  readonly calls: ComposedCalls;
  readonly maintenance: EngineMaintenance;
  readonly panels: MonitoringPanels;
  /**
   * The engine's object model, composed with each member its declaration may leave out at its absent reading
   * (`composeObjectModel`, where src/lib/db/server-catalog-compose.ts builds the declared session), absent where its
   * declaration states none.
   */
  readonly objectModel?: ComposedObjectModel;
  /** The engine's metadata-only operations (`safeguards.metadataOnly`), absent where its declaration states null. */
  readonly metadataOnly?: readonly MetadataOnlyOperation[];
  /** The engine's declared cautions (`cautions`), absent where its declaration states none. */
  readonly cautions?: readonly Caution[];
  /**
   * The curated readings the engine's register row grants it (`statementLanguageData.agent.readings`, composed in
   * src/lib/db/server-catalog-compose.ts only where the engine's grant names its statement language data), absent where
   * it grants none, so a reading the row did not review under its data's digest is never called.
   */
  readonly readings?: readonly ComposedAgentCuratedReading[];
  /**
   * The explain formats the engine declares (`editor.explainFormat`, then each of `editor.explainFormatAlternatives`),
   * which a session's stated explain format is read against; absent where it declares none, so no format is admitted.
   */
  readonly explainFormats?: readonly string[];
}

/** An open that answered a session, with what the package reported beside its handle. */
export interface OpenedRecord {
  readonly kind: "opened";
  readonly session: ContractSession;
  readonly serverVersion?: string;
  readonly engineUser?: string;
  /**
   * The cautions the open answered, checked against the engine's declared ones (`checkOpenCautions`): named, or the
   * refusals; absent where the open answered none. Only Test Connection reads them.
   */
  readonly cautions?: OpenCautionsCheck;
}

/** How an open ended: a session, refused before the call or of what it answered, or stopped. */
export type ContractOpenRecord = OpenedRecord | RefusedRecord | StoppedRecord;

/** The readings of a session whose engine is granted none. */
const NO_READINGS: readonly ComposedAgentCuratedReading[] = Object.freeze([]);

/** The package's defect when its open answered no session handle. */
const NO_HANDLE = "The provider package's open answered no session handle, a defect of the package.";

/** How an own property of `target` reads: absent, a data value, or an accessor, which is never called. */
type OwnRead = { readonly kind: "absent" } | { readonly kind: "data"; readonly value: unknown } | { kind: "accessor" };

/** Reads `key` of `target` by its own descriptor, so a getter is never called. */
function readOwn(target: object, key: string): OwnRead {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) return { kind: "absent" };
  if ("value" in descriptor) return { kind: "data", value: descriptor.value };
  return { kind: "accessor" };
}

/** Whether `value` is a plain record: an object whose prototype is `Object.prototype` or null. */
function isPlainRecord(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The text an optional member of the answer reports, or undefined when the answer leaves it out.
 *
 * @throws {TypeError} For a member that is present and no own data text, naming it.
 */
function optionalText(answer: object, key: "serverVersion" | "engineUser"): string | undefined {
  const read = readOwn(answer, key);
  if (read.kind === "absent") return undefined;
  if (read.kind === "data" && typeof read.value === "string") return read.value;
  throw new TypeError(`The provider package's open answered a ${key} that is not text, a defect of the package.`);
}

/**
 * The cautions the answer holds, checked against `declared`: undefined where it holds none, an own data `undefined`
 * reading as absent as it does for every optional member of an answer (`closedForm` in the SDK's answers.ts), a refusal
 * at `/cautions` of an accessor, whose getter is never called, and otherwise `checkOpenCautions` of its own data value.
 */
function cautionsOf(declared: DeclaredSession, answer: object): OpenCautionsCheck | undefined {
  const read = readOwn(answer, "cautions");
  if (read.kind === "absent" || (read.kind === "data" && read.value === undefined)) return undefined;
  if (read.kind === "accessor") {
    return { kind: "refused", refusals: [{ rule: "open-answer-unreadable", pointer: "/cautions" }] };
  }
  return checkOpenCautions(declared.cautions, read.value);
}

/** The refinement the answer holds: its own data value, or a refusal of an accessor in its place. */
function refinementOf(answer: object): { readonly refine: unknown } | { readonly refusals: readonly CallRefusal[] } {
  const read = readOwn(answer, "refine");
  if (read.kind === "accessor") return { refusals: [{ rule: "refinement-unreadable", pointer: "" }] };
  return { refine: read.kind === "data" ? read.value : undefined };
}

/**
 * The refinement `answer` holds, read against `declared`: its refusals, by `checkRefinement` and then by
 * `sessionMaintenance`, `sessionExplainFormat` and `sessionObjectModel`, or the refinement, the session's maintenance it
 * narrows, the explain format it states, undefined where it states none, and the session's object model, with the
 * kinds its open names.
 */
function narrowed(
  declared: DeclaredSession,
  answer: object,
):
  | { readonly refusals: readonly CallRefusal[] }
  | {
      readonly refine: Refinement | undefined;
      readonly maintenance: EngineMaintenance;
      readonly explainFormat: string | null | undefined;
      readonly objectModel: ComposedObjectModel | undefined;
    } {
  const read = refinementOf(answer);
  if ("refusals" in read) return read;
  const refusals = checkRefinement(declared.calls, read.refine);
  if (refusals.length > 0) return { refusals };
  const refine = read.refine as Refinement | undefined;
  try {
    return {
      refine,
      maintenance: sessionMaintenance(declared.maintenance, refine),
      explainFormat: sessionExplainFormat(declared.explainFormats ?? [], refine),
      objectModel: sessionObjectModel(declared.objectModel, refine),
    };
  } catch (error) {
    if (!(error instanceof CallRefusalError)) throw error;
    return { refusals: error.refusals };
  }
}

/**
 * The session over `handle` of `impl`, with `calls`, `maintenance` and `panels` as narrowed for it: each member present
 * exactly when `calls` offers it, each calling the package's function as a method of the object that holds it, and
 * `objectModel`, the session's composed model with the kinds its open names (`sessionObjectModel`), where the
 * declaration states one and `calls` offers
 * `objects.tree`, `objects.source`, `objects.keyScan`, `objects.edit`, `objects.content` or `objects.upload`, and `metadataOnly`, the declaration's, where it states some
 * and the session is a read-only statement session, and `withholdsInventory` where `readOnly`, the open's policy, is
 * true, `calls` offers `objects.tree` and the model states an agent walk scope of `none`, and
 * `runsStatementsOnHostThread` where `onHostThread`, the claim its open stated, is true, and `explainFormat` where
 * `explainFormat`, the format its open stated, is not undefined, and `transactionalDdlNotGuaranteed` where
 * `ddlNotGuaranteed`, the guarantee its open withdrew, is true. Its Test Connection check is held as offered, its
 * function bound, where `calls` offer it, which no refinement withdraws, and otherwise as not offered with the refusals
 * `calls` answer (`testConnectionCheckMember`); its agent reading (`agentReading`) is bound where `calls` offer it, with
 * `readings`, the ones its engine is granted, an empty list where it is granted none.
 */
function bindSession(
  impl: ProviderImpl<unknown>,
  handle: unknown,
  calls: ComposedCalls,
  maintenance: EngineMaintenance,
  panels: MonitoringPanels,
  objectModel: ComposedObjectModel | undefined,
  metadataOnly: readonly MetadataOnlyOperation[] | undefined,
  readOnlyStatements: boolean,
  readOnly: boolean,
  onHostThread: boolean,
  explainFormat: string | null | undefined,
  ddlNotGuaranteed: boolean,
  readings: readonly ComposedAgentCuratedReading[],
): ContractSession {
  const { console: consoleImpl, objects, maintenance: maintenanceImpl, monitoring, testConnection, agent } = impl;
  const offered = (refusals: readonly CallRefusal[]) => refusals.length === 0;
  return Object.freeze({
    calls,
    readOnlyStatements,
    ...(readOnlyStatements && metadataOnly !== undefined && { metadataOnly }),
    ...(onHostThread && { runsStatementsOnHostThread: true as const }),
    ...(explainFormat !== undefined && { explainFormat }),
    ...(ddlNotGuaranteed && { transactionalDdlNotGuaranteed: true as const }),
    maintenance,
    panels,
    readings,
    execute: (request, ctx) => consoleImpl.execute(handle, request, ctx),
    ...(offered(checkConsoleFacet(calls, "cancel")) && {
      cancel: (request, ctx) => consoleImpl.cancel?.(handle, request, ctx),
    }),
    ...(offered(checkConsoleFacet(calls, "endScope")) && {
      endScope: (request, ctx) => consoleImpl.endScope?.(handle, request, ctx),
    }),
    ...(offered(checkConsoleFacet(calls, "transaction")) && {
      transaction: (request, ctx) => consoleImpl.transaction?.(handle, request, ctx),
    }),
    ...(OBJECTS_FACETS.some((facet) => offered(checkObjectsFacet(calls, facet))) &&
      objectModel !== undefined && { objectModel }),
    ...(offered(checkObjectsFacet(calls, "tree")) && {
      tree: (request, ctx) => objects?.tree?.(handle, request, ctx),
    }),
    ...(readOnly &&
      offered(checkObjectsFacet(calls, "tree")) &&
      objectModel?.agentWalkScope?.mode === "none" && { withholdsInventory: true as const }),
    ...(offered(checkObjectsFacet(calls, "source")) && {
      source: (request, ctx) => objects?.source?.(handle, request, ctx),
    }),
    ...(offered(checkObjectsFacet(calls, "keyScan")) && {
      keyScan: (request, ctx) => objects?.keyScan?.(handle, request, ctx),
    }),
    ...(offered(checkObjectsFacet(calls, "edit")) && {
      edit: (request, ctx) => objects?.edit?.(handle, request, ctx),
    }),
    ...(offered(checkObjectsFacet(calls, "content")) && {
      content: (request, ctx) => objects?.content?.(handle, request, ctx),
    }),
    ...(offered(checkObjectsFacet(calls, "upload")) && {
      upload: (request, ctx) => objects?.upload?.(handle, request, ctx),
    }),
    ...(offered(checkMaintenanceFacet(calls, "run")) && {
      run: (request, ctx) => maintenanceImpl?.run?.(handle, request, ctx),
    }),
    ...(offered(checkMaintenanceFacet(calls, "preview")) && {
      preview: (request, ctx) => maintenanceImpl?.preview?.(handle, request, ctx),
    }),
    ...(offered(checkMonitoringFacet(calls, "panel")) && {
      panel: (request, ctx) => monitoring?.panel?.(handle, request, ctx),
    }),
    ...(offered(checkMonitoringFacet(calls, "poolStats")) && {
      poolStats: (ctx) => monitoring?.poolStats?.(handle, ctx),
    }),
    // Read as the object's `as ContractSession` reads every bound function: a package whose calls offer the check
    // implements it, which the SDK's definition check refuses otherwise (facet-unimplemented).
    testConnectionCheck: testConnectionCheckMember(
      calls,
      (ctx) => testConnection?.check?.(handle, ctx) as Promise<TestConnectionCheckAnswer>,
    ),
    ...(offered(checkAgentFacet(calls, "reading")) && {
      agentReading: (request, ctx) => agent?.reading?.(handle, request, ctx),
    }),
    health: (ctx) => impl.health(handle, ctx),
    close: (ctx) => impl.close(handle, ctx),
  } as ContractSession);
}

/** Studio's sentence for a close of a handle it did not admit that its cleanup deadline cut. */
const CLOSE_CUT = `The provider package's close of a session Studio did not admit did not answer within ${CLEANUP_DEADLINE_MS} ms.`;

/**
 * Closes `handle`, which Studio does not admit, once, under a cleanup context of its own with the open's
 * environment, socket egress service and Studio version, waited for at most that context's deadline; answers once it settled or was cut, and never rejects. A close that fails reaches
 * `late` with its error by reference, and one the deadline cut with Studio's sentence.
 */
async function closeUnadmitted(
  impl: ProviderImpl<unknown>,
  handle: unknown,
  ctx: OpenContext,
  late: (error: unknown) => void,
): Promise<void> {
  const settled = await settleWithin(
    withCleanupContext(ctx.env, ctx.socketEgress, ctx.studioVersion, (cleanup) =>
      impl.close(handle, freezeContext(cleanup)),
    ),
    CLEANUP_DEADLINE_MS,
  );
  if (settled.state === "failed") late(settled.error);
  else if (settled.state === "timed-out") late(new Error(CLOSE_CUT));
}

/** The late handler of an open: a handle answered after the stop is closed, a failure goes to `late`. */
function lateOpen(
  impl: ProviderImpl<unknown>,
  ctx: OpenContext,
  late: (error: unknown) => void,
): (outcome: LateOutcome<unknown>) => void {
  return (outcome) => {
    if (outcome.kind === "failed") {
      if (!stoppedBy(ctx, outcome.error)) late(outcome.error);
      return;
    }
    if (!isPlainRecord(outcome.value)) return;
    const read = readOwn(outcome.value, "handle");
    if (read.kind === "data") void closeUnadmitted(impl, read.value, ctx, late);
  };
}

/**
 * Opens a session of `impl` with `ctx` and answers how the open ended; see the module's docblock for its steps.
 * `declared` is what the manifest declares for `ctx.engine`, and `late` takes every failure the caller no longer waits
 * for: an open that failed after its stop, and a close of an abandoned or refused handle that failed or was cut.
 *
 * @throws The package's error by reference; a `TypeError` naming the package's defect for an answer the host cannot read.
 */
export async function openContractSession(
  impl: ProviderImpl<unknown>,
  ctx: OpenContext,
  declared: DeclaredSession,
  late: (error: unknown) => void,
): Promise<ContractOpenRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) {
    return { kind: "refused", called: false, refusals: start, ...(ctx.signal.aborted && { cause: ctx.signal.reason }) };
  }
  freezeContext(ctx);
  const call = startCall(() => impl.open(ctx));
  let answer: unknown;
  try {
    answer = await awaitWithin(call, ctx.signal, lateOpen(impl, ctx, late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
  const handleRead = isPlainRecord(answer) ? readOwn(answer, "handle") : ({ kind: "absent" } as const);
  if (handleRead.kind !== "data") throw new TypeError(NO_HANDLE);
  const handle = handleRead.value;
  const record = answer as object;
  let serverVersion: string | undefined;
  let engineUser: string | undefined;
  try {
    serverVersion = optionalText(record, "serverVersion");
    engineUser = optionalText(record, "engineUser");
  } catch (error) {
    await closeUnadmitted(impl, handle, ctx, late);
    throw error;
  }
  const narrowing = narrowed(declared, record);
  if ("refusals" in narrowing) {
    await closeUnadmitted(impl, handle, ctx, late);
    return { kind: "refused", called: true, refusals: narrowing.refusals };
  }
  const cautions = cautionsOf(declared, record);
  const session = bindSession(
    impl,
    handle,
    sessionCalls(declared.calls, narrowing.refine),
    narrowing.maintenance,
    declared.panels,
    narrowing.objectModel,
    declared.metadataOnly,
    ctx.policy.readOnly && ctx.policy.sendsStatements,
    ctx.policy.readOnly,
    runsStatementsOnHostThread(narrowing.refine),
    narrowing.explainFormat,
    transactionalDdlNotGuaranteed(narrowing.refine),
    declared.readings ?? NO_READINGS,
  );
  return {
    kind: "opened",
    session,
    ...(serverVersion !== undefined && { serverVersion }),
    ...(engineUser !== undefined && { engineUser }),
    ...(cautions !== undefined && { cautions }),
  };
}

/**
 * Tears `session` down under `deadlines`, the teardown's own by default: no rollback, then its close under a cleanup
 * context with the package's environment `env`, the socket egress service of the session's open, `socketEgress`,
 * where it has one, and Studio's version, `studioVersion`, where the caller's build reports one (the core reads no
 * version itself), waited for at most `deadlines.closeMs`. Answers how the close ended and never rejects; the caller
 * logs a close that failed or was cut.
 */
export function teardownContractSession(
  session: Pick<ContractSession, "close">,
  env: EnvReader,
  socketEgress: SocketEgress | undefined,
  studioVersion: string | undefined,
  deadlines: TeardownDeadlines = { rollbackMs: TEARDOWN_ROLLBACK_MS, closeMs: TEARDOWN_CLOSE_MS },
): Promise<TeardownOutcome> {
  return teardownWithin(
    { close: () => withCleanupContext(env, socketEgress, studioVersion, (cleanup) => session.close(cleanup)) },
    deadlines,
  );
}
