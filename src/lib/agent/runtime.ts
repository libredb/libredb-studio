/**
 * The composition root for an agent run (#329 T9, epic #325).
 *
 * Every other module in `src/lib/agent/` takes what it needs as a parameter, which
 * is what made them testable without a database, a model or a world. Something has
 * to actually assemble those parts on a server, and this is the one place that
 * does: the routes below `src/app/api/agent/` carry HTTP concerns only, and no
 * route builds a tool context of its own.
 *
 * Three properties are deliberate:
 *
 *  - **A run's connection is re-resolved from its persisted id, never from a
 *    request.** T2 forbids persisting a credential, so a run records a connection
 *    ID and nothing more; a drive therefore has to look the connection up again on
 *    the server. That is why an agent run requires a server-resolvable connection
 *    (`seed:…`, or a user's own stored `own:…`): a connection defined only in a browser cannot be rebuilt by a
 *    process that is resuming somebody else's run, and taking one from the drive
 *    request's body would let a caller keep the id while pointing the run at a
 *    different server.
 *  - **The actor is read from the ledger, never from the caller.** `resolveServedConnection`
 *    is given the run's own persisted role, so a run resumed by anything at all still
 *    resolves exactly the connections its opener was allowed to see.
 *  - **Budget accounting and artifacts are process-wide and paired.** They are keyed
 *    by run id, and results outlive their run by up to an hour (`releaseExecutionRun`), so they
 *    have to outlive the request that started the run and be the SAME pair the next
 *    drive of that run sees.
 */

