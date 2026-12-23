/**
 * The host core's tree call (src/lib/provider-host/core/objects.ts): a tree call is checked before it is made and
 * refused as a record, runs on a context and request frozen in place, is waited for until the call's signal, and reads
 * its answer with `checkTreeAnswer` against its action's form: one that is not that form is refused as a record, and
 * one that is is answered as the session's own answer, by reference, as the console calls answer theirs. Its key scan
 * call is held to the session's offer and its engine's key scan shape before it is made, and its page to
 * `checkKeyScanAnswer`. Its content call is held to the session's offer and its object model, and a range to exactly the
 * bytes its request makes it.
 *
 * Every session here is a fake whose `tree` the test drives through promises it settles itself; no assertion follows a
 * timer. `objects-bounds.test.ts` holds a tree call that never settles, with a real deadline, in a bounded Node child.
 */
import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  type CallRefusal,
  CONTENT_CHUNK_MAX_BYTES,
  type ContentAnswer,
  type ContentReadRequest,
  type ContentRequest,
  type ContentStatRequest,
  type EditAnswer,
  type EditRequest,
  envReader,
  KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH,
  type KeyScanAnswer,
  type KeyScanRequest,
  type ObjectSourceDocument,
  type ObjectSourcePart,
  SOURCE_CHARACTER_LIMIT,
  type SourceRequest,
  sourceBoundTruncationReason,
  type TreeAnswer,
  type TreeRequest,
  UPLOAD_PART_BYTES,
  type UploadAnswer,
  type UploadRequest,
} from "@libredb/provider-sdk/calls";
import {
  type ComposedCalls,
  type ComposedObjectModel,
  composeObjectModel,
  type KeyScanShape,
  type ObjectModel,
} from "@libredb/provider-sdk/manifest";
import type { HostCallPorts } from "@/lib/provider-host/core/console";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import {
  contentCall,
  editCall,
  keyScanCall,
  type ObjectsSession,
  sourceCall,
  treeCall,
  uploadCall,
} from "@/lib/provider-host/core/objects";
import { createMockProvider } from "../../../../helpers/mock-provider";

const HOUR = 3_600_000;
const marker = (): string => randomUUID();

/** A session's calls, with `objects.tree` offered unless told otherwise. */
function callsOf(tree = true): ComposedCalls {
  return {
    console: {
      execute: { honours: [] },
      cancel: "not-offered",
      endScope: "not-offered",
      transaction: "not-offered",
    },
    objects: { tree: tree ? "offered" : "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
  };
}

/** A relation kind `id` with columns, stating the members a declaration must and its columns. */
function kindOf(id: string): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: id,
    labelPlural: id,
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
  };
}

/**
 * An object model as a declaration states it: one container level, addressed exactly, holding the kinds `table` and
 * `view`.
 */
function authoredModelOf(): ObjectModel {
  return {
    containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: [kindOf("table"), kindOf("view")],
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
  };
}

/** A session's object model: `authoredModelOf`'s, composed as a declared session holds it. */
function modelOf(): ComposedObjectModel {
  return composeObjectModel(authoredModelOf());
}

function contextOf(controller = new AbortController(), deadline = Date.now() + HOUR): CallContext {
  return { deadline, signal: controller.signal, env: envReader([], () => undefined) };
}

/** Late ports that record each failure and resolve a promise with the first. */
function portsOf() {
  const late: unknown[] = [];
  const firstLate = Promise.withResolvers<unknown>();
  const ports: Pick<HostCallPorts, "late"> = {
    late: (error) => {
      late.push(error);
      firstLate.resolve(error);
    },
  };
  return { ports, late, firstLate: firstLate.promise };
}

/** A session whose tree answers what `answer` gives, recording each call. */
function sessionOf(answer: (request: TreeRequest, ctx: CallContext) => Promise<TreeAnswer>, calls = callsOf()) {
  const reads: { readonly request: TreeRequest; readonly ctx: CallContext }[] = [];
  const called = Promise.withResolvers<void>();
  const session: ObjectsSession = {
    calls,
    objectModel: modelOf(),
    tree: (request, ctx) => {
      reads.push({ request, ctx });
      called.resolve();
      return answer(request, ctx);
    },
  };
  return { session, reads, called: called.promise };
}

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

