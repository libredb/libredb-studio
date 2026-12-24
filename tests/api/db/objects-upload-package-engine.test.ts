/**
 * The object upload route on an engine an admitted provider package serves, through the real `resolveServedConnection`,
 * the provider factory's real editor cache, the real host core and the real upload facade: a small file goes up whole and
 * a larger one in parts, each byte for byte as the browser sent it, to the object and the revision the look sealed; a
 * token of another person, connection, object or kind opens nothing; a replacement asks for the connection's name; a
 * write whose outcome is not known is told so and recorded so, never as an error; every write has its decision in the
 * audit before it and its outcome after it, and one query event; two uploads of one account run at once; and what is
 * refused is refused before the package is called.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets. Only `@/lib/auth`, the audit's
 * sink and the query event sink are mocked. No assertion follows a timer: every wait is for a promise the hook settles.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { UPLOAD_PART_BYTES, type UploadRequest } from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { decodeJwt } from "jose";
import { freeUploadPlace, UPLOAD_BODY_BYTE_LIMIT } from "@/lib/api/object-upload-limits";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { clearRateLimitState, consumeRateLimit } from "@/lib/api/rate-limit";
import type { AuditEvent } from "@/lib/audit";
import { PACKAGE_SENTENCE_WITHHELD } from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import type { QueryEventInput } from "@/lib/query-events/types";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { admitSessionPackages, setHooks } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { useStoredSettings } from "../../helpers/stored-settings";

const realAuth = await import("@/lib/auth");
let username: string | undefined = "admin";
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => (username === undefined ? null : { role: "admin", username, iat: 1_700_000_000 })),
  readSession: mock(async () =>
    username === undefined
      ? { kind: "anonymous" }
      : { kind: "authenticated", session: { role: "admin", username, iat: 1_700_000_000 } },
  ),
}));

type Recorded = Omit<AuditEvent, "id" | "timestamp">;
/** What happened, in order: the audit events, the query events and the package's calls. */
const trail: string[] = [];
const audits: Recorded[] = [];
/** What the audit's sink does with an event before it is kept. */
let onAudit: (event: Recorded) => void = () => undefined;
const realAudit = await import("@/lib/audit");
mock.module("@/lib/audit", () => ({
  ...realAudit,
  emitAuditEvent: (event: Recorded) => {
    onAudit(event);
    audits.push(event);
    trail.push(`audit ${event.action} ${event.result}`);
  },
}));

const events: QueryEventInput[] = [];
const realSink = await import("@/lib/query-events/sink");
mock.module("@/lib/query-events/sink", () => ({
  ...realSink,
  recordQueryEvent: (event: QueryEventInput) => {
    events.push(event);
    trail.push(`event ${event.status}`);
  },
}));

const uploadRoute = await import("@/app/api/db/objects/upload/route");
const factory = await import("@/lib/db/factory");

/** The most bytes of an object of the kind `file` below: three parts and a half. */
const FILE_BYTES = 3.5 * UPLOAD_PART_BYTES;

/** One object kind of the model below, by its id and the most bytes of a file it takes, where it takes one. */
function kindOf(id: string, maxBytes?: number): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: id,
    labelPlural: `${id}s`,
    ...(maxBytes === undefined ? {} : { takesUpload: { maxBytes } }),
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
  };
}

const UPLOAD_MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [kindOf("file", FILE_BYTES), kindOf("note", 10), kindOf("plain")],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
};

/** A package that takes files, granted no words; the same granted its words; one that offers no upload. */
const FILES = "acmeputs";
const WORDS = "acmeputswords";
const BARE = "acmeputsbare";
const takingFiles = {
  offered: ["objects.tree", "objects.upload"],
  edit: (engine: Record<string, unknown>) => {
    engine.objects = structuredClone(UPLOAD_MODEL) as never;
    const { writePaths } = engine.safeguards as { writePaths: Record<string, unknown> };
    writePaths.objectUpload = { reach: "gated", gate: { module: "src/upload.ts", symbol: "refuseWrite" } };
  },
};
const providers = scratchDirectory("studio-package-engine-upload-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      { name: "acme-puts", engine: FILES, ...takingFiles },
      { name: "acme-puts-words", engine: WORDS, ...takingFiles },
      {
        name: "acme-puts-bare",
        engine: BARE,
        offered: ["objects.tree"],
        edit: (engine: Record<string, unknown>) =>
          (engine.objects = { ...structuredClone(UPLOAD_MODEL), objectKinds: [kindOf("file")] } as never),
      },
    ],
    { [WORDS]: { ownWords: "scrubbed" } },
  );
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

const LIMIT = "OBJECT_UPLOAD_MAX_BYTES";
const UPLOAD_BUDGET = "RATE_LIMIT_UPLOAD_MAX";
const QUERY_BUDGET = "RATE_LIMIT_QUERY_MAX";
beforeEach(() => {
  username = "admin";
  events.length = 0;
  audits.length = 0;
  trail.length = 0;
  onAudit = () => undefined;
  delete process.env[LIMIT];
});
/** Studio's ids of the uploads the case began, whose places the next case needs. */
const begunIds: string[] = [];
afterEach(() => {
  delete process.env[LIMIT];
  for (const id of begunIds.splice(0)) freeUploadPlace("admin", id);
});