import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { type ExecutionArtifact, ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import {
  connectionTextScrub,
  isStudioRefusal,
  type ProviderTextScrub,
  scrubProviderText,
  secretsTextScrub,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import {
  LLMAuthError,
  type LLMConfig,
  LLMConfigError,
  LLMContextLengthError,
  LLMError,
  LLMRateLimitError,
} from "@/lib/llm/types";
import { resolveConfig } from "@/lib/llm/utils/config";
import { type ExecutionProfileDenyCode, ExecutionProfileError, UnknownProviderError } from "@/lib/db/errors";
import { accountAllowsRun } from "@/lib/local-accounts";
import { logger } from "@/lib/logger";
import { isOwnConnectionId } from "@/lib/own-connections/vocabulary";
import { OwnConnectionsUnreadableError, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { settingsUpToDate } from "@/lib/settings/values";
import type { QueryResult } from "@/lib/types";
import { AgentRunDeadline } from "./deadline";
import { agentEngineDeclarations } from "./engine-view";
import { deriveDriveCeilings } from "./drive-budget";
import { AGENT_WORKFLOW_BUDGETS } from "./execution-policy";
import { type AgentInvestigationResult, runInvestigation } from "./investigation";
import { createAgentModel } from "./model-adapter";
import { loggedModelFailure, modelErrorOf } from "./model-error";
import { windowForQuestion } from "./model-window";
import { AgentRepairLedger } from "./repair-ledger";
import { runActorIdentity } from "./run-actor";
import { assertRunStatementsServed, connectionOfRun } from "./run-connection";
import { assertRunConnectionUnchanged, RunConnectionChangedError } from "./run-connection-identity";
import { AgentRunService, AgentRunServiceError } from "./run-service";
import { runSessions } from "./run-sessions";
import { AgentRunStore, resolveAgentLedgerWorld } from "./run-store";
import { type AgentSwitchedOff, switchedOff, unknownSwitch } from "./switches";
import type { AgentModelWindow, AgentRunFailureReason } from "./types";
import { ModelWindowTooSmallError, RequestTooLargeError } from "./window-errors";

/**
 * How long a run's results stay readable: one hour, from the moment each was stored and once more from the end of the
 * run (#3886). Sized against the run deadline rather than
 * independently: an artifact that expired while its own run was still allowed to cite
 * it would turn a verified claim into a dead reference, so the TTL is a comfortable
 * multiple of the longest a run may live.
 *
 * The LONGEST deadline any workflow may take, not one workflow's — the store is
 * process-wide and holds artifacts from every workflow at once, so a TTL derived from
 * a shorter row would expire a `data-analysis` run's earliest evidence while
 * that run was still going. A workflow with a shorter deadline simply gets more
 * headroom than the multiple promises.
 */
const AGENT_ARTIFACT_TTL_MS =
  Math.max(...Object.values(AGENT_WORKFLOW_BUDGETS).map((budget) => budget.runDeadlineMs)) * 4;

/**
 * The entry cap of the process-wide artifact store, computed rather than picked:
 * `45 statements × 4 runs = 180`. 45 is the largest per-workflow statement
 * ceiling the frozen decision table admits (`investigation` and `database-assessment`); 4 is the
 * number of runs this single agent process is assumed to carry at once.
 *
 * What that product bounds is FOUR DRIVES, not four runs, and the distinction was
 * stated wrongly here until #373: this comment said "a run cannot produce more
 * artifacts than it is allowed statements", which is not true of a run. A resumed
 * drive's statement, elapsed-time and artifact ceilings are now derived from the
 * run's own ledger rather than handed to it fresh (#999), so a run driven three
 * times no longer triples its statement budget or evicts the evidence an earlier
 * drive cited. One ceiling is still per drive — the repair ledger is rebuilt by
 * each drive (backlog B6) — so repair attempts do start over on resume.
 *
 * The behaviour at the cap is worth knowing rather than guessing at. The results of
 * ended runs count too, and they go first, oldest first. After them the cap is
 * spent run-fairly (`ExecutionArtifactStore.put`): a store at the cap evicts the
 * OLDEST ARTIFACT OF THE RUN THAT IS STORING, so a busy run cannot make "Show
 * result" fail on a quieter one. The artifact allowance a resumed drive receives
 * is derived the same way (#999), so a long-lived run no longer evicts its own
 * earliest evidence while it is still live.
 *
 * Sized for the ceiling rather than for what a policy enforces at any one moment,
 * so a statement budget lower than 45 leaves the cap correct and merely slack.
 */
export const AGENT_MAX_ARTIFACTS = 180;

/** How often results whose time is over are dropped from memory, where no new result does it first. */
const AGENT_ARTIFACT_SWEEP_MS = 60_000;

const RESOURCES_KEY = Symbol.for("libredb-studio.agent-process-resources");

type ProcessResources = { tracker: ExecutionBudgetTracker; artifacts: ExecutionArtifactStore<QueryResult> };
type ProcessResourcesHolder = { [RESOURCES_KEY]?: ProcessResources };

/**
 * The process-wide pair, on a global under a registered symbol. Next.js bundles
 * instrumentation, whose resume sweep drives runs through this module
 * (src/lib/agent/resume-sweep.ts), apart from the route handlers, so a
 * module-level variable would hold one pair per bundle: a route would neither
 * read a swept run's results nor see its executions in flight. Built on first
 * use, so merely importing this module, which a route does at build time,
 * allocates nothing while the runtime is off.
 */
function runResources(): ProcessResources {
  const holder = globalThis as ProcessResourcesHolder;
  const existing = holder[RESOURCES_KEY];
  if (existing !== undefined) return existing;
  const artifacts = new ExecutionArtifactStore<QueryResult>({
    ttlMs: AGENT_ARTIFACT_TTL_MS,
    maxArtifacts: AGENT_MAX_ARTIFACTS,
  });
  // The store reclaims on a write, and after the last run of a day no write follows: without this, rows that are never
  // served again would stay in memory until the next run. It keeps no process alive.
  setInterval(() => artifacts.sweep(Date.now()), AGENT_ARTIFACT_SWEEP_MS).unref();
  const resources = { tracker: new ExecutionBudgetTracker(), artifacts };
  holder[RESOURCES_KEY] = resources;
  return resources;
}

/**
 * One result this process still holds, or undefined (#329 T11).
 *
 * Undefined covers three states that are one answer to a caller: dropped to make room,
 * expired by the TTL, or produced by a process that is not this one. All three
 * mean the same thing — the rows are not here — and none of them is an error, which
 * is why the route that surfaces this reports it as its own outcome rather than as a
 * failure. `runId` is on the returned artifact so the caller can check the result it
 * gets back belongs to the run it asked about; this store is process-wide.
 */
export function readAgentArtifact(correlationId: string, nowMs: number): ExecutionArtifact<QueryResult> | undefined {
  return runResources().artifacts.get(correlationId, nowMs);
}

/**
 * The run service, over the durable backend T1 selected.
 *
 * `toEndQuestions` is for what can end a run and works while the agent is switched off too: Stop, and a drive.
 *
 * @throws AgentRunStoreError with `RUNTIME_DISABLED` while the agent is off for
 *         another reason than an unknown setting. Routes check that first and answer 404,
 *         so reaching this throw means it changed under a live request.
 */
export async function getAgentRunService(toEndQuestions = false): Promise<AgentRunService> {
  const world = await resolveAgentLedgerWorld(toEndQuestions);
  return new AgentRunService({ store: new AgentRunStore({ world }), resources: runResources() });
}

/**
 * How a drive ended for a caller that answers a body: the run's result, or the failure that ended it after the run's
 * connection resolved, as it was raised, beside the scrub of that connection and the model configuration the drive ran
 * with, absent where the drive ended before it was resolved. The outcome holds the scrub's forms and the model's key, so
 * it is never logged or spread into a log context; the failure is answered or logged only through the two.
 */
export type AgentDriveOutcome =
  | { readonly kind: "finished"; readonly result: AgentInvestigationResult }
  | {
      readonly kind: "failed";
      readonly error: unknown;
      readonly scrub: ProviderTextScrub;
      readonly modelConfig: LLMConfig | undefined;
    };

/**
 * Drives one run to its conclusion, for the callers that only log a failure (the start, unpause and resume paths):
 * the result of `driveAgentRunOutcome`, or its failure withheld with the run's scrub, so a log line never holds a
 * credential of the run's connection, nor the key of the model's server (`loggedModelFailure`).
 *
 * @throws what `driveAgentRunOutcome` throws, and a failure it answers, withheld (`withholdProviderError`).
 */
export async function driveAgentRun(runId: string): Promise<AgentInvestigationResult> {
  const outcome = await driveAgentRunOutcome(runId);
  if (outcome.kind === "finished") return outcome.result;
  throw withholdProviderError(outcome.scrub, loggedModelFailure(outcome.error, outcome.scrub, outcome.modelConfig));
}

/**
 * Drives one run to its conclusion: start it if it is queued, resume it if a
 * previous process left it running. A failure after the run's connection resolved is answered as the `failed`
 * outcome, recorded on the run first.
 *
 * Called two ways, and both must behave identically — in-process right after the
 * run is opened, and from the resume sweep when a dead process left the run running.
 * Which one is driving is not something the run may observe: everything it needs is
 * re-derived from the ledger.
 *
 * @throws AgentRunServiceError when the run does not exist or has already ended.
 * @throws AgentRunUnavailableError when the run's ledger names a statement language
 *         or goal rule this build does not have, before anything is resolved or
 *         recorded: the store refuses the read, which is the first step after the settings check.
 * @throws SeedConnectionError when the run's connection is no longer resolvable —
 *         it was removed, or the actor's role no longer reaches it, or the run reads a
 *         database (`catalog`) and the connection no longer serves catalog sessions
 *         (`servesCatalogSessions`): its engine's record no longer grants the server level,
 *         or the connection now names a database of its own. On a user's own connection also when the
 *         run's account is disabled or removed, and, as `RunConnectionChangedError`, when the connection no longer
 *         addresses what the run started on (`assertRunConnectionUnchanged`).
 */
export async function driveAgentRunOutcome(runId: string): Promise<AgentDriveOutcome> {
  // A process nobody asked anything of can take over a run hours after it last looked at the stored settings.
  await settingsUpToDate();
  // The agent may have been switched off since the question was accepted, and its run still has to be ended.
  const service = await getAgentRunService(true);
  const report = await service.status(runId);
  if (report === null) {
    // Deliberately outside the recording below: a run that does not exist has no
    // ledger to record a failure on, and creating one would manufacture the very
    // record whose absence is being reported.
    throw new AgentRunServiceError("RUN_NOT_FOUND", `agent run "${runId}" does not exist`);
  }

  const { actor, connectionId } = report.record;
  const off = switchedOff(connectionId);
  if (off !== null) return { kind: "finished", result: await endSwitchedOff(service, runId, off) };

  let connection: EngineConnection;
  let engine: EngineRecord;
  try {
    // While a switch is not known nothing begins. The ledger is open only so that the run can be ended.
    const unknown = unknownSwitch(connectionId);
    if (unknown !== null) throw new LLMConfigError(unknown, undefined, "settings_unknown");
    const identity = runActorIdentity(actor);
    // A run on a user's own connection (#3632) outlives the session that started it, so each drive asks the account
    // store again whether the account it acts as may still read, before the connection is read from that account's row.
    if (isOwnConnectionId(connectionId) && !(await accountAllowsRun(identity.username))) {
      throw new SeedConnectionError(
        "The account this run belongs to is disabled or removed, so the run stops before reading its connection.",
        403,
      );
    }
    // The persisted actor is the sole authority: the role that decides which managed
    // connections are visible is the one recorded when the run was opened. From here on a run on a server-level
    // connection is a single-database run, on the connection that names its database.
    ({ connection, engine } = await connectionOfRun(report.record, identity));
    // A user's own connection is held to the address and login the run started on, before any session opens.
    assertRunConnectionUnchanged(report.record, connection, engine);
  } catch (error) {
    await recordUnlessDrivenElsewhere(service, runId, error);
    throw error;
  }

  // From here a session may be opened, so a failure leaves the drive beside core's scrub of the run's connection, for
  // the callers' log lines and error responses, which do not hold the connection. The ledger still records the
  // failure from the original error, by its class and code, and a provider package's own profile refusal sentence
  // through this scrub (`packageRefusalSentence`). The scrub covers every secret of the connection ("any"):
  // a provider package's read-only sessions open as the agent's credential where the seed states one.
  const scrub = connectionTextScrub(connection, undefined, "any");
  let modelConfig: LLMConfig | undefined;
  try {
    // One decision answers at both ends: what the start route opened is asked again before the first model turn and
    // before anything opens. Only a run recorded before a change reaches the refusal, recorded `engine-unsupported`
    // (`PROFILE_REFUSAL_REASON`).
    assertRunStatementsServed(report.record, engine);

    // The engine's capabilities and labels are read from its record without connecting
    // (`agentEngineDeclarations`): its package's admitted declaration. The read-only session a statement actually runs
    // on is opened per call through the engine's record (`sessions` below). One reading for both, so a run's declared
    // behaviour and its declared vocabulary can never come from two different readings.
    const { capabilities, labels } = agentEngineDeclarations(engine);

    // The ceilings a drive begins with are folded from the run's ledger, so a
    // resumed drive inherits the spend its earlier drives recorded rather than
    // starting each ceiling again.
    const ceilings = deriveDriveCeilings(report.record, Date.now());
    runResources().tracker.seedUsage(runId, {
      executedStatements: ceilings.executedStatements,
      totalElapsedMs: ceilings.executedMs,
    });
    runResources().artifacts.setRunAllowance(runId, ceilings.artifactAllowance);

    // Resolved once: the settings may change while the question runs, and its model, its window and the key taken out of
    // its error texts have to stay those of one configuration.
    const resolved = resolveConfig();
    modelConfig = resolved;

    const result = await runInvestigation(runId, {
      service,
      model: await createAgentModel({ resolved }),
      readWindow: (loadTimeoutMs) => windowForQuestion(resolved, loadTimeoutMs),
      resources: {
        connection,
        capabilities,
        labels,
        registry: createCanonicalOperationRegistry(),
        scope: createTargetScope(connectionId),
        tracker: runResources().tracker,
        artifacts: runResources().artifacts,
        // The run's own workflow decides its wall clock, the same way it decides its
        // statement budget and its turn ceiling. Read from the record the ledger
        // returned, so a resumed drive is bounded by what the run was opened as.
        deadline: new AgentRunDeadline(ceilings.deadlineMs),
        repairs: new AgentRepairLedger(),
        // Under the run's persisted actor.
        sessions: runSessions(actor.role, connection, engine),
      },
    });
    return { kind: "finished", result };
  } catch (error) {
    await recordUnlessDrivenElsewhere(service, runId, error, { engine, scrub, modelConfig });
    return { kind: "failed", error, scrub, modelConfig };
  }
}

/**
 * Ends a run that a drive finds switched off, as the run loop ends one it is answering. The ending is written under the
 * claim of the run: a drive that holds it comes to the switch by itself and records its own.
 */
async function endSwitchedOff(
  service: AgentRunService,
  runId: string,
  stopReason: AgentSwitchedOff,
): Promise<AgentInvestigationResult> {
  await service.claimDrive(runId);
  try {
    const { status } = await service.finish(runId, "failed", { stopReason });
    return status === "cancelled"
      ? { runId, status, stopReason: "cancelled", turns: 0, text: "" }
      : { runId, status: "failed", stopReason, turns: 0, text: "" };
  } finally {
    await service.releaseDrive(runId);
  }
}

/**
 * What a drive's failure record may read a provider package's own words through: the run's engine record, whose
 * `grants.ownWords` says whether they reach the client, and core's scrub of the run's connection. Only a failure after
 * the connection resolved has one; a failure before it records no words. The words of the model's server are read with
 * `modelConfig`, the configuration the drive ran with, undefined where it ended before that was resolved.
 */
interface DriveFailureWords {
  readonly engine: EngineRecord;
  readonly scrub: ProviderTextScrub;
  readonly modelConfig: LLMConfig | undefined;
}

const isDrivenElsewhere = (error: unknown): boolean =>
  error instanceof AgentRunServiceError && error.reasonCode === "RUN_ALREADY_DRIVEN";

/**
 * Records a drive's failure on the run, unless the drive was refused because another already owns the run. That is
 * not a failure OF the run: it is healthy and in flight. Recording `failed` here would end the very run the first
 * drive is still carrying, so the refusal is left to the caller and nothing is written
 * to the ledger. `recordDriveFailure` finds out the same of a drive that failed before it claimed the run.
 */
async function recordUnlessDrivenElsewhere(
  service: AgentRunService,
  runId: string,
  error: unknown,
  words?: DriveFailureWords,
): Promise<void> {
  if (!isDrivenElsewhere(error)) {
    await recordDriveFailure(service, runId, error, words);
  }
}

/**
 * Writes the ending a dead drive owes the run, without ever replacing the reason
 * the caller needs to see.
 *
 * `runInvestigation` ends a run it entered, so this covers the window before and
 * around it: resolving the connection, reading capabilities, building the model.
 * A throw there used to unwind past the ledger completely, leaving a run at
 * `queued` with an empty timeline whose reason existed only in the server log —
 * and with no drive producer yet (backlog B9), nothing would return to it.
 *
 * Beside the reason it records the provider package's own sentence for a profile refusal the package raised, where
 * `words` lets it read one (`packageRefusalSentence`): that sentence states the repair the reason's label can only
 * name the category of. A failure of the model's server records what that server said (`modelErrorOf`).
 *
 * The ending is written under the claim of the run. A drive can fail before `runInvestigation` claims it, on a
 * connection or a setting that changed meanwhile, while another drive holds the run and is answering: that one goes on
 * and records its own ending. A dead process holds the run too until its claim lapses, so a drive that fails before
 * that leaves the run as it is, with a line in the log, and one that fails later ends it.
 *
 * Every failure of the recording itself is swallowed, on purpose. The run may have
 * ended between the throw and this call, which makes `finish` throw, and that is not
 * what the caller asked about; an execution still in flight is waited for first. Losing the
 * original error to a bookkeeping error would trade a diagnosable failure for a
 * confusing one.
 */
async function recordDriveFailure(
  service: AgentRunService,
  runId: string,
  error: unknown,
  words?: DriveFailureWords,
): Promise<void> {
  const reason = classifyDriveFailure(error, words?.scrub ?? NO_CONNECTION, words?.modelConfig);
  const sentence = words === undefined ? undefined : packageRefusalSentence(error, words);
  const modelWindow = modelWindowOf(error);
  const modelError = words === undefined ? undefined : modelErrorOf(error, words.scrub, words.modelConfig);
  try {
    await service.claimDrive(runId);
    try {
      await service.finish(runId, "failed", {
        reason,
        ...(sentence === undefined ? {} : { packageSentence: sentence }),
        ...(modelWindow === undefined ? {} : { modelWindow }),
        ...(modelError === undefined ? {} : { modelError }),
      });
    } finally {
      await service.releaseDrive(runId);
    }
  } catch (recordingError) {
    if (isDrivenElsewhere(recordingError)) {
      logger.warn("An agent drive failed and this is not recorded on the run, which has ended or has another drive", {
        route: "agent/runtime",
        runId,
        reason,
      });
      return;
    }
    logger.error("Agent run failed and its ending could not be recorded", recordingError, { runId, reason });
  }
}

/** What the failure established about the model's window, as the run's ending records it; undefined for any other. */
function modelWindowOf(error: unknown): AgentModelWindow | undefined {
  if (error instanceof ModelWindowTooSmallError) return { limitTokens: error.windowTokens };
  if (error instanceof RequestTooLargeError) {
    const { windowTokens, requestedTokens, largest } = error;
    return { ...(windowTokens === undefined ? {} : { limitTokens: windowTokens }), requestedTokens, largest };
  }
  return error instanceof LLMContextLengthError ? statedWindow(error) : undefined;
}

/** The token counts an overflow stated, as the run's ending records them; undefined where the provider stated none. */
function statedWindow({ limit, requested }: LLMContextLengthError): AgentModelWindow | undefined {
  if (limit === undefined && requested === undefined) return undefined;
  return {
    ...(limit === undefined ? {} : { limitTokens: limit }),
    ...(requested === undefined ? {} : { requestedTokens: requested }),
  };
}

/**
 * The provider package's own sentence for the execution profile refusal that failed the drive, as the run's ending
 * records it beside the reason; undefined for every other failure.
 *
 * Only a refusal the package raised: a plain `ExecutionProfileError`, which core builds only from a package's
 * `execution-profile` kind (`raisedKindAnswer` in src/lib/api/package-errors.ts), never Studio's own
 * `StudioProfileRefusal`, whose sentence is Studio's and is shown as the reason's label. Only where the engine's record
 * grants the package's own words (`grants.ownWords` `"scrubbed"`): under `"code-only"` the error's message is Studio's
 * sentence naming the code, which is not the package's to be recorded as its words. An empty or blank message is no
 * sentence.
 *
 * The message is scrubbed again here, with the scrub of every secret of the run's connection, although the error a
 * package's open answered already passed the same scrub where the agent's tools answered it: the ledger write is the
 * crossing to the browser, so it does not rest on a pass another module made, and the scrub is idempotent. A sentence
 * holding a form of a secret is recorded as `PROVIDER_TEXT_WITHHELD`.
 */
function packageRefusalSentence(error: unknown, words: DriveFailureWords): string | undefined {
  if (!(error instanceof ExecutionProfileError) || isStudioRefusal(error)) return undefined;
  if (words.engine.grants.ownWords !== "scrubbed") return undefined;
  if (error.message.trim() === "") return undefined;
  return scrubProviderText(words.scrub, error.message);
}

/**
 * The reason a run records for each way the execution profile refuses, keyed by the
 * error's own code and never by its message. Kept beside the classifier that reads it:
 * the record exists only to split one error type into the things a user can do about it.
 *
 * Total over `ExecutionProfileDenyCode`, so a code added there does not compile until it
 * is given the reason whose sentence names its repair. Two codes share a reason only
 * where their repair is the same: the two credential faults are both the credential
 * field, and the three engine refusals are both the engine. An engine off Studio's
 * review record is one of them: until an operator grant exists, its repair is the same
 * as for an engine with no read-only statement path.
 */
const PROFILE_REFUSAL_REASON: Readonly<Record<ExecutionProfileDenyCode, AgentRunFailureReason>> = Object.freeze({
  UNSUPPORTED_PROFILE: "engine-unsupported",
  PROFILE_UNSUPPORTED_BY_PROVIDER: "engine-unsupported",
  PROFILE_ENGINE_NOT_REVIEWED: "engine-unsupported",
  PROFILE_UNSUPPORTED_TARGET: "profile-target-unsupported",
  PROFILE_PRIVILEGES_TOO_BROAD: "agent-principal-refused",
  PROFILE_PRIVILEGES_TOO_NARROW: "agent-principal-underprivileged",
  PROFILE_SERVER_UNENFORCED: "server-authorization-off",
  AGENT_CREDENTIAL_UNRESOLVABLE: "agent-credential-unusable",
  AGENT_CREDENTIAL_WITH_CONNECTION_STRING: "agent-credential-unusable",
  // The seed entry's reference, the same repair as a run whose connection no longer resolves.
  CONNECTION_SECRET_UNRESOLVABLE: "connection-unresolvable",
  // Raised by MCP alone, and the repair is the agent credential field, as for the two credential faults above.
  AGENT_CREDENTIAL_REQUIRED: "agent-credential-unusable",
  // A seed whose read roots were removed after the run opened; the repair is the seed entry's read roots.
  READ_ROOTS_REQUIRED: "read-roots-required",
} satisfies Record<ExecutionProfileDenyCode, AgentRunFailureReason>);

/** The scrub of a failure before the connection resolved: there is no credential of it to hold. */
const NO_CONNECTION = secretsTextScrub([]);

/**
 * Chooses the label a user sees from the error's TYPE.
 *
 * Never from its message: that text comes from a model provider, a driver or a
 * connection resolver, and none of them promise to keep a key, a host name or an
 * internal path out of it. The message goes to the log, and the label is what the browser reads the failure by. The
 * one message that also crosses is a provider package's own profile refusal sentence, recorded beside the label under
 * the engine's grant and through core's scrub (`packageRefusalSentence`), never read to choose it.
 */
function classifyDriveFailure(
  error: unknown,
  connection: ProviderTextScrub,
  modelConfig: LLMConfig | undefined,
): AgentRunFailureReason {
  // `instanceof` rather than the marker checks `mapAgentModelError` needs: both of
  // these are this repository's own classes, so there is one copy of each in the
  // bundle. The SDK's errors are the ones that arrive in duplicate.
  // Before the rule below, which its class extends: the run's own connection was changed under it, not removed.
  if (error instanceof RunConnectionChangedError) return "connection-changed";
  // The same: the store of a user's own connections could not be read, which says nothing of the connection, so the
  // reader is sent to the server log, where the read wrote the cause.
  if (error instanceof OwnConnectionsUnreadableError) return "internal";
  if (error instanceof SeedConnectionError) return "connection-unresolvable";

  // A connection whose type names no provider (FND-1) is the seed entry's fault, not the
  // server's, so it is named rather than left to the `internal` branch below.
  if (error instanceof UnknownProviderError) return "provider-unknown";

  // An engine with no read-only profile is not a server fault, and calling it
  // `internal` sent a user to a log that could only tell them what their own
  // connection already says. Checked before the generic classes below because it is
  // the specific thing that happened.
  //
  // The reason code, not just the type: `resolveAgentCredential` raises this same
  // error on ANY engine for a credential that cannot be applied, and calling that
  // "engine unsupported" told an operator something false about their
  // database while saying nothing about the credential they could fix (B47).
  //
  // The principal codes are the third cause, split off the same way (one engine's
  // work of 2026-09-18). They say the engine granted the profile and then refused the
  // USER: the administrator, which is the only credential this repository's own
  // `database-compose.yml` ships for that engine, is refused by the profile while `libredb_agent`
  // beside it is accepted. Reported as "engine unsupported", that told an operator to
  // change engines when the fix is one CREATE LOGIN.
  //
  // A principal refused for holding too much and one refused for holding too little -
  // one engine's admission step needs a plan privilege, so a plain reader cannot be admitted -
  // are repaired in opposite directions, so each has its own reason and its own
  // sentence; so has a server that enforces no authorization at all, where no user is
  // the repair, and a target the profile is not measured against, where the engine is
  // not the problem. `PROFILE_REFUSAL_REASON` is the whole mapping.
  if (error instanceof ExecutionProfileError) return PROFILE_REFUSAL_REASON[error.reasonCode];

  /*
    These were one label until 2026-08-12, on the reasoning that the user's next move
    is the same for all of them — look at the model settings. A live run falsified it.
    A Gemini free-tier quota (15 requests a minute) was exhausted by testing, and the
    panel told the user the provider "is not configured or could not be reached" about a
    provider that was configured and had answered seconds earlier. For a quota the next
    move is to wait a minute; for a refused key it is to fix the key; only the rest send
    anyone to the settings. The subclasses are checked before `LLMError` itself, which
    all of them extend.
  */
  // Nor does an unknown setting say anything of a model: no server was asked. The reader is sent to the server log, and
  // the sweep that took a run over writes no line of its own there.
  if (error instanceof LLMConfigError && error.reason === "settings_unknown") {
    logger.warn("Agent run cannot be driven", { route: "agent/runtime", error: error.name, message: error.message });
    return "internal";
  }
  if (error instanceof LLMRateLimitError) return "model-rate-limited";
  if (error instanceof LLMAuthError) return "model-unauthorized";
  // Nor is a request the model has no room for: the provider answered, and the next move is a smaller question or a
  // larger window.
  if (error instanceof LLMContextLengthError || error instanceof RequestTooLargeError) return "context-overflow";
  if (error instanceof ModelWindowTooSmallError) return "context-window-too-small";
  if (error instanceof LLMError) {
    /*
      A run collapsed to the widest reason still says why, in the log if not in the ledger.

      `model-unavailable` is the catch-all of the three and carries nothing about WHAT the provider
      did: the ledger records the verdict and never the error behind it. Measured 2026-09-21,
      `ministral-3:3b` lost eight runs here, every one of them AFTER five to ten successful tool
      calls, and `isRetryableError` retried none - so the fault was not in the retryable class and
      widening that bound would have changed nothing. Which subclass and message it is was the only
      thing that could say what to fix, and there was no way to find out.

      An operator reading a run that died "model-unavailable" is in the same position. So the error
      is named at warn level - its class and the first 200 characters, which is what distinguishes a
      refused connection from a model that was pulled mid-run - while the
      reason returned to the run is unchanged. The text is scrubbed before it is cut: a server may repeat the key.
    */
    const logged = loggedModelFailure(error, connection, modelConfig) as Error;
    logger.warn("LLMError mapped to model-unavailable", {
      route: "agent/runtime",
      error: error.name,
      message: logged.message.slice(0, 200),
    });
    return "model-unavailable";
  }

  // Everything else, deliberately unnamed: a provider that could not be built and a
  // programming error are both "this server could not carry the run", and guessing
  // between them would put a claim on the panel that this function cannot support.
  return "internal";
}