/** Lets every callback already queued run: one turn of the event loop, never a timer an assertion waits on. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("treeCall", () => {
  test("a tree call whose signal aborted or whose deadline passed is refused as a record, and the provider is never called", async () => {
    const fx = sessionOf(async () => ({ containers: [] }));
    const { ports } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);

    const aborted = await treeCall(fx.session, { action: "containers" }, contextOf(controller), ports);
    const late = await treeCall(
      fx.session,
      { action: "count", container: [marker()] },
      contextOf(new AbortController(), Date.now() - 1),
      ports,
    );

    expect(aborted).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect(late).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-deadline-passed", pointer: "/deadline" }],
    });
    expect(fx.reads).toEqual([]);
  });

  test("a tree call to a session without objects.tree is refused as a record before the call", async () => {
    const fx = sessionOf(async () => ({ objects: [] }), callsOf(false));
    const { ports } = portsOf();

    const record = await treeCall(
      fx.session,
      { action: "list", container: [marker()], kind: "table" },
      contextOf(),
      ports,
    );

    expect(record).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/tree", name: "objects.tree" }],
    });
    expect(fx.reads).toEqual([]);
  });

  test("a tree call naming a level or a kind the session's object model does not state is refused as a record before the call, and the provider is never called", async () => {
    const fx = sessionOf(async () => ({ objects: [] }));
    const { ports } = portsOf();
    const unstated = marker();
    const level: CallRefusal = { rule: "request-level-not-stated", pointer: "/container" };
    const kind: CallRefusal = { rule: "request-kind-not-stated", pointer: "/kind" };
    const cases: [TreeRequest, CallRefusal[]][] = [
      [
        { action: "containers", parent: [marker(), marker()] },
        [{ rule: "request-level-not-stated", pointer: "/parent" }],
      ],
      [{ action: "count", container: [marker(), marker()] }, [level]],
      [{ action: "list", container: [marker()], kind: unstated }, [kind]],
      [{ action: "describe", path: [marker(), marker()], kind: unstated }, [kind]],
      [{ action: "describeMany", container: [], kind: unstated }, [level, kind]],
    ];

    for (const [request, refusals] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await treeCall(fx.session, request, contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: false, refusals });
      expect(JSON.stringify(record)).not.toContain(unstated);
    }
    expect(fx.reads).toEqual([]);

    // A request the model states is called, as before.
    const stated = await treeCall(
      fx.session,
      { action: "list", container: [marker()], kind: "view" },
      contextOf(),
      ports,
    );
    expect(stated).toEqual({ kind: "answered", answer: { objects: [] } });
    expect(fx.reads).toHaveLength(1);
  });

  test("a session that offers objects.tree and states no object model is a host defect, named, and a session that does not offer it is refused first", async () => {
    const { ports } = portsOf();
    const fx = sessionOf(async () => ({ containers: [] }));
    const unmodelled: ObjectsSession = { calls: fx.session.calls, tree: fx.session.tree };
    const notOffered = sessionOf(async () => ({ containers: [] }), callsOf(false));
    const withoutModel: ObjectsSession = { calls: notOffered.session.calls, tree: notOffered.session.tree };

    const defect = await failure(() => treeCall(unmodelled, { action: "containers" }, contextOf(), ports));
    const refused = await treeCall(withoutModel, { action: "containers" }, contextOf(), ports);

    expect(defect).toBeInstanceOf(Error);
    expect((defect as Error).message).toBe(
      "The session offers objects.tree and states no object model, a defect of the host's session.",
    );
    expect(refused).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/tree", name: "objects.tree" }],
    });
    expect(fx.reads).toEqual([]);
    expect(notOffered.reads).toEqual([]);
  });

  test("a tree call answers the session's own answer, with the request and context frozen", async () => {
    const answer: TreeAnswer = { objects: [{ name: marker(), kind: "table", path: [marker()] }] };
    const fx = sessionOf(async () => answer);
    const { ports, late } = portsOf();
    const container = [marker()];
    const request: TreeRequest = { action: "list", container, kind: "table" };
    const ctx = contextOf();

    const record = await treeCall(fx.session, request, ctx, ports);

    expect(record).toEqual({ kind: "answered", answer });
    if (record.kind !== "answered") throw new Error(`An answer was expected, not ${record.kind}.`);
    expect(record.answer).toBe(answer);
    expect(fx.reads).toHaveLength(1);
    expect(fx.reads[0]?.request).toBe(request);
    expect(fx.reads[0]?.ctx).toBe(ctx);
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(container)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(late).toEqual([]);
  });

  test("an error the provider throws reaches the caller as the same object", async () => {
    const rejected = new Error(marker());
    const thrownNow = new Error(marker());
    const { ports, late } = portsOf();

    const later = await failure(() =>
      treeCall(
        sessionOf(async () => {
          throw rejected;
        }).session,
        { action: "containers" },
        contextOf(),
        ports,
      ),
    );
    const now = await failure(() =>
      treeCall(
        sessionOf(() => {
          throw thrownNow;
        }).session,
        { action: "containers" },
        contextOf(),
        ports,
      ),
    );

    expect(later).toBe(rejected);
    expect(now).toBe(thrownNow);
    expect(late).toEqual([]);
  });

  test("a tree call the caller stops waiting for answers a stop at once, and its later failure reaches the late handler once", async () => {
    const pending = Promise.withResolvers<TreeAnswer>();
    const fx = sessionOf(() => pending.promise);
    const { ports, late, firstLate } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());

    const running = treeCall(fx.session, { action: "containers" }, contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    let settled = false;
    const watched = record.settled.then(() => {
      settled = true;
    });
    await turn();
    expect(settled).toBe(false);
    const thrown = new Error(marker());
    pending.reject(thrown);

    expect(record).toEqual({ kind: "stopped", reason, settled: expect.any(Promise) });
    expect(record.reason).toBe(reason);
    expect(await firstLate).toBe(thrown);
    await watched;
    expect(settled).toBe(true);
    await turn();
    expect(late).toEqual([thrown]);
  });

  test("a tree answer that arrives after the stop is dropped, and settled resolves", async () => {
    const answered = Promise.withResolvers<TreeAnswer>();
    const fx = sessionOf(() => answered.promise);
    const { ports, late } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());

    const stopped = treeCall(
      fx.session,
      { action: "describe", path: [marker()], kind: "table" },
      contextOf(controller),
      ports,
    );
    await fx.called;
    controller.abort(reason);
    const record = await stopped;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    answered.resolve({ containers: [] });
    await record.settled;
    await turn();

    expect(record).toEqual({ kind: "stopped", reason, settled: expect.any(Promise) });
    expect(late).toEqual([]);
  });

  test("a session that throws its own signal's reason is answered as a stop", async () => {
    const { ports, late } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    const fx = sessionOf(
      (_request, ctx) =>
        new Promise<TreeAnswer>((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
        }),
    );

    const running = treeCall(fx.session, { action: "containers" }, contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    await record.settled;
    await turn();

    expect(record.reason).toBe(reason);
    expect(late).toEqual([]);
  });

  test("a session that offers objects.tree with no tree function is a host defect, named", async () => {
    const { ports } = portsOf();
    const missing: ObjectsSession = { calls: callsOf(), objectModel: modelOf() };

    const defect = await failure(() => treeCall(missing, { action: "containers" }, contextOf(), ports));

    expect(defect).toBeInstanceOf(Error);
    expect((defect as Error).message).toBe(
      "The session offers objects.tree and has no tree function, a defect of the host's session.",
    );
  });

  test("a malformed tree answer is refused at the core as the package's defect", async () => {
    const { ports, late } = portsOf();
    const extra = `k${marker()}`;
    const planted = marker();
    // Each answer is the package's, and not its request's action's form.
    const cases: [TreeRequest, unknown, CallRefusal[]][] = [
      [
        { action: "list", container: [marker()], kind: "table" },
        { containers: [] },
        [
          { rule: "tree-answer-unreadable", pointer: "/containers", name: "containers" },
          { rule: "tree-answer-unreadable", pointer: "/objects" },
        ],
      ],
      [
        { action: "count", container: [marker()] },
        { counts: { table: { count: -1 } }, [extra]: planted },
        [
          { rule: "tree-answer-unreadable", pointer: "/counts/table/count" },
          { rule: "tree-answer-unreadable", pointer: `/${extra}`, name: extra },
        ],
      ],
      [
        { action: "containers", parent: [marker()] },
        { containers: [], needsConfiguration: planted },
        [{ rule: "tree-answer-unreadable", pointer: "/needsConfiguration" }],
      ],
      [
        { action: "describe", path: [marker()], kind: "view" },
        planted,
        [{ rule: "tree-answer-unreadable", pointer: "" }],
      ],
    ];

    for (const [request, answer, refusals] of cases) {
      const fx = sessionOf(async () => answer as TreeAnswer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await treeCall(fx.session, request, contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: true, refusals });
      expect(fx.reads).toHaveLength(1);
      expect(JSON.stringify(record)).not.toContain(planted);
    }
    expect(late).toEqual([]);
  });

  test("on a session that withholds its inventory, a tree answer that lists a container or an object, or counts one, is refused as tree-answer-unreadable at its first entry, and an empty answer is answered", async () => {
    const { ports, late } = portsOf();
    const container = [marker()];
    const detail = (name: string) => ({ path: [...container, name], columns: [], indexes: [], foreignKeys: [] });
    // Each answer is well formed: only the session's withholding refuses it, and never by a value it holds.
    const listing: [TreeRequest, TreeAnswer, string][] = [
      [
        { action: "containers" },
        {
          containers: [
            { path: [marker()], name: marker(), level: 0 },
            { path: [marker()], name: marker(), level: 0 },
          ],
        },
        "/containers/0",
      ],
      [
        { action: "list", container, kind: "table" },
        { objects: [{ path: [...container, marker()], name: marker(), kind: "table" }] },
        "/objects/0",
      ],
      [{ action: "count", container }, { counts: { table: { count: 0 }, view: { count: 2 } } }, "/counts/view"],
      [
        { action: "describeMany", container, kind: "table", limit: 5 },
        { details: [detail(marker()), detail(marker())] },
        "/details/0",
      ],
    ];
    const empty: [TreeRequest, TreeAnswer][] = [
      [{ action: "containers" }, { containers: [] }],
      [{ action: "containers", parent: container }, { containers: [] }],
      [{ action: "list", container, kind: "table" }, { objects: [] }],
      [{ action: "count", container }, { counts: { table: { count: 0 }, view: { count: 0 } } }],
      [{ action: "describeMany", container, kind: "table", limit: 5 }, { details: [] }],
    ];
    const withholding = (answer: TreeAnswer) => {
      const fx = sessionOf(async () => answer);
      const session: ObjectsSession = {
        ...fx.session,
        objectModel: composeObjectModel({
          ...authoredModelOf(),
          agentWalkScope: { mode: "none" },
        }),
        withholdsInventory: true,
      };
      return { ...fx, session };
    };

    for (const [request, answer, pointer] of listing) {
      const fx = withholding(answer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await treeCall(fx.session, request, contextOf(), ports);
      expect(record, request.action).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "tree-answer-unreadable", pointer }],
      });
      expect(fx.reads).toHaveLength(1);
      for (const part of JSON.stringify(answer).match(/[0-9a-f-]{36}/g) ?? []) {
        expect(JSON.stringify(record)).not.toContain(part);
      }
      // Every other session answers the same answer by reference.
      const other = sessionOf(async () => answer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time.
      expect(await treeCall(other.session, request, contextOf(), ports)).toEqual({ kind: "answered", answer });
    }
    for (const [request, answer] of empty) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time.
      const record = await treeCall(withholding(answer).session, request, contextOf(), ports);
      if (record.kind !== "answered") throw new Error(`An answer was expected, not ${record.kind}.`);
      expect(record.answer).toBe(answer);
    }
    expect(late).toEqual([]);
  });

  test("on a session that withholds its inventory, a describe of a path the caller wrote is answered by reference, its detail withheld from nothing", async () => {
    const { ports, late } = portsOf();
    const path = [marker(), marker()];
    const answer: TreeAnswer = {
      detail: {
        path,
        columns: [{ name: marker(), type: "text", nullable: true, isPrimary: false }],
        indexes: [],
        foreignKeys: [],
      },
    };
    const fx = sessionOf(async () => answer);
    const session: ObjectsSession = {
      ...fx.session,
      objectModel: composeObjectModel({ ...authoredModelOf(), agentWalkScope: { mode: "none" } }),
      withholdsInventory: true,
    };

    const record = await treeCall(session, { action: "describe", path, kind: "table" }, contextOf(), ports);

    if (record.kind !== "answered") throw new Error(`An answer was expected, not ${record.kind}.`);
    expect(record.answer).toBe(answer);
    expect(fx.reads).toHaveLength(1);
    expect(late).toEqual([]);
  });

  // A bridged session's tree answer was held to the same form until LibreDB, the last engine the bridge served, moved
  // into its provider package (#3182); the bridge goes with the legacy machinery (backlog PP398).
});

/** A session's calls with `objects.source` offered unless told otherwise, and the tree not offered. */
function sourceCallsOf(source = true): ComposedCalls {
  const calls = callsOf(false);
  return { ...calls, objects: { tree: "not-offered", source: source ? "offered" : "not-offered" } };
}

