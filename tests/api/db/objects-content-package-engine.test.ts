/**
 * The object content route on an engine an admitted provider package serves, through the real `resolveServedConnection`,
 * the provider factory's real editor cache, the real host core and the real content facade: the file a download answers
 * is byte for byte the object, read one range each time the browser takes one and never ahead of it; its headers hold a
 * cleaned name, the length and no type of the object's own; a failure and an object replaced half way break the response
 * off, and never end it normally; a browser that leaves ends the running range; a download holds the session against the
 * idle sweep, counts as one of the account's two until it ended, and is one query event whose status is how it ended;
 * what is refused is refused before the package is called, or before the first byte.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets. Only `@/lib/auth` and the query
 * event sink are mocked. No assertion follows a timer: every wait is for a promise the hook or the stream settles.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { CONTENT_CHUNK_MAX_BYTES, type ContentReadRequest, type ContentRequest } from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { PACKAGE_SENTENCE_WITHHELD } from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import type { QueryEventInput } from "@/lib/query-events/types";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { admitSessionPackages, setHooks } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { useStoredSettings } from "../../helpers/stored-settings";

const realAuth = await import("@/lib/auth");
let username: string | undefined = "admin";
/** What an identity provider signed the person in as, beside the username. */
let identity: { readonly idpSubject?: string; readonly idpIssuer?: string } = {};
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () =>
    username === undefined ? null : { role: "admin", username, ...identity, iat: 1_700_000_000 },
  ),
  readSession: mock(async () =>
    username === undefined
      ? { kind: "anonymous" }
      : { kind: "authenticated", session: { role: "admin", username, ...identity, iat: 1_700_000_000 } },
  ),
}));

const events: QueryEventInput[] = [];
let recorded = Promise.withResolvers<void>();
const realSink = await import("@/lib/query-events/sink");
mock.module("@/lib/query-events/sink", () => ({
  ...realSink,
  recordQueryEvent: (event: QueryEventInput) => {
    events.push(event);
    recorded.resolve();
  },
}));

const contentRoute = await import("@/app/api/db/objects/content/route");
const factory = await import("@/lib/db/factory");

/** One object kind of the model below, by its id and its content. */
function kindOf(id: string, content: object): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: id,
    labelPlural: `${id}s`,
    ...content,
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
  };
}

const CONTENT_MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    kindOf("file", { hasContent: true }),
    kindOf("kept", { hasContent: true, hasContentVersions: true }),
    kindOf("plain", {}),
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
};

/** A package that hands over content, granted no words; the same granted its words; one that offers no content. */
const FILES = "acmefiles";
const WORDS = "acmefileswords";
const BARE = "acmefilesbare";
const withContent = {
  offered: ["objects.tree", "objects.content"],
  edit: (engine: Record<string, unknown>) => (engine.objects = structuredClone(CONTENT_MODEL) as never),
};
const providers = scratchDirectory("studio-package-engine-content-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      { name: "acme-files", engine: FILES, ...withContent },
      { name: "acme-files-words", engine: WORDS, ...withContent },
      {
        name: "acme-files-bare",
        engine: BARE,
        offered: ["objects.tree"],
        edit: (engine: Record<string, unknown>) =>
          (engine.objects = { ...structuredClone(CONTENT_MODEL), objectKinds: [kindOf("file", {})] } as never),
      },
    ],
    { [WORDS]: { ownWords: "scrubbed" } },
  );
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

const LIMIT = "OBJECT_DOWNLOAD_MAX_BYTES";
beforeEach(() => {
  username = "admin";
  identity = {};
  events.length = 0;
  recorded = Promise.withResolvers<void>();
  delete process.env[LIMIT];
});
afterEach(() => {
  delete process.env[LIMIT];
});

type Answer = (request: ContentRequest, ctx: { readonly signal: AbortSignal }) => unknown;

