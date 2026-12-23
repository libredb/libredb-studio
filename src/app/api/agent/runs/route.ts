import { NextResponse } from "next/server";
import { sessionPrincipal } from "@/lib/session-principal";
import { persistedRunFacts, workflowAvailability } from "@/lib/agent/agent-manifest";
import { attachmentsOf } from "@/lib/agent/attachment-request";
import { admitAgentModel } from "@/lib/agent/capability-gate";
import { isAgentRuntimeEnabled, isThreadContextEnabled } from "@/lib/agent/config";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { AGENT_MAX_OBJECTIVE_LENGTH } from "@/lib/agent/execution-policy";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { startRefusalSentence } from "@/lib/agent/posture";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { runActorOf } from "@/lib/agent/run-actor";
import { oneAtATime } from "@/lib/agent/one-at-a-time";
import { AGENT_PERMISSIONS, isAgentPermission } from "@/lib/agent/permission";
import type { AgentRunStartInput, AgentRunStatusReport } from "@/lib/agent/run-service";
import { AgentRunStoreError, AgentRunUnavailableError } from "@/lib/agent/run-store";
import { driveAgentRun, getAgentRunService } from "@/lib/agent/runtime";
import { threadContextFor } from "@/lib/agent/thread-context";
import {
  AGENT_TERMINAL_STATUSES,
  AGENT_WORKFLOW_PRESENTS_ANSWER,
  AGENT_WORKFLOW_SENDS_STATEMENTS,
  DEFAULT_AGENT_WORKFLOW_TYPE,
  type AgentRunFailureReason,
  type AgentPermission,
  type AgentRunMode,
  type AgentRunRecord,
  type AgentRunWorkflowReading,
  type AgentRunWorkflowSource,
  type AgentRunWorkflowType,
  type AgentThreadHeader,
} from "@/lib/agent/types";
import { historyPageRequest } from "@/lib/api/agent-history-page";
import { createErrorResponse } from "@/lib/api/errors";
import { noSuchConversation, questionAtWork } from "@/lib/api/conversation-answers";
import { openWithinBudget } from "@/lib/api/editor-query";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { catalogServerLevel, catalogSessionConnection } from "@/lib/db/catalog-scope";
import { READ_ROOTS_REQUIRED_SENTENCE } from "@/lib/db/compatibility";
import { admitCatalog } from "@/lib/db/factory";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { guardRoute } from "@/lib/api/require-session";
import { logger } from "@/lib/logger";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";

/**
 * Opens an agent run (#329 T9).
 *
 * The session is verified here rather than trusted from `src/proxy.ts`, like every
 * other route that reaches a database or a model: middleware is an optimisation,
 * not the authorization boundary. What this route decides, and nothing later may
 * re-decide, is WHO the run acts as — the actor is taken from the verified session
 * and written into the run's ledger, so a drive that happens minutes later in
 * another process still authorizes against the session that opened the run.
 *
 * Two refusals are worth naming because they look like restrictions and are
 * actually the shape of the durability contract:
 *
 *  - A connection supplied inline in the body is refused. A run persists a
 *    connection ID and no credential (T2), so a resumed drive re-resolves the
 *    connection on the server; one that only a browser knows cannot be rebuilt.
 *  - The mode is fixed at start. Tool selection is a server-side function of the
 *    run's PERSISTED mode, so a later request cannot widen a planning run.
 *  - **The workflow type is fixed at start too, and for the same reason.** It is
 *    what the run is FOR, and both the tool set and the goal verifier read it off
 *    the run's own record. It is optional in the body — omitting it opens an
 *    investigation, which is what every run before the field was — and there is no
 *    other route that accepts it, so a run cannot change what it is for after it
 *    has been opened.
 *  - **A permission stands in place of mode and workflow** (#3890): `AGENT_PERMISSIONS` says which of them it opens, and a
 *    body that names it beside a field it decides is refused. It is written on the run, so a reader can tell a question
 *    asked with a permission from a run opened by mode and workflow.
 *  - **The workflow source records how that workflow was decided**, not what it is:
 *    `"inferred"` when a classifier read it off the objective, `"chosen"` when the
 *    caller named it. Optional here — absent means the caller named it, which is what
 *    every run before a classifier existed did — and an unrecognised value is refused
 *    on the same grounds as the type, because the surface reads this field back to
 *    decide whether to offer the user a workflow they were never shown.
 *  - **The workflow reading records how that decision WENT**: `"classified"` when the
 *    classifier named the workflow, `"unclassified"` when it reached its fallback,
 *    `"unrecorded"` when nothing classified anything. Optional, absent meaning
 *    `"unrecorded"`, and unrecognised values refused like the two above. It is here
 *    rather than in the surface's memory because the fallback and the verdict are
 *    different sentences and a reloaded rail can only know which it owes from the run.
 *  - **A run whose workflow sends a statement is refused on an engine whose provider
 *    has no read-only statement path**, from the connection's own type and before a run
 *    id exists (#512). It is the one refusal here that is about the
 *    DATABASE rather than the request's own consistency, and it is narrowed by the
 *    workflow: `operations` sends no statement, so it opens on every engine that offers
 *    agent mode a curated reading.
 *  - **Auto-execute is fixed at start, and that is the reason it is a run field at
 *    all.** It is what the run may hand to the editor to RUN, on a path with none of
 *    the agent's own bounds, so it is decided once by the request that opens the run
 *    and read from the run's own record for the rest of its life. Absent means off;
 *    a value that is not a boolean is refused rather than coerced.
 */