/**
 * A source model: one container level, the kind `routine` with source, the kind `item` without, and the kind `trigger`
 * with source and attached to `item`.
 */
function sourceModelOf(): ComposedObjectModel {
  return composeObjectModel({
    ...authoredModelOf(),
    objectKinds: [
      {
        id: "routine",
        role: "routine",
        label: "routine",
        labelPlural: "routine",
        sourceLanguage: "sql",
        enumeratedBy: null,
        machineNames: null,
      },
      kindOf("item"),
      { ...kindOf("trigger"), role: "attached", sourceLanguage: "sql", attachedTo: "item" },
    ],
  });
}

/** A readable part of `text`, complete and stored. */
function readablePart(text: string): ObjectSourcePart {
  return { id: "definition", label: "Definition", text, language: "sql", form: "complete", origin: "stored" };
}

/** A session whose source answers what `answer` gives, recording each call. */
function sourceSessionOf(
  answer: (request: SourceRequest, ctx: CallContext) => Promise<ObjectSourceDocument>,
  calls = sourceCallsOf(),
) {
  const reads: { readonly request: SourceRequest; readonly ctx: CallContext }[] = [];
  const called = Promise.withResolvers<void>();
  const session: ObjectsSession = {
    calls,
    objectModel: sourceModelOf(),
    source: (request, ctx) => {
      reads.push({ request, ctx });
      called.resolve();
      return answer(request, ctx);
    },
  };
  return { session, reads, called: called.promise };
}

/** The document a source read of `request` answers: the request's path and kind, and `parts`. */
function documentOf(request: SourceRequest, ...parts: ObjectSourcePart[]): ObjectSourceDocument {
  const [first = readablePart(marker()), ...rest] = parts;
  return { path: request.path, kind: request.kind, parts: [first, ...rest] };
}

describe("sourceCall", () => {
  test("the source call runs only where the session offers objects.source, under the call's deadline", async () => {
    const fx = sourceSessionOf(async (request) => documentOf(request));
    const unoffered = sourceSessionOf(async (request) => documentOf(request), sourceCallsOf(false));
    const { ports } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);
    const request = (): SourceRequest => ({ path: [marker(), marker()], kind: "routine" });

    const aborted = await sourceCall(fx.session, request(), contextOf(controller), ports);
    const late = await sourceCall(fx.session, request(), contextOf(new AbortController(), Date.now() - 1), ports);
    const refused = await sourceCall(unoffered.session, request(), contextOf(), ports);

    expect(aborted).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect(late).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-deadline-passed", pointer: "/deadline" }],
    });
    expect(refused).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/source", name: "objects.source" }],
    });
    expect(fx.reads).toEqual([]);
    expect(unoffered.reads).toEqual([]);
    expect(createHostCore().sourceCall).toBe(sourceCall);
  });

  test("a source call naming a kind the model does not state or states without source, or a path the model does not admit, is refused as a record before the call, and the provider is never called", async () => {
    const fx = sourceSessionOf(async (request) => documentOf(request));
    const { ports } = portsOf();
    const unstated = marker();
    const cases: [SourceRequest, CallRefusal[]][] = [
      [{ path: [marker()], kind: unstated }, [{ rule: "request-kind-not-stated", pointer: "/kind" }]],
      [{ path: [marker()], kind: "item" }, [{ rule: "request-source-not-stated", pointer: "/kind" }]],
      [{ path: [], kind: "routine" }, [{ rule: "request-field-empty", pointer: "/path", name: "path" }]],
      [
        { path: [marker(), marker(), marker()], kind: "routine" },
        [{ rule: "request-path-not-admitted", pointer: "/path" }],
      ],
      [
        { path: [marker(), marker(), marker(), marker()], kind: "trigger" },
        [{ rule: "request-path-not-admitted", pointer: "/path" }],
      ],
    ];

    for (const [request, refusals] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await sourceCall(fx.session, request, contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: false, refusals });
      expect(JSON.stringify(record)).not.toContain(unstated);
    }
    expect(fx.reads).toEqual([]);

    // The deepest path each kind admits is called: the container path plus the name, and the parent's for an attached kind.
    const routine = await sourceCall(fx.session, { path: [marker(), marker()], kind: "routine" }, contextOf(), ports);
    const trigger = await sourceCall(
      fx.session,
      { path: [marker(), marker(), marker()], kind: "trigger" },
      contextOf(),
      ports,
    );
    expect(routine.kind).toBe("answered");
    expect(trigger.kind).toBe("answered");
    expect(fx.reads).toHaveLength(2);
  });

  test("a session that offers objects.source and states no object model or holds no source function is a host defect, named", async () => {
    const { ports } = portsOf();
    const fx = sourceSessionOf(async (request) => documentOf(request));
    const unmodelled: ObjectsSession = { calls: fx.session.calls, source: fx.session.source };
    const missing: ObjectsSession = { calls: sourceCallsOf(), objectModel: sourceModelOf() };
    const request = (): SourceRequest => ({ path: [marker()], kind: "routine" });

    const noModel = await failure(() => sourceCall(unmodelled, request(), contextOf(), ports));
    const noFunction = await failure(() => sourceCall(missing, request(), contextOf(), ports));

    expect(noModel).toBeInstanceOf(Error);
    expect((noModel as Error).message).toBe(
      "The session offers objects.source and states no object model, a defect of the host's session.",
    );
    expect(noFunction).toBeInstanceOf(Error);
    expect((noFunction as Error).message).toBe(
      "The session offers objects.source and has no source function, a defect of the host's session.",
    );
    expect(fx.reads).toEqual([]);
  });

  test("a source call answers the provider's document cut by the SDK's bound helper, a new document with the request and context frozen, and a part with its own undefined unavailable read as the check read it", async () => {
    const { ports, late } = portsOf();
    const path = [marker(), marker()];
    const request: SourceRequest = { path, kind: "routine" };
    const ctx = contextOf();
    const fitting = readablePart(marker());
    const statement: ObjectSourcePart = { id: "note", label: "Note", unavailable: marker(), statement: true };
    const answer = documentOf(request, fitting, statement);
    const fx = sourceSessionOf(async () => answer);

    const record = await sourceCall(fx.session, request, ctx, ports);

    if (record.kind !== "answered") throw new Error(`An answer was expected, not ${record.kind}.`);
    expect(record.answer).toEqual(answer);
    expect(record.answer).not.toBe(answer);
    expect(record.answer.parts[0]).toBe(fitting);
    expect(record.answer.parts[1]).toBe(statement);
    expect(fx.reads[0]?.request).toBe(request);
    expect(fx.reads[0]?.ctx).toBe(ctx);
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(path)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);

    // A text past the bound is cut and marked, a provider's own mark joined; a readable part with its own undefined
    // `unavailable` is answered without that member, cut as a readable part.
    const own = marker();
    const long = "x".repeat(SOURCE_CHARACTER_LIMIT + 5);
    const bound = sourceBoundTruncationReason(SOURCE_CHARACTER_LIMIT);
    const marked = { ...readablePart(long), truncated: { limit: 3, reason: own } };
    const hybrid = { ...readablePart(long), id: "other", unavailable: undefined } as unknown as ObjectSourcePart;
    const cut = await sourceCall(
      sourceSessionOf(async (asked) => documentOf(asked, marked, hybrid)).session,
      { path: [marker()], kind: "routine" },
      contextOf(),
      ports,
    );

    if (cut.kind !== "answered") throw new Error(`An answer was expected, not ${cut.kind}.`);
    const [first, second] = cut.answer.parts;
    expect(first).toEqual({
      ...readablePart("x".repeat(SOURCE_CHARACTER_LIMIT)),
      truncated: { limit: SOURCE_CHARACTER_LIMIT, reason: `${own}; ${bound}` },
    });
    expect(second).toEqual({
      ...readablePart("x".repeat(SOURCE_CHARACTER_LIMIT)),
      id: "other",
      truncated: { limit: SOURCE_CHARACTER_LIMIT, reason: bound },
    });
    expect(Object.hasOwn(second as object, "unavailable")).toBe(false);
    expect(late).toEqual([]);
  });

  test("a malformed source answer is refused at the core as source-answer-unreadable at its pointer, and the provider's error reaches the caller as the same object", async () => {
    const { ports, late } = portsOf();
    const planted = marker();
    const request = (): SourceRequest => ({ path: [marker()], kind: "routine" });
    // Each answer is the provider's, and not the closed source document of its request.
    const cases: [(asked: SourceRequest) => unknown, CallRefusal[]][] = [
      [
        (asked) => ({ ...documentOf(asked), path: [planted] }),
        [{ rule: "source-answer-unreadable", pointer: "/path/0" }],
      ],
      [(asked) => ({ ...documentOf(asked), kind: planted }), [{ rule: "source-answer-unreadable", pointer: "/kind" }]],
      [(asked) => ({ ...documentOf(asked), parts: [] }), [{ rule: "source-answer-unreadable", pointer: "/parts" }]],
      [
        (asked) => documentOf(asked, readablePart("")),
        [{ rule: "source-answer-unreadable", pointer: "/parts/0/text" }],
      ],
    ];

    for (const [answer, refusals] of cases) {
      const fx = sourceSessionOf(async (asked) => answer(asked) as ObjectSourceDocument);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await sourceCall(fx.session, request(), contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: true, refusals });
      expect(fx.reads).toHaveLength(1);
      expect(JSON.stringify(record)).not.toContain(planted);
    }

    const rejected = new Error(marker());
    const thrownNow = new Error(marker());
    const later = await failure(() =>
      sourceCall(
        sourceSessionOf(async () => {
          throw rejected;
        }).session,
        request(),
        contextOf(),
        ports,
      ),
    );
    const now = await failure(() =>
      sourceCall(
        sourceSessionOf(() => {
          throw thrownNow;
        }).session,
        request(),
        contextOf(),
        ports,
      ),
    );
    expect(later).toBe(rejected);
    expect(now).toBe(thrownNow);
    expect(late).toEqual([]);
  });

  test("a source call the caller stops waiting for answers a stop at once, its later failure reaches the late handler once, and a later answer is dropped", async () => {
    const failing = Promise.withResolvers<ObjectSourceDocument>();
    const fx = sourceSessionOf(() => failing.promise);
    const { ports, late, firstLate } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());

    const running = sourceCall(fx.session, { path: [marker()], kind: "routine" }, contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    const thrown = new Error(marker());
    failing.reject(thrown);

    expect(record).toEqual({ kind: "stopped", reason, settled: expect.any(Promise) });
    expect(record.reason).toBe(reason);
    expect(await firstLate).toBe(thrown);
    await record.settled;
    await turn();
    expect(late).toEqual([thrown]);

    // A later answer is dropped: the stop stands and nothing reaches the late handler.
    const answering = Promise.withResolvers<ObjectSourceDocument>();
    const dropped = sourceSessionOf(() => answering.promise);
    const stopper = new AbortController();
    const asked: SourceRequest = { path: [marker()], kind: "routine" };
    const pending = sourceCall(dropped.session, asked, contextOf(stopper), ports);
    await dropped.called;
    stopper.abort(reason);
    const stopped = await pending;
    if (stopped.kind !== "stopped") throw new Error(`A stop was expected, not ${stopped.kind}.`);
    answering.resolve(documentOf({ path: [marker()], kind: "routine" }));
    await stopped.settled;
    await turn();
    expect(late).toEqual([thrown]);
  });
});