/** Hooks for `engine`'s package that open a fresh handle and answer each content request with `answer`, by call name. */
function hooksFor(engine: string, answer: Answer) {
  const calls: { readonly name: string; readonly request?: ContentRequest }[] = [];
  setHooks(engine, {
    open: () => {
      calls.push({ name: "open" });
      return Promise.resolve({ handle: { session: randomUUID() } });
    },
    close: () => {
      calls.push({ name: "close" });
      return Promise.resolve();
    },
    content: async (_handle, request, ctx) => {
      calls.push({ name: (request as ContentRequest).action, request: request as ContentRequest });
      return await answer(request as ContentRequest, ctx as { readonly signal: AbortSignal });
    },
  });
  return calls;
}

/** The answers of a package that holds `bytes` under the name `fileName`, as the contract states them. */
function holding(bytes: Uint8Array, fileName = "report.bin", mediaType: string | null = "text/html"): Answer {
  return (request) =>
    request.action === "stat"
      ? { size: bytes.length, revision: "r1", fileName, mediaType }
      : { bytes: bytes.subarray(request.offset, Math.min(request.offset + request.length, request.size)) };
}

const connectionOf = (engine: string): { readonly id: string } & Record<string, unknown> => ({
  id: `conn-${randomUUID()}`,
  name: "Files",
  type: engine,
  host: "files.local",
  password: randomUUID(),
});

const PATH = ["s1", "report"];

/** The route's response for `body`, the request leaving with `signal`. */
async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  clearRateLimitState();
  return await contentRoute.POST(
    new Request("http://localhost:3000/api/db/objects/content", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }) as never,
  );
}

const download = (connection: object, more: object = {}, signal?: AbortSignal) =>
  post({ connection, path: PATH, kind: "file", action: "download", ...more }, signal);

const sha256 = (bytes: Uint8Array | ArrayBuffer) =>
  createHash("sha256")
    .update(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes)
    .digest("hex");

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("A failure was expected.");
}

const twoChunks = randomBytes(CONTENT_CHUNK_MAX_BYTES + 7);

/** Takes the next `length` bytes of a body, which come in pieces smaller than a range. */
async function take(reader: ReadableStreamDefaultReader<Uint8Array>, length: number): Promise<void> {
  let taken = 0;
  while (taken < length) taken += (await reader.read()).value?.byteLength ?? Number.NaN;
  expect(taken).toBe(length);
}

