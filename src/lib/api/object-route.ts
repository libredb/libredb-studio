import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { editorSourceTarget, metadataTreeTarget } from "@/lib/api/editor-provider";
import { sourceModel } from "@/lib/api/object-source";
import { createErrorResponse } from "@/lib/api/errors";
import { type PackageAnswers, packageAnswers } from "@/lib/api/package-errors";
import {
  type ObjectRead,
  type RaisedBy,
  recordingRaised,
  type SourceTarget,
  type TreeTarget,
} from "@/lib/api/session-target";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { FacetNotOfferedError, markNotSent } from "@/lib/db/errors";
import { HostDefectError } from "@/lib/provider-host/access";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import { connectionTextScrub, type ProviderTextScrub, type ProviderWords } from "@/lib/db/operations/provider-text";
import { type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { checkObjectsFacet } from "@libredb/provider-sdk/calls";
import {
  acceptedContainerShapes,
  containerDepth,
  enumerableKinds,
  findKind,
  kindAcceptsSourceEdits,
  kindHasSource,
  type ObjectKindView,
  type ObjectModelView,
  renderContainerShapes,
} from "@/lib/db/object-kinds";
import type {
  DatabaseConnection,
  DatabaseObject,
  ObjectDetail,
  ObjectSourceDocument,
  ObjectSourcePart,
} from "@/lib/db/types";
import type { ApiErrorCode } from "@/lib/api/error-codes";
import type { UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";

/**
 * Shared request handling for the eleven object routes under /api/db/objects (#789).
 *
 * One handler rather than ten copies: the guard-then-parse ordering below is a security
 * property, and ten copies of it would be ten chances for one of them to drift back to
 * parsing first. The seventh, the source read, was built on this handler rather than beside it
 * and inherited auth-before-parse, rate limiting, connection resolution and error mapping with no
 * new line of any of them. The eighth and ninth, the edit plan and the edit apply, are Phase 3's
 * and were built the same way. SEVEN became NINE with the count's own basis, which is the route
 * directories under `src/app/api/db/objects/`, and not as a bare digit: `src/lib/api/rate-limit.ts`
 * carries the same census and moved in the same commit. All nine directories exist: this sentence
 * used to say seven of them did, because the count moved before the last two routes landed. The
 * tenth, the request route, which writes a provider package's request for an object, made it ten, and
 * the eleventh, the content route, which hands over an object's stored bytes, made it eleven.
 *
 * `route` is the same string the caller passes for error-response context, so `POST /${route}`
 * reuses it rather than threading a second, guard-specific string through every call site.
 *
 * `run` receives a THIRD argument, the request context, which the two Phase 3 routes need and the
 * seven Phase 2 routes ignore. A callback declared with two parameters satisfies a three-parameter
 * function type in TypeScript, so none of the seven existing call sites changed. It carries the
 * RESOLVED connection, which the edit-plan route hands to `connectionFingerprint`, and the
 * session, which the edit-apply route writes into its audit events, and it hands them over rather
 * than letting a route resolve either a second time: a second resolution can answer a different
 * connection, and a second `getSession` can answer a different user.
 *
 * `options.readBody` SUBSTITUTES the body read. The default is this module's own
 * `await req.json()` arm, which is what the seven Phase 2 routes use and which answers
 * `{ error: "Empty request body" }` at 400 for a body TRUNCATED by the framework at 10,485,760
 * bytes: one condition, a wrong sentence, and a defect this phase FILES rather than inherits. The
 * two Phase 3 routes pass `readObjectRouteBody` instead, which counts the stream and answers a true
 * sentence for each of the three conditions the default arm collapses into one. It is a
 * substitution and not a flag for the reason every seam in this module is a value: a boolean here
 * would be a second way to reach one behaviour and would put the bound's NUMBER in this file,
 * where it has no business being.
 *
 * `options` decides how the request is resolved and what `run` is handed, as a value and never a function a route
 * hands in, so the routes import no provider builder:
 *
 * Every arm resolves the connection and its engine's record through `resolveServedConnection`, so a provider package's
 * engine resolves too:
 *
 * - `{ reads: "tree" }`, which the six tree routes pass: `run` is handed the tree target of the
 *   record's metadata session (`metadataTreeTarget` in ./editor-provider), beside the editor's, so a tree read never
 *   waits for the editor's statements except on a connection that serves one session.
 *   A package's session that does not offer `objects.tree` is opened and then refused by the session's
 *   offer when the route builds its tree (`objectTree` in ./object-tree), never as the route-level 501. A failure of
 *   the open, and of the run where the package's call raised it, is answered by the record through the request's one
 *   record of the engine's answers (`packageAnswers` in ./package-errors): a package's open failure as a not-sent error
 *   of the kind it raised or else a not-sent `ConnectionError`, a refusal
 *   of what a package answered as the package's defect, and a package's own error by its record's grant of its words,
 *   logged once there. A value the session's own functions raised is answered as the read of the member that raised
 *   it, the source read's as a source read, and a host defect as the arm's read. Every other failure of the run is
 *   Studio's own and is answered and logged as Studio's (`raisedCall`). The context carries the record and how a
 *   provider's sentences in an answer reach the client (`TreeRequestContext.words`).
 * - `{ reads: "source" }`, which the source route passes: a provider package's record whose declared calls do not
 *   offer `objects.source` is refused before any open as `FacetNotOfferedError` naming `objects.source`, 400, outcome
 *   not-sent (`assertSourceOffered`), and `run` is handed the source target of the record's editor session
 *   (`editorSourceTarget` in ./editor-provider), which it reads through the host core's source call (`objectSource` in
 *   ./object-source). Its failures are answered as the tree arm's are, the run's as a source read, and its context is
 *   the tree arm's.
 * - `{ reads: "content" }`, which the content route passes: a record whose declared calls do not offer `objects.content`
 *   is refused before any open as the source arm refuses `objects.source`, and `run` is handed a function that opens the
 *   source target of the record's editor session when the route calls it, as the edit arm's is, so what the route
 *   refuses from the body and its own bounds is refused before any open. `run` answers the response itself, a file's
 *   bytes being no JSON (`ContentRun`). Its failures are answered as a content read, and one after the response was
 *   answered is logged (`ContentRequestContext.brokeOff`).
 * - `{ writes: "upload", readBody }`, which the upload route passes: a record whose declared calls do not offer
 *   `objects.upload` is refused before any open as the source arm refuses `objects.source`, and `run` is handed a function
 *   that opens the source target of the record's editor session when the route calls it, as the edit arm's is, so what the
 *   route refuses from the body, its tokens and its own bounds is refused before any open. Its failures are answered as
 *   an upload's. It alone has a rate limit of its own, since a file goes up in many requests (./rate-limit).
 * - `{ request: "editPlan" | "editApply", readBody? }`, which the edit plan and the edit apply pass: a record that
 *   does not offer the request (`EngineOffers.objectEdit`) is refused before any open as `FacetNotOfferedError` naming
 *   the request, 400, outcome not-sent. A provider package's record whose manifest offers `objects.edit` is handed to
 *   `run` with a function that opens the
 *   source target of the record's editor session (`editorSourceTarget` in ./editor-provider) when the route calls it,
 *   and not before, so every refusal the route decides from the body, the seal and the connection, read-only mode
 *   included, is made before any open; the route makes its edit calls on that target through the host core's edit
 *   call (./object-edit-session). Its failures are answered as the source arm's are, the run's as the route's edit
 *   call, and its context is the tree arm's.
 * - `{ request: "keyScan", readBody? }`, which the key scan passes: a record that does not offer the key scan is
 *   refused before any open as above. A provider package's record whose manifest offers `objects.keyScan` is walked by
 *   `run` on the
 *   source target of the record's editor session (`editorSourceTarget` in ./editor-provider), which it reads through
 *   the host core's key scan call (`keyScanPage` in ./key-scan); its failures are answered as the source arm's are, the
 *   run's as a key scan, and its context is the tree arm's.
 * - `{ resolves: "engine", readBody? }`, which the request route and the SQL writing route pass: nothing is opened,
 *   and `run` is handed the resolved record, with the tree arm's context, so a route that reads the engine's record and
 *   the resolved connection's own fields alone, such as a package's request function called with an object's path and
 *   told the connection's read-only mode (src/lib/provider-host/dialect-requests.ts), or a package's SQL writing
 *   functions called with the rows the browser sent (src/lib/provider-host/server-sql-writing.ts), reaches no session
 *   and no provider. Its failures are answered as Studio's own, an `ObjectRouteError` the run raises by its status.
 *
 * Every arm opens after the guard, the body read and the connection's resolution, with the execution context of the
 * guard's session and the resolved connection.
 */
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: (tree: TreeTarget, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>,
  options: { readonly reads: "tree" },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: (target: SourceTarget, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>,
  options: { readonly reads: "source" },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: SourceRun,
  options: {
    readonly request: "keyScan";
    readonly readBody?: (req: NextRequest) => Promise<Record<string, unknown>>;
  },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: EditSessionRun,
  options: {
    readonly request: EditRequestName;
    readonly readBody?: (req: NextRequest) => Promise<Record<string, unknown>>;
  },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: ContentRun,
  options: { readonly reads: "content" },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: EditSessionRun,
  options: { readonly writes: "upload"; readonly readBody: SessionBodyReader },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: (engine: EngineRecord, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>,
  options: { readonly resolves: "engine"; readonly readBody?: (req: NextRequest) => Promise<Record<string, unknown>> },
): Promise<NextResponse>;
export async function handleObjectRequest(
  req: NextRequest,
  route: string,
  run: TreeRun | SourceRun | EditSessionRun | ContentRun | EngineRun,
  options:
    | { readonly reads: "tree" | "source" | "content" }
    | { readonly writes: "upload"; readonly readBody: SessionBodyReader }
    | { readonly resolves: "engine"; readonly readBody?: (req: NextRequest) => Promise<Record<string, unknown>> }
    | {
        readonly request: ProviderRequest;
        readonly readBody?: (req: NextRequest) => Promise<Record<string, unknown>>;
      },
): Promise<NextResponse> {
  // Ahead of body parsing: an unauthenticated caller never gets a body parsed on its behalf, and
  // the rate limiter sees the request before any work is done for it. Same ordering, and the same
  // reason, as `src/app/api/db/provider-meta/route.ts`.
  const bucket = "writes" in options ? options.writes : "query";
  const guard = await guardRoute({ route: `POST /${route}`, bucket, request: req });
  if ("response" in guard) return guard.response;

  // Core's scrub of the resolved connection, held out here for the `catch` below: before the connection resolves no
  // provider ran. `failing` is the record's call a failure is answered by, once a read arm reached it.
  const state: RequestState = {};
  try {
    const readBody = "readBody" in options ? options.readBody : undefined;
    const body = await (readBody === undefined ? readDefaultBody(req) : readBody(req, guard.session));

    // The body goes to the resolve as-is, unlike the schema routes, which also accept a
    // bare connection object AS the whole body. These routes always carry named fields beside the
    // connection (`container`, `kind`, `path`, `term`), so a body that names neither `connection`
    // nor `connectionId` is a caller mistake, and reading it as a connection would turn that
    // mistake into a confusing provider error further down.
    const { connection, engine } = await resolveServedConnection(body as ObjectRequestBody, guard.session);
    const scrub = connectionTextScrub(connection, undefined, "any");
    state.scrub = scrub;
    const resolved = { connection, engine, scrub, session: guard.session, route };
    if ("resolves" in options) {
      const words: ProviderWords = { scrub, ownWords: engine.grants.ownWords, route };
      const context: TreeRequestContext = { connection, engine, session: guard.session, route, scrub, words };
      return NextResponse.json(await (run as EngineRun)(engine, body, context));
    }
    if ("reads" in options) {
      if (options.reads === "tree") {
        const tree = () => metadataTreeTarget(guard.session, connection, engine);
        return await readRun("tree read", tree, run as TreeRun, body, resolved, state);
      }
      assertFacetOffered(engine, options.reads);
      const source = () => editorSourceTarget(guard.session, connection, engine);
      if (options.reads === "content") return await contentRun(source, run as ContentRun, body, resolved, state);
      return await readRun("source read", source, run as SourceRun, body, resolved, state);
    }
    if ("writes" in options) {
      assertFacetOffered(engine, options.writes);
      const open = () => editorSourceTarget(guard.session, connection, engine);
      return await editRun("upload", open, run as EditSessionRun, body, resolved, state);
    }
    assertRequestOffered(engine, options.request);
    if (options.request === "keyScan") {
      const walk = () => editorSourceTarget(guard.session, connection, engine);
      return await readRun("key scan", walk, run as SourceRun, body, resolved, state);
    }
    const open = () => editorSourceTarget(guard.session, connection, engine);
    return await editRun(EDIT_REQUEST_READS[options.request], open, run as EditSessionRun, body, resolved, state);
  } catch (error) {
    return failureResponse(error, route, state);
  }
}

/**
 * What a request reached, which its failure is answered by: core's scrub of the resolved connection, and the record's
 * call a failure is answered as.
 */
interface RequestState {
  scrub?: ProviderTextScrub;
  failing?: FailingCall;
}

/**
 * The response of `error`, a failure of a request that reached `state`: Studio's own refusal by its status, a failure of
 * the record's call as the record answers it (`raisedCall`), and any other as Studio's own; the last two are logged.
 */
function failureResponse(error: unknown, route: string, { failing, scrub }: RequestState): NextResponse {
  if (error instanceof ObjectRouteError) {
    // `{ error }`, the shape this handler's own body-shape refusals above already use, plus
    // `code` when the refusal carries one. The key is OMITTED rather than sent as `undefined`,
    // because `JSON.stringify` drops an undefined value and a reader of this line should not
    // have to know that to predict the wire shape.
    return NextResponse.json(objectRouteErrorBody(error), { status: error.status });
  }
  const call = failing === undefined ? undefined : raisedCall(failing, error);
  if (failing === undefined || call === undefined) return createErrorResponse(error, { route, scrub });
  // A provider package's failure is logged once where it is answered (`PackageAnswers.logged`), so it gets no second
  // line.
  const answer = failing.answers.answer(call, error);
  return createErrorResponse(answer, { route, scrub, logged: failing.answers.logged(answer) });
}

/** The request route's `run`, on the resolved record alone. */
type EngineRun = (engine: EngineRecord, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>;

/** A tree route's `run`. */
type TreeRun = (tree: TreeTarget, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>;

/**
 * The source route's `run`, on the session target it reads one object's source document on (./object-source), and the
 * key scan route's `run`, on the session target it walks a provider package's key space on (./key-scan).
 */
type SourceRun = (target: SourceTarget, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>;

/** The upload route's reader of a request's body, told whose request it is before a byte of it is read. */
type SessionBodyReader = (req: NextRequest, session: TreeRequestContext["session"]) => Promise<Record<string, unknown>>;

/**
 * An edit route's `run`, on a provider package's engine: `open` opens the source target of the record's editor
 * session when the route calls it, so the route decides each refusal it can make from the body, the seal and the
 * connection before any open; the route makes its edit calls on that target (./object-edit-session).
 */
export type EditSessionRun = (
  open: () => Promise<SourceTarget>,
  body: Record<string, unknown>,
  context: TreeRequestContext,
) => Promise<unknown>;

/**
 * The content route's `run`, on a provider package's engine: `open` opens the source target of the record's editor
 * session when the route calls it, so the route decides each refusal it can make from the body and its own bounds before
 * any open. It answers the response itself, since a file is no JSON.
 */
export type ContentRun = (
  open: () => Promise<SourceTarget>,
  body: Record<string, unknown>,
  context: ContentRequestContext,
) => Promise<Response>;

/** What the content route gets beside its target and the body: a tree route's context, and where a late failure goes. */
export interface ContentRequestContext extends TreeRequestContext {
  /**
   * Logs `error`, which broke off a response already answered, as the same failure would have been logged before it was:
   * no status is left to answer it with.
   */
  readonly brokeOff: (error: unknown) => void;
}

/**
 * The call of a read arm a failure is answered by: the record's open, then the arm's read, with every value the
 * session's own functions raised during the run, each by the read of the member that raised it (`recordingRaised` in
 * ./session-target), and the request's record of the answers of the engine's failures (`packageAnswers` in
 * ./package-errors).
 */
type FailingCall =
  | { readonly answers: PackageAnswers; readonly call: "open" }
  | { readonly answers: PackageAnswers; readonly call: ObjectRead; readonly raised: ReadonlyMap<unknown, RaisedBy> };

/**
 * The call the record answers `error` as (`packageFailureAnswer`), or undefined where `error` is Studio's own: any
 * failure of the open is the open's; of the run, a value the session's own functions raised is the read of the member
 * that raised it, a catalog session's failed open on a server-level connection is the open's, and a host defect, whose refusals name whose defect it is (`REFUSAL_AUTHOR` in ./package-errors),
 * such as an answer the host core refused, is the arm's read. Any other failure of the run, such as a session Studio's
 * host built stating no object model (`objectTree` in ./object-tree, `sourceModel` in ./object-source) or a read before
 * the host core's install, is Studio's own.
 */
function raisedCall(failing: FailingCall, error: unknown): RaisedBy | undefined {
  if (failing.call === "open") return "open";
  const raisedBy = failing.raised.get(error);
  if (raisedBy !== undefined) return raisedBy;
  return error instanceof HostDefectError ? failing.call : undefined;
}

/** A request as its body resolved it, which every arm's context is made of. */
interface ResolvedRequest {
  readonly connection: EngineConnection;
  readonly engine: EngineRecord;
  readonly scrub: ProviderTextScrub;
  readonly session: ObjectRequestContext["session"] & { readonly role: string };
  readonly route: string;
}

/**
 * A read arm: the target `open` opens for the resolved record, the tree target of its metadata session or the source
 * target of its editor session, which the source read and a package's key scan read, and `run`'s answer on it,
 * `state.failing` naming the record's call a failure is answered by, through one record of the request's answers of the
 * engine's failures (`packageAnswers`): the open, then `read`, which answers by the record only the values the
 * session's own functions raised, each as the read of the member that raised it (`recordingRaised`), and a host defect
 * as `read`. A `run` whose answer is sent in pieces answers its response itself (`jsonAnswer` in ./json-answer).
 */
async function readRun<Target extends SourceTarget>(
  read: ObjectRead,
  open: () => Promise<Target>,
  run: (target: Target, body: Record<string, unknown>, context: TreeRequestContext) => Promise<unknown>,
  body: Record<string, unknown>,
  resolved: ResolvedRequest,
  state: RequestState,
): Promise<NextResponse> {
  const { connection, engine, scrub, session, route } = resolved;
  const answers = packageAnswers(engine, scrub, route);
  state.failing = { answers, call: "open" };
  const raised = new Map<unknown, RaisedBy>();
  const target = recordingRaised(await open(), raised);
  state.failing = { answers, call: read, raised };
  const words: ProviderWords = { scrub, ownWords: engine.grants.ownWords, route };
  const answer = await run(target, body, { connection, engine, session, route, scrub, words });
  return answer instanceof Response ? new NextResponse(answer.body, answer) : NextResponse.json(answer);
}

/**
 * The edit arm, on a provider package's engine: `run`'s answer, handed a function that opens the target `open` opens
 * when `run` calls it, `state.failing` naming nothing before that open, so a failure before it is Studio's own; then
 * the open, as a read arm's; then `read`, the route's edit call, which answers by the record only the values the
 * session's own functions raised, each as the edit call that raised it (`recordingRaised`), and a host defect as `read`.
 */
async function editRun(
  read: ObjectRead,
  open: () => Promise<SourceTarget>,
  run: EditSessionRun,
  body: Record<string, unknown>,
  resolved: ResolvedRequest,
  state: RequestState,
): Promise<NextResponse> {
  const { opening, context } = openedWhenAsked(read, open, resolved, state);
  return NextResponse.json(await run(opening, body, context));
}

/**
 * The content arm, on a provider package's engine: `run`'s own response, handed a function that opens the target as the
 * edit arm's is, its failures answered as a content read. A failure after the response was answered can change nothing
 * the browser was told, so `run` hands it to the context's `brokeOff`, which logs it.
 */
async function contentRun(
  open: () => Promise<SourceTarget>,
  run: ContentRun,
  body: Record<string, unknown>,
  resolved: ResolvedRequest,
  state: RequestState,
): Promise<NextResponse> {
  const { opening, context } = openedWhenAsked("content read", open, resolved, state);
  const brokeOff = (error: unknown): void => {
    // Studio's own refusal is logged nowhere else: its sentence is Studio's, and no page shows it any more.
    if (error instanceof ObjectRouteError)
      logger.warn("A response broke off", { route: resolved.route, reason: error.message });
    else failureResponse(error, resolved.route, state);
  };
  const response = await run(opening, body, { ...context, brokeOff });
  return new NextResponse(response.body, response);
}

/**
 * What an arm that opens when its `run` asks hands it: a function that opens the target `open` opens and notes in
 * `state.failing` what a failure is answered as, the open's while it opens and `read`'s once it did, each value the
 * session's own functions raise by the member that raised it (`recordingRaised`); and the request's context.
 */
function openedWhenAsked(
  read: ObjectRead,
  open: () => Promise<SourceTarget>,
  resolved: ResolvedRequest,
  state: RequestState,
): { readonly opening: () => Promise<SourceTarget>; readonly context: TreeRequestContext } {
  const { connection, engine, scrub, session, route } = resolved;
  const answers = packageAnswers(engine, scrub, route);
  const opening = async (): Promise<SourceTarget> => {
    state.failing = { answers, call: "open" };
    const raised = new Map<unknown, RaisedBy>();
    const target = recordingRaised(await open(), raised);
    state.failing = { answers, call: read, raised };
    return target;
  };
  const words: ProviderWords = { scrub, ownWords: engine.grants.ownWords, route };
  return { opening, context: { connection, engine, session, route, scrub, words } };
}

/**
 * Refuses the source read, the content read or the upload for `engine` when its record is a provider package's whose
 * declared calls do not offer it, `objects.source`, `objects.content` or `objects.upload`, before any open:
 * `FacetNotOfferedError` of the object facet naming it, outcome not-sent. A package session's whose open withdrew the
 * facet is read after the open by the route (`requireSourceReader`, `requireContentReader`, `requireUploader`).
 *
 * @throws {FacetNotOfferedError} Not-sent, when the package does not offer the call.
 */
function assertFacetOffered(engine: EngineRecord, facet: "source" | "content" | "upload"): void {
  if (checkObjectsFacet(servedPackage(engine).session.calls, facet).length === 0) return;
  const error = new FacetNotOfferedError(
    `This connection's provider package does not offer objects.${facet}, so Studio opened nothing.`,
    undefined,
    "objects",
    facet,
  );
  markNotSent(error);
  throw error;
}

/** A request a provider route serves, which a record offers or not, by its operation. */
export type ProviderRequest = "editPlan" | "editApply" | "keyScan";

/** The two requests of the object edit. */
type EditRequestName = Exclude<ProviderRequest, "keyScan">;

/** The edit call each edit request's failures after the open are answered as, by the record. */
const EDIT_REQUEST_READS: Readonly<Record<EditRequestName, ObjectRead>> = Object.freeze({
  editPlan: "object edit plan",
  editApply: "object edit apply",
});

/** The record's offer each provider request reads, and how its refusal names it. */
const PROVIDER_REQUESTS: Readonly<Record<ProviderRequest, { offer: "objectEdit" | "keyScan"; noun: string }>> =
  Object.freeze({
    editPlan: { offer: "objectEdit", noun: "object edit plan" },
    editApply: { offer: "objectEdit", noun: "object edit" },
    keyScan: { offer: "keyScan", noun: "key scan" },
  });

/**
 * Refuses `request` for `engine` when its record does not offer it, before any open: `FacetNotOfferedError` of the
 * object facet naming the request, outcome not-sent.
 *
 * @throws {FacetNotOfferedError} Not-sent, when the record does not offer the request.
 */
function assertRequestOffered(engine: EngineRecord, request: ProviderRequest): void {
  const { offer, noun } = PROVIDER_REQUESTS[request];
  if (engine.offers[offer]) return;
  const error = new FacetNotOfferedError(
    `This connection's engine offers no ${noun} in this LibreDB Studio, so Studio opened nothing.`,
    undefined,
    "objects",
    request,
  );
  markNotSent(error);
  throw error;
}

/**
 * The wire body for one `ObjectRouteError`, `{ error }` plus `code` and `fields` when the refusal carries them.
 *
 * A named function rather than an object literal inside the catch above, and the reason is
 * measurement rather than tidiness. The `code` arm has two producers:
 * `src/app/api/db/objects/edit-apply/route.ts` raises
 * `ObjectRouteError(verdict.reason, 400, ApiErrorCode.EDIT_PLAN_INVALID)` for a plan that no longer
 * verifies, and `src/app/api/db/objects/search/route.ts` raises `INVENTORY_PAIR_LIMIT` with its
 * `limit` and `pairs` fields. A ternary buried in the catch would therefore be a branch two routes
 * reach and everything else in this file's own suite cannot, covered by line count and unexercised in fact.
 * Exported, so the test drives BOTH arms directly and the shape is asserted rather than assumed.
 * An earlier revision of this paragraph said the arm had no producer at all and that the edit
 * routes were a later task's, which was true before they landed.
 *
 * The key is OMITTED rather than sent as `undefined`. `JSON.stringify` drops an undefined value, so
 * the two spellings reach a client identically, and a reader of this line should not have to know
 * that to predict the wire shape.
 */
export function objectRouteErrorBody(error: ObjectRouteError): {
  readonly error: string;
  readonly code?: ApiErrorCode;
  readonly [field: string]: unknown;
} {
  // The fields go first, so one named like the message or the code cannot replace them.
  return { ...error.fields, error: error.message, ...(error.code === undefined ? {} : { code: error.code }) };
}

/**
 * What a route gets BESIDE the provider and the body, and the reason each field is here (#789).
 *
 * `connection` is the RESOLVED connection, after `resolveServedConnection` has turned a
 * `connectionId` into a stored connection or accepted an inline one. The edit-plan route digests it, and a
 * fingerprint computed from a second resolution would be a fingerprint of a possibly different
 * server.
 *
 * `session` is the guard's, unchanged, so an audit event names the caller this request was
 * authorised as rather than whoever a second `getSession` would answer.
 *
 * `route` is the same string the caller passed, repeated here so a route that needs it for an
 * audit event does not have to hold a second copy of its own name.
 *
 * `scrub` is core's scrub of the resolved connection (`connectionTextScrub`), so a route answers
 * a provider's sentences through the same scrub its errors are answered with, and `words` that scrub with the record's
 * grant of the engine's own words (`providerSentence` in src/lib/db/operations/provider-text.ts), which the key scan
 * reads its page's sentences under on either arm.
 *
 * The session is a read-only view of the four `UserPayload` fields a consumer reads: the role and
 * username an audit line writes, the identity provider subject a query event names its caller
 * by (docs/GOVERNANCE.md#query-events), and its issuer, which the edit plan's seal names with it, so this interface moves only when a consumer needs another field.
 */
export interface ObjectRequestContext {
  readonly connection: DatabaseConnection;
  readonly session: Readonly<Pick<UserPayload, "role" | "username" | "idpSubject" | "idpIssuer">>;
  readonly route: string;
  readonly scrub: ProviderTextScrub;
  readonly words: ProviderWords;
}

/**
 * What a tree route, and the source route, gets beside its target and the body: the context a provider route gets, with
 * the connection of any engine the server serves, the record of its engine, whose id the route's sentences name the
 * engine by and whose offers the route reads, and how a provider's sentences in a tree or source answer reach the
 * client (`providerSentence` in src/lib/db/operations/provider-text.ts):
 * through `scrub` where the record grants the engine its own words, and as Studio's sentence where it does not.
 */
export interface TreeRequestContext extends Omit<ObjectRequestContext, "connection"> {
  readonly connection: EngineConnection;
  readonly engine: EngineRecord;
}

/**
 * The body read the seven Phase 2 object routes use, unchanged and DELIBERATELY not repaired.
 *
 * Its sentence is wrong for two of the three conditions it answers, and this phase FILES that
 * rather than fixing it: five existing routes answer `Empty request body` for a body that was
 * TRUNCATED by the framework at 10,485,760 bytes, and `POST /api/db/query` answers HTTP 400
 * "Invalid request body" for the same condition. Repairing it here would change the response of
 * five shipped routes inside a pull request whose subject is a write path, which is how a diff
 * grows. `readObjectRouteBody` below is what the two new routes use instead.
 */
async function readDefaultBody(req: NextRequest): Promise<Record<string, unknown>> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    throw new ObjectRouteError("Empty request body", 400);
  }
  if (!body || (typeof body === "object" && Object.keys(body).length === 0)) {
    throw new ObjectRouteError("Empty request body", 400);
  }
  return body;
}

/**
 * The request body, parsed, under a BYTE bound this route holds itself (#789 Phase 3).
 *
 * THE MEASURED FACT THIS FUNCTION EXISTS FOR. There is a hard inbound bound at exactly 10,485,760
 * bytes, `DEFAULT_BODY_CLONE_SIZE_LIMIT` in Next 16.3.4's `getCloneableBody`, which exists because
 * this repository has middleware and the request body is therefore cloned for it. It TRUNCATES
 * rather than refusing, so above it `POST /api/db/query` answers HTTP 400 `Invalid request body`
 * and `POST /api/db/objects/source` answers HTTP 400 `Empty request body`. One condition,
 * two wrong sentences, and NEITHER IS TRUE: the body was neither malformed by its sender nor
 * absent. A caller reading either one has no way to learn that the fix is to send less.
 *
 * TWO EVIDENCE CLASSES IN THAT PARAGRAPH, said apart so a later reader does not have to guess.
 * The CONSTANT and the TRUNCATION are read from the installed dependency and re-checkable with a
 * grep: `node_modules/next/dist/server/body-streams.js` declares
 * `DEFAULT_BODY_CLONE_SIZE_LIMIT = 10 * 1024 * 1024`, and over it `cloneBodyStream` sets
 * `limitExceeded`, pushes `null` into both streams and logs a `console.warn`, which ENDS the body
 * early rather than failing the request.
 *
 * WHERE THAT TRUNCATION IS REACHED FROM, re-measured by grep against the installed next 16.3.4 in
 * this checkout, because an earlier revision of this docblock got it backwards. `NextNodeServer` in `next-server.js`
 * calls `getCloneableBody` on every non-upgrade request, with `experimental.proxyClientMaxBodySize`
 * as the only override, but that call only REGISTERS the wrapper on the request meta and counts
 * nothing. The count and the truncation live entirely inside `cloneBodyStream`, in `getCloneableBody` of `body-streams.js`, and `cloneBodyStream` has exactly THREE call sites: `NextNodeServer.runMiddleware` in `next-server.js`, which is
 * inside the middleware adapter invocation, `adapterFn({ ..., page: 'middleware' })`;
 * the request the sandbox builds in `web/sandbox/sandbox.js`; and the `proxyRequest` call in `lib/router-server.js` for a proxied request. So the INSTALL
 * is unconditional and the TRUNCATION is conditional on middleware actually running. The outcome for
 * this repository is the same either way, because `src/proxy.ts` IS a middleware, and the truncated
 * clone is what the route then reads: `cloneBodyStream` assigns its second stream to `buffered`, and
 * `finalize()` calls `replaceRequestBody(readable, buffered)`, which swaps the short stream onto the
 * incoming request.
 *
 * The two HTTP SENTENCES are a live measurement made earlier in this phase against a running server,
 * not something this file re-ran, and they are recorded here because they are the reason the function
 * exists.
 *
 * THE ARITHMETIC, done here rather than asserted, because the three numbers only make sense
 * together. One part is bounded at `SOURCE_CHARACTER_LIMIT`, 1,000,000 UTF-16 code units. That is
 * up to 4 MB encoded as UTF-8, because one code unit encodes to at most three UTF-8 bytes and a
 * surrogate PAIR is two code units and four bytes; and up to 6 MB once JSON-escaped, because the
 * worst-case escape of one code unit is the six ASCII bytes of `\uXXXX`. `SOURCE_PART_LIMIT` is 8,
 * so a document at its own maxima is far above any single-part figure, which is exactly why the
 * bound belongs to the CALLER'S body here and not to a per-part count: a caller submits ONE part's
 * text per request. `EDIT_BODY_BYTE_LIMIT` is 8,388,608, which sits above the 6 MB worst case and
 * below the framework's 10,485,760, so an oversized body meets a sentence here rather than a
 * truncation reported as something else downstream.
 *
 * THE COUNT IS OVER THE STREAM, and that is the whole guard. The shared reader this function
 * delegates to, `src/lib/api/bounded-json.ts`, also refuses a declared `Content-Length` over the
 * bound before reading, but only as a shortcut: a check on the header is satisfied by OMITTING the
 * header, and a chunked body carries none: the framework then truncates in silence and the caller gets one of the two wrong sentences above,
 * which is the state this function exists to make unreachable. MEASURED on bun 1.4.2 with this
 * repository's own `next` while this was written: `new NextRequest(url, { body: <ReadableStream>,
 * duplex: "half" })` constructs, its `content-length` header is `null`, and reading `req.body` to
 * completion yields 4,107 bytes for a 4,096-character payload. The same measurement also says a
 * `NextRequest` built with `body: ""` reports `content-length: null` and yields ZERO bytes, so the
 * empty-body sentence below is reached through the byte count rather than through a header.
 *
 * THREE CONDITIONS, THREE SENTENCES, which is the point of the whole function:
 * - no body at all, 400, `this request carried no body`;
 * - a body that does not parse, or parses to something that is not a JSON object, 400,
 *   `this request body is not valid JSON`;
 * - a body over the bound, 413, `this request body is larger than ${byteLimit} bytes`.
 *
 * The second condition carries a REFINED second half when the body parsed and is not an object, an
 * array or a `null` or a number. It is not a fourth condition: the caller's mistake is the same
 * one, a body this route cannot read as a set of named fields, and telling a caller who sent
 * `[1,2,3]` that its JSON is invalid would be a fourth wrong sentence in a function written to
 * remove two.
 *
 * The parse is refused rather than coerced for the reason `optionalBoolean` gives above: a body
 * that is not an object would reach `resolveServedConnection` as one, and an array has no `connection`
 * and no `connectionId`, so the caller would meet a connection error for a body mistake.
 *
 * WHERE THIS DIVERGES FROM `readDefaultBody`, said out loud because the two now run on the SAME
 * handler and answer differently for one body. `readDefaultBody` refuses `{}` itself, with
 * `Empty request body` at 400. This function RETURNS `{}`: it parsed, and it is a JSON object, and
 * "carries no named field this route wants" is a question for the route and not for a body reader.
 * The caller's outcome is a 400 either way, because `resolveServedConnection({})` raises
 * `Either connection or connectionId is required` at 400, so this is a difference in SENTENCE and
 * not a hole. Both halves are pinned: the empty object is returned in
 * `tests/unit/lib/api/object-route-edit.test.ts` and both end-to-end answers are measured through
 * this handler in `tests/api/db-objects.test.ts`, under
 * `describe("the body read the handler actually performs")`. They live in that file because it is
 * where this handler's end-to-end answers are measured. The original reason has since expired: a
 * SECOND `mock.module("@/lib/db", ...)` in one bun process broke the real module graph for the
 * files that mocked `@/lib/db/factory` later, and a separate file carrying the same mocks took
 * `bun test tests/api` from 558 pass / 0 fail to 510 pass / 5 fail with 5 `SyntaxError: Export
 * named 'getOrCreateProvider' not found` errors. `bun run test` now runs every test file in its
 * own process, so two files can hold that mock without meeting each other; the hazard is only
 * within a file now.
 */
export async function readObjectRouteBody(req: NextRequest, byteLimit: number): Promise<Record<string, unknown>> {
  // The shared reader counts the stream; this function only words its refusals for these routes.
  const read = await readBoundedJson(req, byteLimit);
  if (!read.ok) {
    if (read.reason === "too_large") {
      throw new ObjectRouteError(`this request body is larger than ${byteLimit} bytes`, 413);
    }
    if (read.reason === "empty") throw new ObjectRouteError("this request carried no body", 400);
    throw new ObjectRouteError("this request body is not valid JSON", 400);
  }
  const parsed = read.body;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ObjectRouteError(
      "this request body is not valid JSON for this route: it parsed, and what it parsed is not a JSON object",
      400,
    );
  }
  return parsed as Record<string, unknown>;
}

interface ObjectRequestBody {
  connection?: DatabaseConnection;
  connectionId?: string;
}

/**
 * A refusal this layer decides for itself, rather than one an engine raised.
 *
 * One status uses it, 400: a caller mistake the provider must never be asked to interpret, such as
 * a container path the engine does not accept as an address, a parent deeper than the engine has
 * levels, a kind it does not declare, or a path that is not a path.
 *
 * It carried a 501 as well, for the phase in which the object methods were optional and only some
 * engines implemented them. They are required now, so there is no provider gap left to name and no
 * `requireMethod` to name it with: a guard for a state the type cannot express is an unreachable
 * throw, which is a covered line nothing executes.
 *
 * TWO statuses use it now: 413 joined for a body over `readObjectRouteBody`'s bound (#789 Phase 3).
 *
 * EXPORTED as of Phase 3, because the two edit routes decide refusals of their own and minting a
 * second error class beside this one would put the status vocabulary in two files. That is the
 * thing this class's own privacy used to buy, so the export costs nothing only while every
 * thrower stays inside `src/app/api/db/objects/` and `src/lib/api/`.
 *
 * `code` is OPTIONAL and almost always absent. It is a machine-readable discriminant for the ONE
 * refusal a browser must respond to specifically, `EDIT_PLAN_INVALID`, where the client rebuilds
 * the preview rather than showing the sentence. Every other refusal here is rendered and read by a
 * human, and giving each one a code would put a vocabulary in the client for text it only ever
 * displays.
 */
export class ObjectRouteError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: ApiErrorCode,
    /**
     * Machine-readable facts a refusal carries beside `error` and `code`, such as a bound and a count, or the outcome
     * `not-sent` of a refusal of a level or a kind the engine's object model does not state.
     */
    public readonly fields?: Readonly<Record<string, number | string>>,
  ) {
    super(message);
    this.name = "ObjectRouteError";
  }
}

function isStringArray(value: unknown): value is readonly string[] {
  // Every level is walked: `Array.isArray` alone accepts `[null]`, and a null segment would reach
  // a provider as a path segment and be interpolated or bound as one.
  return Array.isArray(value) && value.every((segment) => typeof segment === "string");
}

export function requireStringArray(body: Record<string, unknown>, name: string): readonly string[] {
  const value = body[name];
  if (!isStringArray(value)) {
    throw new ObjectRouteError(`"${name}" must be an array of path segments`, 400);
  }
  return value;
}

export function optionalStringArray(body: Record<string, unknown>, name: string): readonly string[] | undefined {
  return body[name] === undefined ? undefined : requireStringArray(body, name);
}

/**
 * A non-blank string, TRIMMED. Trimming here rather than at each call site is what stops `" table "`
 * reaching one provider's catalog lookup verbatim while the same surrounding space is stripped from
 * a search term two files away.
 */
export function requireString(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ObjectRouteError(`"${name}" must be a non-empty string`, 400);
  }
  return value.trim();
}

/**
 * The database one read should reach, or undefined when the caller named none.
 *
 * ONE FUNCTION FOR THE TWO ROUTES THAT TAKE IT (`POST /api/db/keys/scan` and `POST /api/db/query`),
 * because they take it for the same reason and refuse it with the same sentence: an engine of
 * numbered databases has no database-qualified key syntax, so a run that must reach a key in another database has to say which
 * one, and two routes answering "what is an invalid database" differently would be two documents
 * about one rule.
 *
 * `0` IS A DATABASE, not an absence — which is why the test is presence on the FIELD and never
 * truthiness on the VALUE. A `null` or a string is refused rather than read as "no choice": a silent
 * `undefined` would hand the read to the session's own database while the caller believes it named
 * another one, which is the same defect the field exists to prevent.
 */
export function optionalDatabase(body: Record<string, unknown>, name: string): number | undefined {
  if (body[name] === undefined) return undefined;
  const database = body[name];
  if (typeof database !== "number" || !Number.isSafeInteger(database) || database < 0) {
    throw new ObjectRouteError(`"${name}" must be a non-negative integer`, 400);
  }
  return database;
}

/** An object path addresses an object, so an empty one addresses nothing. */
export function requireObjectPath(body: Record<string, unknown>): readonly string[] {
  const path = requireStringArray(body, "path");
  if (path.length === 0) {
    throw new ObjectRouteError(`"path" must name an object, and an empty path names none`, 400);
  }
  return path;
}

export function optionalContainerList(
  body: Record<string, unknown>,
  name: string,
): readonly (readonly string[])[] | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(isStringArray)) {
    throw new ObjectRouteError(`"${name}" must be an array of container paths`, 400);
  }
  if (value.length === 0) {
    // Absent, empty and non-empty are three different requests, and the empty one is a mistake.
    // Answering it with `{ objects: [] }` and a 200 would be indistinguishable from an empty
    // database, which is the collapse this whole surface exists to undo.
    throw new ObjectRouteError(
      `"${name}" was given as an empty list, which selects nothing. Omit it to read every container.`,
      400,
    );
  }
  return value;
}

