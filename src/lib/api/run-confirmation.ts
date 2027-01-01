/**
 * @file The server's confirmation gate on a run (FND-5).
 *
 * The gate is an explicit second step, not an authorization check: whoever holds a session can ask for a token and send
 * it back, so a token proves that the run it confirms is the one the server classified, never that a person read the
 * dialog, and a typed value proves that the request carries the expected text, not that a person typed it. The
 * production escalation reads the environment of the connection the request resolved, which for an inline connection,
 * and in the VS Code extension for the person's own `libredb.connections` entry, is what the caller sent, so there it
 * guards against a mistake and is no control. A token is accepted once per process, so behind several replicas at most
 * once by each within its lifetime.
 *
 * `POST /api/db/query`, `POST /api/db/multi-query` and `POST /api/db/transaction` (its `query` action) call `gateRun`
 * after their own field checks and before the admission gate and any provider, and so does the VS Code extension's
 * backend child on every `query/run` (route `vscode/query/run`, vscode-extension/ARCHITECTURE.md), each handing it the server
 * catalog's record of the connection's engine. It classifies the submitted statement with `confirmationVerdict`, the one
 * verdict function the web editor's dialog and `POST /api/db/statement/analyze` read too, over the reading of the
 * engine's record (`readingOfRecord`), for every engine alike and never by the connection's type: the record's
 * statement language row (`EngineRecord.statementLanguageRow`, the row compiled
 * from the statement language data a package's declaration states, none where the statements are SQL), its statement
 * grammar (`EngineRecord.statementGrammar`, none where the declaration states no SQL text), the claims that loosen the
 * gate the record grants (`EngineRecord.grants`) and how it reads the explain claim (`EngineRecord.explainReading`),
 * every statement asked where no register row reviewed that grammar, as none can where the record holds none.
 *
 * The classification reads the whole submitted text on the event loop: about 0.015 ms for an ordinary statement and
 * about 63 ms per 1,000,000 UTF-16 code units, so about 0.69 s at the largest body the routes read, measured on
 * 2026-11-22 under Bun 1.4.4, where the same routes already spend about 1.17 s applying the row limit to that text.
 *
 * A row read on the server only (`refusesOnServer`, a row whose reader is its package's own) refuses first, in every
 * mode: once the field's shape is read, a statement its reader refuses is answered 400 with the reader's sentence and
 * `STATEMENT_REFUSED`, before the mode, the explain exemption and any token are read, so nothing is sent on any path.
 * The browser cannot read that refusal, since the reader runs on the server only.
 *
 * It then decides what the request gets, by the request's `confirmation` field and the mode
 * (`LIBREDB_RUN_CONFIRMATION`):
 *
 * | Mode | `confirmation` | Verdict run | Verdict confirm | Verdict refuse |
 * |---|---|---|---|---|
 * | advisory | absent, off production | runs | runs, marked unconfirmed, one warning | runs, marked unconfirmed, one warning |
 * | advisory | absent, on production | runs | 428 with a token | 400 with the refusal |
 * | advisory | `"ask"` | runs | 428 with a token | 400 with the refusal |
 * | required | absent or `"ask"` | runs | 428 with a token | 400 with the refusal |
 * | either | `{ "token" }` | the token is verified, then runs | typed asked: 428 with a new token; else the token is verified, then runs | 400 with the refusal |
 * | either | `{ "token", "typed" }` | 400, nothing typed is asked | typed asked and equal: the token is verified, then runs; else 400 | 400 with the refusal |
 *
 * The run routes call it through `gateHttpRun`, which also accepts `"ask-as-result"` (`ASK_AS_RESULT`, in
 * src/lib/api/run-confirmation-result.ts): asked exactly as `"ask"` is, it gets the 428's offer as a 200 result instead
 * (`RunConfirmationResultBody`), because a browser logs every 4xx answer as a console error and a confirmed write must
 * not read as one. Studio's editor sends it; `"ask"`, a missing field and a token keep their answers, so a caller
 * written against the 428 reads what it always read. The VS Code backend child calls `gateRun` itself, which refuses
 * the value as a malformed field.
 *
 * The mode decides who is refused, never what the verdict says. The verdict reads the connection's environment: on
 * `production` every statement it asks about asks for the connection's name to be typed (FND-5 slice 6c), and advisory
 * mode spares no request there: leaving the field out is a client skip, so it is answered as `"ask"` is. The typed
 * value is compared exactly, before the token is verified, so a typed refusal never spends a token; the token binds
 * the expected value through its verdict digest. A verified token that does not confirm the request is refused with
 * the sentence that says why. An explain request whose statement the route builds (`explain` `"built"`) is not
 * classified: the route builds the EXPLAIN only for a statement the engine's plan statement function accepts and never runs the caller's
 * statement (#201). A plan asked by request (`explain` `"by-request"`) sends the caller's statement itself, trusting the
 * engine's execute to plan it without running it, so it is classified, and in every mode and with any field it runs
 * only where the verdict is `run`: a statement the verdict confirms or refuses is answered 400 with
 * `PLAN_BY_REQUEST_REFUSAL`, no token is minted and nothing is sent. An engine that states it neither bills nor runs
 * what it plans (`"by-request-unrun"`) is asked the plan of any statement, a write among them, as 1.3.0 asked it: what
 * a DELETE would scan is what its author asks before running it.
 *
 * A reader that throws is the gate asking: the verdict is `confirm` with `classificationFailed`, asking for the
 * connection's name on a production connection (refused where it has none), and one error line names the route, the
 * connection type and the error's name, never the statement. The token binds the connection by its fields, whichever
 * engine's record read the statement.
 */
