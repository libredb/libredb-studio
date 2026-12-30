import {
  type CallContext,
  checkObjectsFacet,
  type TreeAnswerOf,
  type TreeContainersAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { ComposedObjectModel } from "@libredb/provider-sdk/manifest";
import { EXECUTE_SLACK_MS, executeDeadlineFor, withCallContext } from "@/lib/api/editor-query";
import { type BudgetGrant, budgetGrantEnd } from "@/lib/api/provider-monitoring";
import { type CatalogRoute, catalogAddress, markedCall, type TreeTarget } from "@/lib/api/session-target";
import type { ContainerSource } from "@/lib/db/container-walk";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { waitedSeconds } from "@/lib/db/errors";
import type { Container, DatabaseObject, KindCount, ObjectDetail, ObjectDetailBatch } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import {
  type BudgetView,
  budgetRefusalError,
  budgetStopError,
  type CallerView,
  openStopError,
  refusalError,
  stopError,
} from "@/lib/provider-host/access";
import type { RefusedRecord, StoppedRecord } from "@/lib/provider-host/core/console";
import type { DescriptionRoom } from "@/lib/provider-host/core/description-budget";
import type { HostCore } from "@/lib/provider-host/core/host-core";
import type { TreeRecord } from "@/lib/provider-host/core/objects";
import { hostCore } from "@/lib/provider-host/instance";
import { packageReadAllowance } from "@/lib/provider-host/package-read-allowance";

/*
 * THE OBJECT TREE ON THE PROVIDER HOST CORE.
 *
 * `objectTree` is the caller facade of the object tree's reads: the six tree routes under `POST /api/db/objects/` and
 * the VS Code backend's tree calls read every container listing, count, object listing and description through it.
 * Each read is one host core tree call on the session of the target its caller hands it (`TreeTarget` in
 * src/lib/api/session-target.ts): a provider package's session, which the target's builder built once, so no facade
 * builds a session itself and none reads who serves the
 * engine. Each read carries the target's environment, is counted on the target's cache entry while it runs, and reads
 * the core the process's composition root installed before anything else, so a read made before the install fails by
 * name and sends the provider no tree call. It builds a fresh request for each read, with copies of the caller's
 * arrays, so the core freezes nothing a caller holds. The facade's `objectModel` is that session's, the model the host
 * core holds every read to, and the one its callers read the engine's levels and kinds through. A session
 * that does not offer `objects.tree` is refused when a facade is built, before any read, as `FacetNotOfferedError`
 * naming the call, outcome not-sent.
 *
 * Deadlines. Each read waits until its own deadline, taken at that read's start, the target's statement timeout plus
 * `EXECUTE_SLACK_MS` (`executeDeadlineFor`), and until the caller's signal. An inventory's and a search's walks take
 * one deadline per read and not one per request: a whole walk is a sum of round trips that grows with the server's
 * distance (measured on one shipped engine, 1,418 sequential reads took 68 s at a 50 ms round trip, about what one
 * default deadline allows), so a deadline per request would cut walks that answer, while a deadline per read bounds
 * each round trip and the caller's signal ends the walk at its next read.
 *
 * Answers. A read answers the provider's own answer by reference, the member its action answers. The host core reads
 * every answer against its action's form before the facade sees it (`checkTreeAnswer`), so the facade
 * checks nothing of its own: an answer outside that form, a `needsConfiguration` beside a container or below the top
 * level included, is refused by the core and answered by the accessor as a `HostDefectError` naming the rule
 * `tree-answer-unreadable` and its pointer, which a route answers by whose defect the rule is (`REFUSAL_AUTHOR` in
 * src/lib/api/package-errors.ts). A read the
 * caller left is answered at once as `QueryCancelledError`, outcome unknown, or not-sent when refused before the call;
 * a read past its deadline as `StudioTimeoutRefusal` naming the read, the statement timeout and the slack. A
 * provider's error passes as the same object, and a read's failure after its wait ended is logged by route, action,
 * kind and code, never its text. A read naming a level or a kind the session's object model does not state is refused
 * before any call as `StudioObjectModelRefusal`, outcome not-sent.
 * Every other refusal before the call is Studio's defect (the accessor's rules). Each caller's own checks and scrubs run
 * where they ran. A containers
 * answer that says the inventory needs configuration (`needsConfiguration`) is answered by
 * `listContainers` as its containers alone.
 *
 * A SERVER-LEVEL CONNECTION. A target of a server-level connection's server session holds the route to its catalogs'
 * sessions (`TreeTarget.catalogs`, built by `serverTreeTarget` in src/lib/api/session-target.ts), and `objectTree`
 * reads through it: the facade's model is the connection's, the engine's server level above the declared levels; the top-level
 * listing, the server's databases, is read on the server session; every other read is read on the session of the
 * catalog its address names first, with the address within that catalog, and its answer's paths carry the catalog in
 * front again, each container one level deeper (`catalogReads`). A read below the top level that names no catalog is
 * refused as `StudioObjectModelRefusal`, not-sent, before any read, and a catalog the server does not list is refused
 * by the route's open, before any session opens in it. The agent's and MCP's facades are never handed such a target.
 *
 * THE GROUNDING WALK. `grantedObjectTree` is the facade of the agent's grounding inventory walk
 * (`walkObjectInventory` in src/lib/agent/inventory-walk.ts). The walk holds ONE deadline, the time its call was granted, and
 * not one per read as the editor's walks do: the run granted the walk that time, so no read of it may outlast it. The
 * walk reads one target's session, whose bridged session its caller built handed the run's billed-read allowance by
 * reference (`providerTreeTarget`'s second input), and each read takes a fresh context of that one deadline, its signal's
 * timer released once the read settled, so a walk that has ended holds no timer (#3531). Its caller signal is the drive's, which
 * never aborts (`driveCaller`), so a read the deadline stopped, or one refused at its start because the deadline
 * passed between reads, answers the grant's own time refusal (`budgetGrantEnd`), the stopped read's settlement handed
 * to the grant's hold first, so the run counts the read in flight until it settles; the walk sends no further read.
 * Its containers read answers the whole answer, so the walk reads the configuration question on its first read.
 *
 * THE READS OF A CALL WITH ONE DEADLINE. `objectTreeWithinCall` is the facade of MCP's tree reads, inspect_schema's
 * container listings, relation listings and descriptions and the database choice's listing, and of the one listing of
 * a typed connection's names (`connectionContainers` in src/lib/api/connection-containers.ts). Such a call holds ONE
 * deadline, an MCP call's start plus `timeout_ms` or the connect budget the listing shares with its open, which
 * already bounds every step of the call, so the facade takes that deadline and the request's signal, reads its
 * target's session, and builds one signal that aborts at the deadline or when the request leaves, when it is called;
 * each read takes a fresh context on both. A read the request left answers
 * `QueryCancelledError`; a read the deadline stopped, or one refused at its start because the deadline passed, answers
 * the call's own time refusal (`timeRefusal`), so only the caller's own reads can answer its timeout. Nothing is held:
 * a stopped read's provider promise keeps the host's rejection handler, and a later failure is logged under the call's
 * route by action, kind and code. It answers `ObjectTree`, its containers read the containers alone, as the editor's
 * facade does.
 */

/**
 * The object tree of one session as its callers read it: the object model its session states, and each tree read as
 * a host core tree call held to that model. The reads hold no `this`, so a caller may take one off the object.
 */
export interface ObjectTree extends ContainerSource {
  readonly objectModel: ComposedObjectModel;
  listContainers(parent?: readonly string[]): Promise<readonly Container[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  /** Every object's description of `kind` in `container`, at most `limit` of them where it is given. */
  describeObjects(
    container: readonly string[],
    kind: string,
    limit?: number,
    options?: { readonly defaultSql: true },
  ): Promise<ObjectDetailBatch>;
}

type TreeAction = TreeRequest["action"];

/** How each action's read is named in its deadline sentence. */
const READ_NOUN: Readonly<Record<TreeAction, string>> = {
  containers: "The container listing",
  count: "The object count",
  list: "The object listing",
  describe: "The object description",
  describeMany: "The description of the objects",
};

/**
 * The late port of a tree read: a failure after the caller stopped waiting, logged under `route` and `action` by its
 * kind and code, never its text, which can carry a server's words.
 */
function treeLate(route: string, action: TreeAction): (failure: unknown) => void {
  return (failure) => {
    logger.warn("A tree read Studio stopped waiting for failed afterwards", {
      route,
      action,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
  };
}

/**
 * One host core tree call for `request`, answering the form its action answers, which the core checked
 * (`TreeAnswerOf`).
 */
type TreeRead = <R extends TreeRequest>(request: R) => Promise<TreeAnswerOf<R["action"]>>;

/** A read Studio stopped waiting for. Until it ended, the package may still make its whole answer. */
interface StoppedRead {
  /** Resolves once the package ended the read, either way; never rejects. */
  readonly settled: Promise<void>;
  /** When the read's deadline passes. */
  readonly deadline: number;
}

/** A `TreeRead` that tells `stopped` of a read Studio stopped waiting for, before it throws that read's error. */
type ToldTreeRead = <R extends TreeRequest>(
  request: R,
  stopped?: (read: StoppedRead) => void,
) => Promise<TreeAnswerOf<R["action"]>>;

/**
 * The tree reads both facades answer through `read`, one host core tree call: each a fresh request with copies of the
 * caller's arrays, and each answering its action's member, which the core checked.
 */
function treeReads(read: TreeRead) {
  return {
    containers: (parent?: readonly string[]): Promise<TreeContainersAnswer> =>
      read(parent === undefined ? { action: "containers" } : { action: "containers", parent: [...parent] }),
    countObjects: async (container: readonly string[]): Promise<Readonly<Record<string, KindCount>>> =>
      (await read({ action: "count", container: [...container] })).counts,
    listObjects: async (container: readonly string[], kind: string): Promise<readonly DatabaseObject[]> =>
      (await read({ action: "list", container: [...container], kind })).objects,
    describeObject: async (path: readonly string[], kind: string): Promise<ObjectDetail> =>
      (await read({ action: "describe", path: [...path], kind })).detail,
    describeObjects: (
      container: readonly string[],
      kind: string,
      limit?: number,
      options?: { readonly defaultSql: true },
    ): Promise<ObjectDetailBatch> =>
      read({
        action: "describeMany",
        container: [...container],
        kind,
        ...(limit === undefined ? {} : { limit }),
        ...(options?.defaultSql === true ? { defaultSql: true as const } : {}),
      }),
  };
}

/**
 * The deadline sentence of a view whose failure no deadline ends, so the accessor reads none for it: `objectTree`
 * answers its build's refusal under it, of a facet the session does not offer, and `folderDescriptions` the leaving of
 * a caller that waited for room, both before any read.
 */
const BUILT_UNREAD = "The object tree was refused before any read, so no read waited for a deadline.";

/**
 * The object model of `target`'s session, read when a facade is built: refused before any read, by `end`'s error for a
 * record refused before the call, when the session does not offer `objects.tree` (`checkObjectsFacet`), so a provider
 * package's session that offers no tree answers `FacetNotOfferedError` naming it, outcome not-sent.
 *
 * @throws {Error} A host defect, when the session offers `objects.tree` and states no object model.
 */
function offeredModel(target: TreeTarget, end: (record: RefusedRecord) => Error): ComposedObjectModel {
  const refusals = checkObjectsFacet(target.session.calls, "tree");
  if (refusals.length > 0) throw end({ kind: "refused", called: false, refusals });
  if (target.session.objectModel === undefined) {
    throw new Error("The session offers objects.tree and states no object model, a defect of the host's session.");
  }
  return target.session.objectModel;
}

/**
 * One host core tree call of `request` on `target`'s session under `ctx`, counted on the target's entry from its start
 * until it ended (`markedCall`), a later failure logged under `route`. Where the target holds an agent run's read
 * allowance (`TreeTarget.readAllowance`), the context carries the host's service over it as well.
 */
async function markedTreeCall<R extends TreeRequest>(
  core: HostCore,
  target: TreeTarget,
  request: R,
  ctx: CallContext,
  route: string,
): Promise<TreeRecord<TreeAnswerOf<R["action"]>>> {
  // The run's ledger, where the target is a grounding walk's on a package's session, as the host's service over it.
  const handed =
    target.readAllowance === undefined ? ctx : { ...ctx, readAllowance: packageReadAllowance(target.readAllowance) };
  return markedCall(target, () =>
    core.treeCall(target.session, request, handed, { late: treeLate(route, request.action) }),
  );
}

/**
 * The object tree of `target`'s session, whose object model is read when this is called (`offeredModel`); each read a
 * host core tree call on it under its own deadline, taken from `clock` at its start and the target's timeout, the
 * target's environment and `caller`, its failures after the caller left logged under `route`.
 *
 * @throws {FacetNotOfferedError} Not-sent, before any read, when the session does not offer `objects.tree`.
 */
export function objectTree(
  target: TreeTarget,
  caller: AbortSignal,
  route: string,
  clock: () => number = Date.now,
): ObjectTree {
  const objectModel = offeredModel(target, (record) =>
    refusalError(record, { caller, deadlineSentence: BUILT_UNREAD }),
  );
  return treeOf(target.catalogs?.model ?? objectModel, editorReads(target, caller, route, clock));
}

/** The tree reads of `target`'s session, a server-level connection's through the catalog each names. */
function editorReads(target: TreeTarget, caller: AbortSignal, route: string, clock: () => number): ToldTreeRead {
  const read = (on: TreeTarget) => targetReads(on, caller, route, clock);
  const { catalogs } = target;
  return catalogs === undefined ? read(target) : catalogReads(read(target), catalogs, read);
}

/** A folder to describe: at most `limit` of the objects of `kind` in `container`. */
interface FolderRead {
  readonly container: readonly string[];
  readonly kind: string;
  readonly limit: number;
  /** Whether each column's default is asked for as SQL too. */
  readonly defaultSql: boolean;
}

/** Describes `folder`, hands what the package answered to `take`, and answers what `take` made of it. */
type DescribeFolder = <T>(folder: FolderRead, take: (batch: ObjectDetailBatch) => Promise<T>) => Promise<T>;

/**
 * The descriptions of `target`'s folders for a reader of whole schemas, each read as `objectTree` reads it, and held to
 * the room the host has for them (src/lib/provider-host/core/description-budget.ts).
 *
 * A folder waits for room for as many objects as it asks for, before its read's deadline starts. A `caller` that leaves
 * meanwhile is answered as one that left before the read, `QueryCancelledError`, outcome not-sent. The room is given
 * back once `take` is done, which keeps none of what it was handed. A read Studio stopped waiting for goes on in the
 * package, which may still make the whole description, so its room is given back once the package ended it, or at the
 * read's deadline, whichever comes first.
 */
export function folderDescriptions(
  target: TreeTarget,
  caller: AbortSignal,
  route: string,
  clock: () => number = Date.now,
): DescribeFolder {
  const read = editorReads(target, caller, route, clock);
  return async ({ container, kind, limit, defaultSql }, take) => {
    const room = await descriptionRoom(limit, caller, route, clock);
    /** What the room is kept for once this is over. */
    let kept: Promise<void> = Promise.resolve();
    const { describeObjects } = treeReads((request) =>
      read(request, (stopped) => {
        kept = endOf(stopped);
      }),
    );
    try {
      return await take(await describeObjects(container, kind, limit, defaultSql ? { defaultSql } : undefined));
    } finally {
      void kept.then(() => room.release());
    }
  };
}

/** How long a folder may wait for room before that is logged: it is the one sign that the host's memory is the limit. */
const LONG_WAIT_MS = 10_000;

const WAITED_LONG =
  "A folder waited long for room before it was described; a server with more memory describes more at once";

/** Room for the description of `objects` objects, once the host has it. */
async function descriptionRoom(
  objects: number,
  caller: AbortSignal,
  route: string,
  clock: () => number,
): Promise<DescriptionRoom> {
  const from = clock();
  try {
    const room = await hostCore().descriptions.take(objects, caller);
    const waitedMs = clock() - from;
    if (waitedMs >= LONG_WAIT_MS) logger.warn(WAITED_LONG, { route, objects, waitedMs });
    return room;
  } catch (error) {
    throw openStopError(error, { caller, deadlineSentence: BUILT_UNREAD });
  }
}

/** Resolves once the package ended a read Studio stopped waiting for, or its deadline passed. */
function endOf({ settled, deadline }: StoppedRead): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, deadline - Date.now());
    timer.unref();
    void settled.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** One container listing, the top level where no parent is named, with what the package says beside the containers. */
type ContainerListing = (parent?: readonly string[]) => Promise<TreeContainersAnswer>;

/**
 * The container listing of `target`'s session, read as `objectTree` reads it, whose caller also needs to know that the
 * inventory needs configuration (`needsConfiguration`): an empty answer then says nothing of what the server holds.
 *
 * @throws {FacetNotOfferedError} Not-sent, before any read, when the session does not offer `objects.tree`.
 */
export function containerListing(target: TreeTarget, caller: AbortSignal, route: string): ContainerListing {
  offeredModel(target, (record) => refusalError(record, { caller, deadlineSentence: BUILT_UNREAD }));
  return treeReads(targetReads(target, caller, route, Date.now)).containers;
}

/**
 * The tree reads of `target`'s session for `objectTree`: each a host core tree call under its own deadline, taken from
 * `clock` at its start and the target's timeout, the target's environment and `caller`, its failures after the caller
 * left logged under `route`.
 */
function targetReads(target: TreeTarget, caller: AbortSignal, route: string, clock: () => number): ToldTreeRead {
  const sentenceOf = (action: TreeAction) =>
    `${READ_NOUN[action]} did not answer within the statement timeout of ${waitedSeconds(target.timeout())} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`;
  return async (request, stopped) => {
    const core = hostCore();
    const view: CallerView = { caller, deadlineSentence: sentenceOf(request.action) };
    const deadline = executeDeadlineFor(target.timeout(), clock());
    const record = await withCallContext(deadline, caller, target, (ctx) =>
      markedTreeCall(core, target, request, ctx, route),
    );
    if (record.kind === "refused") throw refusalError(record, view);
    if (record.kind === "stopped") {
      stopped?.({ settled: record.settled, deadline });
      throw stopError(record.reason, view);
    }
    return record.answer;
  };
}

/** The address a tree request names: a listing's parent, an object listing's container, or an object's path. */
function addressOf(request: TreeRequest): readonly string[] {
  switch (request.action) {
    case "containers":
      return request.parent ?? [];
    case "describe":
      return request.path;
    default:
      return request.container;
  }
}

/** `request` addressed at `within`, the address inside its catalog, as a fresh request. */
function withinCatalog(request: TreeRequest, within: readonly string[]): TreeRequest {
  switch (request.action) {
    case "containers":
      return within.length === 0 ? { action: "containers" } : { action: "containers", parent: [...within] };
    case "describe":
      return { ...request, path: [...within] };
    default:
      return { ...request, container: [...within] };
  }
}

/**
 * `answer`, a catalog session's answer of an `action` read, with `catalog` put in front of every path it holds and
 * every container one level deeper, as the server-level connection's model addresses them.
 */
function inCatalog(catalog: string, action: TreeAction, answer: TreeAnswerOf<TreeAction>): TreeAnswerOf<TreeAction> {
  const under = (path: readonly string[]) => [catalog, ...path];
  switch (action) {
    case "containers": {
      const listed = answer as TreeContainersAnswer;
      return {
        ...listed,
        containers: listed.containers.map((container) =>
          Object.assign({}, container, { path: under(container.path), level: container.level + 1 }),
        ),
      };
    }
    case "list": {
      const { objects } = answer as TreeAnswerOf<"list">;
      return { objects: objects.map((object) => Object.assign({}, object, { path: under(object.path) })) };
    }
    case "describe": {
      const { detail } = answer as TreeAnswerOf<"describe">;
      return { detail: { ...detail, path: under(detail.path) } };
    }
    case "describeMany": {
      const batch = answer as TreeAnswerOf<"describeMany">;
      return {
        ...batch,
        details: batch.details.map((detail) => Object.assign({}, detail, { path: under(detail.path) })),
      };
    }
    case "count":
      return answer;
  }
}

/**
 * The tree reads of a server-level connection (`CatalogRoute` in src/lib/api/session-target.ts): the top-level
 * listing, the server's databases, through `server`, the server session's reads; every other read through the reads
 * `read` builds on the session of the catalog its address names first (`catalogs.open`), with the address within that
 * catalog, an empty one asking that session's own top level, and its answer's paths under the catalog again
 * (`inCatalog`).
 *
 * @throws {StudioObjectModelRefusal} Not-sent, before any read, for a read below the top level that names no catalog.
 */
function catalogReads(
  server: ToldTreeRead,
  catalogs: CatalogRoute<TreeTarget>,
  read: (target: TreeTarget) => ToldTreeRead,
): ToldTreeRead {
  return async <R extends TreeRequest>(
    request: R,
    stopped?: (read: StoppedRead) => void,
  ): Promise<TreeAnswerOf<R["action"]>> => {
    if (request.action === "containers" && request.parent === undefined) return server(request);
    const { catalog, within } = catalogAddress(addressOf(request));
    const answer = await read(await catalogs.open(catalog))(withinCatalog(request, within), stopped);
    return inCatalog(catalog, request.action, answer) as TreeAnswerOf<R["action"]>;
  };
}

/**
 * The `ObjectTree` whose reads are `read`'s host core tree calls on a session stating `objectModel`: the model handed
 * through, and the containers read answering the containers alone.
 */
function treeOf(objectModel: ComposedObjectModel, read: TreeRead): ObjectTree {
  const { containers, ...reads } = treeReads(read);
  return {
    objectModel,
    listContainers: async (parent) => (await containers(parent)).containers,
    ...reads,
  };
}

/** How a tree read on one session ends when the core did not answer it: the error `end` builds for the record. */
type TreeEnd = (record: RefusedRecord | StoppedRecord) => Error;

/**
 * One host core tree call per read on `target`, each a fresh context of the one `deadline`, a signal that aborts at it
 * or when `caller` aborts first, released once the read settled (`withCallContext`), and the target's environment,
 * counted on the target's entry, a later failure logged under `route`; a record the core did not answer throws `end`'s
 * error for it.
 */
function sessionReads(
  core: HostCore,
  target: TreeTarget,
  {
    deadline,
    caller,
    route,
  }: { readonly deadline: number; readonly caller: AbortSignal | undefined; readonly route: string },
  end: TreeEnd,
): TreeRead {
  return async (request) => {
    const record = await withCallContext(deadline, caller, target, (ctx) =>
      markedTreeCall(core, target, request, ctx, route),
    );
    if (record.kind !== "answered") throw end(record);
    return record.answer;
  };
}

/** What a call with one deadline hands its tree: it, the request's signal, the call's own time refusal and its route. */
interface TreeCallWithin {
  /** The call's one deadline. */
  readonly deadline: number;
  /** The request's signal: a read it ended is the caller leaving. */
  readonly caller: AbortSignal;
  /** The call's own refusal of a read its deadline ended, asked for at each such read. */
  readonly timeRefusal: () => Error;
  /** The route a read's failure after the call stopped waiting is logged under. */
  readonly route: string;
}

/**
 * The object tree of `target`'s session within one call that holds one deadline. Each read is one host core tree call
 * with a fresh request and a fresh context of the call's one deadline, a signal that aborts at it or when `call.caller`
 * does, released once the read settled, and the target's environment. A read the caller left throws
 * `QueryCancelledError`; one the deadline ended, or refused at its start because the deadline passed, throws
 * `call.timeRefusal()`; a later failure is logged under `call.route` by action, kind and code.
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any read.
 * @throws {FacetNotOfferedError} Not-sent, before any read, when the session does not offer `objects.tree`.
 */
export function objectTreeWithinCall(target: TreeTarget, call: TreeCallWithin): ObjectTree {
  const core = hostCore();
  const view: BudgetView = { caller: call.caller, timeRefusal: call.timeRefusal };
  const objectModel = offeredModel(target, (record) => budgetRefusalError(record, view));
  const read = sessionReads(
    core,
    target,
    { deadline: call.deadline, caller: call.caller, route: call.route },
    (record) => (record.kind === "refused" ? budgetRefusalError(record, view) : budgetStopError(record.reason, view)),
  );
  return treeOf(objectModel, read);
}

/**
 * The object tree the agent's grounding walk reads, every read a host core tree call under the walk's one grant. Its
 * containers read answers the whole containers answer, `needsConfiguration` included. The reads hold no `this`.
 */
export interface GrantedObjectTree {
  containers(parent?: readonly string[]): Promise<TreeContainersAnswer>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObjects(container: readonly string[], kind: string, limit: number): Promise<ObjectDetailBatch>;
}

/**
 * The object tree of `target`'s session for the agent's grounding walk, under `grant`: one session for
 * the whole walk, the target's, whose bridged session the caller built with the run's read allowance where the walk
 * has one (`providerTreeTarget` in src/lib/api/session-target.ts). Each read is one host core tree call with a fresh
 * request and a fresh context of the grant's one deadline, a signal that aborts at it, released once the read settled,
 * and the target's environment. A read that did not answer throws `budgetGrantEnd`'s error, the grant's own
 * time refusal at the deadline, after a stopped read's settlement is handed to the grant's hold; a later failure is
 * logged under the grant's route and the action by kind and code.
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any read.
 * @throws The grant's refusal of a session that does not offer `objects.tree`, before any read.
 */
export function grantedObjectTree(target: TreeTarget, grant: BudgetGrant): GrantedObjectTree {
  const core = hostCore();
  offeredModel(target, (record) => budgetGrantEnd(record, grant));
  const read = sessionReads(
    core,
    target,
    { deadline: grant.deadline, caller: undefined, route: grant.route },
    (record) => budgetGrantEnd(record, grant),
  );

  const { containers, countObjects, listObjects, describeObjects } = treeReads(read);
  return {
    containers,
    countObjects,
    listObjects,
    describeObjects: (container, kind, limit) => describeObjects(container, kind, limit),
  };
}