describe("keyScanCall", () => {
  /** A decimal-cursor prefix walk's shape, as an engine's object model states it. */
  const SHAPE: KeyScanShape = {
    defaultCount: 1_000,
    maxCount: 10_000,
    separator: "/",
    cursor: "decimal",
    pattern: "prefix",
    totalScope: "none",
  };

  /** A session that offers the key scan unless told otherwise, whose model states `shape`, recording each call. */
  function walkSessionOf(
    answer: (request: KeyScanRequest, ctx: CallContext) => Promise<KeyScanAnswer>,
    options: { readonly offered?: boolean; readonly shape?: KeyScanShape | "none"; readonly model?: boolean } = {},
  ) {
    const reads: { readonly request: KeyScanRequest; readonly ctx: CallContext }[] = [];
    const called = Promise.withResolvers<void>();
    const calls = callsOf(false);
    const session: ObjectsSession = {
      calls: {
        ...calls,
        objects: { ...calls.objects, keyScan: options.offered === false ? "not-offered" : "offered" },
      },
      ...(options.model === false
        ? {}
        : {
            objectModel: composeObjectModel({
              ...authoredModelOf(),
              ...(options.shape === "none" ? {} : { keyScan: options.shape === undefined ? SHAPE : options.shape }),
            }),
          }),
      keyScan: (request, ctx) => {
        reads.push({ request, ctx });
        called.resolve();
        return answer(request, ctx);
      },
    };
    return { session, reads, called: called.promise };
  }

  const pageOf = (pattern: string): KeyScanAnswer => ({
    keys: [`${pattern}a`, `${pattern}b`],
    cursor: "0",
    types: { [`${pattern}a`]: "retained" },
    total: 0,
    readOutcome: { scope: "unknown", endReason: marker() },
  });

  test("a package session's key scan is called only with a request its shape admits", async () => {
    const { ports } = portsOf();
    const pattern = `${marker()}/`;
    const answer = pageOf(pattern);
    const fx = walkSessionOf(async () => answer);

    // A session that does not offer the facet, declared or left out, is refused before the call.
    const notOffered = walkSessionOf(async () => answer, { offered: false });
    expect(await keyScanCall(notOffered.session, { cursor: "0", count: 1 }, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/keyScan", name: "objects.keyScan" }],
    });
    const leftOut = walkSessionOf(async () => answer);
    const { keyScan: _dropped, ...withoutOffer } = leftOut.session.calls.objects;
    const absent: ObjectsSession = { ...leftOut.session, calls: { ...leftOut.session.calls, objects: withoutOffer } };
    expect((await keyScanCall(absent, { cursor: "0", count: 1 }, contextOf(), ports)).kind).toBe("refused");
    // An aborted signal or a passed deadline is refused before the call.
    const aborted = new AbortController();
    aborted.abort(new Error(marker()));
    expect((await keyScanCall(fx.session, { cursor: "0", count: 1 }, contextOf(aborted), ports)).kind).toBe("refused");
    expect(
      (
        await keyScanCall(
          fx.session,
          { cursor: "0", count: 1 },
          contextOf(new AbortController(), Date.now() - 1),
          ports,
        )
      ).kind,
    ).toBe("refused");
    // A request the shape does not admit is refused before the call, every refusal in request order.
    expect(await keyScanCall(fx.session, { cursor: "x", pattern: "", count: 10_001 }, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [
        { rule: "request-cursor-unreadable", pointer: "/cursor" },
        { rule: "request-field-empty", pointer: "/pattern", name: "pattern" },
        { rule: "request-limit-out-of-range", pointer: "/count", name: "count" },
      ],
    });
    expect(notOffered.reads).toEqual([]);
    expect(leftOut.reads).toEqual([]);
    expect(fx.reads).toEqual([]);

    // An admitted request is made once, on a frozen request and context, and its page answered by reference.
    const request: KeyScanRequest = { cursor: "12", pattern, count: 2 };
    const ctx = contextOf();
    const record = await keyScanCall(fx.session, request, ctx, ports);
    expect(record).toEqual({ kind: "answered", answer });
    expect(record.kind === "answered" ? record.answer : undefined).toBe(answer);
    expect(fx.reads).toHaveLength(1);
    expect(fx.reads[0]?.request).toBe(request);
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(createHostCore().keyScanCall).toBe(keyScanCall);
  });

  test("a key scan under an opaque shape refuses an inadmissible cursor before the call, and a page's inadmissible cursor after it", async () => {
    const { ports } = portsOf();
    const pattern = `${marker()}/`;
    const OPAQUE: KeyScanShape = { ...SHAPE, cursor: "opaque" };
    const written = `k:${Buffer.from(marker()).toString("base64url")}:h`;
    const overBound = "a".repeat(KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH + 1);

    // A request cursor over the bound or outside the allowed characters is refused before the call.
    const before = walkSessionOf(async () => pageOf(pattern), { shape: OPAQUE });
    for (const cursor of [overBound, "k: :n", "k:\u202e:n"]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      expect(await keyScanCall(before.session, { cursor, pattern, count: 2 }, contextOf(), ports)).toEqual({
        kind: "refused",
        called: false,
        refusals: [{ rule: "request-cursor-unreadable", pointer: "/cursor" }],
      });
    }
    expect(before.reads).toEqual([]);

    // An admitted cursor reaches the call as it was sent, and a page answering one the spelling admits is answered.
    const answered = walkSessionOf(async () => ({ ...pageOf(pattern), cursor: written }), { shape: OPAQUE });
    const request: KeyScanRequest = { cursor: written, pattern, count: 2 };
    const record = await keyScanCall(answered.session, request, contextOf(), ports);
    expect(record.kind === "answered" ? record.answer.cursor : undefined).toBe(written);
    expect(answered.reads[0]?.request.cursor).toBe(written);

    // A page whose cursor the spelling refuses is refused after the call.
    for (const cursor of [overBound, "k:/:n", ""]) {
      const after = walkSessionOf(async () => ({ ...pageOf(pattern), cursor }), { shape: OPAQUE });
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      expect(await keyScanCall(after.session, { cursor: "0", pattern, count: 2 }, contextOf(), ports)).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "key-scan-answer-unreadable", pointer: "/cursor" }],
      });
      expect(after.reads).toHaveLength(1);
    }
  });

  test("a key scan under a shape that states levels passes the level to the provider and holds its page to the level, and a level the shape does not state is refused before the call", async () => {
    const { ports } = portsOf();
    const pattern = `${marker()}/`;
    const LEVELS: KeyScanShape = { ...SHAPE, levels: true };
    const levelPage: KeyScanAnswer = {
      keys: [`${pattern}a`],
      prefixes: [`${pattern}b/`],
      cursor: "0",
      types: {},
      total: 0,
    };

    // A shape that states no levels is never asked for one.
    const plain = walkSessionOf(async () => levelPage);
    expect(
      await keyScanCall(plain.session, { cursor: "0", pattern, count: 2, level: true }, contextOf(), ports),
    ).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-key-scan-level-not-stated", pointer: "/level" }],
    });
    expect(plain.reads).toEqual([]);

    // A shape that states levels is handed the level as it was asked, on a frozen request, and its page answered.
    const levelled = walkSessionOf(async () => levelPage, { shape: LEVELS });
    const request: KeyScanRequest = { cursor: "0", pattern, count: 2, level: true };
    expect(await keyScanCall(levelled.session, request, contextOf(), ports)).toEqual({
      kind: "answered",
      answer: levelPage,
    });
    expect(levelled.reads[0]?.request).toBe(request);
    expect(Object.isFrozen(levelled.reads[0]?.request)).toBe(true);

    // A page that leaves its level is refused for what it answered, called.
    const deeper = walkSessionOf(
      async () => ({ ...levelPage, keys: [`${pattern}b/c`], prefixes: [`${pattern}b/c/`] }),
      {
        shape: LEVELS,
      },
    );
    expect(
      await keyScanCall(deeper.session, { cursor: "0", pattern, count: 2, level: true }, contextOf(), ports),
    ).toEqual({
      kind: "refused",
      called: true,
      refusals: [
        { rule: "key-scan-answer-unreadable", pointer: "/keys/0" },
        { rule: "key-scan-answer-unreadable", pointer: "/prefixes/0" },
      ],
    });
    expect(deeper.reads).toHaveLength(1);
  });

  test("the host core refuses a database sent to a shape that states none before the call", async () => {
    const { ports } = portsOf();
    const NUMBERED: KeyScanShape = { ...SHAPE, pattern: "glob", totalScope: "database", database: "numbered" };
    const counted: KeyScanAnswer = { keys: ["app:1"], cursor: "0", types: {}, total: 42, clustered: true };

    // A shape that states no database is never handed one.
    const plain = walkSessionOf(async () => counted);
    expect(await keyScanCall(plain.session, { cursor: "0", count: 2, database: 3 }, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-key-scan-database-not-stated", pointer: "/database" }],
    });
    expect(plain.reads).toEqual([]);
    // Nor a number that is no database, under the shape that states one.
    const numbered = walkSessionOf(async () => counted, { shape: NUMBERED });
    expect(await keyScanCall(numbered.session, { cursor: "0", count: 2, database: -1 }, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-key-scan-database-not-stated", pointer: "/database" }],
    });
    expect(numbered.reads).toEqual([]);

    // The shape that states one is handed the number on the request as it was sent, and its page answered.
    const request: KeyScanRequest = { cursor: "0", pattern: "app:*", count: 2, database: 3 };
    expect(await keyScanCall(numbered.session, request, contextOf(), ports)).toEqual({
      kind: "answered",
      answer: counted,
    });
    expect(numbered.reads[0]?.request).toBe(request);
  });

  test("a package session's key scan page is refused for what it answered, and a stopped call settles once", async () => {
    const { ports, late, firstLate } = portsOf();
    const pattern = `${marker()}/`;
    const request = (): KeyScanRequest => ({ cursor: "0", pattern, count: 2 });

    // A malformed page is refused for what it answered, called.
    const malformed = walkSessionOf(async () => ({ ...pageOf(pattern), cursor: "x", total: 3 }));
    expect(await keyScanCall(malformed.session, request(), contextOf(), ports)).toEqual({
      kind: "refused",
      called: true,
      refusals: [
        { rule: "key-scan-answer-unreadable", pointer: "/cursor" },
        { rule: "key-scan-answer-unreadable", pointer: "/total" },
      ],
    });
    // The provider's error reaches the caller as the same object.
    const thrownByProvider = new Error(marker());
    const throwing = walkSessionOf(async () => {
      throw thrownByProvider;
    });
    expect(await failure(() => keyScanCall(throwing.session, request(), contextOf(), ports))).toBe(thrownByProvider);

    // A stop answers at once, and the later failure reaches the late handler once.
    const failing = Promise.withResolvers<KeyScanAnswer>();
    const fx = walkSessionOf(() => failing.promise);
    const controller = new AbortController();
    const reason = new Error(marker());
    const running = keyScanCall(fx.session, request(), contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    const thrown = new Error(marker());
    failing.reject(thrown);
    expect(record.reason).toBe(reason);
    expect(await firstLate).toBe(thrown);
    await record.settled;
    await turn();
    expect(late).toEqual([thrown]);

    // A session that offers the facet and states no model, or no shape, is the host's defect, named.
    const noModel = walkSessionOf(async () => pageOf(pattern), { model: false });
    expect(((await failure(() => keyScanCall(noModel.session, request(), contextOf(), ports))) as Error).message).toBe(
      "The session offers objects.keyScan and states no object model, a defect of the host's session.",
    );
    const noShape = walkSessionOf(async () => pageOf(pattern), { shape: "none" });
    expect(((await failure(() => keyScanCall(noShape.session, request(), contextOf(), ports))) as Error).message).toBe(
      "The session offers objects.keyScan and its object model states no key scan shape, a defect of the host's session.",
    );
    const noFunction: ObjectsSession = { calls: fx.session.calls, objectModel: fx.session.objectModel };
    expect(((await failure(() => keyScanCall(noFunction, request(), contextOf(), ports))) as Error).message).toBe(
      "The session offers objects.keyScan and has no key scan function, a defect of the host's session.",
    );
  });
});