const ROUTE = "POST /api/agent/runs";

/**
 * Bounded because it is written to the ledger and into every prompt the run makes.
 * Imported rather than written here: the rail bounds the same value, and the two used
 * to be separate constants kept in step by a comment (see the constant's docblock).
 */
const MAX_OBJECTIVE_LENGTH = AGENT_MAX_OBJECTIVE_LENGTH;

const MODES: ReadonlySet<string> = new Set<AgentRunMode>(["planning", "agent"]);

const WORKFLOW_TYPES: ReadonlySet<string> = new Set<AgentRunWorkflowType>([
  "investigation",
  "query-optimization",
  "database-assessment",
  "operations",
  "data-analysis",
]);

const WORKFLOW_SOURCES: ReadonlySet<string> = new Set<AgentRunWorkflowSource>(["inferred", "chosen"]);

const WORKFLOW_READINGS: ReadonlySet<string> = new Set<AgentRunWorkflowReading>([
  "classified",
  "unclassified",
  "unrecorded",
]);

/**
 * A refusal a CLIENT has to be able to tell apart from the route's other `400`s, as a
 * code rather than as prose (#513).
 *
 * One member, and adding a second is a decision rather than a convenience: every other
 * refusal here is a rule the caller can read off the message, and the rail renders the
 * message. This one is different because the rail is already showing the same paragraph
 * in a standing amber card, so it needs to know WHICH refusal this is in order to say
 * something else — and `400` cannot tell it, being also the status of the mode
 * validation, the unresolvable connection and the `autoExecute` cross-check.
 *
 * The string is `AgentRunFailureReason`'s own `engine-unsupported`, deliberately: the
 * same fact already travels under that name on a run that ended this way, and
 * `src/components/agent/timeline.ts` already has a sentence for it, so no new wire
 * vocabulary enters. `Extract` rather than a bare literal, and that is the enforcement
 * of the sentence above: renaming the union member used to break `timeline.ts` and
 * `runtime.ts` while leaving THIS wire value silently on the old name (measured, five
 * TS errors and none of them here), so the doc's claim that the two names are one could
 * go false with every gate green. Narrowed to that one member rather than aliased to the
 * whole union, because the other members are outcomes of a run that OPENED and none of
 * them can be refused with here. The other end of the wire is `use-agent-run.ts`'s admit
 * list, which is a `"use client"` module a route may not import, so the extraction is
 * written twice on purpose and the two must stay equal.
 */
type AgentStartRefusalCode = Extract<AgentRunFailureReason, "engine-unsupported" | "read-roots-required">;

/** The fields of a body that `permission` decides, so a body that names both says two things about one run. */
const DECIDED_BY_PERMISSION = ["mode", "workflowType", "workflowSource", "workflowReading", "autoExecute"] as const;

/** The body with the mode and the workflow its permission opens, or why the two cannot be read together. */
function permittedBody(
  body: Record<string, unknown>,
): { readonly fields: Record<string, unknown> } | { readonly refusal: string } {
  const { permission } = body;
  if (permission === undefined) return { fields: body };
  if (!isAgentPermission(permission)) {
    return { refusal: `permission must be one of ${Object.keys(AGENT_PERMISSIONS).join(", ")}` };
  }
  const beside = DECIDED_BY_PERMISSION.find((field) => body[field] !== undefined);
  return beside === undefined
    ? { fields: { ...body, ...AGENT_PERMISSIONS[permission] } }
    : { refusal: `permission decides ${beside}, so the two are not sent together` };
}

