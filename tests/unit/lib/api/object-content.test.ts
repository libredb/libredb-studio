/**
 * The object content's caller facade (src/lib/api/object-content.ts): each stat and each range is one host core content
 * call on the session of the target its caller hands it, under a deadline of its own, the statement timeout plus ten
 * seconds from that call's start, and the caller's signal, and answers the copy the core checked. A target that routes
 * catalogs reads on the session of the catalog the path names first, opened once.
 *
 * The real host core is installed for the file; a case that reads what the core was handed installs a core of its own
 * around the real one and restores it. A deadline is passed by the clock and a stop by an aborted signal, every double
 * signals when the call reaches it, and no assertion follows a timer.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  CONTENT_CHUNK_MAX_BYTES,
  type ContentAnswer,
  type ContentRequest,
  type ContentStated,
  envReader,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { type ComposedCalls, type ComposedObjectModel, composeObjectModel } from "@libredb/provider-sdk/manifest";
import { EXECUTE_SLACK_MS } from "@/lib/api/editor-query";
import { objectContent } from "@/lib/api/object-content";
import type { CallEnd, SessionTarget, SourceTarget } from "@/lib/api/session-target";
import { errorCode, errorKind, errorOutcome } from "@/lib/db/error-record";
import {
  FacetNotOfferedError,
  QueryCancelledError,
  QueryError,
  StudioObjectModelRefusal,
  StudioTimeoutRefusal,
  waitedSeconds,
} from "@/lib/db/errors";
import { logger } from "@/lib/logger";
import { HostDefectError } from "@/lib/provider-host/access";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const ROUTE = "object-content-test";
const marker = (): string => randomUUID();
const waiting = (): AbortSignal => new AbortController().signal;

/** A session's calls with `objects.content` offered unless told otherwise. */
function callsOf(content = true): ComposedCalls {
  return {
    console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
    objects: { tree: "not-offered", source: "not-offered", content: content ? "offered" : "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
  };
}

/** An object model of one container level and the kinds `file`, with content and versions, and `plain`, with neither. */
const MODEL: ComposedObjectModel = composeObjectModel({
  containerLevels: [{ id: "schema", label: "Bucket", labelPlural: "Buckets" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "file",
      role: "relation",
      label: "File",
      labelPlural: "Files",
      hasContent: true,
      hasContentVersions: true,
      enumeratedBy: null,
      machineNames: null,
    },
    { id: "plain", role: "relation", label: "Plain", labelPlural: "Plains", enumeratedBy: null, machineNames: null },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
});

const STATED: ContentStated = { size: 5, revision: "etag-1", fileName: "a.txt", mediaType: "text/plain" };
const HELLO = new TextEncoder().encode("hello");

/** What a well-behaved package answers: `STATED`, and the bytes of "hello" from the offset asked for. */
const answered = async (request: ContentRequest): Promise<ContentAnswer> =>
  request.action === "stat" ? STATED : { bytes: HELLO.slice(request.offset) };

/** A planted target whose session answers what `answer` gives, recording each call and each mark. */
function targetOf(
  answer: (request: ContentRequest, ctx: CallContext) => Promise<ContentAnswer> = answered,
  options: { readonly timeout?: number; readonly offered?: boolean } = {},
) {
  const calls: { readonly request: ContentRequest; readonly ctx: CallContext }[] = [];
  const marks: (string | CallEnd)[] = [];
  const reached = Promise.withResolvers<void>();
  const env = envReader([], () => undefined);
  const socketEgress: SocketEgress = { lookup: () => () => undefined };
  const target: SessionTarget<ObjectsSession> = {
    session: {
      calls: callsOf(options.offered),
      objectModel: MODEL,
      content: (request, ctx) => {
        calls.push({ request, ctx });
        reached.resolve();
        return answer(request, ctx);
      },
    },
    env,
    socketEgress,
    timeout: () => options.timeout ?? 4_000,
    started: () => {
      marks.push("started");
    },
    ended: (record) => {
      marks.push(record);
    },
  };
  return { target, calls, marks, env, socketEgress, reached: reached.promise };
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

/** Runs `body` with `core` installed in place of the real one, then puts the real one back. */
async function withCore<T>(make: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
  const real = hostCore();
  forgetHostCore();
  installHostCore(make(real), "test");
  try {
    return await body();
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

describe("objectContent", () => {
  test("states and reads an object through the host core, a fresh request each time, under the target's environment, each call counted on it", async () => {
    const fx = targetOf();
    const path = ["bucket", marker()];
    const object = await objectContent(fx.target, path, "file", ROUTE);
    // Nothing is asked of the package before a call is made.
    expect(fx.calls).toEqual([]);

    const stated = await object.stat(undefined, waiting());
    expect(stated).toEqual(STATED);
    expect(await object.stat("v1", waiting())).toEqual(STATED);
    expect(await object.read(STATED, 2, waiting())).toEqual({ bytes: HELLO.slice(2) });

    expect(fx.calls.map(({ request }) => request)).toEqual([
      { action: "stat", path, kind: "file" },
      { action: "stat", path, kind: "file", version: "v1" },
      {
        action: "read",
        path,
        kind: "file",
        revision: STATED.revision,
        size: STATED.size,
        offset: 2,
        length: CONTENT_CHUNK_MAX_BYTES,
      },
    ]);
    // A request that names no version holds no member for it.
    expect(Object.hasOwn(fx.calls[0]?.request ?? {}, "version")).toBe(false);
    // Fresh requests, so the core freezes nothing the caller holds.
    for (const { request, ctx } of fx.calls) {
      expect(request.path).not.toBe(path);
      expect(ctx.env).toBe(fx.env);
      expect(ctx.socketEgress).toBe(fx.socketEgress);
    }
    expect(Object.isFrozen(path)).toBe(false);
    const end = expect.objectContaining({ kind: "answered" });
    expect(fx.marks).toEqual(["started", end, "started", end, "started", end]);
  });

  test("takes each call's deadline at its own start, the target's timeout and the slack from then", async () => {
    const fx = targetOf(undefined, { timeout: 7_000 });
    const deadlines: number[] = [];
    let now = Date.now();
    await withCore(
      (real) => ({
        ...real,
        contentCall: (session, request, ctx, ports) => {
          deadlines.push(ctx.deadline);
          return real.contentCall(session, request, ctx, ports);
        },
      }),
      async () => {
        const object = await objectContent(fx.target, ["bucket", "a"], "file", ROUTE, () => now);
        await object.stat(undefined, waiting());
        now += 60_000;
        await object.read(STATED, 0, waiting());
      },
    );
    expect(deadlines).toEqual([now - 60_000 + 7_000 + EXECUTE_SLACK_MS, now + 7_000 + EXECUTE_SLACK_MS]);
  });

  test("holds the session for a whole download, one mark at its start and one at its end", async () => {
    const fx = targetOf();
    const object = await objectContent(fx.target, ["bucket", "a"], "file", ROUTE);
    const letGo = object.hold();
    expect(fx.marks).toEqual(["started"]);
    letGo();
    expect(fx.marks).toEqual(["started", undefined]);
    expect(fx.calls).toEqual([]);
  });

  test("a target that routes catalogs opens the one the path names first, once, and reads the rest of the path there", async () => {
    const server = targetOf();
    const within = targetOf();
    const opened: string[] = [];
    const target: SourceTarget = {
      ...server.target,
      catalogs: {
        model: MODEL,
        open: async (catalog) => {
          opened.push(catalog);
          return within.target;
        },
      },
    };
    const object = await objectContent(target, ["sales", "bucket", "a"], "file", ROUTE);
    await object.stat(undefined, waiting());
    await object.read(STATED, 0, waiting());
    object.hold()();
    expect(opened).toEqual(["sales"]);
    expect(within.calls.map(({ request }) => request.path)).toEqual([
      ["bucket", "a"],
      ["bucket", "a"],
    ]);
    expect(server.calls).toEqual([]);
    // The hold is the catalog's session's too, since that is the one the ranges run on.
    expect(server.marks).toEqual([]);
    expect(within.marks).toHaveLength(6);

    expect(await failure(() => objectContent(target, [], "file", ROUTE))).toBeInstanceOf(StudioObjectModelRefusal);
  });

  test("a call past its deadline, left by its caller, refused by the model or on a session without content is Studio's error, not sent", async () => {
    // A deadline already passed at the call's start: the content sentence, the session never called.
    const late = targetOf(undefined, { timeout: 2_000 });
    const past = await objectContent(late.target, ["bucket", "a"], "file", ROUTE, () => Date.now() - 3_600_000);
    const timedOut = await failure(() => past.stat(undefined, waiting()));
    expect(timedOut).toBeInstanceOf(StudioTimeoutRefusal);
    expect((timedOut as Error).message).toBe(
      `The content read did not answer within the statement timeout of ${waitedSeconds(2_000)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
    );
    expect(errorOutcome(timedOut)).toBe("not-sent");
    expect(late.calls).toEqual([]);

    const left = new AbortController();
    left.abort(new Error(marker()));
    const gone = await objectContent(targetOf().target, ["bucket", "a"], "file", ROUTE);
    expect(await failure(() => gone.stat(undefined, left.signal))).toBeInstanceOf(QueryCancelledError);

    const fx = targetOf();
    const refusals = [
      () =>
        objectContent(fx.target, ["bucket", "a"], "plain", ROUTE).then((object) => object.stat(undefined, waiting())),
      () =>
        objectContent(fx.target, ["bucket", "a", "b"], "file", ROUTE).then((object) =>
          object.stat(undefined, waiting()),
        ),
    ];
    for (const refused of await Promise.all(refusals.map(failure))) {
      expect(refused).toBeInstanceOf(StudioObjectModelRefusal);
      expect(errorOutcome(refused)).toBe("not-sent");
    }
    expect(fx.calls).toEqual([]);

    const bare = targetOf(undefined, { offered: false });
    const without = await objectContent(bare.target, ["bucket", "a"], "file", ROUTE);
    const notOffered = await failure(() => without.stat(undefined, waiting()));
    expect(notOffered).toBeInstanceOf(FacetNotOfferedError);
    expect(errorOutcome(notOffered)).toBe("not-sent");
    expect(bare.calls).toEqual([]);
  });

  test("an answer that is not its request's is a host defect naming the rule and never a value of the answer; a package's error passes as it is", async () => {
    const planted = marker();
    const short = await objectContent(
      targetOf(async () => ({ bytes: new TextEncoder().encode(planted) })).target,
      ["bucket", "a"],
      "file",
      ROUTE,
    );
    const malformed = await failure(() => short.read(STATED, 0, waiting()));
    expect(malformed).toBeInstanceOf(HostDefectError);
    expect((malformed as HostDefectError).refusals).toEqual([
      { rule: "content-answer-unreadable", pointer: "/bytes", limit: STATED.size, size: planted.length },
    ]);
    expect((malformed as Error).message).not.toContain(planted);

    const thrown = new QueryError(marker());
    const failing = await objectContent(
      targetOf(async () => {
        throw thrown;
      }).target,
      ["bucket", "a"],
      "file",
      ROUTE,
    );
    expect(await failure(() => failing.stat(undefined, waiting()))).toBe(thrown);
  });

  test("a call its caller stops waiting for is cancelled at once, and its later failure logged by route, kind and code, never its text", async () => {
    const failing = Promise.withResolvers<ContentAnswer>();
    const stopped = targetOf(() => failing.promise);
    const caller = new AbortController();
    const logged = Promise.withResolvers<void>();
    const warn = spyOn(logger, "warn").mockImplementation(() => {
      logged.resolve();
    });
    try {
      const object = await objectContent(stopped.target, ["bucket", "a"], "file", ROUTE);
      const running = failure(() => object.read(STATED, 0, caller.signal));
      await stopped.reached;
      caller.abort(new Error(marker()));
      expect(await running).toBeInstanceOf(QueryCancelledError);
      const secret = marker();
      const thrown = new QueryError(secret);
      failing.reject(thrown);
      await logged.promise;
      expect(warn.mock.calls).toEqual([
        [
          "A content read Studio stopped waiting for failed afterwards",
          { route: ROUTE, objectKind: "file", kind: errorKind(thrown), code: errorCode(thrown) },
        ],
      ]);
      expect(errorKind(thrown)).not.toBe("internal");
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
      expect(stopped.marks).toEqual(["started", expect.objectContaining({ kind: "stopped" })]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a call before the host core is installed fails by name and marks nothing", async () => {
    const fx = targetOf();
    const object = await objectContent(fx.target, ["bucket", "a"], "file", ROUTE);
    const real = hostCore();
    forgetHostCore();
    let caught: unknown;
    try {
      caught = await failure(() => object.stat(undefined, waiting()));
    } finally {
      installHostCore(real, "test");
    }
    expect(caught).toBeInstanceOf(HostCoreBootOrderError);
    expect(fx.calls).toEqual([]);
    expect(fx.marks).toEqual([]);
  });
});