describe("editCall", () => {
  const text = `return ${marker()}`;
  const ADDRESS = { path: ["app", "total"], kind: "routine", partId: "body" } as const;
  const plan: EditRequest = { action: "plan", ...ADDRESS, text };
  const current: EditRequest = { action: "current", ...ADDRESS };
  const unit = {
    medium: "statement",
    steps: [{ text, language: "sql", segments: [{ from: "user", start: 0, end: text.length }] }],
  } as const;
  const apply: EditRequest = {
    action: "apply",
    ...ADDRESS,
    strategy: "replace-in-place-statement",
    unit,
    session: [],
    revision: { check: "unavailable" },
    consequences: [],
  };
  const built = (): EditAnswer => ({
    built: true,
    strategy: "replace-in-place-statement",
    unit,
    session: [],
    revision: { check: "unavailable", reason: marker() },
    consequences: [],
    preimage: { text: "return 1", language: "sql" },
  });

  /** A session that offers the edit unless told otherwise, whose model states an editable `routine`, recording each call. */
  function editSessionOf(
    answer: (request: EditRequest, ctx: CallContext) => Promise<EditAnswer>,
    options: { readonly offered?: boolean; readonly model?: boolean } = {},
  ) {
    const reads: { readonly request: EditRequest; readonly ctx: CallContext }[] = [];
    const called = Promise.withResolvers<void>();
    const calls = callsOf(false);
    const routine: ObjectModel["objectKinds"][number] = {
      ...kindOf("routine"),
      role: "routine",
      sourceLanguage: "sql",
      acceptsSourceEdits: true,
    };
    const session: ObjectsSession = {
      calls: {
        ...calls,
        objects: { ...calls.objects, source: "offered", edit: options.offered === false ? "not-offered" : "offered" },
      },
      ...(options.model === false
        ? {}
        : { objectModel: composeObjectModel({ ...authoredModelOf(), objectKinds: [kindOf("table"), routine] }) }),
      edit: (request, ctx) => {
        reads.push({ request, ctx });
        called.resolve();
        return answer(request, ctx);
      },
    };
    return { session, reads, called: called.promise };
  }

  test("editCall refuses before the call: a passed deadline, a facet not offered, a request outside the model", async () => {
    const fx = editSessionOf(async () => built());
    const unoffered = editSessionOf(async () => built(), { offered: false });
    const { ports } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);

    expect(await editCall(fx.session, plan, contextOf(controller), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect(await editCall(fx.session, plan, contextOf(new AbortController(), Date.now() - 1), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-deadline-passed", pointer: "/deadline" }],
    });
    expect(await editCall(unoffered.session, plan, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/edit", name: "objects.edit" }],
    });
    const requests = [plan, current, apply];
    const unstated = await Promise.all(
      requests.map((request) => editCall(fx.session, { ...request, kind: "table" }, contextOf(), ports)),
    );
    const pathless = await Promise.all(
      requests.map((request) => editCall(fx.session, { ...request, path: [] }, contextOf(), ports)),
    );
    for (const record of unstated) {
      expect(record).toEqual({
        kind: "refused",
        called: false,
        refusals: [{ rule: "request-edit-not-stated", pointer: "/kind" }],
      });
    }
    for (const record of pathless) {
      expect(record).toEqual({
        kind: "refused",
        called: false,
        refusals: [{ rule: "request-field-empty", pointer: "/path", name: "path" }],
      });
    }
    expect(fx.reads).toEqual([]);
    expect(unoffered.reads).toEqual([]);

    // A session that offers the facet and states no model, or holds no function, is the host's defect, named.
    const noModel = editSessionOf(async () => built(), { model: false });
    expect(((await failure(() => editCall(noModel.session, plan, contextOf(), ports))) as Error).message).toBe(
      "The session offers objects.edit and states no object model, a defect of the host's session.",
    );
    const noFunction: ObjectsSession = { calls: fx.session.calls, objectModel: fx.session.objectModel };
    expect(((await failure(() => editCall(noFunction, plan, contextOf(), ports))) as Error).message).toBe(
      "The session offers objects.edit and has no edit function, a defect of the host's session.",
    );
  });

  test("editCall answers a checked copy for each action", async () => {
    const { ports } = portsOf();
    const answers: readonly (readonly [EditRequest, EditAnswer])[] = [
      [plan, built()],
      [current, { current: { text: "return 2", language: "sql", truncated: { limit: 8, reason: "bounded" } } }],
      [apply, { outcome: "applied-elsewhere", undone: true, wrote: marker() }],
    ];
    const sessions = answers.map(([, answer]) => editSessionOf(async () => answer));
    const records = await Promise.all(
      answers.map(([request], index) => editCall(sessions[index].session, request, contextOf(), ports)),
    );
    for (const [index, [request, answer]] of answers.entries()) {
      const fx = sessions[index];
      const record = records[index];
      if (record.kind !== "answered") throw new Error(`An answer was expected, not ${record.kind}.`);
      expect(record.answer).toEqual(answer);
      expect(record.answer).not.toBe(answer);
      expect(Object.isFrozen(record.answer)).toBe(true);
      // The request and the context were frozen in place before the call.
      const [read] = fx.reads;
      expect(read?.request).toBe(request);
      expect(Object.isFrozen(read?.request)).toBe(true);
      expect(Object.isFrozen(read?.ctx)).toBe(true);
    }
    expect(createHostCore().editCall).toBe(editCall);
  });

  test("editCall refuses an unreadable answer, called true", async () => {
    const { ports } = portsOf();
    const offForm = editSessionOf(async () => ({ ...built(), planId: marker() }) as unknown as EditAnswer);
    expect(await editCall(offForm.session, plan, contextOf(), ports)).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "edit-answer-unreadable", pointer: "/planId", name: "planId" }],
    });
    // A plan for another text than the request's is not this request's plan.
    const otherText = editSessionOf(async () => built());
    const sameLength = { ...plan, text: "x".repeat(text.length) } as EditRequest;
    expect(await editCall(otherText.session, sameLength, contextOf(), ports)).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "edit-answer-unreadable", pointer: "/unit/steps/0" }],
    });
    // An answer of another action's form is refused too.
    const wrongAction = editSessionOf(async () => built());
    expect(await editCall(wrongAction.session, apply, contextOf(), ports)).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "edit-answer-unreadable", pointer: "/outcome" }],
    });
    // The provider's error reaches the caller as the same object.
    const thrownByProvider = new Error(marker());
    const throwing = editSessionOf(async () => {
      throw thrownByProvider;
    });
    expect(await failure(() => editCall(throwing.session, apply, contextOf(), ports))).toBe(thrownByProvider);
  });

  test("editCall answers a stop and reports a late failure once", async () => {
    const { ports, late, firstLate } = portsOf();
    const failing = Promise.withResolvers<EditAnswer>();
    const fx = editSessionOf(() => failing.promise);
    const controller = new AbortController();
    const reason = new Error(marker());
    const running = editCall(fx.session, apply, contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    const thrown = new Error(marker());
    failing.reject(thrown);
    expect(record.reason).toBe(reason);
    expect(await firstLate).toBe(thrown);
    await record.settled;
    await turn();
    expect(late).toEqual([thrown]);

    // A later answer is dropped: the stop stands and nothing reaches the late handler.
    const answering = Promise.withResolvers<EditAnswer>();
    const dropped = editSessionOf(() => answering.promise);
    const stopper = new AbortController();
    const pending = editCall(dropped.session, current, contextOf(stopper), ports);
    await dropped.called;
    stopper.abort(reason);
    const stopped = await pending;
    if (stopped.kind !== "stopped") throw new Error(`A stop was expected, not ${stopped.kind}.`);
    answering.resolve({ current: { text: "", language: "sql" } });
    await stopped.settled;
    await turn();
    expect(late).toEqual([thrown]);
  });
});

