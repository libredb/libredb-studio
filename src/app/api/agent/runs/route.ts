import { NextResponse } from "next/server";
import { sessionPrincipal } from "@/lib/session-principal";
import { persistedRunFacts, workflowAvailability } from "@/lib/agent/agent-manifest";
import { attachmentsOf } from "@/lib/agent/attachment-request";
import { admitAgentModel } from "@/lib/agent/capability-gate";
import { isThreadContextEnabled } from "@/lib/agent/config";
import { columnValuesOf } from "@/lib/agent/column-values-body";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { AGENT_MAX_OBJECTIVE_LENGTH } from "@/lib/agent/execution-policy";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { startRefusalSentence } from "@/lib/agent/posture";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { runActorOf } from "@/lib/agent/run-actor";
import { oneAtATime } from "@/lib/agent/one-at-a-time";
import { AGENT_PERMISSIONS, isAgentPermission } from "@/lib/agent/permission";
import type { AgentRunStartInput } from "@/lib/agent/run-service";
import { driveAgentRun, getAgentRunService } from "@/lib/agent/runtime";
import { threadContextFor } from "@/lib/agent/thread-context";
import {
  AGENT_WORKFLOW_SENDS_STATEMENTS,
  type AgentChosenContainers,
  type AgentRunFailureReason,
  type AgentRunRecord,
  type AgentThreadHeader,
} from "@/lib/agent/types";
import { admitChosenContainers, containersRefusal, requestedContainers } from "@/lib/api/agent-chosen-containers";
import { historyPageRequest } from "@/lib/api/agent-history-page";
import { agentOff } from "@/lib/api/agent-off";
import { createErrorResponse } from "@/lib/api/errors";
import { noSuchConversation, questionAtWork } from "@/lib/api/conversation-answers";
import { openWithinBudget } from "@/lib/api/editor-query";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { type PackageAnswers, packageAnswers } from "@/lib/api/package-errors";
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
 *  - A run is opened with a `permission` (#3890), which is fixed at start: `AGENT_PERMISSIONS` says which mode and
 *    workflow it opens. Tool selection and the goal verifier are server-side functions of the run's PERSISTED mode and
 *    workflow, so a later request cannot widen a run or change what it is for.
 *  - **A run whose workflow sends a statement is refused on an engine whose provider
 *    has no read-only statement path**, from the connection's own type and before a run
 *    id exists (#512). It is the one refusal here that is about the
 *    DATABASE rather than the request's own consistency, and it is narrowed by the
 *    workflow: `operations` sends no statement, so it opens on every engine that offers
 *    agent mode a curated reading.
 */

const ROUTE = "POST /api/agent/runs";

/**
 * Bounded because it is written to the ledger and into every prompt the run makes.
 * Imported rather than written here: the panel bounds the same value.
 */
const MAX_OBJECTIVE_LENGTH = AGENT_MAX_OBJECTIVE_LENGTH;

/**
 * A refusal a CLIENT has to be able to tell apart from the route's other `400`s, as a
 * code rather than as prose (#513).
 *
 * Every other refusal here is a rule the caller reads off the message. These two the panel answers with the permission
 * that works on the engine, so it needs to know WHICH refusal this is, and `400` cannot tell it. The names are
 * `AgentRunFailureReason`'s own, because the same facts travel under them on a run that ended this way; the other end
 * of the wire is `conversation-wire.ts`.
 */
type AgentStartRefusalCode = Extract<AgentRunFailureReason, "engine-unsupported" | "read-roots-required">;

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
  const context = threadContextFor(last, connectionIdentityOfRun);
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
 * other agent route (`agentOff`), so an unauthenticated caller learns nothing.
 */
export async function GET(req: Request) {
  const guard = await guardRoute({ route: "GET /api/agent/runs", bucket: "query", aiAssistance: true, request: req });
  if ("response" in guard) return guard.response;

  const off = agentOff();
  if (off !== null) return off;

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
  const off = agentOff();
  if (off !== null) return off;

  // Set once the connection resolves: from then on a session may open (the database the run reads, on the
  // connection's own credential), so a failure answered below passes core's scrub of every provider of that
  // connection ("any") to `createErrorResponse`, which keeps the failure's own status, code, kind and outcome when its
  // text is withheld.
  let scrub: ProviderTextScrub | undefined;
  // The failures of the engine's package that were answered, and logged, while the chosen containers were checked.
  let answers: PackageAnswers | undefined;
  try {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return badRequest("Request body must be JSON");
    }

    const { permission, objective, connectionId, catalog, conversationId } = body;
    if (!isAgentPermission(permission)) {
      return badRequest(`permission must be one of ${Object.keys(AGENT_PERMISSIONS).join(", ")}`);
    }
    const { mode, workflowType } = AGENT_PERMISSIONS[permission];
    if (typeof objective !== "string" || objective.trim().length === 0) {
      return badRequest("objective must be a non-empty string");
    }
    if (objective.length > MAX_OBJECTIVE_LENGTH) {
      return badRequest(`objective must be at most ${MAX_OBJECTIVE_LENGTH} characters`);
    }
    const attached = attachmentsOf(body.attachments);
    if ("refusal" in attached) return badRequest(attached.refusal);
    const values = columnValuesOf(body.columnValues, permission);
    if ("refusal" in values) return badRequest(values.refusal);
    if (body.connection !== undefined) {
      return badRequest(
        "A question needs a connectionId the server can resolve; an inline connection cannot be read again",
      );
    }
    if (typeof connectionId !== "string" || connectionId.trim().length === 0) {
      return badRequest("connectionId must be a non-empty string");
    }
    if (conversationId !== undefined && (typeof conversationId !== "string" || conversationId.trim().length === 0)) {
      return badRequest("conversationId must be a non-empty string when provided");
    }
    if (catalog !== undefined && (typeof catalog !== "string" || catalog.trim().length === 0)) {
      return badRequest("catalog must be a non-empty string when provided");
    }

    const limited = requestedContainers(body, permission);
    if ("refusal" in limited) return badRequest(limited.refusal);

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
         of it (#411). It is refused only on an engine that offers agent mode no curated
         reading, with the `agent-readings` requirement's sentence.
       - **The ENGINE'S LANGUAGE**, from Studio's grant in the connection's engine record
         (`grants.statementLanguage`). Read here rather than probed
         off a constructed provider, because a construction is not free on the engines
         this refusal is about: on a single-writer file the second handle throws rather
         than opening (B49), and it is the same grant the panel's permission menu
         reads, so the notice and the refusal cannot disagree about which engines they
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

      An engine with no language is answered with `noAdapterSentence`: it names the
      engines of the served catalog that DO have such a path, that `operations` runs here
      where it opens, and that the agent
      can suggest queries here, so a refused user is told both ways forward rather than a third phrasing
      of the same fact. Every refusal names the engine by its record's display name
      (`startRefusalSentence`). The other three refusals carry the same marker, because they are the same kind
      of fact: the request has to change its workflow, its mode or its connection.

      Ahead of `admitAgentModel` on purpose: that gate probes the configured model,
      which is a model call. The engine fact needs no model to establish, so it is
      answered before one is spent.

      400 and not 422, and the difference is not cosmetic: `conversation-wire.ts` reads a
      422 from THIS route as the capability gate's verdict on the model, which would be false here. The request is what has to
      change, its workflow, its mode or its connection, and that is what 400 says.
    */
    const availability = workflowAvailability(mode, workflowType, engine, servedAvailabilityTables());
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
      AGENT_WORKFLOW_SENDS_STATEMENTS[workflowType] &&
      engine.grants.readRootsRequired &&
      connection.agentReadRoots === undefined
    ) {
      return badRequest(READ_ROOTS_REQUIRED_SENTENCE, "read-roots-required");
    }
    if (limited.containers !== undefined) {
      const refusal = containersRefusal(engine, limited.containers);
      if (refusal !== null) return badRequest(refusal);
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
        "This connection reaches every database on its server: name the database the question reads in catalog",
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
      WHAT THE QUESTION IS LIMITED TO, held to what the agent's own user is listed before the run exists, as the
      database above is, and on the connection that names it.
    */
    let chosen: AgentChosenContainers | undefined;
    if (limited.containers !== undefined) {
      answers = packageAnswers(engine, scrub, "api/agent/runs");
      const admitted = await admitChosenContainers({
        session: guard.session,
        connection: runConnection,
        engine,
        permission,
        containers: limited.containers,
        caller: req.signal,
        scrub,
        answers,
      });
      if ("refusal" in admitted) return badRequest(admitted.refusal);
      chosen = admitted.chosen;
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
      configuration the model refused (a reasoning effort it does not take) and a setting
      that became unknown are thrown instead, and the catch below answers them as the
      configuration errors they are.
    */
    const gate = await admitAgentModel(mode);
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

    const input: AgentRunStartInput = {
      mode,
      permission,
      workflowType,
      // The gate's own verdict, carried onto the run rather than re-derived later: a
      // resumed drive must ask this model the way the first drive asked, and only the
      // start path is in a position to have probed.
      ...(gate.protocol === "native" ? {} : { toolProtocol: gate.protocol }),
      // The connection's engine, the language the run was opened under where it is not SQL, and the rule it is judged by.
      ...persistedRunFacts(mode, connection.type, availability),
      actor: runActorOf(guard.session),
      connectionId: connection.id,
      // The database this run is ACTUALLY reading, written unconditionally - including
      // on a run whose conversation was just declined as `"repointed"`. That is what
      // makes the decline one question long: the next follow-up continues this
      // run, and this identity is the one it will be compared against. Writing the
      // predecessor's instead would keep declining (#512).
      connectionIdentity: connectionIdentityOfRun,
      ...(catalog === undefined ? {} : { catalog }),
      ...(chosen === undefined ? {} : { chosen }),
      objective,
      ...(attached.attachments.length === 0 ? {} : { attachments: attached.attachments }),
      ...values,
    };

    /*
      ONE QUESTION WORKS AT A TIME IN A CONVERSATION (#3890). Looking and opening are one step for each conversation of
      a person, so of two questions that arrive together the second sees the run of the first. It is one step in this
      process only: two replicas can let two questions pass, and both are then kept and shown in their order.
    */
    const opened =
      conversationId === undefined
        ? await service.start(input)
        : await oneAtATime([input.actor.sessionId, conversationId], async () => {
            const head = await service.conversationHead(input.actor.sessionId, conversationId);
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

    // The PERSISTED values are echoed, never the request's.
    return NextResponse.json(
      {
        runId: record.runId,
        status: record.status,
        permission: record.permission,
        // The conversation this run actually belongs to, which is how the panel learns
        // both what it may render and — through `declined` — that continuing one was
        // asked for and did not happen. Echoed from the RECORD, so a run that started
        // its own conversation reports the thread of one the fold gave it.
        thread: record.thread,
        ...(record.catalog === undefined ? {} : { catalog: record.catalog }),
        // The chosen ones alone; the names of the others stay on the server (`readerRecord`).
        ...(record.chosen === undefined ? {} : { containers: record.chosen.containers }),
      },
      { status: 202 },
    );
  } catch (error) {
    return createErrorResponse(error, { route: "api/agent/runs", scrub, logged: answers?.logged(error) });
  }
}