/**
 * The fields of a refusal of a level or a kind the engine's object model does not state: it is refused before any call,
 * so nothing reached the engine. No `code`, like every other caller mistake
 * this layer decides for itself.
 */
const NOT_SENT = Object.freeze({ outcome: "not-sent" });

/**
 * A container PARENT the engine could list under, checked before the provider is called.
 *
 * `parent` on `POST /api/db/objects/containers` is a tree cursor rather than an address: the
 * tree walks down one level at a time, so on every engine any depth up to and including the
 * declared one is a valid place to stand, and only a path DEEPER than the declared depth is
 * refused. A path exactly at the depth is what a caller asking for the level below the last one
 * sends, and a provider's `listContainers` may answer `[]` for it as a true statement about the
 * engine rather than a caller mistake, so refusing it here would contradict the provider.
 *
 * It used to guard addresses too, and #1147 split that out: an ADDRESS is checked against the
 * declared shapes by `assertContainerAddress` below, because a depth ceiling admits a path one
 * segment short on an engine that accepts only the declared depth.
 *
 * `model` is the object model of the session the read is made on, and `engine` the engine's id the sentence names.
 */
export function assertContainerDepth(
  model: ObjectModelView,
  engine: string,
  name: string,
  path: readonly string[],
): void {
  const depth = containerDepth(model);
  if (path.length <= depth) return;
  throw new ObjectRouteError(
    `${engine} declares a container depth of ${depth}, and "${name}" has ${path.length} segments: ` +
      `${JSON.stringify(path)}`,
    400,
    undefined,
    NOT_SENT,
  );
}