describe("contentCall", () => {
  const ADDRESS = { path: ["app", "report"], kind: "document" } as const;
  const STAT: ContentStatRequest = { action: "stat", ...ADDRESS };
  const readOf = (more: Partial<ContentReadRequest> = {}): ContentReadRequest => ({
    action: "read",
    ...ADDRESS,
    revision: "r1",
    size: 5,
    offset: 0,
    length: 5,
    ...more,
  });
  const stated = { size: 5, revision: "r1", fileName: "report.txt", mediaType: null };

  /**
   * A session that offers the content unless told otherwise, whose model states the kinds `document`, with content, and
   * `archive`, with content and versions, and `table`, with none, recording each call.
   */
  function contentSessionOf(
    answer: (request: ContentRequest, ctx: CallContext) => Promise<unknown>,
    options: { readonly offered?: boolean; readonly model?: boolean; readonly bound?: boolean } = {},
  ) {
    const reads: { readonly request: ContentRequest; readonly ctx: CallContext }[] = [];
    const called = Promise.withResolvers<void>();
    const calls = callsOf(false);
    const objectKinds: ObjectModel["objectKinds"] = [
      kindOf("table"),
      { ...kindOf("document"), hasContent: true },
      { ...kindOf("archive"), hasContent: true, hasContentVersions: true },
    ];
    const session: ObjectsSession = {
      calls: {
        ...calls,
        objects: { ...calls.objects, content: options.offered === false ? "not-offered" : "offered" },
      },
      ...(options.model === false ? {} : { objectModel: composeObjectModel({ ...authoredModelOf(), objectKinds }) }),
      ...(options.bound === false
        ? {}
        : {
            content: (request: ContentRequest, ctx: CallContext) => {
              reads.push({ request, ctx });
              called.resolve();
              return answer(request, ctx) as Promise<ContentAnswer>;
            },
          }),
    };
    return { session, reads, called: called.promise };
  }

  test("a content call is refused as a record before the provider is called: a passed deadline, an aborted signal, a facet not offered, and a request the model does not admit", async () => {
    const fx = contentSessionOf(async () => stated);
    const { ports } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);
    const unstated = marker();

    expect(await contentCall(fx.session, STAT, contextOf(controller), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect(await contentCall(fx.session, STAT, contextOf(new AbortController(), Date.now() - 1), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-deadline-passed", pointer: "/deadline" }],
    });
    const unoffered = contentSessionOf(async () => stated, { offered: false });
    expect(await contentCall(unoffered.session, STAT, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/content", name: "objects.content" }],
    });
    const refused: [ContentRequest, CallRefusal[]][] = [
      [{ ...STAT, kind: unstated }, [{ rule: "request-kind-not-stated", pointer: "/kind" }]],
      [{ ...STAT, kind: "table" }, [{ rule: "request-content-not-stated", pointer: "/kind" }]],
      [
        { ...STAT, version: unstated },
        [{ rule: "request-content-version-not-stated", pointer: "/version", name: "version" }],
      ],
      [{ ...STAT, path: ["a", "b", "c"] }, [{ rule: "request-path-not-admitted", pointer: "/path" }]],
      [
        readOf({ length: CONTENT_CHUNK_MAX_BYTES + 1 }),
        [{ rule: "request-content-value-refused", pointer: "/length", name: "length" }],
      ],
    ];
    for (const [request, refusals] of refused) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await contentCall(fx.session, request, contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: false, refusals });
      expect(JSON.stringify(record)).not.toContain(unstated);
    }
    expect(fx.reads).toEqual([]);
    expect(unoffered.reads).toEqual([]);
    expect(createHostCore().contentCall).toBe(contentCall);
  });

  test("a session that offers objects.content and states no object model or holds no content function is a host defect, named", async () => {
    const { ports } = portsOf();
    const noModel = await failure(() =>
      contentCall(contentSessionOf(async () => stated, { model: false }).session, STAT, contextOf(), ports),
    );
    const noFunction = await failure(() =>
      contentCall(contentSessionOf(async () => stated, { bound: false }).session, STAT, contextOf(), ports),
    );
    expect((noModel as Error).message).toBe(
      "The session offers objects.content and states no object model, a defect of the host's session.",
    );
    expect((noFunction as Error).message).toBe(
      "The session offers objects.content and has no content function, a defect of the host's session.",
    );
  });

  test("a content call answers the check's own copy: a stat, a sentence, a range of exactly the bytes asked for and a revision that is gone, with the request and context frozen", async () => {
    const { ports, late } = portsOf();
    const kept = { ...stated };
    const bytes = Buffer.from("hello");
    const answers: [ContentRequest, unknown, unknown][] = [
      [{ ...STAT }, kept, stated],
      [
        { ...STAT, kind: "archive", version: "v1" },
        { unavailable: "It is archived." },
        { unavailable: "It is archived." },
      ],
      [readOf(), { bytes }, { bytes: new Uint8Array(bytes) }],
      [readOf({ offset: 3, length: 100 }), { bytes: Buffer.from("lo") }, { bytes: new Uint8Array(Buffer.from("lo")) }],
      [readOf(), { changed: true }, { changed: true }],
    ];
    for (const [request, answer, expected] of answers) {
      const ctx = contextOf();
      const fx = contentSessionOf(async () => answer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await contentCall(fx.session, request, ctx, ports);
      expect(record).toEqual({ kind: "answered", answer: expected } as never);
      expect(record.kind === "answered" && record.answer).not.toBe(answer as never);
      expect(fx.reads[0]).toEqual({ request, ctx });
      expect(Object.isFrozen(request)).toBe(true);
      expect(Object.isFrozen(ctx)).toBe(true);
    }
    // What the package does with its answer afterwards reaches nothing Studio holds.
    kept.fileName = marker();
    bytes.fill(0);
    expect(late).toEqual([]);
  });

  test("a content answer that is not its request's is refused, called true, a range one byte short among them, and the provider's error reaches the caller as the same object", async () => {
    const { ports, late } = portsOf();
    const refused: [ContentRequest, unknown, CallRefusal[]][] = [
      [{ ...STAT }, { ...stated, size: -1 }, [{ rule: "content-answer-unreadable", pointer: "/size" }]],
      [
        readOf(),
        { bytes: Buffer.from("hell") },
        [{ rule: "content-answer-unreadable", pointer: "/bytes", limit: 5, size: 4 }],
      ],
    ];
    for (const [request, answer, refusals] of refused) {
      const fx = contentSessionOf(async () => answer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      expect(await contentCall(fx.session, request, contextOf(), ports)).toEqual({
        kind: "refused",
        called: true,
        refusals,
      });
    }
    const thrown = new Error(marker());
    const failing = contentSessionOf(async () => {
      throw thrown;
    });
    expect(await failure(() => contentCall(failing.session, { ...STAT }, contextOf(), ports))).toBe(thrown);
    expect(late).toEqual([]);
  });

  test("a content call the caller stops waiting for answers a stop at once, and its later failure reaches the late handler once", async () => {
    const { ports, late, firstLate } = portsOf();
    const failing = Promise.withResolvers<unknown>();
    const fx = contentSessionOf(() => failing.promise);
    const controller = new AbortController();
    const reason = new Error(marker());

    const running = contentCall(fx.session, readOf(), contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    expect(record.reason).toBe(reason);
    const thrown = new Error(marker());
    failing.reject(thrown);
    await record.settled;
    await firstLate;
    expect(late).toEqual([thrown]);
  });
});

describe("uploadCall", () => {
  const ADDRESS = { path: ["app", "report"], kind: "document" } as const;
  const ABSENT = { state: "absent" } as const;
  const LOOK = { action: "look", ...ADDRESS } as const;
  const wholeOf = (bytes: Uint8Array) =>
    ({ action: "whole", ...ADDRESS, expected: ABSENT, mediaType: null, bytes }) as const;
  const SIZE = UPLOAD_PART_BYTES + 5;
  const BEGIN = { action: "begin", ...ADDRESS, expected: ABSENT, mediaType: "text/plain", size: SIZE } as const;
  const partOf = (number: number, bytes: Uint8Array) =>
    ({ action: "part", ...ADDRESS, upload: "u1", size: SIZE, number, bytes }) as const;
  const FINISH = {
    action: "finish",
    ...ADDRESS,
    upload: "u1",
    expected: ABSENT,
    size: SIZE,
    receipts: ["a", "b"],
  } as const;
  const ABORT = { action: "abort", ...ADDRESS, upload: "u1" } as const;

  /**
   * A session that offers the upload unless told otherwise, whose model states the kinds `document`, which takes files,
   * `note`, which takes files of one part, and `table`, which takes none, recording each call.
   */
  function uploadSessionOf(
    answer: (request: UploadRequest, ctx: CallContext) => Promise<unknown>,
    options: { readonly offered?: boolean; readonly model?: boolean; readonly bound?: boolean } = {},
  ) {
    const sent: { readonly request: UploadRequest; readonly ctx: CallContext }[] = [];
    const called = Promise.withResolvers<void>();
    const calls = callsOf(false);
    const objectKinds: ObjectModel["objectKinds"] = [
      kindOf("table"),
      { ...kindOf("document"), takesUpload: { maxBytes: 4 * UPLOAD_PART_BYTES } },
      { ...kindOf("note"), takesUpload: { maxBytes: UPLOAD_PART_BYTES } },
    ];
    const session: ObjectsSession = {
      calls: {
        ...calls,
        objects: { ...calls.objects, upload: options.offered === false ? "not-offered" : "offered" },
      },
      ...(options.model === false ? {} : { objectModel: composeObjectModel({ ...authoredModelOf(), objectKinds }) }),
      ...(options.bound === false
        ? {}
        : {
            upload: (request: UploadRequest, ctx: CallContext) => {
              sent.push({ request, ctx });
              called.resolve();
              return answer(request, ctx) as Promise<UploadAnswer>;
            },
          }),
    };
    return { session, sent, called: called.promise };
  }

  test("an upload call is refused as a record before the provider is called: a passed deadline, an aborted signal, a facet not offered, and a request the model does not admit", async () => {
    const fx = uploadSessionOf(async () => ({ there: null }));
    const { ports } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);
    const unstated = marker();

    expect(await uploadCall(fx.session, LOOK, contextOf(controller), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect(await uploadCall(fx.session, LOOK, contextOf(new AbortController(), Date.now() - 1), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-deadline-passed", pointer: "/deadline" }],
    });
    const unoffered = uploadSessionOf(async () => ({ there: null }), { offered: false });
    expect(await uploadCall(unoffered.session, LOOK, contextOf(), ports)).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/objects/upload", name: "objects.upload" }],
    });
    const refused: [UploadRequest, CallRefusal[]][] = [
      [{ ...LOOK, kind: unstated }, [{ rule: "request-kind-not-stated", pointer: "/kind" }]],
      [{ ...LOOK, kind: "table" }, [{ rule: "request-upload-not-stated", pointer: "/kind" }]],
      [{ ...BEGIN, kind: "note" }, [{ rule: "request-upload-parts-not-stated", pointer: "/action", name: "action" }]],
      [{ ...LOOK, path: ["a", "b", "c"] }, [{ rule: "request-path-not-admitted", pointer: "/path" }]],
      // A part one byte short would make another file: its length follows from the size and the number.
      [partOf(2, new Uint8Array(4)), [{ rule: "request-upload-value-refused", pointer: "/bytes", name: "bytes" }]],
    ];
    for (const [request, refusals] of refused) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await uploadCall(fx.session, request, contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: false, refusals });
      expect(JSON.stringify(record)).not.toContain(unstated);
    }
    expect(fx.sent).toEqual([]);
    expect(unoffered.sent).toEqual([]);
    expect(createHostCore().uploadCall).toBe(uploadCall);
  });

  test("a session that offers objects.upload and states no object model or holds no upload function is a host defect, named", async () => {
    const { ports } = portsOf();
    const answer = async () => ({ there: null });
    const noModel = await failure(() =>
      uploadCall(uploadSessionOf(answer, { model: false }).session, LOOK, contextOf(), ports),
    );
    const noFunction = await failure(() =>
      uploadCall(uploadSessionOf(answer, { bound: false }).session, LOOK, contextOf(), ports),
    );
    expect((noModel as Error).message).toBe(
      "The session offers objects.upload and states no object model, a defect of the host's session.",
    );
    expect((noFunction as Error).message).toBe(
      "The session offers objects.upload and has no upload function, a defect of the host's session.",
    );
  });

  test("an upload call answers the check's own copy of each form of its six actions, with the request and context frozen and the bytes handed over as they are", async () => {
    const { ports, late } = portsOf();
    const bytes = new Uint8Array([1, 2, 3]);
    const there = { size: 9, revision: "r1", replaced: "It is lost." };
    const looked = { there };
    const answers: [UploadRequest, unknown][] = [
      [{ ...LOOK }, looked],
      [{ ...LOOK }, { there: null }],
      [{ ...LOOK }, { refused: "This connection allows no writes." }],
      [{ ...wholeOf(bytes) }, { size: 3, notices: ["Version v1 is kept."] }],
      [{ ...wholeOf(bytes) }, { changed: true }],
      [{ ...wholeOf(bytes) }, { unconfirmed: "The server may have stored it." }],
      [{ ...BEGIN }, { upload: "u1" }],
      [{ ...BEGIN }, { changed: true }],
      [{ ...partOf(2, new Uint8Array(5)) }, { receipt: "b" }],
      [{ ...FINISH }, { size: SIZE, notices: [] }],
      [{ ...FINISH }, { changed: true }],
      [{ ...FINISH }, { unconfirmed: "The server may have stored it." }],
      [{ ...ABORT }, { aborted: true }],
    ];
    for (const [request, answer] of answers) {
      const ctx = contextOf();
      const fx = uploadSessionOf(async () => answer);
      const expected = structuredClone(answer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await uploadCall(fx.session, request, ctx, ports);
      expect(record).toEqual({ kind: "answered", answer: expected } as never);
      expect(record.kind === "answered" && record.answer).not.toBe(answer as never);
      expect(fx.sent).toEqual([{ request, ctx }]);
      expect(fx.sent[0]?.request).toBe(request);
      expect(Object.isFrozen(request)).toBe(true);
      expect(Object.isFrozen(ctx)).toBe(true);
    }
    // What the package does with its answer afterwards reaches nothing Studio holds.
    const held = await uploadCall(uploadSessionOf(async () => looked).session, { ...LOOK }, contextOf(), ports);
    there.revision = marker();
    expect(held).toEqual({
      kind: "answered",
      answer: { there: { size: 9, revision: "r1", replaced: "It is lost." } },
    } as never);
    expect(late).toEqual([]);
  });

  test("an upload answer that is not its request's is refused, called true, by the rule of its action, and the provider's error reaches the caller as the same object", async () => {
    const { ports, late } = portsOf();
    const refused: [UploadRequest, unknown, string, string][] = [
      [{ ...LOOK }, { there: { size: 1, revision: "", replaced: "x" } }, "upload-answer-unreadable", "/there/revision"],
      // The file has three bytes: another size stored is no success.
      [{ ...wholeOf(new Uint8Array(3)) }, { size: 2, notices: [] }, "upload-write-answer-unreadable", "/size"],
      [{ ...FINISH }, {}, "upload-write-answer-unreadable", "/size"],
      [{ ...BEGIN }, { upload: "" }, "upload-begin-answer-unreadable", "/upload"],
      [{ ...ABORT }, { aborted: false }, "upload-answer-unreadable", "/aborted"],
    ];
    for (const [request, answer, rule, pointer] of refused) {
      const fx = uploadSessionOf(async () => answer);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own call's.
      const record = await uploadCall(fx.session, request, contextOf(), ports);
      if (record.kind !== "refused") throw new Error(`A refusal was expected, not ${record.kind}.`);
      expect(record.called).toBe(true);
      expect(record.refusals[0]).toMatchObject({ rule, pointer });
    }
    const thrown = new Error(marker());
    const failing = uploadSessionOf(async () => {
      throw thrown;
    });
    expect(await failure(() => uploadCall(failing.session, { ...LOOK }, contextOf(), ports))).toBe(thrown);
    expect(late).toEqual([]);
  });

  test("an upload call the caller stops waiting for answers a stop at once, and its later failure reaches the late handler once", async () => {
    const { ports, late, firstLate } = portsOf();
    const failing = Promise.withResolvers<unknown>();
    const fx = uploadSessionOf(() => failing.promise);
    const controller = new AbortController();
    const reason = new Error(marker());

    const running = uploadCall(fx.session, wholeOf(new Uint8Array(3)), contextOf(controller), ports);
    await fx.called;
    controller.abort(reason);
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    expect(record.reason).toBe(reason);
    const thrown = new Error(marker());
    failing.reject(thrown);
    await record.settled;
    await firstLate;
    expect(late).toEqual([thrown]);
  });
});