/**
 * The thread of a further question of a conversation. It stays the conversation's also where nothing of the earlier
 * questions can be handed over, because the person asked in this conversation and reads the answer there.
 */
function continuedThread(
  conversationId: string,
  last: AgentRunRecord | null,
  connectionIdentityOfRun: string,
): AgentThreadHeader {
  const alone = { threadId: conversationId, steps: [], text: "" };
  if (!isThreadContextEnabled()) return { ...alone, declined: "disabled" };
  // Opened by a Studio with an engine or a language this one does not have.
  if (last === null) return { ...alone, declined: "error" };
  const context = threadContextFor(last, connectionIdentityOfRun, threadContextMaxCharsFor(resolveConfig().model));
  return { ...context, threadId: conversationId };
}

function badRequest(message: string, refused?: AgentStartRefusalCode): NextResponse {
  return NextResponse.json({ error: message, ...(refused === undefined ? {} : { refused }) }, { status: 400 });
}

/**
 * The finished conversations this session can reopen, newest first (#830).
 *
 * The list is scoped to the verified session — `guardRoute` above — and the
 * session id is the one a run's `actor.sessionId` records, so one user can only
 * ever list their own runs. An absent runtime answers the same `404` as every
 * other agent route, so an unauthenticated caller learns nothing.
 */
export async function GET(req: Request) {
  const guard = await guardRoute({ route: "GET /api/agent/runs", bucket: "query", aiAssistance: true, request: req });
  if ("response" in guard) return guard.response;

  if (!isAgentRuntimeEnabled()) {
    return NextResponse.json({ error: "The agent runtime is not enabled on this server" }, { status: 404 });
  }

  const wanted = historyPageRequest(req);
  if ("refusal" in wanted) return badRequest(wanted.refusal);

  try {
    const service = await getAgentRunService();
    const page = await service.listConversations(sessionPrincipal(guard.session), wanted);
    return NextResponse.json({ conversations: page.conversations, nextCursor: page.nextCursor });
  } catch (error) {
    return createErrorResponse(error, { route: "api/agent/runs" });
  }
}