import type { ConfirmationConnection } from "@libredb/provider-sdk/calls";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { ASK_AS_RESULT, type RunConfirmationResultBody } from "@/lib/api/run-confirmation-result";
import {
  mintRunConfirmation,
  type RunConfirmationBinding,
  type RunConfirmationIssuer,
  type RunConfirmationRoute,
  type RunVerdict,
  verifyRunConfirmation,
} from "@/lib/api/run-confirmation-token";
import { runConfirmationMode } from "@/lib/config/run-confirmation";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import {
  type ConfirmationVerdict,
  confirmationVerdict,
  escalatedAsk,
  resolvedTypedConfirmation,
  TYPED_NAME_MISSING_REFUSAL,
} from "@/lib/editor/statement-analysis";
import { logger } from "@/lib/logger";
import { packageConfirmationConnection } from "@/lib/provider-host/open-context";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import type { TypedConfirmation } from "@/lib/editor/statement-analysis";

/**
 * The refusal of a plan asked by request (`RunGateRequest.explain` `"by-request"`) of a statement the gate would confirm
 * or refuse: the engine is sent the statement itself, so no confirmation stands in for the run gate's own verdict.
 */
export const PLAN_BY_REQUEST_REFUSAL =
  "This engine plans a statement Studio sends it, so Studio asks it for a plan only of a statement its run gate runs without asking for a confirmation, and this statement is not one: nothing was sent.";

/** The refusal of a `confirmation` field of any other shape, before anything is classified. */
export const CONFIRMATION_FIELD_MESSAGE = 'confirmation must be "ask" or { "token": string, "typed"?: string }';

/** The refusal of a typed value sent for a statement whose verdict asks nothing typed. */
const TYPED_NOT_ASKED = "this statement asks for no typed confirmation";

/** The refusal of a typed value other than the one the verdict expects, compared exactly. */
const TYPED_MISMATCH = "the typed confirmation does not match what this statement asks to be typed";

/** The 428's sentence. */
export const CONFIRMATION_REQUIRED_MESSAGE =
  "This statement needs a confirmation before it runs: send the same request again with the confirmation token in this answer.";

/** The 428's sentence where the person also types a value. */
export const CONFIRMATION_TYPED_MESSAGE =
  "This statement needs a typed confirmation before it runs: send the same request again with the confirmation token in this answer and, as typed, the value its typedConfirmation expects.";