type Answer = (request: UploadRequest, ctx: { readonly signal: AbortSignal }) => unknown;

/** What a well-behaved package answers, with `there` under the object's name. */
function taking(there: { size: number; revision: string; replaced: string } | null = null): Answer {
  return (request) => {
    switch (request.action) {
      case "look":
        return { there };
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
}

const THERE = { size: 12, revision: "e1", replaced: "It is lost: the bucket keeps no versions." };

/** Hooks for `engine`'s package that open a fresh handle, with `more`, and answer each upload request with `answer`. */
function hooksFor(engine: string, answer: Answer = taking(), more: object = {}) {
  const calls: { readonly name: string; readonly request?: UploadRequest }[] = [];
  setHooks(engine, {
    open: () => {
      calls.push({ name: "open" });
      return Promise.resolve({ handle: { session: randomUUID() }, ...more });
    },
    close: () => {
      calls.push({ name: "close" });
      return Promise.resolve();
    },
    upload: async (_handle, sent, ctx) => {
      const request = sent as UploadRequest;
      // The bytes are Studio's own buffer, so what they held is copied while the package may read them.
      calls.push({
        name: request.action,
        request: "bytes" in request ? { ...request, bytes: request.bytes.slice() } : request,
      });
      trail.push(`call ${request.action}`);
      return await answer(request, ctx as { readonly signal: AbortSignal });
    },
  });
  const requests = () => calls.flatMap(({ request }) => (request === undefined ? [] : [request]));
  return { calls, names: () => calls.map(({ name }) => name), requests };
}

const connectionOf = (engine: string = FILES, more: object = {}) => ({
  id: `conn-${randomUUID()}`,
  name: "Files",
  type: engine,
  host: "files.local",
  password: randomUUID(),
  ...more,
});
type Connection = ReturnType<typeof connectionOf>;

const PATH = ["s1", "reports/q4.csv"];

/** The route's response for `fields`, as a form with `bytes` where there are some, the request leaving with `signal`. */
async function post(fields: object, bytes?: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<Response> {
  clearRateLimitState();
  return await sendOnce(fields, bytes, signal);
}

/** As {@link post}, against the budget the requests before it left. */
async function sendOnce(...request: Parameters<typeof requestOf>): Promise<Response> {
  return await uploadRoute.POST(requestOf(...request) as never);
}

/** The route's request for `fields`, as a form with `bytes` where there are some, leaving with `signal`. */
function requestOf(fields: object, bytes?: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Request {
  const json = JSON.stringify(fields);
  let body: BodyInit = json;
  if (bytes !== undefined) {
    body = new FormData();
    body.set("request", json);
    body.set("bytes", new Blob([bytes]));
  }
  const headers = bytes === undefined ? { "content-type": "application/json" } : undefined;
  return new Request("http://localhost:3000/api/db/objects/upload", { method: "POST", headers, body, signal });
}

/** The JSON a request answered with 200; any other status fails the case. */
async function answered<T = Record<string, unknown>>(response: Promise<Response>): Promise<T> {
  const { status } = await response;
  const json = (await (await response).json()) as T;
  if (status !== 200) throw new Error(`200 was expected, not ${status}: ${JSON.stringify(json)}`);
  return json;
}

/** The token of a look at `path` on `connection`. */
async function looked(connection: Connection, path = PATH, kind = "file"): Promise<string> {
  return (await answered<{ token: string }>(post({ connection, action: "look", path, kind }))).token;
}

/** The token of an upload of `size` bytes begun on `connection`. */
async function begun(connection: Connection, size = UPLOAD_PART_BYTES + 5): Promise<string> {
  const look = await looked(connection);
  const { token } = await answered<{ token: string }>(post({ connection, action: "begin", token: look, size }));
  begunIds.push((decodeJwt(token).seal as { id: string }).id);
  return token;
}

/** What the browser sends of `bytes` as a whole. */
const putWhole = (connection: Connection, token: string, bytes: Uint8Array<ArrayBuffer>, more: object = {}) =>
  post({ connection, action: "whole", token, size: bytes.length, mediaType: "text/csv", ...more }, bytes);

/** `token` with one value of its seal changed, its signature kept. */
function tampered(token: string, change: object): string {
  const [header, payload, signature] = token.split(".");
  const claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString()) as { seal: object };
  const forged = { ...claims, seal: { ...claims.seal, ...change } };
  return [header, Buffer.from(JSON.stringify(forged)).toString("base64url"), signature].join(".");
}

const silent = () => undefined;

describe("a file put under a name", () => {
  test("goes up whole, byte for byte, to what the look sealed, with one event between its two audit events", async () => {
    const connection = connectionOf();
    for (const size of [0, 1, UPLOAD_PART_BYTES]) {
      const fx = hooksFor(FILES);
      const bytes = new Uint8Array(randomBytes(size));
      const look = await answered(post({ connection, action: "look", path: PATH, kind: "file" }));
      expect(look).toEqual({
        token: expect.any(String),
        there: null,
        maxBytes: FILE_BYTES,
        partBytes: UPLOAD_PART_BYTES,
      });
      // A look changes nothing and leaves nothing.
      expect([audits, events]).toEqual([[], []]);
      trail.length = 0;

      expect(await answered(putWhole(connection, look.token as string, bytes))).toEqual({ size, notices: [] });
      const [, sent] = fx.requests();
      expect(sent).toEqual({
        action: "whole",
        path: PATH,
        kind: "file",
        expected: { state: "absent" },
        mediaType: "text/csv",
        bytes,
      });
      expect(trail).toEqual(["audit PLAN success", "call whole", "audit PUT success", "event success"]);
      const identity = {
        type: "object_upload",
        target: "file:s1/reports/q4.csv",
        details: `${size} bytes, a new object`,
        connectionName: "Files",
        user: "admin",
        correlationId: expect.any(String),
      };
      expect(audits).toEqual([
        { ...identity, action: "PLAN", result: "success" },
        { ...identity, action: "PUT", result: "success", duration: expect.any(Number) },
      ] as never);
      expect(events).toEqual([
        expect.objectContaining({
          source: "object-upload",
          statement: `"s1"."reports/q4.csv" ${size} bytes`,
          statementType: "OTHER",
          correlationId: audits[0]?.correlationId,
        }),
      ]);
      expect(audits[1]?.correlationId).toBe(audits[0]?.correlationId);
      events.length = 0;
      audits.length = 0;
    }
  });

  test("goes up in parts where it is larger: each part once, the receipts in order, one event at each end", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const file = new Uint8Array(randomBytes(2 * UPLOAD_PART_BYTES + 7));
    const token = await begun(connection, file.length);
    const receipts: string[] = [];
    for (const number of [1, 2, 3]) {
      const bytes = file.slice((number - 1) * UPLOAD_PART_BYTES, number * UPLOAD_PART_BYTES);
      const { receipt } = await answered<{ receipt: string }>(
        post({ connection, action: "part", token, number }, bytes),
      );
      receipts.push(receipt);
    }
    expect(await answered(post({ connection, action: "finish", token, receipts }))).toEqual({
      size: file.length,
      notices: [],
    });
    const parts = fx.requests().filter((request) => request.action === "part");
    expect(Buffer.compare(Buffer.concat(parts.map(({ bytes }) => bytes)), file)).toBe(0);
    expect(fx.requests().at(-1)).toEqual({
      action: "finish",
      path: PATH,
      kind: "file",
      upload: "u1",
      expected: { state: "absent" },
      size: file.length,
      receipts: ["r1", "r2", "r3"],
    });
    expect(trail).toEqual([
      "call look",
      "audit PLAN success",
      "call begin",
      "audit BEGIN success",
      "event success",
      "call part",
      "call part",
      "call part",
      "audit PLAN success",
      "call finish",
      "audit FINISH success",
      "event success",
    ]);
    const ids = [...audits, ...events].map(({ correlationId }) => correlationId);
    expect(new Set(ids).size).toBe(1);
    // The provider's text for the upload and the token are in no record.
    const told = JSON.stringify([audits, events.map(({ statement, errorMessage }) => [statement, errorMessage])]);
    expect(told).not.toContain("u1");
    expect(told).not.toContain(token);
  });

  test("given up is one cancelled event and one audit event, and asks for no confirmation", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const token = await begun(connection);
    trail.length = 0;
    // An upload begun before uploads were turned off can still be given up.
    process.env[LIMIT] = "0";
    expect(await answered(post({ connection, action: "abort", token }))).toEqual({ aborted: true });
    expect(fx.requests().at(-1)).toEqual({ action: "abort", path: PATH, kind: "file", upload: "u1" });
    expect(trail).toEqual(["call abort", "audit ABORT success", "event cancelled"]);
  });

  test("begun earlier can be given up while the limit is not known", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const token = await begun(connection);
    const remove = useStoredSettings("refused");
    try {
      expect(await answered(post({ connection, action: "abort", token }))).toEqual({ aborted: true });
    } finally {
      remove();
    }
    expect(fx.requests().at(-1)).toEqual({ action: "abort", path: PATH, kind: "file", upload: "u1" });
  });

  test("given up where the package cannot is a failed request, and its records say so", async () => {
    const error = spyOn(logger, "error").mockImplementation(silent);
    try {
      const connection = connectionOf(WORDS);
      hooksFor(WORDS, (request, ctx) => {
        if (request.action === "abort") throw new Error("no right to abort");
        return taking()(request, ctx);
      });
      const token = await begun(connection);
      trail.length = 0;
      const failed = await post({ connection, action: "abort", token });
      expect(failed.ok).toBe(false);
      expect(((await failed.json()) as { error: string }).error).toContain("no right to abort");
      expect(trail).toEqual(["call abort", "audit ABORT failure", "event error"]);
      expect(audits.at(-1)?.reason).toBe("object_upload_failed");
    } finally {
      error.mockRestore();
    }
  });

  test("over an object that is there asks for the connection's name, and says what becomes of it", async () => {
    const connection = connectionOf(WORDS);
    const fx = hooksFor(WORDS, taking(THERE));
    const look = await answered(post({ connection, action: "look", path: PATH, kind: "file" }));
    // The revision stays in the token: the page has no use for it.
    expect(look.there).toEqual({ size: 12, replaced: THERE.replaced });
    const token = look.token as string;
    const bytes = new Uint8Array(3);
    for (const confirmation of [undefined, "", "files", "Files "]) {
      const refused = await putWhole(connection, token, bytes, { confirmation });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({
        error: "An object is there already: type the connection's name to put this file in its place.",
      });
    }
    const begin = await post({ connection, action: "begin", token, size: UPLOAD_PART_BYTES + 5 });
    expect(begin.status).toBe(400);
    expect(fx.names()).toEqual(["open", "look"]);
    expect([audits, events]).toEqual([[], []]);

    await answered(putWhole(connection, token, bytes, { confirmation: "Files" }));
    expect(fx.requests().at(-1)).toMatchObject({ expected: { state: "revision", revision: "e1" } });
    expect(audits[0]?.details).toBe("3 bytes, in place of an object");

    const nameless = connectionOf(WORDS, { name: "" });
    const unnamed = await putWhole(nameless, await looked(nameless), bytes, { confirmation: "" });
    expect(unnamed.status).toBe(400);
    expect(((await unnamed.json()) as { error: string }).error).toContain("this connection has no name");
  });
});