/**
 * A container ADDRESS the engine accepts, checked at the HTTP edge before the provider is
 * called (#1147).
 *
 * `container` on `counts` and `list`, and every entry of `containers` on `inventory`, names the
 * container a read binds its segments from. It is checked against `acceptedContainerShapes()`,
 * the kernel reader of the declaration's shapes. Before #1147 this layer applied the depth ceiling
 * to addresses as well, so on an `exact` engine a path one segment short passed here and the
 * provider refused it with `code` and `statusCode`, while a path one segment long was refused
 * here with neither.
 *
 * One sentence and one wire shape for both directions: a 400 in this module's own
 * `ObjectRouteError` family, `{ error, outcome: "not-sent" }` with no `code`, like every other caller
 * mistake this layer decides for itself. The shapes are spelled from the lowercased level LABELS by the
 * kernel's `renderContainerShapes()`, because this refusal binds nothing and is read by a person.
 *
 * The host core's tree request check stays behind it (`checkTreeRequest` in `treeCall`,
 * src/lib/provider-host/core/objects.ts): it refuses a container path the object model does not
 * state before any provider call, for MCP's `inspect-schema` and an embedded host too.
 *
 * `model` is the object model of the session the read is made on, and `engine` the engine's id the sentence names.
 */
export function assertContainerAddress(
  model: ObjectModelView,
  engine: string,
  name: string,
  path: readonly string[],
): void {
  const shapes = acceptedContainerShapes(model);
  if (shapes.some((shape) => shape.length === path.length)) return;
  throw new ObjectRouteError(
    `${engine} accepts "${name}" as ${renderContainerShapes(shapes, "label")}, received ${JSON.stringify(path)}`,
    400,
    undefined,
    NOT_SENT,
  );
}