/** The label each route's log lines name, so a line says which surface ran the statement. */
const ROUTE_LOG_LABELS: Readonly<Record<RunConfirmationRoute, string>> = {
  query: "api/db/query",
  "multi-query": "api/db/multi-query",
  transaction: "api/db/transaction",
  "vscode/query/run": "vscode/query/run",
  "schema-migration-dry-run": "api/db/schema-migration",
  "schema-migration": "api/db/schema-migration",
};

/** The `confirmation` object of a 428 answer: the token to send back and what the gate asks. */
export interface RunConfirmationOffer {
  readonly token: string;
  /** When the token expires, as an ISO time. */
  readonly expiresAt: string;
  readonly unreadable: boolean;
  readonly typedConfirmation: TypedConfirmation | null;
  readonly classificationFailed: boolean;
}

/** The body of a gate answer: the sentence, the code where it has one, and the 428's offer. */
export interface RunGateAnswerBody {
  readonly error: string;
  readonly code?: ApiErrorCode;
  readonly confirmation?: RunConfirmationOffer;
}

export interface RunGateRequest {
  readonly route: RunConfirmationRoute;
  /** Who mints and checks the token: the route's signed-in session, or the VS Code backend child's own process. */
  readonly issuer: RunConfirmationIssuer;
  /** The connection the request resolved, after any override the route applies to it. */
  readonly connection: EngineConnection;
  /** The server catalog's record of the connection's engine, whose reading the statement is read under. */
  readonly engine: EngineRecord;
  /** The request's catalog (`requestCatalog`). */
  readonly catalog: string | undefined;
  /** The submitted statement, never a statement the route builds from it. */
  readonly sql: string;
  /** The bound values the route hands the driver. */
  readonly params: readonly unknown[] | undefined;
  /** The request body's `confirmation` field, as sent. */
  readonly confirmation: unknown;
  /**
   * Whether the request asks for a plan rather than a run, and how: `false` for a run; `"built"` for a plan whose
   * statement the route builds from the submitted one with the engine's plan statement function, never running it, which is not
   * classified; `"by-request"` for a plan asked by sending the submitted statement itself with the execute request field
   * `plan`, which runs only where the verdict is `run`; `"by-request-unrun"` for the same request to an engine that
   * states it neither bills nor runs what it plans (`PlanOffer.background`), which is not classified.
   */
  readonly explain: false | "built" | "by-request" | "by-request-unrun";
  /**
   * When true, the gate never spares the request in advisory mode and always requires confirmation even if the
   * statement classifier would normally allow automatic execution (used for applied schema migrations).
   */
  readonly alwaysConfirm?: true;
  /**
   * How the route will run the statement, where its answer tells the person so and that can change before they confirm
   * it: a token confirms the run only as it was told. Absent on a route that says nothing of the kind.
   */
  readonly strategy?: string;
}

/**
 * What the route does: run the statement, saying in its answer that it ran unconfirmed where `unconfirmed`, or answer
 * `body` with `status` and run nothing.
 */
export type RunGateDecision =
  | { readonly kind: "run"; readonly unconfirmed: boolean }
  | { readonly kind: "answer"; readonly status: number; readonly body: RunGateAnswerBody };

/** What a run route does: `RunGateDecision`, or the 200 result of a request sent with `ASK_AS_RESULT`. */
export type HttpRunGateDecision =
  RunGateDecision | { readonly kind: "answer"; readonly status: 200; readonly body: RunConfirmationResultBody };

type ConfirmationField =
  | { readonly kind: "absent" }
  | { readonly kind: "ask" }
  | { readonly kind: "token"; readonly token: string; readonly typed: string | undefined };

/** The field's shape, or null for any other value. */
function readConfirmationField(value: unknown): ConfirmationField | null {
  if (value === undefined) return { kind: "absent" };
  if (value === "ask") return { kind: "ask" };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { token, typed } = value as { token?: unknown; typed?: unknown };
  if (Object.keys(value).some((key) => key !== "token" && key !== "typed")) return null;
  if (typeof token !== "string" || token === "") return null;
  if ("typed" in value && typeof typed !== "string") return null;
  return { kind: "token", token, typed: typed as string | undefined };
}