describe("a write whose end is not the file stored", () => {
  test("changed says so, stores nothing, and a finish is asked again with a new look and the name typed for it", async () => {
    const connection = connectionOf();
    let there: typeof THERE | null = null;
    const fx = hooksFor(FILES, (request, ctx) => {
      if (request.action === "whole" || (request.action === "finish" && request.expected.state === "absent")) {
        return { changed: true };
      }
      return taking(there)(request, ctx);
    });
    expect(await answered(putWhole(connection, await looked(connection), new Uint8Array(3)))).toEqual({
      changed: true,
    });
    expect(events).toEqual([expect.objectContaining({ status: "error", errorCode: "OBJECT_CHANGED" })]);
    expect(audits.at(-1)).toMatchObject({ action: "PUT", result: "failure", reason: "object_upload_changed" });

    const token = await begun(connection);
    const receipts = ["r1", "r2"];
    expect(await answered(post({ connection, action: "finish", token, receipts }))).toEqual({ changed: true });
    // Its parts wait for an answer, so it still is one of the account's two.
    await begun(connection);
    const third = { connection, action: "begin", token: await looked(connection), size: UPLOAD_PART_BYTES + 5 };
    expect((await post(third)).status).toBe(429);
    there = THERE;
    const look = await looked(connection);
    const again = { connection, action: "finish", token, receipts, look };
    expect((await post(again)).status).toBe(400);
    expect(await answered(post({ ...again, confirmation: "Files" }))).toMatchObject({ notices: [] });
    expect(fx.requests().at(-1)).toMatchObject({
      action: "finish",
      upload: "u1",
      expected: { state: "revision", revision: "e1" },
    });
    expect(audits.at(-1)?.details).toBe(`${UPLOAD_PART_BYTES + 5} bytes, in place of an object`);

    // A look at another object confirms nothing about this one, nor one at the same name as another kind.
    for (const elsewhere of [await looked(connection, ["s1", "other"]), await looked(connection, PATH, "note")]) {
      const other = await post({ ...again, look: elsewhere, confirmation: "Files" });
      expect(other.status).toBe(400);
      expect(((await other.json()) as { error: string }).error).toContain("another object");
    }
  });

  test("a lost answer is told as one that may be stored, by the package or by Studio, and recorded as that", async () => {
    const error = spyOn(logger, "error").mockImplementation(silent);
    const warn = spyOn(logger, "warn").mockImplementation(silent);
    const password = randomUUID();
    const connection = connectionOf(WORDS, { password });
    const mayBeStored =
      "Studio sent the file and read no answer it could use, so it may be stored all the same. Look at the object before you send it again.";
    const mayBeOpen =
      "Studio asked for the upload and read no answer it could use. Your file is not stored, but an unfinished upload may be left on the server.";
    try {
      const small = new Uint8Array(3);
      const cases: [UploadRequest["action"], unknown, string][] = [
        ["whole", { unconfirmed: "The connection broke, so it may be stored." }, "The connection broke, so it may"],
        ["whole", { unconfirmed: `The connection broke (${password}).` }, "(Studio withheld this text"],
        ["whole", { size: 2, notices: [] }, mayBeStored],
        ["finish", { stored: password }, mayBeStored],
        ["begin", { stored: password }, mayBeOpen],
        ["whole", { size: 3, notices: [], [password]: true }, mayBeStored],
      ];
      for (const [action, wrong, told] of cases) {
        hooksFor(WORDS, (request, ctx) => (request.action === action ? wrong : taking()(request, ctx)));
        const token = action === "finish" ? await begun(connection) : await looked(connection);
        events.length = 0;
        audits.length = 0;
        const size = action === "whole" ? 3 : UPLOAD_PART_BYTES + 5;
        const fields = { connection, action, token, size, receipts: ["r1", "r2"] };
        const said = await answered<{ unconfirmed: string }>(post(fields, action === "whole" ? small : undefined));
        expect(said.unconfirmed).toStartWith(told);
        expect(said.unconfirmed).not.toContain(password);
        expect(events).toEqual([
          expect.objectContaining({
            status: "error",
            errorCode: "OBJECT_UPLOAD_UNCONFIRMED",
            errorMessage: said.unconfirmed,
          }),
        ]);
        expect(audits.at(-1)).toMatchObject({ result: "failure", reason: "object_upload_unconfirmed" });
      }
      // An Error's own text is in no JSON of it.
      expect(Bun.inspect([error.mock.calls, warn.mock.calls], { depth: 10 })).not.toContain(password);
      // Studio's own two sentences each have a log line that names the defect.
      expect(error.mock.calls.filter(([message]) => message === "The outcome of an upload is not known")).toHaveLength(
        4,
      );
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a package's error says that nothing was written: the request fails, and its record says why", async () => {
    const error = spyOn(logger, "error").mockImplementation(silent);
    try {
      const connection = connectionOf(WORDS);
      hooksFor(WORDS, (request, ctx) => {
        if (request.action === "whole") throw new Error(`no right to write, ${connection.password}`);
        return taking()(request, ctx);
      });
      const failed = await putWhole(connection, await looked(connection), new Uint8Array(3));
      expect(failed.ok).toBe(false);
      expect(JSON.stringify(await failed.json())).not.toContain(connection.password);
      expect(trail).toEqual(["call look", "audit PLAN success", "call whole", "audit PUT failure", "event error"]);
      expect(audits.at(-1)?.reason).toBe("object_upload_failed");
      expect(events[0]?.errorMessage).not.toContain(connection.password);
    } finally {
      error.mockRestore();
    }
  });

  test("a browser that leaves does not end a write, and a begun upload it never learned of is given up", async () => {
    const connection = connectionOf();
    for (const action of ["whole", "begin"] as const) {
      const reached = Promise.withResolvers<AbortSignal>();
      const release = Promise.withResolvers<void>();
      const fx = hooksFor(FILES, async (request, ctx) => {
        if (request.action !== action) return taking()(request, ctx);
        reached.resolve(ctx.signal);
        await release.promise;
        return taking()(request, ctx);
      });
      const token = await looked(connection);
      trail.length = 0;
      const caller = new AbortController();
      const size = action === "whole" ? 3 : UPLOAD_PART_BYTES + 5;
      const bytes = action === "whole" ? new Uint8Array(3) : undefined;
      const running = post({ connection, action, token, size }, bytes, caller.signal);
      const signal = await reached.promise;
      caller.abort();
      expect(signal.aborted).toBe(false);
      release.resolve();
      if (action === "whole") {
        expect(await answered(running)).toEqual({ size: 3, notices: [] });
        expect(trail).toEqual(["audit PLAN success", "call whole", "audit PUT success", "event success"]);
      } else {
        expect((await running).ok).toBe(false);
        expect(fx.names().slice(-2)).toEqual(["begin", "abort"]);
        expect(trail.slice(-3)).toEqual(["call abort", "audit ABORT success", "event cancelled"]);
      }
    }
  });
});

describe("a token", () => {
  test("changed, of another kind, another person's or another connection's opens nothing, and leaves one audit event", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const look = await looked(connection);
    const upload = await begun(connection);
    const elsewhere = { ...connection, host: "other.local" };
    const receipts = ["r1", "r2"];
    fx.calls.length = 0;
    const bytes = new Uint8Array(3);
    const cases: [string, () => Promise<Response>][] = [
      ["another path", () => putWhole(connection, tampered(look, { path: ["s1", "other"] }), bytes)],
      ["another revision", () => putWhole(connection, tampered(look, { expected: { state: "absent", x: 1 } }), bytes)],
      ["a look for an upload", () => post({ connection, action: "finish", token: look, receipts })],
      ["an upload for a look", () => putWhole(connection, upload, bytes)],
      ["another size", () => post({ connection, action: "finish", token: tampered(upload, { size: 1 }), receipts })],
      ["another upload", () => post({ connection, action: "abort", token: tampered(upload, { upload: "u2" }) })],
      ["another connection", () => putWhole(elsewhere, look, bytes)],
      [
        "another person",
        () => {
          username = "somebody";
          return putWhole(connection, look, bytes);
        },
      ],
    ];
    for (const [name, send] of cases) {
      audits.length = 0;
      events.length = 0;
      const refused = await send();
      expect([name, refused.status]).toEqual([name, 400]);
      expect(await refused.json()).toMatchObject({ code: "UPLOAD_TOKEN_INVALID" });
      expect(audits).toEqual([
        expect.objectContaining({
          type: "object_upload",
          target: "unverified",
          result: "failure",
          reason: "object_upload_token_invalid",
        }),
      ]);
      expect(events).toEqual([]);
      username = "admin";
    }
    expect(fx.calls).toEqual([]);
  });
});