/**
 * The enumerable kinds, narrowed to the ones the caller asked for.
 *
 * An undeclared kind is a 400 and never an empty result. Answering nothing for `view` on an engine
 * that declares no `view` reads as "this database holds no views", which is a claim about the
 * data; the truth is a claim about the engine.
 *
 * A kind only the Keys panel enumerates is a 400 too, pointing there (#1089 3.4). It is declared, so
 * the Source tab and both edit routes resolve it, and it is never listed here: a provider that
 * declares it refuses to list it, and a listing of every key would carry every key name into an
 * inventory, a search and plan mode's prompt. With no `kinds` the answer is `enumerableKinds()`, so
 * the `inventory` and `search` routes leave that kind out by default and say why only to a caller
 * who names it.
 *
 * `model` is the object model of the session the reads are made on, and `engine` the engine's id the sentences name.
 * Both refusals answer outcome `not-sent`, since each is made before any read: a kind the model does not state,
 * and a kind only the Keys panel enumerates.
 */
export function resolveKinds<K extends ObjectKindView>(
  model: ObjectModelView<K>,
  engine: string,
  requested?: readonly string[],
): readonly K[] {
  const enumerable = enumerableKinds(model);
  if (requested === undefined) return enumerable;
  return requested.map((id) => {
    const kind = findKind(model, id);
    if (kind === undefined) {
      throw new ObjectRouteError(`${engine} declares no object kind "${id}"`, 400, undefined, NOT_SENT);
    }
    if (!enumerable.some((listed) => listed.id === id)) {
      throw new ObjectRouteError(
        `${engine} enumerates the kind "${id}" in the Keys panel alone, so no inventory or search lists it; ` +
          "browse it in the Keys panel",
        400,
        undefined,
        NOT_SENT,
      );
    }
    return kind;
  });
}

