import { NextRequest, NextResponse } from "next/server";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { INVALID_REQUEST_BODY, readJsonObject } from "@/lib/api/json-object-body";
import { createErrorResponse } from "@/lib/api/errors";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { requestCatalog } from "@/lib/db/catalog-scope";
import { assertEditorFieldsOffered, editorTarget } from "@/lib/api/editor-provider";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { enterSessionCall, sessionScopeKey } from "@/lib/api/session-exclusivity";
import { sessionPrincipal } from "@/lib/session-principal";
import { readBoundParams } from "@/lib/api/bound-params";
import { checkEditorQuery, openWithinBudget, runEditorQuery } from "@/lib/api/editor-query";
import { isPackageFailure, packageFailureAnswer } from "@/lib/api/package-errors";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { ObjectRouteError, objectRouteErrorBody, optionalDatabase } from "@/lib/api/object-route";
import type { PlanMode } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix } from "@/lib/sql/select-prefix";
import { planOf, planStatementOf } from "@/lib/plan/server-plan";
import { countCodeStatements } from "@/lib/sql/statement-splitter";
import { hasLoneCarriageReturnInLineComment, hasUnterminatedSpan } from "@/lib/sql/spans";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { writtenPosition } from "@/lib/db/utils/query-limiter";
import { admitQueryExecution } from "@/lib/query-events/admission";
import { gateHttpRun } from "@/lib/api/run-confirmation";
import { runConfirmationIssuerForSession } from "@/lib/api/run-confirmation-token";
import { queryEventStart } from "@/lib/query-events/build";
import {
  queryEventRequest,
  recordExecutedUnit,
  recordRefusedRequest,
  requestedConnectionId,
} from "@/lib/query-events/route-events";

/** The label this route's failures and late failures are logged under. */
const ROUTE = "api/db/query";

/**
 * The error an unreadable `explain` field gets. It names the whole allowed shape
 * rather than what was sent, the way `BOUND_PARAMS_MESSAGE` does.
 */
const EXPLAIN_REQUEST_MESSAGE = 'explain must be { "mode": "estimate" } or { "mode": "analyze" }';

type ExplainRequestResult =
  { valid: true; explain: { mode: PlanMode } | undefined } | { valid: false; message: string };

/**
 * Read a request's `explain` field: the ASK for a plan, not a statement (#574).
 *
 * The EXPLAIN statement is built on this side because the accepted form is not
 * always knowable before connecting. Measured 2026-09-06 over one wire
 * protocol: `EXPLAIN FORMAT=JSON SELECT 1` is refused by four wire-compatible
 * servers, while a plain `EXPLAIN SELECT 1` is accepted on every one of them. `POST /api/db/provider-meta` never connects
 * (#457), so the client cannot be told which form to build; it asks for a mode
 * and the connected provider's capabilities decide the rest.
 */
function readExplainRequest(value: unknown): ExplainRequestResult {
  if (value === undefined) return { valid: true, explain: undefined };
  if (typeof value !== "object" || value === null) return { valid: false, message: EXPLAIN_REQUEST_MESSAGE };

  const mode = (value as { mode?: unknown }).mode;
  if (mode !== "estimate" && mode !== "analyze") return { valid: false, message: EXPLAIN_REQUEST_MESSAGE };

  return { valid: true, explain: { mode } };
}

/** The sentence of a declined plan whose builder gives no reason of its own. */
const NOT_A_QUERY = "Only SELECT statements can be explained";

/**
 * The sentence of an explain that binds `params` where the engine's plan statement is not the statement asked behind a
 * prefix, so its placeholders could not be the ones the values were written for.
 */
const PARAMS_NOT_PREFIXED =
  "A statement with bound values is explained only where the engine's plan statement is that statement behind a prefix.";

/**
 * The answer to an explain of a statement the engine does not explain: 400 `PLAN_DECLINED`, with the builder's
 * sentence as `reason` and as `error`, or `reason` null and `error` saying only that a SELECT is explained.
 */
function planDeclined(reason: string | null): NextResponse {
  return NextResponse.json({ error: reason ?? NOT_A_QUERY, code: ApiErrorCode.PLAN_DECLINED, reason }, { status: 400 });
}