describe("what is refused before the package is called", () => {
  test("a file over the operator's limit or its kind's, uploads turned off, and bytes that are not the ones announced", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const token = await looked(connection);
    const upload = await begun(connection);
    const note = await looked(connection, PATH, "note");
    fx.calls.length = 0;
    audits.length = 0;
    events.length = 0;
    const large = FILE_BYTES + 1;
    const part = { connection, action: "part", token: upload };
    const cases: [number, string, () => Promise<Response>][] = [
      [413, "an object of this kind takes", () => post({ connection, action: "begin", token, size: large })],
      [413, "an object of this kind takes", () => putWhole(connection, note, new Uint8Array(11))],
      [400, "goes up whole", () => post({ connection, action: "begin", token, size: UPLOAD_PART_BYTES })],
      [
        400,
        "3 bytes of the file were announced and 2 arrived",
        () => putWhole(connection, token, new Uint8Array(2), { size: 3 }),
      ],
      [400, "5 bytes of the file were announced and 4 arrived", () => post({ ...part, number: 2 }, new Uint8Array(4))],
      [400, '"number" must be a part\'s, 1 to 2', () => post({ ...part, number: 3 }, new Uint8Array(5))],
      [400, "carried no bytes", () => post({ ...part, number: 2 })],
      [400, "each of the 2 parts", () => post({ connection, action: "finish", token: upload, receipts: ["r1"] })],
      [400, '"size" must be', () => post({ connection, action: "begin", token, size: "9" })],
      [400, '"mediaType" must be', () => putWhole(connection, token, new Uint8Array(3), { mediaType: 7 })],
      [400, '"action" must be one of', () => post({ connection, action: "toString" })],
      [413, "larger than", () => putWhole(connection, token, new Uint8Array(UPLOAD_BODY_BYTE_LIMIT))],
    ];
    for (const [status, sentence, send] of cases) {
      const refused = await send();
      const { error } = (await refused.json()) as { error: string };
      expect([sentence, refused.status]).toEqual([sentence, status]);
      expect(error).toContain(sentence);
    }
    process.env[LIMIT] = "2";
    const over = await putWhole(connection, token, new Uint8Array(3));
    expect(over.status).toBe(413);
    expect(await over.json()).toMatchObject({ code: "OBJECT_UPLOAD_REFUSED", size: 3, limit: 2 });
    const size = UPLOAD_PART_BYTES + 5;
    const overBegun = await post({ connection, action: "begin", token, size });
    expect(overBegun.status).toBe(413);
    expect(await overBegun.json()).toMatchObject({ code: "OBJECT_UPLOAD_REFUSED", size, limit: 2 });
    process.env[LIMIT] = "0";
    for (const fields of [
      { action: "look", path: PATH, kind: "file" },
      { action: "begin", token, size: large },
      { action: "part", token: upload, number: 2 },
      { action: "finish", token: upload, receipts: ["r1", "r2"] },
    ]) {
      const off = await post({ connection, ...fields });
      expect(off.status).toBe(403);
      expect(await off.json()).toMatchObject({ code: "OBJECT_UPLOAD_REFUSED" });
    }
    // The session was open; the package was asked for nothing.
    expect(fx.requests()).toEqual([]);
    expect([audits, events]).toEqual([[], []]);

    // The look says the smaller of the two limits, so the page refuses such a file itself.
    process.env[LIMIT] = "2";
    expect(await answered(post({ connection, action: "look", path: PATH, kind: "file" }))).toMatchObject({
      maxBytes: 2,
    });
  });

  test("everything but giving up while the limit is not known, 503, before any open", async () => {
    const connection = connectionOf();
    const token = await looked(connection);
    const upload = await begun(connection);
    const fx = hooksFor(FILES);
    events.length = 0;
    audits.length = 0;
    const remove = useStoredSettings("invalid");
    try {
      for (const fields of [
        { action: "look", path: PATH, kind: "file" },
        { action: "whole", token, size: 3 },
        { action: "begin", token, size: FILE_BYTES },
        { action: "part", token: upload, number: 2 },
        { action: "finish", token: upload, receipts: ["r1", "r2"] },
      ]) {
        const unknown = await post({ connection, ...fields });
        expect(unknown.status).toBe(503);
        expect(await unknown.json()).toEqual({
          error: unknownSettingSentence(LIMIT, "invalid"),
          code: "SETTINGS_UNKNOWN",
        });
      }
    } finally {
      remove();
    }
    expect([fx.calls, audits, events]).toEqual([[], [], []]);
  });

  test("a connection in read-only mode: the look says it, a write is refused, and nothing is opened", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const token = await looked(connection);
    fx.calls.length = 0;
    const readOnly = { ...connection, readOnly: true };
    const sentence = "This connection is in read-only mode, so Studio puts no file through it.";
    expect(await answered(post({ connection: readOnly, action: "look", path: PATH, kind: "file" }))).toEqual({
      refused: sentence,
    });
    const refused = await putWhole(readOnly, token, new Uint8Array(3));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: sentence, code: "OBJECT_UPLOAD_REFUSED" });
    expect(audits).toEqual([
      expect.objectContaining({ target: "file:s1/reports/q4.csv", result: "failure", reason: "object_upload_refused" }),
    ]);
    expect(fx.calls).toEqual([]);
  });

  test("a kind that takes no file, a package that offers no upload, and a signed-out caller", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const plain = await post({ connection, action: "look", path: PATH, kind: "plain" });
    expect(plain.status).toBe(400);
    expect(await plain.json()).toEqual({ error: `${FILES} takes no file for kind "plain"`, outcome: "not-sent" });
    expect(fx.names()).toEqual(["open"]);

    // The kind takes one, and this session's open withdrew the call.
    const withdrawn = connectionOf();
    hooksFor(FILES, taking(), { refine: { calls: { objects: { upload: "not-offered" } } } });
    const closed = await post({ connection: withdrawn, action: "look", path: PATH, kind: "file" });
    expect(closed.status).toBe(400);
    expect(await closed.json()).toMatchObject({ error: `${FILES} takes no file for kind "file"` });

    const bare = hooksFor(BARE);
    const refused = await post({ connection: connectionOf(BARE), action: "look", path: PATH, kind: "file" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: "This connection's provider package does not offer objects.upload, so Studio opened nothing.",
      code: "FACET_NOT_OFFERED",
      outcome: "not-sent",
    });
    expect(bare.calls).toEqual([]);

    username = undefined;
    expect((await post({ connection, action: "look", path: PATH, kind: "file" })).status).toBe(401);
  });

  test("a request over the budget uploads have of their own, which the person's queries neither spend nor lose", async () => {
    const connection = connectionOf();
    hooksFor(FILES);
    const look = { connection, action: "look", path: PATH, kind: "file" };
    process.env[UPLOAD_BUDGET] = "1";
    process.env[QUERY_BUDGET] = "1";
    try {
      await answered(post(look));
      const fx = hooksFor(FILES);
      const refused = await sendOnce(look);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await refused.json()).toMatchObject({ code: "RATE_LIMITED" });
      expect(fx.calls).toEqual([]);
      expect(consumeRateLimit("query", "admin").allowed).toBe(true);
    } finally {
      delete process.env[UPLOAD_BUDGET];
      delete process.env[QUERY_BUDGET];
    }
  });

  test("a third upload of the account, whose place is free once one ended or was given up", async () => {
    const connection = connectionOf();
    hooksFor(FILES);
    const first = await begun(connection);
    const second = await begun(connection);
    const token = await looked(connection);
    const send = () => putWhole(connection, token, new Uint8Array(3));
    const refused = await send();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "OBJECT_UPLOAD_REFUSED" });
    // The ones that run go on, and keep their places from one part to the next.
    await answered(post({ connection, action: "part", token: second, number: 2 }, new Uint8Array(5)));
    expect((await send()).status).toBe(429);

    await answered(post({ connection, action: "abort", token: first }));
    await answered(send());
    await answered(post({ connection, action: "finish", token: second, receipts: ["r1", "r2"] }));
    const third = await begun(connection);
    await answered(send());
    await answered(post({ connection, action: "abort", token: third }));
  });

  test("an upload whose connection went read-only is not given up in the store, and holds no place of the account", async () => {
    const connection = connectionOf();
    const fx = hooksFor(FILES);
    const uploads = [await begun(connection), await begun(connection)];
    fx.calls.length = 0;
    for (const token of uploads) {
      const refused = await post({ connection: { ...connection, readOnly: true }, action: "abort", token });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "OBJECT_UPLOAD_REFUSED" });
    }
    expect(fx.calls).toEqual([]);
    await answered(putWhole(connection, await looked(connection), new Uint8Array(3)));
  });

  test("a part that arrives after its upload was given up fails, and holds no place of the account", async () => {
    const connection = connectionOf();
    let over = false;
    hooksFor(FILES, (request, ctx) => {
      if (request.action === "part" && over) throw new Error("no such upload");
      return taking()(request, ctx);
    });
    const uploads = [await begun(connection), await begun(connection)];
    for (const token of uploads) await answered(post({ connection, action: "abort", token }));
    over = true;
    for (const token of uploads) {
      expect((await post({ connection, action: "part", token, number: 2 }, new Uint8Array(5))).ok).toBe(false);
    }
    await answered(putWhole(connection, await looked(connection), new Uint8Array(3)));
  });

  test("a part received while its upload is given up holds no place, and one received after a restart holds one", async () => {
    const connection = connectionOf();
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    hooksFor(FILES, async (request, ctx) => {
      if (request.action === "abort") {
        reached.resolve();
        await release.promise;
      }
      return taking()(request, ctx);
    });
    const uploads = [await begun(connection), await begun(connection)];
    const part = (token: string) => post({ connection, action: "part", token, number: 2 }, new Uint8Array(5));
    const [first, second] = uploads as [string, string];
    const giving = post({ connection, action: "abort", token: first });
    await reached.promise;
    await answered(part(first));
    release.resolve();
    await answered(giving);
    await answered(putWhole(connection, await looked(connection), new Uint8Array(3)));

    // A restart forgets every place, and the next part takes its upload's again.
    for (const id of begunIds) freeUploadPlace("admin", id);
    await answered(part(second));
    const third = await begun(connection);
    expect((await putWhole(connection, await looked(connection), new Uint8Array(3))).status).toBe(429);
    for (const token of [second, third]) await answered(post({ connection, action: "abort", token }));
  });

  test("a fifth request of the account that carries bytes, before the route reads them, while four run", async () => {
    const connection = connectionOf();
    const gate = Promise.withResolvers<void>();
    const four = Promise.withResolvers<void>();
    let parts = 0;
    hooksFor(FILES, async (request, ctx) => {
      if (request.action === "part") {
        parts += 1;
        if (parts === 4) four.resolve();
        await gate.promise;
      }
      return taking()(request, ctx);
    });
    const token = await begun(connection);
    const send = () => post({ connection, action: "part", token, number: 2 }, new Uint8Array(5));
    const running = Array.from({ length: 4 }, send);
    await four.promise;
    const fifth = requestOf({ connection, action: "part", token, number: 2 }, new Uint8Array(5));
    const refused = await uploadRoute.POST(fifth as never);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "OBJECT_UPLOAD_REFUSED" });
    expect(fifth.bodyUsed).toBe(false);
    // A request with no bytes is not one of them, and neither is another account's.
    await looked(connection);
    username = "ada";
    await answered(putWhole(connection, await looked(connection), new Uint8Array(3)));
    username = "admin";
    gate.resolve();
    for (const { status } of await Promise.all(running)) expect(status).toBe(200);
    await answered(send());
  });
});