describe("a download", () => {
  test("is the object byte for byte: none, one byte, exactly one range, and a hundred MiB, with its size and one event", async () => {
    for (const size of [0, 1, CONTENT_CHUNK_MAX_BYTES, 100 * 1024 * 1024]) {
      const bytes = randomBytes(size);
      const calls = hooksFor(FILES, holding(bytes));
      const connection = connectionOf(FILES);
      recorded = Promise.withResolvers<void>();
      events.length = 0;

      const response = await download(connection);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-libredb-object-size")).toBe(String(size));
      expect(sha256(await response.arrayBuffer())).toBe(sha256(bytes));

      const reads = calls.filter(({ name }) => name === "read").map(({ request }) => request as ContentReadRequest);
      expect(reads.map(({ offset }) => offset)).toEqual(
        Array.from({ length: Math.ceil(size / CONTENT_CHUNK_MAX_BYTES) }, (_, i) => i * CONTENT_CHUNK_MAX_BYTES),
      );
      expect(calls.slice(0, 2).map(({ name }) => name)).toEqual(["open", "stat"]);
      await recorded.promise;
      expect(events).toEqual([
        expect.objectContaining({
          source: "object-content",
          status: "success",
          statement: '"s1"."report"',
          statementType: "OTHER",
        }),
      ]);
      expect(events[0]?.connection.id).toBe(connection.id);
    }
  }, 30_000);

  test("answers headers that hold no type of the object's own and a name no file system or header is broken by", async () => {
    const cases: [string, string, string][] = [
      ["report.txt", "report.txt", "report.txt"],
      ["\u015fubat raporu \u0130zmir.csv", "_ubat raporu _zmir.csv", "%C5%9Fubat%20raporu%20%C4%B0zmir.csv"],
      ['say "hi".txt', "say _hi_.txt", "say%20%22hi%22.txt"],
      ["a\r\nSet-Cookie: x=1.txt", "aSet-Cookie: x=1.txt", "aSet-Cookie%3A%20x%3D1.txt"],
      ["../../etc/passwd", ".._.._etc_passwd", ".._.._etc_passwd"],
      ["..\\boot.ini", ".._boot.ini", ".._boot.ini"],
      ["invoice\u202egpj.exe", "invoicegpj.exe", "invoicegpj.exe"],
      ["it's (1)*.txt", "it's (1)*.txt", "it%27s%20%281%29%2A.txt"],
      ["lone\ud800.txt", "lone_.txt", "lone%EF%BF%BD.txt"],
      ["..", "download", "download"],
      ["\u0000", "download", "download"],
    ];
    for (const [fileName, ascii, encoded] of cases) {
      hooksFor(FILES, holding(Buffer.from("x"), fileName));
      const response = await download(connectionOf(FILES));
      expect(Object.fromEntries(response.headers)).toEqual({
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
        "content-type": "application/octet-stream",
        "x-content-type-options": "nosniff",
        "x-libredb-object-size": "1",
      });
      await response.arrayBuffer();
    }
  });

  test("cuts a name longer than a file system holds before its extension, between two characters", async () => {
    const long = `${"\u011f".repeat(300)}.parquet`;
    hooksFor(FILES, holding(Buffer.from("x"), long));
    const stated = (await (
      await post({ connection: connectionOf(FILES), path: PATH, kind: "file", action: "stat" })
    ).json()) as { fileName: string };
    expect(stated.fileName).toBe(`${"\u011f".repeat(123)}.parquet`);
    expect(Buffer.byteLength(stated.fileName)).toBeLessThanOrEqual(255);
    // A last dot far from the end begins no extension worth the room.
    hooksFor(FILES, holding(Buffer.from("x"), `a.${"b".repeat(400)}`));
    const whole = (await (
      await post({ connection: connectionOf(FILES), path: PATH, kind: "file", action: "stat" })
    ).json()) as { fileName: string };
    expect(whole.fileName).toBe(`a.${"b".repeat(253)}`);
  });

  test("reads a range when the browser takes it and none ahead of it", async () => {
    const calls = hooksFor(FILES, holding(twoChunks));
    const response = await download(connectionOf(FILES));
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const reads = () => calls.filter(({ name }) => name === "read").length;
    // The first range was read before the response was answered, so a refusal of it is still an error page.
    expect(reads()).toBe(1);
    await take(reader, CONTENT_CHUNK_MAX_BYTES);
    expect(reads()).toBe(1);
    await take(reader, 7);
    expect(reads()).toBe(2);
    expect((await reader.read()).done).toBe(true);
  });

  test("breaks the response off when the object is replaced or a range fails after the first byte, and records why", async () => {
    const connection = connectionOf(FILES);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const cases: [() => unknown, string | undefined][] = [
        [() => ({ changed: true }), "OBJECT_CHANGED"],
        [
          () => {
            throw new Error(`login with ${String(connection.password)} failed`);
          },
          // Studio's code of an error whose text it withheld.
          "INTERNAL_ERROR",
        ],
        // A range one byte short would make a short file: the core refuses it, and the file breaks off.
        [() => ({ bytes: twoChunks.subarray(0, 6) }), undefined],
      ];
      for (const [second, code] of cases) {
        recorded = Promise.withResolvers<void>();
        events.length = 0;
        hooksFor(FILES, (request, ctx) =>
          request.action === "read" && request.offset > 0 ? second() : holding(twoChunks)(request, ctx),
        );
        const response = await download(connection);
        expect(response.status).toBe(200);
        // What fetch does in the browser: the body rejects, so no file is kept.
        expect(await failure(() => response.arrayBuffer())).toEqual(
          new Error("The download broke off before its end."),
        );
        await recorded.promise;
        expect(events).toEqual([expect.objectContaining({ source: "object-content", status: "error" })]);
        expect(events[0]?.errorCode).toBe(code);
        // The connection's own password, which the package put into its error, is in no event and no log line.
        const told = JSON.stringify([
          events.map(({ errorMessage }) => errorMessage),
          warn.mock.calls,
          error.mock.calls,
        ]);
        expect(told).not.toContain(String(connection.password));
      }
      // Each is logged once, and the package's own words reach no log line but through core's scrub.
      expect(warn.mock.calls.filter(([message]) => message === "A response broke off")).toHaveLength(1);
      expect(error.mock.calls.length).toBeGreaterThan(0);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  test("ends the running range and gives its slot and session back when the browser leaves, by the request or the response", async () => {
    for (const leaves of ["request", "response", "between ranges"] as const) {
      recorded = Promise.withResolvers<void>();
      events.length = 0;
      const reached = Promise.withResolvers<AbortSignal>();
      hooksFor(FILES, (request, ctx) => {
        if (request.action !== "read" || request.offset === 0) return holding(twoChunks)(request, ctx);
        reached.resolve(ctx.signal);
        return new Promise((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason)));
      });
      const caller = new AbortController();
      const response = await download(connectionOf(FILES), {}, caller.signal);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      await take(reader, CONTENT_CHUNK_MAX_BYTES);
      if (leaves === "between ranges") {
        caller.abort();
      } else {
        const taking = reader.read().catch(() => undefined);
        const running = await reached.promise;
        if (leaves === "request") caller.abort();
        else await reader.cancel();
        expect(running.aborted).toBe(true);
        await taking;
      }
      await recorded.promise;
      expect(events).toEqual([expect.objectContaining({ status: "cancelled", errorCode: "QUERY_CANCELLED" })]);
      await untilSlotsAreFree();
    }
  });

  test("ends the call that runs when the browser leaves before the response, the stat's and the first range's", async () => {
    for (const waits of ["stat", "read"] as const) {
      recorded = Promise.withResolvers<void>();
      events.length = 0;
      const reached = Promise.withResolvers<AbortSignal>();
      hooksFor(FILES, (request, ctx) => {
        if (request.action !== waits) return holding(twoChunks)(request, ctx);
        reached.resolve(ctx.signal);
        return new Promise((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason)));
      });
      const caller = new AbortController();
      const answer = download(connectionOf(FILES), {}, caller.signal);
      const running = await reached.promise;
      caller.abort();
      expect(running.aborted).toBe(true);
      expect((await answer).ok).toBe(false);
      await recorded.promise;
      expect(events).toEqual([expect.objectContaining({ status: "cancelled", errorCode: "QUERY_CANCELLED" })]);
      await untilSlotsAreFree();
    }
  });

  test("names the version it reads in its event", async () => {
    hooksFor(FILES, holding(Buffer.from("x")));
    await (await download(connectionOf(FILES), { kind: "kept", version: 'v"1' })).arrayBuffer();
    await recorded.promise;
    expect(events.map(({ statement }) => statement)).toEqual(['"s1"."report" version "v\\"1"']);
  });

  test("keeps its session from the idle sweep between two ranges, and lets it go once it ended", async () => {
    const info = spyOn(logger, "info").mockImplementation(() => undefined);
    try {
      await factory.clearProviderCache();
      hooksFor(FILES, holding(twoChunks));
      const response = await download(connectionOf(FILES));
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      await take(reader, CONTENT_CHUNK_MAX_BYTES);
      expect(await factory.evictIdleProviders(0)).toBe(0);
      await take(reader, 7);
      expect(await factory.evictIdleProviders(0)).toBe(0);
      expect((await reader.read()).done).toBe(true);
      await recorded.promise;
      await untilSlotsAreFree();
      expect(await factory.evictIdleProviders(0)).toBe(1);
    } finally {
      info.mockRestore();
    }
  });

  test("is one of two an account runs at once, another account's among none of them, and a third is refused before the package is called", async () => {
    hooksFor(FILES, holding(twoChunks));
    const open = [await download(connectionOf(FILES)), await download(connectionOf(FILES))];
    const connection = connectionOf(FILES);
    const calls = hooksFor(FILES, holding(twoChunks));
    const third = await download(connection);
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({
      error:
        "2 downloads of this account are running, which is as many as Studio runs at once. Try again when one has ended.",
      code: "OBJECT_DOWNLOAD_REFUSED",
    });
    expect(calls.map(({ name }) => name)).toEqual(["open"]);
    expect(events).toEqual([]);
    // The refused one holds no session: the idle sweep takes its own and leaves the two that run.
    expect(await factory.evictIdleProviders(0)).toBe(1);

    username = "somebody";
    const theirs = await download(connectionOf(FILES));
    expect(theirs.status).toBe(200);
    await theirs.body?.cancel();
    username = "admin";
    // One display name, another person: an account is its principal, not the name it shows.
    identity = { idpSubject: "sub-2", idpIssuer: "https://idp.example" };
    const namesake = await download(connectionOf(FILES));
    expect(namesake.status).toBe(200);
    await namesake.body?.cancel();
    identity = {};

    await open[0]?.body?.cancel();
    await untilSlotsAreFree(1);
    const next = await download(connection);
    expect(next.status).toBe(200);
    await next.body?.cancel();
    await open[1]?.body?.cancel();
    await untilSlotsAreFree();
  });
});