/**
 * A 400 for a source read the connection's session cannot serve for one kind (#789 Phase 2).
 *
 * ONE branch with TWO conjuncts, on purpose. The first is reachable through a package whose model
 * declares a kind with source while its session does not offer `objects.source` (`checkObjectsFacet`).
 * The second is reachable on every
 * engine: a kind whose model states no source, or no such kind at all, is an ordinary thing to ask
 * for, because a caller can hold a stale menu or a path it built itself. The model is read only for
 * a session that offers the facet (`sourceModel`), so a session that offers it and states no model
 * is the host's defect and never this 400.
 *
 * It is a helper here rather than a `throw` in the route for the reason every 400 in this module
 * is: `ObjectRouteError` is module-private, and keeping it private is what keeps the status
 * vocabulary in one file rather than letting each route mint its own.
 *
 * 400 and not 404 or 501, following `resolveKinds`: answering nothing reads as a claim about the
 * DATA when the truth is a claim about the ENGINE. The refusal answers outcome `not-sent`: nothing
 * was asked of the engine. The host core's source call refuses the same two cases
 * before any call; this sentence, naming the engine and the kind, is the one the
 * source route has always answered for them.
 */
export function requireSourceReader(session: ObjectsSession, engine: string, kind: string): void {
  if (checkObjectsFacet(session.calls, "source").length > 0 || !kindHasSource(sourceModel(session), kind)) {
    throw new ObjectRouteError(`${engine} declares no readable source for kind "${kind}"`, 400, undefined, NOT_SENT);
  }
}