export async function POST(req: Request) {
  const guard = await guardRoute({ route: ROUTE, bucket: "ai", request: req });
  if ("response" in guard) return guard.response;

  // Ahead of the body, behind the session: an operator who has not enabled the
  // runtime has no agent surface, and an unauthenticated caller cannot tell
  // whether one exists.
  if (!isAgentRuntimeEnabled()) {
    return NextResponse.json({ error: "The agent runtime is not enabled on this server" }, { status: 404 });
  }

  // Set once the connection resolves: from then on a session may open (the database the run reads, on the
  // connection's own credential), so a failure answered below passes core's scrub of every provider of that
  // connection ("any") to `createErrorResponse`, which keeps the failure's own status, code, kind and outcome when its
  // text is withheld.
  let scrub: ProviderTextScrub | undefined;
  try {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return badRequest("Request body must be JSON");
    }

    const asked = permittedBody(body);
    if ("refusal" in asked) return badRequest(asked.refusal);
    const { mode, workflowType, workflowSource, workflowReading, autoExecute, objective, connectionId, previousRunId } =
      asked.fields;
    const { catalog, conversationId } = body;
    const permission = body.permission as AgentPermission | undefined;
    if (typeof mode !== "string" || !MODES.has(mode)) {
      return badRequest('mode must be "planning" or "agent"');
    }
    // Absent is allowed and means an investigation. An unrecognised one is REFUSED
    // rather than defaulted: a caller who names a workflow this server does not
    // serve has asked for something it will not get, and silently running a
    // different one is how a user reads a report about work nobody requested.
    if (workflowType !== undefined && (typeof workflowType !== "string" || !WORKFLOW_TYPES.has(workflowType))) {
      return badRequest(`workflowType must be one of ${[...WORKFLOW_TYPES].join(", ")}`);
    }
    // Absent means the caller chose the workflow itself, which is what every request
    // written before there was a classifier did. An unrecognised one is REFUSED for
    // the same reason as the type above: this field is what the surface reads back to
    // decide whether to tell the user their run's workflow was inferred and can be
    // changed, so folding an unknown value into one of the two answers would have the
    // UI report a decision nobody made.
    if (workflowSource !== undefined && (typeof workflowSource !== "string" || !WORKFLOW_SOURCES.has(workflowSource))) {
      return badRequest(`workflowSource must be one of ${[...WORKFLOW_SOURCES].join(", ")}`);
    }
    // Absent means no classifier outcome is recorded for this run, which is the truth
    // for every request that named its own workflow and for every request written
    // before there was a classifier at all. Refused rather than defaulted for the
    // third time and the same reason: the surface reads this field back to choose
    // which sentence it says about the run, and folding an unknown value into one of
    // the three would have it state an outcome nobody recorded.
    if (
      workflowReading !== undefined &&
      (typeof workflowReading !== "string" || !WORKFLOW_READINGS.has(workflowReading))
    ) {
      return badRequest(`workflowReading must be one of ${[...WORKFLOW_READINGS].join(", ")}`);
    }
    // Absent means off. Anything that is not a boolean is REFUSED rather than
    // coerced: `"false"`, `0` and `null` are all truthy or falsy by accident in some
    // serialiser, and guessing wrong here gives away the editor's time limit on a
    // statement nobody agreed to run.
    if (autoExecute !== undefined && typeof autoExecute !== "boolean") {
      return badRequest("autoExecute must be a boolean");
    }
    // The setting only means something where the run can present an answer, because
    // the hand-over IS `present_answer`'s. Accepting it elsewhere would persist a run
    // record claiming a hand-over that nothing could ever perform, and would have the
    // system prompt tell the model to inspect the plan of a presentation it has no
    // tool to make. Refused rather than quietly normalised to `false`: a caller that
    // asked for this got a run that will not do it, and a silent downgrade is how a
    // user comes to believe a feature ran.
    const requestedWorkflow = (workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE) as AgentRunWorkflowType;
    if (autoExecute === true && !AGENT_WORKFLOW_PRESENTS_ANSWER[requestedWorkflow]) {
      return badRequest(
        `autoExecute is only available on workflows that present an answer: ${Object.keys(
          AGENT_WORKFLOW_PRESENTS_ANSWER,
        )
          .filter((candidate) => AGENT_WORKFLOW_PRESENTS_ANSWER[candidate as AgentRunWorkflowType])
          .join(", ")}`,
      );
    }
    // Planning is toolless whatever the run is for, so the same argument applies to
    // it in full: there is no `present_answer` in an empty tool set.
    if (autoExecute === true && mode !== "agent") {
      return badRequest("autoExecute is only available in agent mode: a planning run is offered no tools");
    }
    if (typeof objective !== "string" || objective.trim().length === 0) {
      return badRequest("objective must be a non-empty string");
    }
    if (objective.length > MAX_OBJECTIVE_LENGTH) {
      return badRequest(`objective must be at most ${MAX_OBJECTIVE_LENGTH} characters`);
    }
    const attached = attachmentsOf(body.attachments);
    if ("refusal" in attached) return badRequest(attached.refusal);
    if (body.connection !== undefined) {
      return badRequest("An agent run needs a server-resolvable connectionId; an inline connection cannot be resumed");
    }
    if (typeof connectionId !== "string" || connectionId.trim().length === 0) {
      return badRequest("connectionId must be a non-empty string");
    }
    // Absent means the run is opened on its own, which is the ordinary case. A
    // supplied id is REFUSED rather than coerced when it is not a string: it names
    // a run, and guessing at a run id is how one session could hand another's report
    // into its own prompt.
    if (previousRunId !== undefined && (typeof previousRunId !== "string" || previousRunId.trim().length === 0)) {
      return badRequest("previousRunId must be a non-empty string when provided");
    }
    if (conversationId !== undefined && previousRunId !== undefined) {
      return badRequest("conversationId and previousRunId are not sent together");
    }
    if (conversationId !== undefined && (typeof conversationId !== "string" || conversationId.trim().length === 0)) {
      return badRequest("conversationId must be a non-empty string when provided");
    }
    if (catalog !== undefined && (typeof catalog !== "string" || catalog.trim().length === 0)) {
      return badRequest("catalog must be a non-empty string when provided");
    }

    const { connection, engine } = await resolveServedConnection({ connectionId }, guard.session);
    scrub = connectionTextScrub(connection, undefined, "any");

    /*
      An engine whose provider implements no read-only statement path,
      refused at the point the run is OPENED (#512).

      Driven live on 2026-08-15 before this existed: a run on a bundled sample whose
      engine has no read-only statement path opened, captured a schema, drafted a statement, called `run_read_query` and
      ended `failed` with `engine-unsupported`. Every word of that failure was true and
      none of it needed the model — `queryReadOnly` is a property of the provider, known
      from the connection this route has just resolved, and nothing about the objective
      can change it. So the run spent a run id, a grounding capture and a model turn to
      reach a sentence that was already available here.

      The decision is the manifest's `workflowAvailability`, which checks, in the order
      they exclude each other:

       - **The MODE.** Plan mode drafts on every engine and executes nothing it drafts,
         so an unsupported engine is no reason to refuse one.
       - **The WORKFLOW.** `operations` sends no statement at all, and refusing it for
         want of a statement path would withhold a workflow over a claim that is not true
         of it (#411), which is the same reason the rail's amber pre-start card does not
         gate Start. It is refused only on an engine that offers agent mode no curated
         reading, with the `agent-readings` requirement's sentence. The workflow has to be
         known first, and under Automatic it is: the rail classifies at
         `POST /api/agent/classify` and names the workflow in this request, so the
         refusal lands after the classify call and before the open.
       - **The ENGINE'S LANGUAGE**, from Studio's grant in the connection's engine record
         (`grants.statementLanguage`). Read here rather than probed
         off a constructed provider, because a construction is not free on the engines
         this refusal is about: on a single-writer file the second handle throws rather
         than opening (B49), and it is the same grant the rail and the safety strip
         read, so the notice and the refusal cannot disagree about which engines they
         are talking about.
       - **The REVIEW**, the engine record's `grants.agentExecution`, the grant the
         provider factory's statement profiles and the core read path read again at run time. An
         engine whose language would open the run but whose record grants no agent execution, or
         that requests a language its record does not grant, is answered with `notReviewedSentence`,
         naming it, and naming the operations workflow only where it opens. Read after the language,
         so an engine with neither keeps the no-adapter sentence below.
       - **The READ-ONLY STATEMENT SESSION**, the engine record's `offers.readOnlyStatements`. An
         engine whose record grants agent execution and whose provider package takes no read-only
         execute is answered with `noStatementSessionSentence`, naming it.
       - **The VARIANT and what it requires.** A language may have no variant of the
         workflow, or a variant whose tools need a reading this engine does not serve;
         either is refused with the manifest's own sentence.

      An engine with no language is answered with `noAdapterSentence`, the body of the
      posture the rail's own amber card shows as its reason: it names the
      engines of the served catalog that DO have such a path, that `operations` runs here
      where it opens, and that plan mode
      drafts here, so a refused user is told both ways forward rather than a third phrasing
      of the same fact. Every refusal names the engine by its record's display name
      (`startRefusalSentence`). The other three refusals carry the same marker, because they are the same kind
      of fact: the request has to change its workflow, its mode or its connection.

      Ahead of `admitAgentModel` on purpose: that gate probes the configured model,
      which is a model call. The engine fact needs no model to establish, so it is
      answered before one is spent.

      400 and not 422, and the difference is not cosmetic: `use-agent-run.ts` reads a
      422 from THIS route as the capability gate's verdict and renders "This model
      cannot drive an agent run", which would be false here. The request is what has to
      change — its workflow, its mode or its connection — and that is what 400 says; it
      is the same status the route's other cross-field refusal (`autoExecute` on a
      workflow that presents no answer) answers with.
    */
    const availability = workflowAvailability(
      mode as AgentRunMode,
      requestedWorkflow,
      engine,
      servedAvailabilityTables(),
    );
    if (!availability.open) {
      return badRequest(
        startRefusalSentence(availability, engine, servedClientCatalog().catalog),
        // The only refusal here that a client can already be explaining for itself, so
        // the only one that carries a code (#513).
        "engine-unsupported",
      );
    }
    /*
      An engine agent mode reads only beneath read roots its seed declares (its engine record's `readRootsRequired`
      grant, read from the record the served resolve answered), on a connection that declares none: refused here, before a run exists,
      for the reason the engine refusal above is. The provider would refuse the profile at its first acquisition, but
      an engine that declares no object kinds is grounded without one, so without this the run would open, take its
      first model turn and fail at its first read. Only a workflow that sends statements in agent mode: plan mode and
      the operations workflow read nothing beneath roots, and the roots decide neither (the operations workflow opens
      where the engine offers agent mode a curated reading).
    */
    if (
      mode === "agent" &&
      AGENT_WORKFLOW_SENDS_STATEMENTS[requestedWorkflow] &&
      engine.grants.readRootsRequired &&
      connection.agentReadRoots === undefined
    ) {
      return badRequest(READ_ROOTS_REQUIRED_SENTENCE, "read-roots-required");
    }
    // The hand-over replays the answer's statement in the user's editor; a variant that cannot auto-execute (a
    // command-line variant whose answer is never run on the editor's terms) refuses the setting rather than persisting
    // a run that would promise it. The workflow check above answers before the connection is resolved; this one is
    // the engine's, read from the same variant the rail and the system prompt read.
    if (autoExecute === true && availability.variant?.canAutoExecute !== true) {
      return badRequest(
        "autoExecute is not offered for this workflow on this engine: its answer is never run in the editor.",
      );
    }

    /*
      ON A SERVER-LEVEL CONNECTION A RUN READS ONE DATABASE (#1530), named in `catalog` and
      decided here, once: the connection itself names none, and a run that walked every
      database on the server to ground itself would open a session in each. Required exactly
      where the connection serves catalog sessions (`catalogServerLevel`: its record grants
      the server level, and it leaves the level's field empty and names no connection string), and refused on
      every other connection. The catalog is admitted on the server session's listing
      (`admitCatalog`) before the run exists, so a database the connection cannot open (one
      the package's listing leaves out, a template among them) is refused here rather than
      after the run's first drive. The admission waits within the engine's connect budget and
      the request's own signal: a client that leaves is answered 499 at once and an open past
      the budget 504, both not-sent, and no run is opened.
    */
    const serverLevel = catalogServerLevel(engine, connection);
    /** The connection the run reads through: the one naming `catalog` on a server-level connection, else its own. */
    let runConnection = connection;
    if (serverLevel !== null && catalog === undefined) {
      return badRequest(
        "This connection reaches every database on its server: name the database the run reads in catalog",
      );
    }
    if (catalog !== undefined) {
      if (serverLevel === null) {
        return badRequest(
          "catalog names a database only on a connection that reaches a whole server, and this one names its own",
        );
      }
      const execution = editorExecutionContext(guard.session, connection);
      await openWithinBudget(req.signal, packageConnectBudget(engine), (wait) =>
        admitCatalog(connection, engine, execution, catalog, wait),
      );
      runConnection = catalogSessionConnection(serverLevel, connection, catalog);
    }

    /*
      WHICH DATABASE this run reads, fingerprinted here because here is the only place
      that holds the resolved record: everything downstream holds an id. It is written
      onto the run, so a later follow-up can tell that the connection has been
      re-pointed since the conversation it continues was established (B68), and it is
      read below for exactly that. The password is excluded by `connectionIdentity`
      itself, which is why this is that function and not a hash of the record.
    */
    const connectionIdentityOfRun = connectionIdentity(runConnection, engine.connection.agentIdentityFields);

    /*
      Before a run exists, not after one has failed. A model that cannot call tools
      would otherwise open a run, spend a drive and end having answered in prose — the
      diagnosis gap #340 describes. The gate refuses only what the
      probe positively ESTABLISHED, so nothing that merely went wrong (a quota, a bad
      key, an unreachable endpoint) reaches here as a refusal; those still start, and
      the drive reports them in its own vocabulary. 422 rather than 400: the request is
      well-formed, and it is the server's configuration that cannot honour it. A
      configuration the model refused (a reasoning effort it does not take) is thrown
      instead, and the catch below answers it as the configuration error it is.
    */
    const gate = await admitAgentModel(mode as AgentRunMode);
    if (gate.kind === "refused") {
      // `disproved` travels beside `missing` because they answer different questions.
      // `missing` is what this run needed and did not get; `disproved` is what the
      // probe watched fail, which is the only half that says anything about what ELSE
      // the same model could be asked to do (#331 T4 review).
      return NextResponse.json(
        { error: gate.refusal.message, missing: gate.refusal.missing, disproved: gate.refusal.disproved },
        { status: 422 },
      );
    }

    const service = await getAgentRunService();

    /*
      A run may CONTINUE a conversation. Which runs it continues is DERIVED on the server
      from the predecessor's own ledger, never trusted from the request body, and a caller
      may only continue a run its own session opened, on this connection, that has ended.
      What the model is told of them is read from their ledgers when the run is driven.

      The rule that governs the failures is: a SHAPE error refuses, a RUNTIME condition
      DEGRADES. `previousRunId` is attached by the rail on its own — the user never
      typed it — so a predecessor that cannot be reached must not take down the question
      they DID type. Continuing a conversation is an enhancement, never a precondition
      for asking. The run opens, carries no conversation, and says so.

      Nothing is leaked by degrading that refusing did not leak: the same five reasons
      collapsed into one refusal before and collapse into one `declined: "unavailable"`
      now, so a caller guessing ids learns exactly what it could learn already. The sixth
      way a continuation does not happen - a predecessor established against another
      database - is `threadContextFor`'s own `"repointed"`, and it is split out because it
      is the only one that is not a FAILURE: it is reached only after all five checks
      below have PASSED, and the carry is then refused on purpose. That is also why it
      leaks nothing. It is NOT split out for a longer remedy - see the `connectionIdentity`
      field of the `start` call below, which writes the identity of the connection as it
      points NOW even for the declined run, so the follow-up after this one continues that
      run and carries (#512).
    */
    let thread: AgentThreadHeader | undefined;
    if (previousRunId !== undefined) {
      if (!isThreadContextEnabled()) {
        // No `threadId`: a refused continuation starts a conversation of its OWN, and
        // the fold names it after this run. Naming it after the run it was refused
        // would hand a later follow-up a root that was never part of the conversation.
        thread = { steps: [], text: "", declined: "disabled" };
      } else {
        let previous: AgentRunStatusReport | null = null;
        let failed: "unavailable" | "error" | null = null;
        try {
          previous = await service.status(previousRunId);
        } catch (error) {
          // Two KINDS of failure, recorded apart because they say different things: a
          // malformed id is about what the caller sent, an unreadable ledger is about
          // this server and says nothing about the id at all. Neither reaches the caller
          // as a distinction, and neither stops the run. Recorded rather than logged
          // because a fail-open decision has to carry its reason as data.
          // A ledger naming an id this Studio does not have is the owner's unreadable
          // run, and anyone else's run that is not theirs: its persisted actor decides,
          // so the 202 body tells no one else that such a run exists.
          if (error instanceof AgentRunUnavailableError) {
            failed = error.actor.sessionId === sessionPrincipal(guard.session) ? "error" : "unavailable";
          } else if (error instanceof AgentRunStoreError && error.reasonCode === "INVALID_RUN_ID") {
            failed = "unavailable";
          } else {
            failed = "error";
          }
        }
        if (
          failed === null &&
          (previous === null ||
            previous.record.actor.sessionId !== sessionPrincipal(guard.session) ||
            previous.record.connectionId !== connection.id ||
            !AGENT_TERMINAL_STATUSES.has(previous.record.status))
        ) {
          failed = "unavailable";
        }
        thread =
          failed === null && previous !== null
            ? // The database check is inside: a predecessor that read another database
              // declines here rather than handing its answers to a run reading this one,
              // under its own `declined: "repointed"` rather than this route's
              // `"unavailable"`.
              threadContextFor(previous.record, connectionIdentityOfRun)
            : { steps: [], text: "", declined: failed ?? "unavailable" };
      }
    }

    const input: AgentRunStartInput = {
      mode: mode as AgentRunMode,
      ...(permission === undefined ? {} : { permission }),
      // Spread rather than passed as `undefined`, so a body that named no workflow
      // reaches the store exactly as one written before the field did, and the
      // store's own default is the single place the answer is decided.
      ...(workflowType === undefined ? {} : { workflowType: workflowType as AgentRunWorkflowType }),
      // Spread for the same reason: absent must reach the store as the request that
      // predates the field, and the store's default decides what that means.
      ...(workflowSource === undefined ? {} : { workflowSource: workflowSource as AgentRunWorkflowSource }),
      // Spread for the same reason again: absent reaches the store as the request that
      // predates the field, and the store's default decides what that means.
      ...(workflowReading === undefined ? {} : { workflowReading: workflowReading as AgentRunWorkflowReading }),
      // Spread for the same reason, and it matters more here: the store's `false` is
      // the single place "nobody asked" is turned into an answer.
      ...(autoExecute === undefined ? {} : { autoExecute }),
      // The gate's own verdict, carried onto the run rather than re-derived later: a
      // resumed drive must ask this model the way the first drive asked, and only the
      // start path is in a position to have probed.
      ...(gate.protocol === "native" ? {} : { toolProtocol: gate.protocol }),
      // Spread for the same reason as the fields above: absent reaches the store as
      // the request that predates the field, so a run that starts its own conversation
      // writes the same bytes a run opened before conversations existed did.
      ...(thread === undefined ? {} : { thread }),
      // The connection's engine, and the language and the verifier the run was opened under,
      // the last two written only where they differ from what their absence reads as.
      ...persistedRunFacts(mode as AgentRunMode, requestedWorkflow, connection.type, availability),
      actor: runActorOf(guard.session),
      connectionId: connection.id,
      // The database this run is ACTUALLY reading, written unconditionally - including
      // on a run whose conversation was just declined as `"repointed"`. That is what
      // makes the decline one question long: the rail's next follow-up continues this
      // run, and this identity is the one it will be compared against. Writing the
      // predecessor's instead would keep declining, which is what the rail's copy used
      // to promise and the code never did (#512).
      connectionIdentity: connectionIdentityOfRun,
      ...(catalog === undefined ? {} : { catalog }),
      objective,
      ...(attached.attachments.length === 0 ? {} : { attachments: attached.attachments }),
    };

    /*
      ONE QUESTION WORKS AT A TIME IN A CONVERSATION (#3890). Looking and opening are one step for each conversation of
      a person, so of two questions that arrive together the second sees the run of the first. It is one step in this
      process only: two replicas can let two questions pass, and both are then kept and shown in their order.
    */
    const continued = conversationId ?? thread?.threadId;
    const opened =
      continued === undefined
        ? await service.start(input)
        : await oneAtATime([input.actor.sessionId, continued], async () => {
            const head = await service.conversationHead(input.actor.sessionId, continued);
            // Named by its previous run (`previousRunId`): the earlier questions were read above.
            if (conversationId === undefined) {
              const working = head?.workingRunId ?? null;
              return working === null ? service.start(input) : questionAtWork(working);
            }
            if (head === null) return noSuchConversation();
            if (head.connectionId !== connection.id || head.catalog !== catalog) {
              return badRequest("This conversation is about another connection or database: start a new one");
            }
            if (head.workingRunId !== null) return questionAtWork(head.workingRunId);
            return service.start({
              ...input,
              thread: continuedThread(conversationId, head.last, connectionIdentityOfRun),
            });
          });
    if (opened instanceof NextResponse) return opened;
    const record = opened;

    // Driven in this process rather than over a loopback hop back through this
    // same middleware. The run's durability does not depend on this call
    // surviving: everything it does is written to the ledger first, so a drive
    // that dies leaves a run that CAN be resumed — the local resume sweep (#1000)
    // asks for one on its own, so a process that dies mid-run leaves it running only until the
    // sweep's next pass finds it stale (backlog B9 for what that
    // still does not cover).
    void driveAgentRun(record.runId).catch((error: unknown) => {
      logger.error("Agent run drive ended in failure", error, { route: "api/agent/runs", runId: record.runId });
    });

    // The PERSISTED values are echoed, never the request's: a caller that omitted a
    // workflow type learns which one its run actually opened as.
    return NextResponse.json(
      {
        runId: record.runId,
        status: record.status,
        mode: record.mode,
        ...(record.permission === undefined ? {} : { permission: record.permission }),
        workflowType: record.workflowType,
        workflowSource: record.workflowSource,
        workflowReading: record.workflowReading,
        autoExecute: record.autoExecute,
        // The conversation this run actually belongs to, which is how the rail learns
        // both what it may render and — through `declined` — that continuing one was
        // asked for and did not happen. Echoed from the RECORD, so a run that started
        // its own conversation reports the thread of one the fold gave it.
        thread: record.thread,
        ...(record.catalog === undefined ? {} : { catalog: record.catalog }),
      },
      { status: 202 },
    );
  } catch (error) {
    return createErrorResponse(error, { route: "api/agent/runs", scrub });
  }
}