/** What the gate reads: the request, its sanitized confirmation connection, and the reader of its verdict over the engine's record. */
interface GateRequest extends RunGateRequest {
  readonly verdict: () => ConfirmationVerdict;
  readonly confirmationConnection: ConfirmationConnection | undefined;
}

/** The verdict, with a reader that throws read as the gate asking. */
function classify(request: GateRequest): RunVerdict | { readonly decision: "refuse"; readonly refusal: string } {
  try {
    const verdict = request.verdict();
    return verdict.decision === "confirm" ? { ...verdict, classificationFailed: false } : verdict;
  } catch (error) {
    logger.error("The confirmation gate could not read a statement, so it asks for a confirmation", undefined, {
      route: ROUTE_LOG_LABELS[request.route],
      type: request.connection.type,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    // Nothing was read, so no row asks anything typed; on a production connection the name is still asked.
    const typedConfirmation = resolvedTypedConfirmation(
      escalatedAsk(undefined, request.connection.environment),
      request.connection.name,
    );
    if (typedConfirmation === undefined) return { decision: "refuse", refusal: TYPED_NAME_MISSING_REFUSAL };
    return { decision: "confirm", unreadable: false, typedConfirmation, classificationFailed: true };
  }
}

/**
 * Decides what a run request gets, its statement read under the reading of its engine's record; throws the mode's
 * `DatabaseConfigError` when the setting cannot be read.
 */
export async function gateRun(request: RunGateRequest, clock: () => number = Date.now): Promise<RunGateDecision> {
  const field = readConfirmationField(request.confirmation);
  if (field === null) return { kind: "answer", status: 400, body: { error: CONFIRMATION_FIELD_MESSAGE } };
  const { engine, connection, sql } = request;
  const { name, environment } = connection;
  const confirmationConnection = packageConfirmationConnection(connection, engine);
  const reading = readingOfRecord(engine, confirmationConnection);
  const verdict = () => confirmationVerdict(sql, reading, name, environment);
  return gate({ ...request, verdict, confirmationConnection }, field, clock);
}

/**
 * `gateRun` for the HTTP run routes: a request whose `confirmation` is `ASK_AS_RESULT` is gated exactly as `"ask"` is,
 * and where the gate asks, it gets the 428's sentence and offer as a 200 result. Every other request, and every other
 * answer, is `gateRun`'s own.
 */
export async function gateHttpRun(
  request: RunGateRequest,
  clock: () => number = Date.now,
): Promise<HttpRunGateDecision> {
  if (request.confirmation !== ASK_AS_RESULT) return gateRun(request, clock);
  const decision = await gateRun({ ...request, confirmation: "ask" }, clock);
  // Only the 428 carries an offer.
  if (decision.kind === "run" || decision.body.confirmation === undefined) return decision;
  return {
    kind: "answer",
    status: 200,
    body: {
      outcome: "confirmation-required",
      message: decision.body.error,
      confirmation: decision.body.confirmation,
    },
  };
}

/**
 * The refusal of `request`'s statement by its engine's row where the row is read on the server only
 * (`refusesOnServer`, a row whose reader is its package's): the reader's sentence, or undefined to go on. Read before
 * the mode and the explain exemption, so no mode, field or token sends a statement the reader refuses.
 */
function serverRefusal(request: GateRequest): string | undefined {
  const row = request.engine.statementLanguageRow;
  return row?.refusesOnServer === true ? row.refuse?.(request.sql, request.confirmationConnection) : undefined;
}

/** The gate: what `request` gets, by its field, its engine's server refusal, the mode and its verdict. */
async function gate(request: GateRequest, field: ConfirmationField, clock: () => number): Promise<RunGateDecision> {
  const refusal = serverRefusal(request);
  if (refusal !== undefined) {
    return { kind: "answer", status: 400, body: { error: refusal, code: ApiErrorCode.STATEMENT_REFUSED } };
  }
  const mode = runConfirmationMode();
  if (request.explain === "built" || request.explain === "by-request-unrun") return { kind: "run", unconfirmed: false };

  const rawVerdict = classify(request);
  if (request.explain === "by-request") {
    if (rawVerdict.decision === "run") return { kind: "run", unconfirmed: false };
    return { kind: "answer", status: 400, body: { error: PLAN_BY_REQUEST_REFUSAL } };
  }
  const verdict = escalateAlwaysConfirm(request, rawVerdict);
  // Advisory mode spares a caller that sent no field, except on a production connection or when alwaysConfirm holds.
  const spared =
    request.alwaysConfirm !== true &&
    mode === "advisory" &&
    field.kind === "absent" &&
    request.connection.environment !== "production";

  if (verdict.decision === "refuse") {
    if (spared) return ranUnconfirmed(request);
    return { kind: "answer", status: 400, body: { error: verdict.refusal } };
  }

  const binding: RunConfirmationBinding = {
    issuer: request.issuer,
    connection: request.connection,
    fingerprintFields: request.engine.connection.fingerprintFields,
    catalog: request.catalog,
    route: request.route,
    statement: request.sql,
    params: request.params,
    strategy: request.strategy,
    verdict,
  };
  const typedAsk = verdict.decision === "confirm" ? verdict.typedConfirmation : null;
  // The typed checks come before the token's verification, so a typed refusal never spends a token. The token's
  // verdict digest binds the expected value, so a token minted under another name or environment is refused below.
  if (field.kind === "token" && field.typed !== undefined) {
    if (typedAsk === null) return invalid(TYPED_NOT_ASKED);
    if (field.typed !== typedAsk.expected) return invalid(TYPED_MISMATCH);
  }
  // A token sent without the value its statement asks to be typed is not verified, so it is not spent: the request is
  // asked again below, with a fresh token.
  if (field.kind === "token" && (typedAsk === null || field.typed !== undefined)) {
    const check = await verifyRunConfirmation(field.token, binding, clock);
    if (!check.valid) return invalid(check.reason);
    return { kind: "run", unconfirmed: false };
  }

  if (verdict.decision === "run") return { kind: "run", unconfirmed: false };
  if (spared) return ranUnconfirmed(request);

  const { token, expiresAt } = await mintRunConfirmation(binding, clock);
  return {
    kind: "answer",
    status: 428,
    body: {
      error: typedAsk === null ? CONFIRMATION_REQUIRED_MESSAGE : CONFIRMATION_TYPED_MESSAGE,
      code: ApiErrorCode.CONFIRMATION_REQUIRED,
      confirmation: {
        token,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
        unreadable: verdict.unreadable,
        typedConfirmation: verdict.typedConfirmation,
        classificationFailed: verdict.classificationFailed,
      },
    },
  };
}

/** Promotes a `run` verdict to `confirm` (preserving production typed-name asks) when `alwaysConfirm` is set. */
function escalateAlwaysConfirm(
  request: GateRequest,
  verdict: ReturnType<typeof classify>,
): ReturnType<typeof classify> {
  if (request.alwaysConfirm !== true || verdict.decision !== "run") return verdict;
  const typedConfirmation = resolvedTypedConfirmation(
    escalatedAsk(undefined, request.connection.environment),
    request.connection.name,
  );
  if (typedConfirmation === undefined) return { decision: "refuse", refusal: TYPED_NAME_MISSING_REFUSAL };
  return { decision: "confirm", unreadable: false, typedConfirmation, classificationFailed: false };
}

/** A 400 that names why the confirmation does not confirm the request. */
function invalid(reason: string): RunGateDecision {
  return { kind: "answer", status: 400, body: { error: reason, code: ApiErrorCode.CONFIRMATION_INVALID } };
}

/** Advisory mode sparing a caller that did not ask: the statement runs, and the answer and one warning say so. */
function ranUnconfirmed(request: GateRequest): RunGateDecision {
  logger.warn("A statement that needs a confirmation ran without one", {
    route: ROUTE_LOG_LABELS[request.route],
    type: request.connection.type,
    user: request.issuer.user,
  });
  return { kind: "run", unconfirmed: true };
}