/**
 * A 400, outcome not-sent, for a content read the connection's session cannot serve for one kind, as
 * `requireSourceReader` refuses a source read: a session whose open withdrew `objects.content`, or a kind its object
 * model states no content for, or does not state.
 */
export function requireContentReader(session: ObjectsSession, engine: string, kind: string): void {
  const offered = checkObjectsFacet(session.calls, "content").length === 0;
  if (offered && session.objectModel?.objectKinds.find(({ id }) => id === kind)?.hasContent === true) return;
  throw new ObjectRouteError(`${engine} hands over no content for kind "${kind}"`, 400, undefined, NOT_SENT);
}

/**
 * The most bytes a file put under an object of kind `kind` holds, or a 400, outcome not-sent, where the connection's
 * session takes none, as `requireSourceReader` refuses a source read: a session whose open withdrew `objects.upload`, or
 * a kind its object model states takes no file, or does not state.
 */
export function requireUploader(session: ObjectsSession, engine: string, kind: string): number {
  const offered = checkObjectsFacet(session.calls, "upload").length === 0;
  const takes = session.objectModel?.objectKinds.find(({ id }) => id === kind)?.takesUpload;
  if (offered && takes) return takes.maxBytes;
  throw new ObjectRouteError(`${engine} takes no file for kind "${kind}"`, 400, undefined, NOT_SENT);
}