describe("the record", () => {
  test("a decision nobody can audit is a write that is not made, and an outcome nobody can audit is not the request's failure", async () => {
    const error = spyOn(logger, "error").mockImplementation(silent);
    try {
      const connection = connectionOf();
      const fx = hooksFor(FILES);
      const token = await looked(connection);
      onAudit = () => {
        throw new Error("the audit log is closed");
      };
      expect((await putWhole(connection, token, new Uint8Array(3))).status).toBe(500);
      expect(fx.names()).not.toContain("whole");

      onAudit = ({ action }) => {
        if (action !== "PLAN") throw new Error("the audit log is closed");
      };
      expect(await answered(putWhole(connection, token, new Uint8Array(3)))).toEqual({ size: 3, notices: [] });
      expect(error.mock.calls.map(([message]) => message)).toContain(
        "Failed to record an upload's outcome audit event",
      );
    } finally {
      error.mockRestore();
    }
  });

  test("a package granted no words reaches the client as Studio's sentence, and a defect of its answer by its rule", async () => {
    const error = spyOn(logger, "error").mockImplementation(silent);
    const warn = spyOn(logger, "warn").mockImplementation(silent);
    try {
      const connection = connectionOf();
      hooksFor(FILES, (request, ctx) =>
        request.action === "whole" ? { size: 3, notices: ["Version v1 is kept."] } : taking(THERE)(request, ctx),
      );
      const look = await answered(post({ connection, action: "look", path: PATH, kind: "file" }));
      expect(look.there).toEqual({ size: 12, replaced: PACKAGE_SENTENCE_WITHHELD });
      const confirmation = connection.name;
      const stored = await answered(putWhole(connection, look.token as string, new Uint8Array(3), { confirmation }));
      expect(stored).toEqual({ size: 3, notices: [PACKAGE_SENTENCE_WITHHELD] });

      hooksFor(FILES, () => ({ refused: "This bucket takes no writes." }));
      expect(await answered(post({ connection, action: "look", path: PATH, kind: "file" }))).toEqual({
        refused: PACKAGE_SENTENCE_WITHHELD,
      });

      hooksFor(FILES, () => ({ there: 1 }));
      const defect = await post({ connection, action: "look", path: PATH, kind: "file" });
      expect(defect.status).toBe(500);
      expect(((await defect.json()) as { error: string }).error).toStartWith(PACKAGE_DEFECT_PREFIX);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });
});