/** Waits, a turn of the event loop at a time, until the account can start `free` downloads. */
async function untilSlotsAreFree(free = 2): Promise<void> {
  const { takeDownloadSlot } = await import("@/lib/api/object-download");
  for (let turn = 0; turn < 200; turn += 1) {
    const taken: (() => void)[] = [];
    try {
      for (let i = 0; i < free; i += 1) taken.push(takeDownloadSlot("admin"));
      return;
    } catch {
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      for (const giveBack of taken) giveBack();
    }
  }
  throw new Error("The download kept its slot.");
}

describe("what is refused before the first byte", () => {
  test("an object over the limit, with its size and the limit, 413; at the limit it is handed over", async () => {
    process.env[LIMIT] = "1500";
    const calls = hooksFor(FILES, holding(randomBytes(1501)));
    const refused = await download(connectionOf(FILES));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({
      error:
        "The object holds 1.47 KB (1,501 bytes), and this server hands over at most 1.46 KB (1,500 bytes). Its administrator can raise OBJECT_DOWNLOAD_MAX_BYTES.",
      code: "OBJECT_DOWNLOAD_REFUSED",
      size: 1501,
      limit: 1500,
    });
    expect(calls.map(({ name }) => name)).toEqual(["open", "stat"]);
    await recorded.promise;
    expect(events).toEqual([expect.objectContaining({ status: "error", errorCode: "OBJECT_DOWNLOAD_REFUSED" })]);

    hooksFor(FILES, holding(randomBytes(1500)));
    const allowed = await download(connectionOf(FILES));
    expect((await allowed.arrayBuffer()).byteLength).toBe(1500);
  });

  test("a download while downloads are off, 403, before any open, and a limit nobody can read, 500, by name", async () => {
    const calls = hooksFor(FILES, holding(Buffer.from("x")));
    process.env[LIMIT] = "0";
    const off = await download(connectionOf(FILES));
    expect(off.status).toBe(403);
    expect(await off.json()).toEqual({
      error: "Downloads are turned off on this server: its administrator set OBJECT_DOWNLOAD_MAX_BYTES to 0.",
      code: "OBJECT_DOWNLOAD_REFUSED",
    });
    expect(calls).toEqual([]);

    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const value of ["2GB", "-1", "1.5", "99999999999999999999"]) {
        process.env[LIMIT] = value;
        const unread = await download(connectionOf(FILES));
        expect(unread.status).toBe(500);
        expect(await unread.json()).toMatchObject({
          error: `OBJECT_DOWNLOAD_MAX_BYTES must be a whole number of bytes, or 0 to turn downloads off, got "${value}"`,
        });
      }
    } finally {
      error.mockRestore();
    }
    expect(calls).toEqual([]);
  });

  test("a stat and a download while the limit is not known, 503, before any open", async () => {
    const calls = hooksFor(FILES, holding(Buffer.from("x")));
    const connection = connectionOf(FILES);
    const remove = useStoredSettings("unread");
    try {
      for (const action of ["stat", "download"]) {
        const unknown = await post({ connection, path: PATH, kind: "file", action });
        expect(unknown.status).toBe(503);
        expect(await unknown.json()).toEqual({
          error: unknownSettingSentence(LIMIT, "unread"),
          code: "SETTINGS_UNKNOWN",
        });
      }
    } finally {
      remove();
    }
    expect(calls).toEqual([]);
    expect(events).toEqual([]);
  });

  test("a kind without content, a kind the model does not state, a version of a kind without versions and a package that hands over none, 400, not-sent", async () => {
    const calls = hooksFor(FILES, holding(Buffer.from("x")));
    const connection = connectionOf(FILES);
    for (const kind of ["plain", "table"]) {
      for (const action of ["stat", "download"]) {
        const answer = await post({ connection, path: PATH, kind, action });
        expect(answer.status).toBe(400);
        expect(await answer.json()).toEqual({
          error: `${FILES} hands over no content for kind "${kind}"`,
          outcome: "not-sent",
        });
      }
    }
    const version = await download(connection, { version: "v1" });
    expect(version.status).toBe(400);
    expect(await version.json()).toMatchObject({ outcome: "not-sent" });
    expect(calls.map(({ name }) => name)).toEqual(["open"]);

    const bare = hooksFor(BARE, holding(Buffer.from("x")));
    const refused = await download(connectionOf(BARE));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: "This connection's provider package does not offer objects.content, so Studio opened nothing.",
      code: "FACET_NOT_OFFERED",
      outcome: "not-sent",
    });
    expect(bare).toEqual([]);
  });

  test("a body that names no action, or a version no contract carries, 400, before any open", async () => {
    const calls = hooksFor(FILES, holding(Buffer.from("x")));
    const connection = connectionOf(FILES);
    for (const [more, sentence] of [
      [{ action: undefined }, '"action" must be "stat" or "download"'],
      [{ action: "delete" }, '"action" must be "stat" or "download"'],
      [{ version: "" }, '"version" must be a text of 1 to 1024 characters'],
      [{ version: "x".repeat(1025) }, '"version" must be a text of 1 to 1024 characters'],
      [{ version: 3 }, '"version" must be a text of 1 to 1024 characters'],
      [{ path: [] }, '"path" must name an object, and an empty path names none'],
    ] as const) {
      const answer = await download(connection, more);
      expect(answer.status).toBe(400);
      expect(await answer.json()).toEqual({ error: sentence });
    }
    expect(calls).toEqual([]);
  });

  test("a request without a sign-in, 401, before its body is read, and one for a connection nobody holds as the source route refuses it", async () => {
    const calls = hooksFor(FILES, holding(Buffer.from("x")));
    username = undefined;
    expect((await download(connectionOf(FILES))).status).toBe(401);
    username = "admin";
    const sourceRoute = await import("@/app/api/db/objects/source/route");
    const body = { connectionId: "seed:none", path: PATH, kind: "file", action: "download" };
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const ours = await post(body);
      const theirs = await sourceRoute.POST(
        new Request("http://localhost:3000/api/db/objects/source", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }) as never,
      );
      expect(ours.status).toBe(theirs.status);
      expect(ours.status).toBeGreaterThanOrEqual(400);
      expect(await ours.json()).toEqual(await theirs.json());
    } finally {
      warn.mockRestore();
    }
    expect(calls).toEqual([]);
  });

  test("a first range the engine refuses, as an error the page can show and one event", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(FILES, (request, ctx) => {
        if (request.action === "stat") return holding(twoChunks)(request, ctx);
        throw new Error("the key may not be used");
      });
      const answer = await download(connectionOf(FILES));
      expect(answer.status).toBe(500);
      // This package is granted no words of its own.
      expect(JSON.stringify(await answer.json())).not.toContain("the key may not be used");
      hooksFor(FILES, (request, ctx) =>
        request.action === "stat" ? holding(twoChunks)(request, ctx) : { bytes: Buffer.from("x") },
      );
      const defect = await download(connectionOf(FILES));
      expect(defect.status).toBe(500);
      expect(JSON.stringify(await defect.json())).toContain(PACKAGE_DEFECT_PREFIX);
      hooksFor(FILES, (request, ctx) =>
        request.action === "stat" ? holding(twoChunks)(request, ctx) : { changed: true },
      );
      const replaced = await download(connectionOf(FILES));
      expect(replaced.status).toBe(409);
      expect(await replaced.json()).toMatchObject({ code: "OBJECT_CHANGED" });
      await untilSlotsAreFree();
      expect(events.map(({ status }) => status)).toEqual(["error", "error", "error"]);
    } finally {
      error.mockRestore();
    }
  });
});