/**
 * The source document the host core's source call answered, with the edit affordance the route
 * decides (#789 Phase 3).
 *
 * The bound and the shape are the core's: `sourceCall` reads the answer once with
 * `checkSourceAnswer`, which refuses a document of no part or more parts than `SOURCE_PART_LIMIT`,
 * a part carrying both a refusal and a text, and a sentence past `SOURCE_CHARACTER_LIMIT`, and cuts
 * each readable text past that bound with `boundSourceAnswer`, so this function checks and cuts
 * nothing of its own.
 *
 * `model` is the object model of the session that answered, and it is what makes the edit
 * affordance a route-enforced fact rather than a provider-reported one: a declaration merely READ
 * from an implementation is a report and not a bound. A provider that offers `edit` on a part whose
 * kind it never declared `acceptsSourceEdits` would ship a client an Edit button for an object no
 * `buildObjectEdit` can plan, and the user would meet the refusal after typing rather than before.
 *
 * `recordOffersEdit` is whether the engine's record offers the object edit (`EngineOffers.objectEdit`), which a
 * provider package's record does exactly where its manifest offers `objects.edit`: where it does not, no kind is
 * editable, so a package's document reaches the client with no affordance the edit routes would then refuse.
 */
export function offeredSourceEdits(
  document: ObjectSourceDocument,
  model: ObjectModelView,
  recordOffersEdit: boolean,
): ObjectSourceDocument {
  // Destructured rather than mapped, because `parts` is a NON-EMPTY tuple and `Array.prototype.map`
  // answers a plain array that no longer satisfies it.
  const [first, ...rest] = document.parts;
  const kindEditable = recordOffersEdit && kindAcceptsSourceEdits(model, document.kind);
  return {
    ...document,
    parts: [stripEdit(first, kindEditable), ...rest.map((part) => stripEdit(part, kindEditable))],
  };
}

