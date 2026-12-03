/**
 * The host's tree, source, key scan and edit calls (docs/providers/CONTRACT.md, clauses C-64, C-62, C-27, C-17, C-28,
 * C-115, C-117 and M-89), part of the provider host core.
 *
 * `treeCall` makes one `objects.tree` call on a session and answers a record of how it ended. It is checked before it
 * is made: `checkCallStart` refuses a call whose deadline passed or whose signal aborted, then `checkObjectsFacet` a
 * session that does not offer `objects.tree`, then `checkTreeRequest` a request naming a level or a kind the session's
 * object model does not state (clause M-89). Each refusal is answered as a record, `called` false, and the provider is
 * never called. A session that offers the tree states its model, a package session its declaration's and a bridged one
 * its legacy provider's; one that states none is the host's defect, named. Then the context and the request are frozen in place, `freezeContext` and `freezeData`, so the caller
 * builds both fresh for each call.
 *
 * The call is waited for with `awaitWithin` until the context's signal. An answer is read once with `checkTreeAnswer`
 * against the form its request's action answers (clause C-62), whatever session answered it, a package's or the
 * bridge's: one that is not that form is refused as a record, `called` true, each refusal naming the rule
 * `tree-answer-unreadable` and its pointer, never a value. On a session that withholds its inventory (clause C-62, an
 * engine whose object model states an agent walk scope of `none`, opened under a read-only policy), a well-formed answer
 * that lists a container or an object, or counts one, is refused the same way at its first entry, `withheldEntry`.
 * Past the check the answer is the session's own, by
 * reference, typed as its action's form (`TreeAnswerOf`) as the check answers it: the caller reads the member its
 * action answers and checks nothing of its own. The core reads the answer by reference past the check under operator
 * trust, the trust an installed package runs under, so a package that changes its answer after the check is not
 * guarded against. A wait the signal ends answers a stop, the signal's
 * reason by reference, and `settled`, which resolves once the call the host stopped waiting for has settled either way;
 * a failure after the stop reaches `ports.late` once and a later answer is dropped, so no promise the host stopped
 * waiting for is left without a handler. A provider's error passes by reference.
 *
 * `sourceCall` makes one `objects.source` call (clauses C-115, C-17, C-111 and M-89) the same way: `checkCallStart`,
 * then `checkObjectsFacet` a session that does not offer `objects.source`, then `checkSourceRequest` a request naming a
 * kind the session's object model does not state or states without source, an empty path, or a path deeper than the
 * model admits for its kind, each refused as a record before the call. Its answer is read once with
 * `checkSourceAnswer`, the SDK's closed source document of the request's path and kind, and one that is not that
 * document is refused as a record, `called` true, each refusal naming `source-answer-unreadable` and its pointer.
 * Unlike the tree's answer, a well-formed source answer is not answered by reference: it is the NEW document
 * `boundSourceAnswer` builds from it, each readable part past `SOURCE_CHARACTER_LIMIT` cut and marked and each part
 * rebuilt without the members it holds with no value, so every reader after the core reads each part in the form the
 * check read it, by its members' values. A stop, a late failure and a provider's error are answered as the tree's.
 *
 * `keyScanCall` makes one `objects.keyScan` call (clause C-117) the same way: `checkCallStart`, then
 * `checkObjectsFacet` a session that does not offer `objects.keyScan`, a calls object that leaves the facet out
 * included, then `checkKeyScanRequest` a request whose cursor, pattern or count the key scan shape of the session's
 * object model does not admit, each refused as a record before the call. A session that offers the facet states a
 * model with a shape; one that states neither is the host's defect, named. Its page is read once with
 * `checkKeyScanAnswer` against the request and the shape, and one that is not a page of them is refused as a record,
 * `called` true, each refusal naming `key-scan-answer-unreadable` and its pointer; past the check the page is the
 * session's own, by reference, as the tree's. A stop, a late failure and a provider's error are answered as the tree's.
 *
 * `editCall` makes one `objects.edit` call, of any of its three actions, the same way: `checkCallStart`, then
 * `checkObjectsFacet` a session that does not offer `objects.edit`, a calls object that leaves the facet out included,
 * then `checkEditRequest` a request naming a kind the session's object model does not state accepts source edits, an
 * empty path, or a path deeper than the model admits, each refused as a record before the call. Its answer is read
 * once with `checkEditAnswer` against the form of the request's action, a plan's steps against the request's text, and
 * one that is not that form is refused as a record, `called` true, each refusal naming `edit-answer-unreadable` and its
 * pointer. Unlike the tree's answer, a well-formed edit answer is not answered by reference: it is the frozen copy the
 * check built from the values it read, so what Studio seals, compares and sends on is what it checked, whatever the
 * package does with its answer afterwards. A stop, a late failure and a provider's error are answered as the tree's;
 * whether the caller's leaving stops a call is the caller's, by the signal it puts in the context.
 *
 * The four calls read the core's call machinery from the console calls (src/lib/provider-host/core/console.ts):
 * `refusedBefore`, `stoppedBy`, `lateFailure`, `settledOf` and `startCall`, one definition for every call the core
 * makes. Like them they construct no class and keep no module state.
 */
