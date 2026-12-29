/**
 * The object upload's caller facade (src/lib/api/object-upload.ts): each of the six actions is one host core upload call
 * on the session of the target its caller hands it, a fresh request each time, under a deadline of its own, the statement
 * timeout plus ten seconds from that call's start. A look and a part also end at the caller's signal; a whole, a begin, a
 * finish and an abort do not, so what a browser that left has written is still known. `uploadOutcomeUnknown` tells an
 * error after which the file may be stored, or an upload left open, from one that says it is not.
 *
 * The real host core is installed for the file; a case that reads what the core was handed installs a core of its own
 * around the real one and restores it. A deadline is passed by the clock and a stop by an aborted signal, every double
 * signals when the call reaches it, and no assertion follows a timer.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  envReader,
  type SocketEgress,
  UPLOAD_PART_BYTES,
  type UploadAnswer,
  type UploadRequest,
} from "@libredb/provider-sdk/calls";
import { type ComposedCalls, type ComposedObjectModel, composeObjectModel } from "@libredb/provider-sdk/manifest";
import { EXECUTE_SLACK_MS } from "@/lib/api/editor-query";
import { type ObjectUpload, objectUpload, uploadOutcomeUnknown } from "@/lib/api/object-upload";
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
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const ROUTE = "object-upload-test";
const marker = (): string => randomUUID();
const waiting = (): AbortSignal => new AbortController().signal;

/** A session's calls with `objects.upload` offered unless told otherwise. */
function callsOf(upload = true): ComposedCalls {
  return {
    console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
    objects: { tree: "not-offered", source: "not-offered", upload: upload ? "offered" : "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
  };
}

/** An object model of one container level and the kinds `file`, which takes files of up to four parts, and `plain`. */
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
      takesUpload: { maxBytes: 4 * UPLOAD_PART_BYTES },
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

const ABSENT = { state: "absent" } as const;
const HELLO = new TextEncoder().encode("hello");
const SIZE = UPLOAD_PART_BYTES + 5;

/** What a well-behaved package answers each action. */
const answered = async (request: UploadRequest): Promise<UploadAnswer> => {
  switch (request.action) {
    case "look":
      return { there: null };
    case "whole":
      return { size: request.bytes.length, notices: [] };
    case "begin":
      return { upload: "u1" };
    case "part":
      return { receipt: `r${request.number}` };
    case "finish":
      return { size: request.size, notices: [] };
    case "abort":
      return { aborted: true };
  }
};

/** A planted target whose session answers what `answer` gives, recording each call and each mark. */
function targetOf(
  answer: (request: UploadRequest, ctx: CallContext) => Promise<UploadAnswer> = answered,
  options: { readonly timeout?: number; readonly offered?: boolean } = {},
) {
  const calls: { readonly request: UploadRequest; readonly ctx: CallContext }[] = [];
  const marks: (string | CallEnd)[] = [];
  const reached = Promise.withResolvers<void>();
  const env = envReader([], () => undefined);
  const socketEgress: SocketEgress = { lookup: () => () => undefined };
  const target: SessionTarget<ObjectsSession> = {
    session: {
      calls: callsOf(options.offered),
      objectModel: MODEL,
      upload: (request, ctx) => {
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

/** Each action of an upload, by name, on a caller's signal where it takes one. */
const ACTIONS: Readonly<
  Record<UploadRequest["action"], (upload: ObjectUpload, caller: AbortSignal) => Promise<unknown>>
> = {
  look: (upload, caller) => upload.look(caller),
  whole: (upload) => upload.whole({ expected: ABSENT, mediaType: "text/plain", bytes: HELLO }),
  begin: (upload) => upload.begin({ expected: { state: "revision", revision: "e1" }, mediaType: null, size: SIZE }),
  part: (upload, caller) => upload.part({ upload: "u1", size: SIZE, number: 2, bytes: HELLO }, caller),
  finish: (upload) => upload.finish({ upload: "u1", expected: ABSENT, size: SIZE, receipts: ["r1", "r2"] }),
  abort: (upload) => upload.abort("u1"),
};
const NAMES = Object.keys(ACTIONS) as UploadRequest["action"][];

describe("objectUpload", () => {
  test("sends each action through the host core, a fresh request each time, under the target's environment, each call counted on it", async () => {
    const fx = targetOf();
    const path = ["bucket", marker()];
    const upload = await objectUpload(fx.target, path, "file", ROUTE);
    // Nothing is asked of the package before a call is made.
    expect(fx.calls).toEqual([]);

    expect(await ACTIONS.look(upload, waiting())).toEqual({ there: null });
    expect(await ACTIONS.whole(upload, waiting())).toEqual({ size: 5, notices: [] });
    expect(await ACTIONS.begin(upload, waiting())).toEqual({ upload: "u1" });
    expect(await ACTIONS.part(upload, waiting())).toEqual({ receipt: "r2" });
    expect(await ACTIONS.finish(upload, waiting())).toEqual({ size: SIZE, notices: [] });
    expect(await ACTIONS.abort(upload, waiting())).toEqual({ aborted: true });

    const address = { path, kind: "file" };
    expect(fx.calls.map(({ request }) => request)).toEqual([
      { action: "look", ...address },
      { action: "whole", ...address, expected: ABSENT, mediaType: "text/plain", bytes: HELLO },
      {
        action: "begin",
        ...address,
        expected: { state: "revision", revision: "e1" },
        mediaType: null,
        size: SIZE,
      },
      { action: "part", ...address, upload: "u1", size: SIZE, number: 2, bytes: HELLO },
      { action: "finish", ...address, upload: "u1", expected: ABSENT, size: SIZE, receipts: ["r1", "r2"] },
      { action: "abort", ...address, upload: "u1" },
    ]);
    // Fresh requests, so the core freezes nothing the caller holds.
    for (const { request, ctx } of fx.calls) {
      expect(request.path).not.toBe(path);
      expect(ctx.env).toBe(fx.env);
      expect(ctx.socketEgress).toBe(fx.socketEgress);
    }
    expect(Object.isFrozen(path)).toBe(false);
    expect(Object.isFrozen(ABSENT)).toBe(false);
    const end = expect.objectContaining({ kind: "answered" });
    expect(fx.marks).toEqual(NAMES.flatMap(() => ["started", end]));
  });

  test("takes each call's deadline at its own start, the target's timeout and the slack from then", async () => {
    const fx = targetOf(undefined, { timeout: 7_000 });
    const deadlines: number[] = [];
    let now = Date.now();
    await withCore(
      (real) => ({
        ...real,
        uploadCall: (session, request, ctx, ports) => {
          deadlines.push(ctx.deadline);
          return real.uploadCall(session, request, ctx, ports);
        },
      }),
      async () => {
        const upload = await objectUpload(fx.target, ["bucket", "a"], "file", ROUTE, () => now);
        await ACTIONS.begin(upload, waiting());
        now += 60_000;
        await ACTIONS.part(upload, waiting());
      },
    );
    expect(deadlines).toEqual([now - 60_000 + 7_000 + EXECUTE_SLACK_MS, now + 7_000 + EXECUTE_SLACK_MS]);
  });

  test("a target that routes catalogs opens the one the path names first, once, and sends the rest of the path there", async () => {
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
    const upload = await objectUpload(target, ["sales", "bucket", "a"], "file", ROUTE);
    await ACTIONS.look(upload, waiting());
    await ACTIONS.whole(upload, waiting());
    expect(opened).toEqual(["sales"]);
    expect(within.calls.map(({ request }) => request.path)).toEqual([
      ["bucket", "a"],
      ["bucket", "a"],
    ]);
    expect(server.calls).toEqual([]);
    expect(await failure(() => objectUpload(target, [], "file", ROUTE))).toBeInstanceOf(StudioObjectModelRefusal);
  });

  test("a caller who leaves ends a look and a part, and never a write or an abort, whose outcome Studio still reads", async () => {
    for (const name of NAMES) {
      const answering = Promise.withResolvers<void>();
      const fx = targetOf(async (request) => {
        await answering.promise;
        return answered(request);
      });
      const caller = new AbortController();
      // oxlint-disable-next-line no-await-in-loop -- one action at a time, so each outcome is its own call's.
      const upload = await objectUpload(fx.target, ["bucket", "a"], "file", ROUTE);
      const running = ACTIONS[name](upload, caller.signal).then(
        () => "answered",
        (error: unknown) => error,
      );
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await fx.reached;
      caller.abort(new Error(marker()));
      if (name === "look" || name === "part") {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await running).toBeInstanceOf(QueryCancelledError);
        answering.resolve();
      } else {
        answering.resolve();
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await running).toBe("answered");
      }
    }
  });

  test("a call past its deadline, one the model refuses and one on a session without uploads are Studio's errors, not sent, after which nothing is stored", async () => {
    const late = targetOf(undefined, { timeout: 2_000 });
    const past = await objectUpload(late.target, ["bucket", "a"], "file", ROUTE, () => Date.now() - 3_600_000);
    const timedOut = await failure(() => ACTIONS.whole(past, waiting()));
    expect(timedOut).toBeInstanceOf(StudioTimeoutRefusal);
    expect((timedOut as Error).message).toBe(
      `The upload did not answer within the statement timeout of ${waitedSeconds(2_000)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
    );
    expect(late.calls).toEqual([]);

    const fx = targetOf();
    const plain = await objectUpload(fx.target, ["bucket", "a"], "plain", ROUTE);
    const unstated = await failure(() => ACTIONS.whole(plain, waiting()));
    expect(unstated).toBeInstanceOf(StudioObjectModelRefusal);
    expect((unstated as Error).message).toContain("takes no file");
    expect(fx.calls).toEqual([]);

    const bare = targetOf(undefined, { offered: false });
    const without = await objectUpload(bare.target, ["bucket", "a"], "file", ROUTE);
    const notOffered = await failure(() => ACTIONS.whole(without, waiting()));
    expect(notOffered).toBeInstanceOf(FacetNotOfferedError);
    expect(bare.calls).toEqual([]);

    for (const error of [timedOut, unstated, notOffered]) {
      expect(errorOutcome(error)).toBe("not-sent");
      expect(uploadOutcomeUnknown(error)).toBe(false);
    }
  });

  test("a write Studio stopped waiting for and one whose answer it cannot read may be stored; a package's own error says it is not", async () => {
    // The deadline passes while the package holds the call: the clock starts the wait a moment before its end.
    const answering = Promise.withResolvers<UploadAnswer>();
    const held = targetOf(() => answering.promise, { timeout: 1_000 });
    const nearly = () => Date.now() - 1_000 - EXECUTE_SLACK_MS + 50;
    const slow = await objectUpload(held.target, ["bucket", "a"], "file", ROUTE, nearly);
    const stopped = await failure(() => ACTIONS.finish(slow, waiting()));
    answering.resolve({ size: SIZE, notices: [] });
    expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
    expect(uploadOutcomeUnknown(stopped)).toBe(true);

    const planted = marker();
    const malformed = async (name: UploadRequest["action"]) => {
      const fx = targetOf(async () => ({ stored: planted }) as never);
      const upload = await objectUpload(fx.target, ["bucket", "a"], "file", ROUTE);
      return await failure(() => ACTIONS[name](upload, waiting()));
    };
    for (const [name, unknown] of [
      ["whole", true],
      ["finish", true],
      ["begin", true],
      ["look", false],
      ["part", false],
      ["abort", false],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one action at a time, so each refusal is its own call's.
      const error = await malformed(name);
      expect(error).toBeInstanceOf(HostDefectError);
      expect((error as Error).message).not.toContain(planted);
      expect(uploadOutcomeUnknown(error)).toBe(unknown);
    }

    const thrown = new QueryError(marker());
    const failing = targetOf(async () => {
      throw thrown;
    });
    const upload = await objectUpload(failing.target, ["bucket", "a"], "file", ROUTE);
    expect(await failure(() => ACTIONS.whole(upload, waiting()))).toBe(thrown);
    expect(uploadOutcomeUnknown(thrown)).toBe(false);
  });

  test("a part its caller stops waiting for is logged by route, kind, action and code when it fails afterwards, never its text", async () => {
    const failing = Promise.withResolvers<UploadAnswer>();
    const stopped = targetOf(() => failing.promise);
    const caller = new AbortController();
    const logged = Promise.withResolvers<void>();
    const warn = spyOn(logger, "warn").mockImplementation(() => {
      logged.resolve();
    });
    try {
      const upload = await objectUpload(stopped.target, ["bucket", "a"], "file", ROUTE);
      const running = failure(() => ACTIONS.part(upload, caller.signal));
      await stopped.reached;
      caller.abort(new Error(marker()));
      expect(await running).toBeInstanceOf(QueryCancelledError);
      const secret = marker();
      const thrown = new QueryError(secret);
      failing.reject(thrown);
      await logged.promise;
      expect(warn.mock.calls).toEqual([
        [
          "An upload call Studio stopped waiting for failed afterwards",
          { route: ROUTE, objectKind: "file", action: "part", kind: errorKind(thrown), code: errorCode(thrown) },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
      expect(stopped.marks).toEqual(["started", expect.objectContaining({ kind: "stopped" })]);
    } finally {
      warn.mockRestore();
    }
  });
});