/**
 * The `edit` affordance, kept or DELETED, decided by the route and never by the provider (#789).
 *
 * TWO reasons to delete it, and they are checked in this order because each is a different fact:
 *
 * 1. THE PART IS TRUNCATED, whether the PROVIDER marked it or the host core's cut
 *    (`boundSourceAnswer`) did. A truncated part is a PREFIX, and submitting a prefix back replaces
 *    the object with the part of itself the reader was shown, which is ruling 1b's second clause: a
 *    SUCCESS destroying something the user was not shown. It is the server-side half of the pair
 *    that closed backlog entry X17: the CAPTION tells a human that a bounded text is not whole, and
 *    THIS tells the machine not to offer an edit over it. X17 is closed, so the id no longer
 *    resolves and the pairing is named here instead. It WITHDRAWS THE OFFER; it does not make the
 *    submission impossible, and the write-path paragraph below says whose job that is.
 * 2. THE KIND IS NOT EDITABLE ON THE CONNECTED PROVIDER, by `kindAcceptsSourceEdits`, or the engine's record
 *    offers no object edit at all, as the record of a provider package that does not offer `objects.edit` does not.
 *    This is D57,
 *    the defect where a client's declaration can be a different server's, closed on the read path:
 *    the affordance travels with the document from the server that answered it.
 *
 * A REFUSAL PART CARRYING AN OFFER needs no rule here. The excess-property check on a union admits
 * any property declared on ANY member of it, so a part carrying `unavailable` BESIDE `edit`
 * compiles with no cast (MEASURED against tsc 6.0.3 and recorded on `ObjectSourcePart`), but the
 * host core's `checkSourceAnswer` refuses it, since `edit` is no member of a refusal, and the only
 * caller of this function, `POST` in `src/app/api/db/objects/source/route.ts`, hands it only the
 * document the core checked and cut.
 *
 * WHICH OF THE TWO RULES HAS A LIVE PRODUCER TODAY, measured by grep at this commit rather than
 * implied by the fact that both are tested. This paragraph counted ONE producer when one engine
 * had landed; the day-one set grew and the count was re-measured rather than the digit bumped,
 * because what it counts is what the paragraph is for.
 *
 * Provider packages produce `edit`, each in its own source read, for a routine, a function or a key, and each gates
 * that read on `kindAcceptsSourceEdits(capabilities, kind)` or the same `spec.acceptsSourceEdits === true` fact over
 * its manifest's object model; an engine whose provider produces `edit` holds the same gates and bound in its own
 * tests. Every producer sits on the READABLE arm, verified rather than assumed: no producer attaches `edit` to a part
 * carrying `unavailable`.
 *
 * So rule 2 still has NO live producer, and for the same reason as before: the only thing that can
 * build its population is a DEFECTIVE or a future provider, and the unit tests construct it
 * deliberately, the enforce-rather-than-trust precedent the host core's `checkSourceAnswer` and
 * `boundSourceAnswer` hold for the document's shape and bound, and not an oversight.
 *
 * Rule 1's producer set GREW and its character changed, which is the part a bumped digit would have
 * hidden. On the day-one producer it is a by-product: that site spreads `truncated` and `edit` from a
 * single read, so a routine over `SOURCE_CHARACTER_LIMIT` reaches it. A provider may instead take it as a
 * DECIDED POSITION: the affordance offered on a truncated part deliberately, because the bound is the
 * CALLER's and the same object read without one is whole, so a provider that withheld it there would
 * be answering a property of the REQUEST as a property of the object. The engine taking that position
 * states it at its reader and pins it beside that reader in its own tests. Rule 1 is what makes that
 * position safe on the standalone path, and the pane's predicate and `buildObjectEdit`'s re-read are
 * what make it safe on the other two.
 *
 * THE WRITE PATH IS NOT COVERED HERE AT ALL, and it never can be. Deleting a field from a READ
 * response cannot bind a caller: a client that never calls `/api/db/objects/source`, or that simply
 * ignores the field that was deleted, can POST the truncated prefix straight to the edit routes.
 * That was an obligation ON THE EDIT-PLAN ROUTE and BOTH HALVES OF IT HAVE LANDED, so what follows
 * names the enforcer of each half and where it sits, MEASURED by grep at this commit.
 *
 * THE KIND, at `POST` in `src/app/api/db/objects/edit-plan/route.ts`: that route calls
 * `requireEditableKind(sourceModel(target.session), address.kind, ...)` before it reaches the builder, on the
 * OPENED session's object model and never on the client's copy of the declaration.
 * `POST` in `src/app/api/db/objects/edit-apply/route.ts` asks the same question of the plan's kind, so neither half of
 * the write path takes a caller's word for it, and the host core's edit call refuses a kind that takes no edit before
 * the package is called (`checkEditRequest`).
 *
 * THE BOUND, on both sides of the same constant. `POST` in `edit-plan/route.ts` refuses a SUBMITTED text
 * longer than `EDIT_CHARACTER_LIMIT`, and every builder that produces `edit` refuses a READ definition
 * longer than it, inside its package's edit build or edit plan. The second is what closes the class rather
 * than narrowing it: a plan is minted only from the build's own read, so a definition the pane could only have shown
 * truncated never reaches a plan at all, whatever the client POSTs. A provider package's plan is held to the same
 * bound by the host core's answer check (`checkEditAnswer`), which refuses a preimage past it or cut.
 *
 * EVERY SITE ABOVE IS NAMED, NOT NUMBERED, AND PINNED BY A TEST, because "measured at this commit" is a
 * claim that expires at the next one and nothing in CI reads a code comment. A hand-copied line number
 * here once rotted by twelve lines inside the very branch that wrote this paragraph, from an insertion
 * above it in a provider file it then named. `tests/unit/lib/api/object-route-edit.test.ts` holds that each
 * named route handler exists in the file this docblock says, and that no citation escapes its table.
 *
 * So this function decides what the UI is OFFERED, and the two edit routes decide what the server
 * ACCEPTS.
 *
 * WHAT THIS CANNOT COVER ON THE READ PATH ITSELF, said out loud rather than left for a reader to
 * assume the opposite.
 * It kills the class on the ROUTE path ONLY. A HOST cannot reach here at all, MEASURED:
 * `handleObjectRequest` reads the source on the record's editor session, which the provider factory
 * opens (`getOrCreateEditorSession` in `src/lib/db/factory.ts`) for an engine the server catalog
 * serves, and the embedded shell has no API routes, so a host implementing the workspace
 * source seam answers its document straight to the pane. The EMBEDDED half is the client-side
 * predicate in `src/components/object-source/source-editable.ts`, which reads the affordance of
 * the document it was handed from that document alone, a refusal part drawn before it and a hybrid
 * refused by `isSourceDocumentShape`, since no host core checked that document. Two halves,
 * deliberately, because neither one covers the other's population.
 *
 * The delete is a REST SPREAD and not a `delete` statement, so the answered part is a new object
 * and the provider's own is not mutated. Each member is read by its VALUE, as the tree's readers
 * read theirs: the host core rebuilt each part to the form its check read it (`boundSourceAnswer`
 * drops every member holding no value), so a part reaching here holds `edit` and `truncated` only
 * with a value.
 */
function stripEdit(part: ObjectSourcePart, kindEditable: boolean): ObjectSourcePart {
  if (
    "edit" in part &&
    part.edit !== undefined &&
    (("truncated" in part && part.truncated !== undefined) || !kindEditable)
  ) {
    const { edit: _dropped, ...rest } = part as ObjectSourcePart & { edit?: unknown };
    return rest as ObjectSourcePart;
  }
  return part;
}

// The inventory bounds are `src/lib/db/inventory-bounds.ts`'s, and the two the object routes and their tests read are
// re-exported here. Their sentences are read by the inventory scan (`src/lib/db/inventory-scan.ts`), which reports a bound.
// They were declared in both modules until Task 28a gave them one owner (#789).
export { INVENTORY_LIMIT, INVENTORY_PAIR_LIMIT } from "@/lib/db/inventory-bounds";

/**
 * Whether one inventory read also carries columns, indexes and foreign keys.
 *
 * `false` and absent are the same request, and the flag is refused rather than coerced when it
 * is anything else: a caller that sent `"true"` meant to ask for columns, and answering the
 * cheap read to a caller who is about to render an empty column list is the silent degradation
 * this surface exists to avoid.
 */
export function optionalBoolean(body: Record<string, unknown>, name: string): boolean {
  const value = body[name];
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new ObjectRouteError(`"${name}" must be true or false`, 400);
  }
  return value;
}

export interface ObjectInventory {
  readonly objects: readonly DatabaseObject[];
  /**
   * Columns, indexes and foreign keys for the objects above, when `includeColumns` asked (#789).
   *
   * A SEPARATE array keyed by `ObjectDetail.path` rather than fields merged onto each object, and
   * that is what keeps the two facts apart: `objects` is what the engine NAMED and `details` is
   * what it could DESCRIBE, and a kind that legitimately has no columns - a routine, a trigger, a
   * sequence on some engines - answers no detail at all rather than an object carrying three
   * empty arrays that a reader cannot tell from a refused read.
   *
   * Absent, not empty, when the caller did not ask. An empty array would say every object was
   * described and none had anything.
   */
  readonly details?: readonly ObjectDetail[];
  /** Absent when the whole inventory fits. Never absent when it did not. */
  readonly truncated?: { readonly limit: number; readonly reason: string };
  /**
   * The container this connection's session is in, where the enumeration could say (#789).
   *
   * It is what the object browser's FLAT reading is a reading of, and so what breaks a tie when a
   * bare flat name answers to two objects in two containers. Absent whenever the walk did not
   * happen or did not say, which includes every call that named its own containers: a default
   * answered from a walk that never ran would be an invention.
   */
  readonly defaultContainer?: readonly string[];
}