import {
  awaitWithin,
  boundSourceAnswer,
  type CallContext,
  checkCallStart,
  checkEditAnswer,
  checkEditRequest,
  checkKeyScanAnswer,
  checkKeyScanRequest,
  checkObjectsFacet,
  checkSourceAnswer,
  checkSourceRequest,
  checkTreeAnswer,
  checkTreeRequest,
  type EditAnswerOf,
  type EditRequest,
  freezeContext,
  freezeData,
  type KeyScanAnswer,
  type KeyScanRequest,
  type EditAnswer,
  type ObjectSourceDocument,
  type SourceRequest,
  type TreeAnswer,
  type TreeAnswerOf,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { Calls, KeyScanShape, ObjectModel } from "@libredb/provider-sdk/manifest";
import {
  type HostCallPorts,
  lateFailure,
  type RefusedRecord,
  refusedBefore,
  type StoppedRecord,
  settledOf,
  startCall,
  stoppedBy,
} from "./console";

/**
 * One session as the host core calls its object facets: its calls, the object model its engine is read through, and its
 * tree, source, key scan and edit functions with the handle already bound.
 */
export interface ObjectsSession {
  readonly calls: Calls;
  /**
   * The engine's object model the session's tree, source, key scan and edit are read through; present where the session
   * offers `objects.tree`, `objects.source`, `objects.keyScan` or `objects.edit`.
   */
  readonly objectModel?: ObjectModel;
  /**
   * Present, and true, exactly where the session was opened under a read-only policy, offers `objects.tree` and its
   * object model states an agent walk scope of `none` (clause M-94): every answer of its tree lists no container and no
   * object and counts none, and `treeCall` refuses one that does. A bridged session never states it: Studio's own legacy
   * providers are reviewed code, and none states an agent walk scope of none.
   */
  readonly withholdsInventory?: true;
  tree?(request: TreeRequest, ctx: CallContext): Promise<TreeAnswer>;
  /** The engine's source read (clause C-115); present exactly when the session offers `objects.source`. */
  source?(request: SourceRequest, ctx: CallContext): Promise<ObjectSourceDocument>;
  /** The engine's key scan (clause C-117); present exactly when the session offers `objects.keyScan`. */
  keyScan?(request: KeyScanRequest, ctx: CallContext): Promise<KeyScanAnswer>;
  /** The engine's object edit, of its three actions; present exactly when the session offers `objects.edit`. */
  edit?(request: EditRequest, ctx: CallContext): Promise<EditAnswer>;
}

/** A tree call that answered: the session's own answer, by reference, in the form its request's action answers. */
export interface AnsweredTree<Answer extends TreeAnswer = TreeAnswer> {
  readonly kind: "answered";
  readonly answer: Answer;
}

/**
 * How a tree call ended: answered, refused before the call or for what it answered, or stopped. `Answer` is the form
 * its request's action answers.
 */
export type TreeRecord<Answer extends TreeAnswer = TreeAnswer> = RefusedRecord | StoppedRecord | AnsweredTree<Answer>;

/** The tree function of `session`, a host defect when the session offers it and holds no function for it. */
function sessionTree(session: ObjectsSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  if (session.tree === undefined) {
    throw new Error("The session offers objects.tree and has no tree function, a defect of the host's session.");
  }
  return session.tree(request, ctx);
}

/** The source function of `session`, a host defect when the session offers it and holds no function for it. */
function sessionSource(
  session: ObjectsSession,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  if (session.source === undefined) {
    throw new Error("The session offers objects.source and has no source function, a defect of the host's session.");
  }
  return session.source(request, ctx);
}

/**
 * The object model of `session`, which offers `facet`; a host defect, naming the facet it was read for, when it states
 * none.
 */
function sessionObjectModel(
  session: ObjectsSession,
  facet: "objects.tree" | "objects.source" | "objects.keyScan" | "objects.edit",
): ObjectModel {
  if (session.objectModel === undefined) {
    throw new Error(`The session offers ${facet} and states no object model, a defect of the host's session.`);
  }
  return session.objectModel;
}

/**
 * The pointer of the first entry `answer` lists or counts, a well-formed answer of `request`'s action: its first
 * container, its first object, the first kind it counts above zero, or its first detail; undefined where it lists and
 * counts nothing, and for a describe, which is called only with a path the caller wrote. The pointer names no value of
 * the answer but a counted kind's key, escaped as one JSON Pointer token.
 */
function withheldEntry(request: TreeRequest, answer: TreeAnswer): string | undefined {
  switch (request.action) {
    case "containers":
      return (answer as TreeAnswerOf<"containers">).containers.length > 0 ? "/containers/0" : undefined;
    case "list":
      return (answer as TreeAnswerOf<"list">).objects.length > 0 ? "/objects/0" : undefined;
    case "count": {
      const counted = Object.entries((answer as TreeAnswerOf<"count">).counts).find(
        ([, count]) => "count" in count && count.count > 0,
      );
      return counted === undefined ? undefined : `/counts/${counted[0].replaceAll("~", "~0").replaceAll("/", "~1")}`;
    }
    case "describeMany":
      return (answer as TreeAnswerOf<"describeMany">).details.length > 0 ? "/details/0" : undefined;
    case "describe":
      return undefined;
  }
}

/**
 * One `objects.tree` call on `session`: checked, the facet and the session's object model included, frozen, waited for
 * until `ctx.signal`, its answer read with `checkTreeAnswer`, answered as a record with the session's answer by
 * reference, or refused, `called` true, when it is not the form `request`'s action answers. A failure after the wait
 * ended reaches `ports.late` once, and a later answer is dropped. On a session that withholds its inventory, a
 * well-formed answer that lists or counts an entry is refused, `called` true, at that entry (`withheldEntry`).
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and states no object
 * model or holds no function.
 */
export async function treeCall<R extends TreeRequest>(
  session: ObjectsSession,
  request: R,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<TreeRecord<TreeAnswerOf<R["action"]>>> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkObjectsFacet(session.calls, "tree");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  const unstated = checkTreeRequest(sessionObjectModel(session, "objects.tree"), request);
  if (unstated.length > 0) return refusedBefore(unstated, ctx);
  freezeContext(ctx);
  freezeData(request);
  const call = startCall(() => sessionTree(session, request, ctx));
  try {
    const answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
    const check = checkTreeAnswer(request, answer);
    if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
    const withheld = session.withholdsInventory === true ? withheldEntry(request, check.answer) : undefined;
    if (withheld !== undefined) {
      return { kind: "refused", called: true, refusals: [{ rule: "tree-answer-unreadable", pointer: withheld }] };
    }
    return { kind: "answered", answer: check.answer };
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
}

/** A source call that answered: the provider's document as `boundSourceAnswer` cut it, a new document. */
export interface AnsweredSource {
  readonly kind: "answered";
  readonly answer: ObjectSourceDocument;
}

/** How a source call ended: answered, refused before the call or for what it answered, or stopped. */
export type SourceRecord = RefusedRecord | StoppedRecord | AnsweredSource;

/**
 * One `objects.source` call on `session`: checked, the facet and the session's object model included, frozen, waited
 * for until `ctx.signal`, its answer read with `checkSourceAnswer` and answered as a record holding the new document
 * `boundSourceAnswer` cuts from it, or refused, `called` true, when it is not the source document of `request`. A
 * failure after the wait ended reaches `ports.late` once, and a later answer is dropped.
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and states no object
 * model or holds no function.
 */
export async function sourceCall(
  session: ObjectsSession,
  request: SourceRequest,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<SourceRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkObjectsFacet(session.calls, "source");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  const unstated = checkSourceRequest(sessionObjectModel(session, "objects.source"), request);
  if (unstated.length > 0) return refusedBefore(unstated, ctx);
  freezeContext(ctx);
  freezeData(request);
  const call = startCall(() => sessionSource(session, request, ctx));
  try {
    const answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
    const check = checkSourceAnswer(request, answer);
    if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
    return { kind: "answered", answer: boundSourceAnswer(check.answer) };
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
}

/** The key scan function of `session`, a host defect when the session offers it and holds no function for it. */
function sessionKeyScan(session: ObjectsSession, request: KeyScanRequest, ctx: CallContext): Promise<KeyScanAnswer> {
  if (session.keyScan === undefined) {
    throw new Error("The session offers objects.keyScan and has no key scan function, a defect of the host's session.");
  }
  return session.keyScan(request, ctx);
}

/**
 * The key scan shape of `session`'s object model, which `session` offers `objects.keyScan` on; a host defect, named,
 * when it states no model or a model with no shape.
 */
function sessionKeyScanShape(session: ObjectsSession): KeyScanShape {
  const shape = sessionObjectModel(session, "objects.keyScan").keyScan ?? null;
  if (shape === null) {
    throw new Error(
      "The session offers objects.keyScan and its object model states no key scan shape, a defect of the host's session.",
    );
  }
  return shape;
}

/** A key scan call that answered: the session's own page, by reference. */
export interface AnsweredKeyScan {
  readonly kind: "answered";
  readonly answer: KeyScanAnswer;
}

/** How a key scan call ended: answered, refused before the call or for what it answered, or stopped. */
export type KeyScanRecord = RefusedRecord | StoppedRecord | AnsweredKeyScan;

/**
 * One `objects.keyScan` call on `session`: checked, the facet and the key scan shape of the session's object model
 * included, frozen, waited for until `ctx.signal`, its page read with `checkKeyScanAnswer` and answered as a record
 * with the session's page by reference, or refused, `called` true, when it is not a page of `request` under the
 * shape. A failure after the wait ended reaches `ports.late` once, and a later answer is dropped.
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and states no object
 * model, no key scan shape or holds no function.
 */
export async function keyScanCall(
  session: ObjectsSession,
  request: KeyScanRequest,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<KeyScanRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkObjectsFacet(session.calls, "keyScan");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  const shape = sessionKeyScanShape(session);
  const outside = checkKeyScanRequest(shape, request);
  if (outside.length > 0) return refusedBefore(outside, ctx);
  freezeContext(ctx);
  freezeData(request);
  const call = startCall(() => sessionKeyScan(session, request, ctx));
  try {
    const answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
    const check = checkKeyScanAnswer(request, shape, answer);
    if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
    return { kind: "answered", answer: check.answer };
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
}

/** The edit function of `session`, a host defect when the session offers it and holds no function for it. */
function sessionEdit(session: ObjectsSession, request: EditRequest, ctx: CallContext): Promise<EditAnswer> {
  if (session.edit === undefined) {
    throw new Error("The session offers objects.edit and has no edit function, a defect of the host's session.");
  }
  return session.edit(request, ctx);
}

/** An edit call that answered: the frozen copy `checkEditAnswer` built, in the form its request's action answers. */
export interface AnsweredEdit<Answer extends EditAnswer = EditAnswer> {
  readonly kind: "answered";
  readonly answer: Answer;
}

/** How an edit call ended: answered, refused before the call or for what it answered, or stopped. */
export type EditRecord<Answer extends EditAnswer = EditAnswer> = RefusedRecord | StoppedRecord | AnsweredEdit<Answer>;

/**
 * One `objects.edit` call on `session`: checked, the facet and the session's object model included, frozen, waited for
 * until `ctx.signal`, its answer read with `checkEditAnswer` and answered as a record holding the frozen copy the check
 * built, or refused, `called` true, when it is not the form of `request`'s action. A failure after the wait ended
 * reaches `ports.late` once, and a later answer is dropped.
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and states no object
 * model or holds no function.
 */
export async function editCall<R extends EditRequest>(
  session: ObjectsSession,
  request: R,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<EditRecord<EditAnswerOf<R["action"]>>> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkObjectsFacet(session.calls, "edit");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  const unstated = checkEditRequest(sessionObjectModel(session, "objects.edit"), request);
  if (unstated.length > 0) return refusedBefore(unstated, ctx);
  freezeContext(ctx);
  freezeData(request);
  const call = startCall(() => sessionEdit(session, request, ctx));
  try {
    const answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
    const check = checkEditAnswer(request, answer);
    if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
    return { kind: "answered", answer: check.answer };
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
}

/** The object calls one host core holds. */
export interface ObjectsCalls {
  readonly treeCall: typeof treeCall;
  readonly sourceCall: typeof sourceCall;
  readonly keyScanCall: typeof keyScanCall;
  readonly editCall: typeof editCall;
}