export async function POST(req: NextRequest) {
  // Moved ahead of req.json(): an unauthenticated caller no longer gets a body parsed on its
  // behalf, and the rate limiter sees the request before any work is done for it.
  const guard = await guardRoute({ route: "POST /api/db/query", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // THE QUERY EVENT OF THIS REQUEST (docs/GOVERNANCE.md#query-events). What it names is held out here, so the `catch`
  // below can record a request that failed at any step: refused before its connection resolved, refused by the
  // admission gate, or run. `stage` says which, and the statement is the text the user submitted, never the EXPLAIN or
  // the bound built from it.
  const started = queryEventStart();
  const events = queryEventRequest("editor", guard.session, req);
  let requestedId: string | undefined;
  let connection: EngineConnection | undefined;
  // Core's scrub of the resolved connection, for the run and the `catch` below: before the connection resolves no
  // provider ran.
  let scrub: ProviderTextScrub | undefined;
  let submitted: string | null = null;
  let explainMode: PlanMode | undefined;
  let stage: "request" | "admission" | "execution" = "request";
  // Whether the failure the `catch` below answers was logged already, as a provider package's (`answeredFailure`).
  const failure = { logged: false };
  let releaseSessionCall: (() => void) | undefined;

  try {
    // A body that is not a JSON object is a malformed request, refused before any connection resolves.
    const body = await readJsonObject(req);
    if (body === null) {
      return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    }
    // `options` is handed on as the page options it names, as it was when the body was read untyped.
    const { sql, options = {}, queryId } = body as { options?: QueryPrepareOptions } & Record<string, unknown>;
    requestedId = requestedConnectionId(body);
    submitted = typeof sql === "string" ? sql : null;

    // An engine of an admitted provider package is served too: its connection resolves with every guard of every route,
    // with the server catalog's record of its engine, whose offers decide each step below that differs between engines,
    // and every engine opens through one open and runs through one run (`editorTarget`, `runEditorQuery`).
    const { connection: named, engine } = await resolveServedConnection(body, guard.session);
    // The connection as the engine-neutral readers of its fields take it (the scrub, the gate, the events), which read
    // no row keyed by its type, so a package's connection is read as any other. The scrub is core's scrub of any
    // record's connection, as Test Connection's is: a `database` the route applies below is no secret, so it is the
    // scrub of the connection that runs.
    connection = named;
    scrub = connectionTextScrub(named, undefined, "any");

    // A `sql` that is present but not a string, a falsy one (0, false) included, is refused in words: a truthy one
    // reached the provider and answered 500 with its own TypeError. A missing (null) or empty one keeps its answer.
    if (sql != null && typeof sql !== "string") {
      return NextResponse.json({ error: "sql must be a string" }, { status: 400 });
    }
    if (!sql) {
      return NextResponse.json({ error: "Connection and query are required" }, { status: 400 });
    }
    // The id a provider tracks the run under and the cancel route names it by: a provider
    // sends it on to the engine or keys a Map with it, so only a string (#1364).
    if (queryId !== undefined && typeof queryId !== "string") {
      return NextResponse.json({ error: "queryId must be a string" }, { status: 400 });
    }

    // The page bounds, the connection's statement timeout and the console text bound the engine's statement language
    // row states, where it states one, before any open (`src/lib/api/editor-query.ts`).
    const refusal = checkEditorQuery({
      statement: sql,
      engine,
      options,
      queryTimeout: connection.queryTimeout,
    });
    if (refusal !== null) {
      return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    }

    // A generated statement sends its values here rather than writing them into the
    // SQL (#290). They go straight to the driver's bind path, so what may be bound
    // is decided before the provider is even reached.
    const bound = readBoundParams(body.params);
    if (!bound.valid) {
      return NextResponse.json({ error: bound.message }, { status: 400 });
    }

    const explain = readExplainRequest(body.explain);
    if (!explain.valid) {
      return NextResponse.json({ error: explain.message }, { status: 400 });
    }
    explainMode = explain.explain?.mode;

    // AN EXPLAIN PREFIXES ONE STATEMENT (#1311). Handed `SELECT 1 AS a; INSERT ...` it
    // explained the SELECT and the simple-query protocol then RAN the INSERT as a
    // statement of its own: measured on three wire-compatible servers, one RUN of that
    // text applied the INSERT twice, once in the run
    // and once in its background plan request. A plan of several statements is not a
    // plan of anything, so the text is refused before a provider is opened. It is read
    // under the engine record's statement grammar, the one the editor splits a run with, so a
    // `;` inside a quote or a comment is not a second statement, and neither is a note
    // after the final `;` (a fragment of comments only is not counted). A text with a
    // run the grammar cannot close is refused too: the splitter finds no boundary in
    // it, yet `SELECT E'\''; INSERT ...` is two statements to an engine with escape strings. So is a text whose
    // line comment holds a lone carriage return, which ends the comment on one engine and
    // not on a wire-compatible one, so the code after it is a second statement to one. Only SQL text
    // is counted, as the record's grants read it, never as a declaration states it: an engine
    // whose text Studio reads as not SQL enforces one statement in its own parser (its
    // provider refuses a second statement), and the SQL counter would read a `;` in its comment
    // as a boundary; a provider package's engine whose plan Studio builds is offered one only
    // where Studio reads its text as SQL, so its text is always counted, and one whose plan is
    // asked by request may read as not SQL, its own parser then holding it to one statement, or
    // state no grammar to count it under, its run gate then asking about every statement.
    // Read only where the engine's record offers a plan: any other engine's explain is refused
    // by name below.
    const explainGrammar = engine.grants.readsSqlText ? engine.statementGrammar : null;
    if (explain.explain && engine.offers.explain && explainGrammar !== null) {
      if (
        typeof sql === "string" &&
        (countCodeStatements(sql, explainGrammar) > 1 ||
          hasUnterminatedSpan(sql, explainGrammar) ||
          hasLoneCarriageReturnInLineComment(sql, explainGrammar))
      ) {
        return NextResponse.json({ error: "Only a single statement can be explained" }, { status: 400 });
      }
    }

    // The database one RUN should reach. A key lives in exactly one numbered database and
    // `GET <key>` cannot name it, so a tab opened under a chosen database carries the number here
    // (`QueryTab.databaseOverride`) and the statement runs where the key is.
    //
    // READ RATHER THAN THROWN: this route answers body fields in its own style, and
    // `createErrorResponse` does not know `ObjectRouteError` — a throw from here would reach it as a
    // generic 500. The sentence itself is `optionalDatabase`'s and is shared with
    // `POST /api/db/keys/scan`, so the two routes cannot drift about what an invalid `database` is.
    let database: number | undefined;
    try {
      database = optionalDatabase(body, "database");
    } catch (error) {
      if (!(error instanceof ObjectRouteError)) throw error;
      // The SAME body shape and status `handleObjectRequest` renders for it, so a caller cannot tell
      // which of the two routes refused the field.
      return NextResponse.json(objectRouteErrorBody(error), { status: error.status });
    }

    // An editor statement or a field the engine's record does not offer is refused by name, 400 not-sent, after every
    // malformed field's 400 and before the gate, so nothing is classified, opened or run for it
    // (`assertEditorFieldsOffered`), which hands back the record's plan offer for an explain.
    const offer = assertEditorFieldsOffered(engine, {
      connection,
      body,
      explain: explain.explain !== undefined,
      database,
      unlimited: options.unlimited === true,
    });

    // How the plan is asked: by a statement the server builds of the engine's own language, or by sending the editor's
    // statement with the execute request field `plan` (`EngineRecord.plan`). The gate reads it, and a built plan is asked
    // only of a text that leads with SELECT or WITH under the grammar its offer carries: any other is declined before the
    // gate and the open, so nothing is classified, opened or sent for it.
    if (offer?.asked === "statement" && classifySelectPrefix(sql, offer.grammar) === null) {
      return planDeclined(null);
    }

    if (database !== undefined) {
      /*
       * A key-space `database`: the record's offer answered whether its walk names a numbered database and its grant
       * opens no local file the field would name instead (`packageDatabaseOffer` in src/lib/db/server-catalog-compose.ts),
       * and `assertEditorFieldsOffered` above refused the field where it does not hold. Applied after the seed resolve
       * and to what it answered, touching that one member, before the gate, so a token binds the connection that runs,
       * and before the open, whose open check and open context read the connection with the number applied.
       */
      connection = { ...connection, database: String(database) };
    }

    // The server's confirmation gate, one for every engine, reading the statement with the reader the engine's record
    // offers: after every field check and after the database override, so a token binds the connection that runs, and
    // before the admission gate and any open, so a request it answers opens nothing, runs nothing and records no
    // query event.
    const catalog = requestCatalog(body);
    const gate = await gateHttpRun({
      route: "query",
      issuer: runConfirmationIssuerForSession(guard.session),
      connection,
      engine,
      catalog,
      sql,
      params: bound.params,
      confirmation: body.confirmation,
      explain:
        offer === null
          ? false
          : offer.asked === "statement"
            ? "built"
            : offer.background
              ? "by-request-unrun"
              : "by-request",
    });
    if (gate.kind === "answer") return NextResponse.json(gate.body, { status: gate.status });

    const scopeKey = sessionScopeKey(connection, catalog, editorExecutionContext(guard.session, connection).owner);
    if (scopeKey !== undefined) {
      const access = enterSessionCall(scopeKey, sessionPrincipal(guard.session), "query");
      if (!access.ok) {
        return NextResponse.json(
          {
            error: "A schema migration is currently running on this connection.",
            code: access.samePrincipal ? ApiErrorCode.TRANSACTION_CALL_RUNNING : ApiErrorCode.TRANSACTION_NOT_OWNED,
          },
          { status: 409 },
        );
      }
      releaseSessionCall = access.release;
    }

    // Before the open: a request the gate refuses opens nothing and runs nothing.
    stage = "admission";
    admitQueryExecution();
    stage = "execution";

    // THE OPEN, ONE FOR EVERY ENGINE: the editor's session of the connection's record in the factory's editor cache
    // (`editorTarget`), a provider package's session. The editor
    // file-access posture rides on the server-derived execution context: an admin keeps the full editor reach, every
    // other role opens with external access off, and so does every role on a seed a non-admin role can use, whose one
    // handle they share (non-admin file access to an embedded engine). The open is waited for within the connect budget the engine's
    // record states (`packageConnectBudget`) and while the request stays (`openWithinBudget`): a wait that ends answers
    // 504 or 499, not-sent, and the open goes on for the next request. A failure is answered in the words the record
    // offers (`answeredFailure`). `opening` holds the connection narrowed for the callback, which TypeScript does not
    // narrow `connection` in.
    const opening = connection;
    const target = await openWithinBudget(req.signal, packageConnectBudget(engine), (wait) =>
      editorTarget(guard.session, opening, engine, catalog, wait),
    ).catch(answeredFailure(engine, "open", scrub, failure));

    // The statement that actually runs. For an explain request whose plan is a statement it is the one the server's plan
    // seam builds in the format the console target supports, under the engine record's grammar, never the caller's own
    // SQL: falling back to that would execute e.g. an UPDATE the user only asked to see (#201). A statement the builder
    // declines is answered `PLAN_DECLINED` with its sentence, and nothing is sent. It is marked as a statement Studio
    // composed, so a provider package's session is sent it as built, every row as its page. A plan asked by request is
    // the one exception: the caller's own statement is sent with the execute request field `plan`, as written and every
    // row as its page, to a session whose execute honours `plan` (`packagePlanOffer`), and only once the gate above
    // found that it runs without asking (`PLAN_BY_REQUEST_REFUSAL`), or where the engine states it runs nothing it plans.
    //
    // Bound `params` may come with it and are bound to the BUILT statement only where it is the statement asked behind a
    // prefix, so the placeholders are the same ones in the same order, which is what the background plan request of PR
    // #304 relies on; refusing them there would take the plan away from every generated statement that sends its values
    // separately (#290). A plan statement that rewrites the statement (cuts a clause, wraps it) is sent only for a
    // request that states no `params`, and one that states them is answered `PLAN_DECLINED` with `PARAMS_NOT_PREFIXED`,
    // nothing sent: the SDK's `plan-statement` form does not hold a prefix, since a plan statement may rewrite the
    // statement where nothing is bound to it.
    let statement = sql;
    let planFormat: string | undefined;
    if (explain.explain && offer !== null) {
      // Only an engine whose record offers a plan reaches here (`assertEditorFieldsOffered`): a provider package's
      // session's, the format its open stated or else its record's, the format provider-meta names for the same session.
      const capabilities = target.explainSupport();
      if (!capabilities.supportsExplain || capabilities.explainFormat === undefined) {
        return NextResponse.json({ error: "This server does not support EXPLAIN" }, { status: 400 });
      }
      planFormat = capabilities.explainFormat;
      if (offer.asked === "statement") {
        const built = planStatementOf(engine, offer, planFormat, sql, explain.explain.mode);
        if ("declined" in built) return planDeclined(built.declined);
        if (bound.params !== undefined && !built.statement.endsWith(sql)) return planDeclined(PARAMS_NOT_PREFIXED);
        statement = built.statement;
      }
    }

    // The run itself, one for every engine, the steps the VS Code extension's backend child runs too
    // (`src/lib/api/editor-query.ts`), on what the open answered.
    const { body: answered } = await runEditorQuery(target, {
      statement,
      // The engine counts in the statement sent, a plan's with its prefix, and the answer counts in the request's text.
      inRequest: (position) => writtenPosition(position, sql, statement),
      ...(planFormat !== undefined && offer?.asked === "statement" && { composed: true as const }),
      ...(planFormat !== undefined && offer?.asked === "request" && { plan: true as const }),
      options,
      params: bound.params,
      queryId,
      signal: req.signal,
      route: ROUTE,
      scrub,
    }).catch(answeredFailure(engine, "execute", scrub, failure));
    recordExecutedUnit(events, {
      connection,
      statement: submitted,
      started,
      explain: explainMode,
      ended: { rowCount: answered.rowCount },
    });
    return NextResponse.json({
      ...answered,
      // The plan drawn on the server from the rows the plan request answered, or null for rows its reader cannot read;
      // the browser draws it as it arrives and reads no format.
      ...(planFormat !== undefined && { plan: planOf(engine, planFormat, answered.rows) }),
      ...(gate.unconfirmed && { confirmation: "unconfirmed" }),
    });
  } catch (error) {
    if (stage === "execution") {
      recordExecutedUnit(events, {
        connection: connection as EngineConnection,
        statement: submitted,
        started,
        explain: explainMode,
        ended: { error },
      });
    } else if (stage === "admission" || (connection === undefined && error instanceof SeedConnectionError)) {
      recordRefusedRequest(events, { requestedId, connection, statement: submitted, started, error });
    }
    // Once the connection resolved, a provider may have run: its error answers with the connection's scrub, and a
    // package's failure `answeredFailure` logged gets no second line.
    return createErrorResponse(error, { route: ROUTE, scrub, logged: failure.logged });
  } finally {
    releaseSessionCall?.();
  }
}

/**
 * How a failure of the editor's `call` on `engine` reaches the client: the one answer of a provider package's failure,
 * as Test Connection reads it (`packageFailureAnswer` in src/lib/api/package-errors.ts).
 * Studio's own failure is answered as raised, through the connection's scrub; a package's open
 * failure as a not-sent error of the kind it raised or else a not-sent connection error; a refusal of
 * what a package answered as the package's defect; and a package's own words only where its register row grants them, through core's `scrub`. A package's failure is logged
 * there once (`isPackageFailure`), which `failure.logged` records for the route's answer, so it writes no second line.
 */
function answeredFailure(
  engine: EngineRecord,
  call: "open" | "execute",
  scrub: ProviderTextScrub,
  failure: { logged: boolean },
): (error: unknown) => never {
  return (error) => {
    failure.logged = isPackageFailure(error);
    throw packageFailureAnswer(engine, call, error, scrub, ROUTE);
  };
}