describe("a stat", () => {
  test("answers a limit an administrator saved a moment ago", async () => {
    const settings = await import("@/app/api/admin/settings/route");
    const connection = connectionOf(FILES);
    hooksFor(FILES, holding(Buffer.from("abc")));
    const environment = { store: process.env.STORAGE_PROVIDER, secret: process.env.JWT_SECRET };
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.JWT_SECRET = randomUUID();
    const store = new FakeSettingsStore();
    installStoredSettings(createStoredSettings({ open: async () => store }));
    try {
      const body = JSON.stringify({ baseVersion: 0, set: { [LIMIT]: "5" } });
      const save = await settings.POST(new Request("http://localhost/api/admin/settings", { method: "POST", body }));
      expect(save.status).toBe(200);
      const stat = await post({ connection, path: PATH, kind: "file", action: "stat" });
      expect(await stat.json()).toMatchObject({ size: 3, maxBytes: 5 });
    } finally {
      installStoredSettings(null);
      for (const [name, value] of [
        ["STORAGE_PROVIDER", environment.store],
        ["JWT_SECRET", environment.secret],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("answers the stored limit, and the environment's before it", async () => {
    const connection = connectionOf(FILES);
    hooksFor(FILES, holding(Buffer.from("abc")));
    const stat = async () => await (await post({ connection, path: PATH, kind: "file", action: "stat" })).json();
    const remove = useStoredSettings({ OBJECT_DOWNLOAD_MAX_BYTES: "7" });
    try {
      expect(await stat()).toMatchObject({ maxBytes: 7 });
      process.env[LIMIT] = "5";
      expect(await stat()).toMatchObject({ maxBytes: 5 });
    } finally {
      remove();
    }
  });

  test("answers the file a download would hand over and the limit, records nothing, and keeps the revision", async () => {
    process.env[LIMIT] = "0";
    const calls = hooksFor(FILES, holding(Buffer.from("abc"), "a/b.txt", "text/plain"));
    const answer = await post({
      connection: connectionOf(FILES),
      path: PATH,
      kind: "kept",
      action: "stat",
      version: " v ",
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ size: 3, fileName: "a_b.txt", mediaType: "text/plain", maxBytes: 0 });
    expect(calls.at(-1)?.request).toEqual({ action: "stat", path: PATH, kind: "kept", version: " v " });
    expect(events).toEqual([]);
  });

  test("an object whose bytes are not handed over says why, by the record's grant of the package's words, and refuses the download, 409", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const [engine, told] of [
        [FILES, PACKAGE_SENTENCE_WITHHELD],
        [WORDS, "It is archived; restore it first."],
      ] as const) {
        hooksFor(engine, () => ({ unavailable: "It is archived; restore it first." }));
        const connection = connectionOf(engine);
        const stated = await post({ connection, path: PATH, kind: "file", action: "stat" });
        expect([stated.status, await stated.json()]).toEqual([200, { unavailable: told }]);
        const refused = await download(connection);
        expect([refused.status, await refused.json()]).toEqual([
          409,
          { error: told, code: "OBJECT_CONTENT_UNAVAILABLE" },
        ]);
      }
    } finally {
      warn.mockRestore();
    }
  });
});
