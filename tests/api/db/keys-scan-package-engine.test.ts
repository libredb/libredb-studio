/**
 * `POST /api/db/keys/scan` on an engine an admitted provider package serves, through the real `resolveServedConnection`,
 * the provider factory's real editor cache, the real host core and the real key scan facade:
 * a package that offers `objects.keyScan` is walked on the record's editor session, its request held before the call by
 * the checks a legacy walk of its declared shape meets, in the legacy route's sentences, and its page by the host
 * core's `checkKeyScanAnswer`; the page's skipped reason and read outcome sentences reach the client as the record
 * grants the engine its words, and so does the package's own error; each page is recorded as one key-scan query event;
 * a package that offers no key scan is refused by the record's offer before any open, and a session whose open withdrew
 * the facet by the session's offer. A package stating an opaque cursor is handed back the cursor it answered byte for
 * byte, and a cursor outside the SDK's opaque spelling is refused in the route's words before the call and by the
 * answer check after it. A package whose walk states levels is handed the level it was asked for and its level page
 * reaches the client with its folders, held to its level by the answer check; a package that states none is refused the
 * level in the route's words before the call. A package whose walk names a numbered database is handed the number a
 * request names, on the stored connection's own session, and its page's total and clustered flag reach the client; a
 * package whose walk names none is refused one before any call, whatever its container levels.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets, and every planted value is
 * generated at run time. Only `@/lib/auth` is mocked; the query event sink's `recordQueryEvent` is spied on where a case
 * reads the events, since outside governance the real one records nothing. Paths are built with `path.join` by the
 * fixture, no file mode, link or line ending is read, and nothing awaits a timer, so every platform reaches the same
 * step.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  type CallRefusal,
  callRefusalSentence,
  KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH,
  type KeyScanRequest,
  type OpenContext,
} from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import {
  PACKAGE_SENTENCE_WITHHELD,
  PROVIDER_TEXT_WITHHELD,
  withheldErrorMessage,
} from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { buildQueryEvent } from "@/lib/query-events/build";
import * as querySink from "@/lib/query-events/sink";
import type { QueryEventInput } from "@/lib/query-events/types";
import { parseResponseJSON } from "../../helpers/mock-next";
import { admitSessionPackages, setHooks } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));

const route = await import("@/app/api/db/keys/scan/route");
const factory = await import("@/lib/db/factory");

/** A walk of pages of up to 50 keys under a `/` separator, a decimal cursor, a prefix pattern and no total. */
const SHAPE = Object.freeze({
  defaultCount: 20,
  maxCount: 50,
  separator: "/",
  cursor: "decimal",
  pattern: "prefix",
  totalScope: "none",
} as const);

/** No container level and one kind only the key browser enumerates: names no engine of Studio's. */
const WALK_MODEL: ObjectModel = {
  containerLevels: [],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "entry",
      role: "config",
      label: "Entry",
      labelPlural: "Entries",
      enumeratedBy: "key-browser",
      machineNames: null,
    },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  keyScan: SHAPE,
};

/** One container level, whose containers a numbered walk names by number. */
const ONE_LEVEL = [{ id: "catalog", label: "Store", labelPlural: "Stores" }] as const;

/** A walk of one numbered database by a glob pattern, its total the database's count, its count a hint. */
const NUMBERED_SHAPE = Object.freeze({
  defaultCount: 20,
  maxCount: 50,
  separator: ":",
  cursor: "decimal",
  pattern: "glob",
  totalScope: "database",
  database: "numbered",
  count: "hint",
} as const);

/**
 * A package offering the key scan, granted no words; one granted its words; one offering only the tree; one whose walk
 * states an opaque cursor; one whose opaque walk also answers one level at a time; one whose level walk names the kind
 * whose tree rows are its first segment; one whose walk names a numbered database; one whose model states a container
 * level and whose walk names no database.
 */
const WALK = "acmewalkroute";
const WORDS = "acmewalkwords";
const TREE = "acmewalktree";
const OPAQUE = "acmewalkopaque";
const LEVELS = "acmewalklevels";
const ROOTED = "acmewalkrooted";
const NUMBERED = "acmewalknumbered";
const UNNUMBERED = "acmewalkunnumbered";
const walking = {
  offered: ["objects.keyScan"],
  edit: (engine: Record<string, unknown>) => (engine.objects = structuredClone(WALK_MODEL) as never),
};
const providers = scratchDirectory("studio-keys-scan-package-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      { name: "acme-walk-route", engine: WALK, ...walking },
      { name: "acme-walk-words", engine: WORDS, ...walking },
      {
        name: "acme-walk-opaque",
        engine: OPAQUE,
        offered: ["objects.keyScan"],
        edit: (engine: Record<string, unknown>) =>
          (engine.objects = { ...structuredClone(WALK_MODEL), keyScan: { ...SHAPE, cursor: "opaque" } } as never),
      },
      {
        name: "acme-walk-levels",
        engine: LEVELS,
        offered: ["objects.keyScan"],
        edit: (engine: Record<string, unknown>) =>
          (engine.objects = {
            ...structuredClone(WALK_MODEL),
            keyScan: { ...SHAPE, cursor: "opaque", levels: true },
          } as never),
      },
      {
        name: "acme-walk-rooted",
        engine: ROOTED,
        offered: ["objects.keyScan"],
        edit: (engine: Record<string, unknown>) => {
          const model = structuredClone(WALK_MODEL);
          engine.objects = {
            ...model,
            objectKinds: [
              ...model.objectKinds,
              { ...model.objectKinds[0], id: "shelf", label: "Shelf", labelPlural: "Shelves", enumeratedBy: null },
            ],
            keyScan: { ...SHAPE, levels: { rootKind: "shelf" } },
          } as never;
        },
      },
      {
        name: "acme-walk-numbered",
        engine: NUMBERED,
        offered: ["objects.keyScan"],
        edit: (engine: Record<string, unknown>) =>
          (engine.objects = {
            ...structuredClone(WALK_MODEL),
            containerLevels: structuredClone(ONE_LEVEL),
            keyScan: NUMBERED_SHAPE,
          } as never),
      },
      {
        name: "acme-walk-unnumbered",
        engine: UNNUMBERED,
        offered: ["objects.keyScan"],
        edit: (engine: Record<string, unknown>) =>
          (engine.objects = {
            ...structuredClone(WALK_MODEL),
            containerLevels: structuredClone(ONE_LEVEL),
            keyScan: { ...NUMBERED_SHAPE, database: undefined },
          } as never),
      },
      {
        name: "acme-walk-tree",
        engine: TREE,
        offered: ["objects.tree"],
        edit: (engine: Record<string, unknown>) => {
          const { keyScan: _shape, ...model } = structuredClone(WALK_MODEL);
          engine.objects = model as never;
        },
      },
    ],
    { [WORDS]: { ownWords: "scrubbed" } },
  );
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/** The status a code-only package's open failure is answered with, as the tree routes answer it. */
const STATUS_OF_OPEN_FAILURE = 503;

/** What one package's hooks saw, by call name. */
interface Seen {
  readonly calls: { name: string; args: unknown[] }[];
}

/** A page of two keys under `prefix`, with a descriptor of one. */
function pageOf(prefix: string): Record<string, unknown> {
  return { keys: [`${prefix}a`, `${prefix}b`], cursor: "0", types: { [`${prefix}a`]: "retained" }, total: 0 };
}

/** Hooks for `engine`'s package that open a fresh handle, close, and answer each key scan with `keyScan`. */
function hooksFor(
  engine: string,
  options: { open?: () => Promise<unknown>; keyScan?: (request: KeyScanRequest) => Promise<unknown> } = {},
): Seen {
  const seen: Seen = { calls: [] };
  const push =
    (name: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      seen.calls.push({ name, args });
      return answer(...args);
    };
  setHooks(engine, {
    open: push("open", options.open ?? (() => Promise.resolve({ handle: { session: randomUUID() } }))),
    close: push("close", () => Promise.resolve()),
    keyScan: push("keyScan", (_handle, request) =>
      (options.keyScan ?? ((asked: KeyScanRequest) => Promise.resolve(pageOf(asked.pattern ?? ""))))(
        request as KeyScanRequest,
      ),
    ),
  });
  return seen;
}

/** The names of the calls `seen` recorded. */
const names = (seen: Seen) => seen.calls.map(({ name }) => name);

/** The key scan requests `seen` recorded. */
const asked = (seen: Seen) =>
  seen.calls.filter(({ name }) => name === "keyScan").map(({ args }) => args[1] as KeyScanRequest);

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string): Record<string, unknown> {
  return { id: `conn-${randomUUID()}`, name: "Walk", type: engine, host: "walk.local", password: randomUUID() };
}

/** The status and body the route answers for `body`, under `signal` when given. */
async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  const response = await route.POST(
    new Request("http://localhost:3000/api/db/keys/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<unknown>(response) };
}

describe("POST /api/db/keys/scan on a provider package's engine", () => {
  test("a package engine that offers the key scan is walked, and one that does not is refused before any open", async () => {
    const connection = connectionOf(WALK);
    const seen = hooksFor(WALK);
    const prefix = `${randomUUID()}/`;

    // The page is answered as given, keys, descriptors, cursor and total, on the editor session opened once.
    expect(await post({ connection, pattern: prefix, count: 2 })).toEqual({ status: 200, body: pageOf(prefix) });
    expect(await post({ connection, cursor: "7" })).toEqual({ status: 200, body: pageOf("") });
    expect(names(seen).filter((name) => name === "open")).toEqual(["open"]);
    // The request reaches the package as the walk's fields alone: an absent count reads the shape's default.
    expect(asked(seen)).toEqual([
      { cursor: "0", pattern: prefix, count: 2 },
      { cursor: "7", count: SHAPE.defaultCount },
    ]);
    // Each walk carries the socket egress service core handed the session's open.
    const [openCtx] = seen.calls.filter(({ name }) => name === "open").map(({ args }) => args[0] as OpenContext);
    const service = openCtx?.socketEgress;
    expect(service).toBeDefined();
    const walked = seen.calls.filter(({ name }) => name === "keyScan").map(({ args }) => args[2] as CallContext);
    expect(walked.map((ctx) => ctx.socketEgress)).toEqual([service, service]);
    // The walk runs on the editor's session, which the editor cache holds.
    expect(factory.getProviderCacheStats().connections).toContain(connection.id as string);

    // An open failure is answered not-sent.
    const failing = connectionOf(WALK);
    hooksFor(WALK, { open: () => Promise.reject(new Error(randomUUID())) });
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const refused = await post({ connection: failing });
      expect(refused.body).toMatchObject({ outcome: "not-sent" });
      expect((refused.body as { error: string }).error).toMatch(
        /^The provider package's open failed \(.+\); the server's log holds its words\.$/,
      );
      expect(refused.status).toBe(STATUS_OF_OPEN_FAILURE);
    } finally {
      error.mockRestore();
    }

    // A package that offers no key scan is refused by its record's offer before any open, in today's sentence.
    const tree = hooksFor(TREE);
    expect(await post({ connection: connectionOf(TREE), pattern: prefix })).toEqual({
      status: 400,
      body: expect.objectContaining({
        error: "This connection's engine offers no key scan in this LibreDB Studio, so Studio opened nothing.",
        code: "FACET_NOT_OFFERED",
        outcome: "not-sent",
      }),
    });
    expect(names(tree)).toEqual([]);

    // A session whose open withdrew the facet is refused by the session's offer after the open, never as a 500.
    const withdrawn = connectionOf(WALK);
    const narrowed = hooksFor(WALK, {
      open: () =>
        Promise.resolve({
          handle: { session: randomUUID() },
          refine: { calls: { objects: { keyScan: "not-offered" } } },
        }),
    });
    const answer = await post({ connection: withdrawn, pattern: prefix });
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ code: "FACET_NOT_OFFERED", outcome: "not-sent" });
    expect(names(narrowed)).toEqual(["open"]);
  });

  test("a walk whose request leaves while the package walks answers the leave, and the package's failure afterwards is logged by its kind and code alone", async () => {
    const secret = randomUUID();
    const reached = Promise.withResolvers<void>();
    const walking = Promise.withResolvers<never>();
    hooksFor(WALK, {
      keyScan: () => {
        reached.resolve();
        return walking.promise;
      },
    });
    const line = "A key scan Studio stopped waiting for failed afterwards";
    const warned: unknown[][] = [];
    const logged = Promise.withResolvers<void>();
    const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
      warned.push(args);
      if (args[0] === line) logged.resolve();
    });
    try {
      const leaving = new AbortController();
      const posting = post({ connection: connectionOf(WALK), pattern: "a/" }, leaving.signal);
      await reached.promise;
      leaving.abort(new Error("the reader closed the tab"));
      expect((await posting).status).toBe(499);

      walking.reject(new Error(secret));
      await logged.promise;
      expect(warned.filter(([text]) => text === line)).toEqual([
        [line, { route: "api/db/keys/scan", kind: "internal", code: "INTERNAL_ERROR" }],
      ]);
      expect(JSON.stringify(warned)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });

  test("a package walk's request is refused before the call by the checks a legacy walk of its shape meets", async () => {
    const connection = connectionOf(WALK);
    const seen = hooksFor(WALK);
    const refusals: [Record<string, unknown>, string][] = [
      [
        { count: SHAPE.maxCount + 1 },
        `"count" must be at most ${SHAPE.maxCount}, which is the batch size this engine declares`,
      ],
      [{ count: 0 }, '"count" must be a positive integer'],
      [{ cursor: "x1" }, '"cursor" must be a decimal cursor the previous page answered with'],
      [{ pattern: "" }, '"pattern" must be a non-empty string'],
      [
        { database: 1 },
        `${WALK} walks one key space and declares no database level: "database" names the numbered database to walk, and this engine has none to name`,
      ],
      [
        { level: true },
        `${WALK} declares no folder listing: its walk pages keys only, so "level" has nothing to ask for`,
      ],
    ];
    for (const [body, sentence] of refusals) {
      expect([body, await post({ connection, ...body })]).toEqual([body, { status: 400, body: { error: sentence } }]);
    }
    // The session is opened at most once, and the package's hook is never called.
    expect(names(seen)).toEqual(["open"]);
  });

  test("a package stating an opaque cursor is handed back the cursor it answered, byte for byte", async () => {
    const connection = connectionOf(OPAQUE);
    const prefix = `${randomUUID()}/`;
    const written = `k:${Buffer.from(randomUUID()).toString("base64url")}:`;
    const longest = written.padEnd(KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH, "h");
    const seen = hooksFor(OPAQUE, {
      keyScan: (request) => Promise.resolve({ ...pageOf(prefix), cursor: request.cursor === "0" ? longest : "0" }),
    });

    // The first page's cursor reaches the client as the package answered it.
    const first = await post({ connection, pattern: prefix, count: 2 });
    expect(first.status).toBe(200);
    const cursor = (first.body as { cursor: string }).cursor;
    expect(cursor).toBe(longest);
    // Sent back as it came, it reaches the package byte for byte, and the walk ends at "0".
    expect(await post({ connection, cursor, pattern: prefix, count: 2 })).toEqual({
      status: 200,
      body: pageOf(prefix),
    });
    expect(asked(seen).map((request) => request.cursor)).toEqual(["0", longest]);
  });

  test("an opaque package's page records its cursor in the key-scan event's statement, and capture keeps none of it where no register row reviewed the package's grammar", async () => {
    const events = spyOn(querySink, "recordQueryEvent").mockImplementation(() => undefined);
    try {
      const connection = connectionOf(OPAQUE);
      const prefix = `${randomUUID()}/`;
      const cursor = `k:${Buffer.from(randomUUID()).toString("base64url")}:h`;
      hooksFor(OPAQUE);
      expect((await post({ connection, cursor, pattern: prefix, count: 2 })).status).toBe(200);
      const [input] = events.mock.calls.map(([event]) => event as QueryEventInput);
      expect(input?.statement).toBe(`SCAN ${cursor} MATCH ${prefix} COUNT 2`);
      // Read as the builder reads it under a governed connection, in each mode that keeps a statement: the planted
      // package's record holds no grammar a register row reviewed, so no mode keeps the cursor.
      const recorded = input as QueryEventInput;
      const governed: QueryEventInput = {
        ...recorded,
        principal: { ...recorded.principal, subject: "admin" },
        connection: { ...recorded.connection, id: "seed:walk", accessLevel: "read" },
      };
      for (const statementCapture of ["redacted", "full"] as const) {
        const row = buildQueryEvent(
          governed,
          { statementCapture, maxStatementBytes: 65_536 },
          { studioInstance: "studio" },
        );
        expect([statementCapture, row.statement, row.statement_fingerprint]).toEqual([statementCapture, null, null]);
      }
    } finally {
      events.mockRestore();
    }
  });

  test("an opaque cursor over the bound or outside the allowed characters is refused in both directions", async () => {
    const connection = connectionOf(OPAQUE);
    const prefix = `${randomUUID()}/`;
    const seen = hooksFor(OPAQUE);
    const inadmissible = ["a".repeat(KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH + 1), "k: :n", "k:\u202e:n"];

    // A request's cursor is refused in the route's own words before the call: not a host defect.
    for (const cursor of inadmissible) {
      expect(await post({ connection, cursor, pattern: prefix })).toEqual({
        status: 400,
        body: { error: '"cursor" must be the cursor the previous page answered with' },
      });
    }
    expect(names(seen)).toEqual(["open"]);

    // A page's cursor is refused by the answer check, the package's defect, its page never reaching the client.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const cursor of inadmissible) {
        hooksFor(OPAQUE, { keyScan: async () => ({ ...pageOf(prefix), cursor }) });
        const defect = await post({ connection: connectionOf(OPAQUE), pattern: prefix });
        expect(defect).toEqual({
          status: 500,
          body: expect.objectContaining({
            error: `${PACKAGE_DEFECT_PREFIX} it broke the rule key-scan-answer-unreadable; the server's log names where.`,
          }),
        });
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a package's page is checked, and its sentences reach the client as its record grants them", async () => {
    const prefix = `${randomUUID()}/`;
    const reason = `skipped ${randomUUID()}`;
    const endReason = `ended ${randomUUID()}`;
    const loss = `lost ${randomUUID()}`;
    const sentenced = (secret: string) => ({
      ...pageOf(prefix),
      skipped: { count: 3, reason },
      readOutcome: { scope: "incomplete", endReason: `${endReason} ${secret}`, provenLoss: [loss] },
    });

    // A code-only package's sentences are Studio's sentence, each logged once; keys, counts and the scope are kept.
    const codeOnly = connectionOf(WALK);
    hooksFor(WALK, { keyScan: async () => sentenced(randomUUID()) });
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    let withheld: { status: number; body: unknown };
    try {
      withheld = await post({ connection: codeOnly, pattern: prefix });
      expect(
        warn.mock.calls.filter(([message]) => message === "A provider package's answer gave a reason"),
      ).toHaveLength(3);
    } finally {
      warn.mockRestore();
    }
    expect(withheld).toEqual({
      status: 200,
      body: {
        ...pageOf(prefix),
        skipped: { count: 3, reason: PACKAGE_SENTENCE_WITHHELD },
        readOutcome: {
          scope: "incomplete",
          endReason: PACKAGE_SENTENCE_WITHHELD,
          provenLoss: [PACKAGE_SENTENCE_WITHHELD],
        },
      },
    });

    // A granted package's sentences pass through core's scrub, which withholds one holding the connection's password.
    const granted = connectionOf(WORDS);
    hooksFor(WORDS, { keyScan: async () => sentenced(granted.password as string) });
    const scrubbed = await post({ connection: granted, pattern: prefix });
    expect(scrubbed).toEqual({
      status: 200,
      body: {
        ...pageOf(prefix),
        skipped: { count: 3, reason },
        readOutcome: { scope: "incomplete", endReason: PROVIDER_TEXT_WITHHELD, provenLoss: [loss] },
      },
    });
    expect(JSON.stringify(scrubbed.body)).not.toContain(granted.password as string);

    // A page past the answer check is the package's defect, its rule named, its pointer only under a words grant,
    // logged once.
    const refusal: CallRefusal = { rule: "key-scan-answer-unreadable", pointer: "/cursor" };
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [WALK, WORDS]) {
        error.mockClear();
        hooksFor(engine, { keyScan: async () => ({ ...pageOf(prefix), cursor: "x" }) });
        const defect = await post({ connection: connectionOf(engine), pattern: prefix });
        expect([engine, defect.status]).toEqual([engine, 500]);
        expect((defect.body as { error: string }).error).toBe(
          engine === WORDS
            ? `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(refusal)}`
            : `${PACKAGE_DEFECT_PREFIX} it broke the rule key-scan-answer-unreadable; the server's log names where.`,
        );
        const defects = error.mock.calls.filter(([line]) => line === "A provider package's key scan failed");
        expect(defects).toHaveLength(1);
        expect(error).toHaveBeenCalledTimes(1);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a package's own key scan error is answered as Studio's sentence naming its code where no row grants its words, through core's scrub where one does, and logged once", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [WALK, WORDS]) {
        error.mockClear();
        const connection = connectionOf(engine);
        const own = `the walk broke ${randomUUID()}`;
        hooksFor(engine, { keyScan: () => Promise.reject(new Error(own)) });
        const failed = await post({ connection });
        expect([engine, failed.status]).toEqual([engine, 500]);
        const answered = (failed.body as { error: string }).error;
        if (engine === WORDS) expect(answered).toBe(own);
        else {
          expect(answered).toMatch(
            /^The provider package's key scan failed \(.+\); the server's log holds its words\.$/,
          );
          expect(answered).not.toContain(own);
        }
        expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's key scan failed"]);

        // Words holding the connection's credential are withheld by core's scrub even where the record grants them.
        const holding = `the walk broke for ${connection.password as string}`;
        hooksFor(engine, { keyScan: () => Promise.reject(new Error(holding)) });
        const scrubbed = await post({ connection });
        expect([engine, scrubbed.status]).toEqual([engine, 500]);
        expect(JSON.stringify(scrubbed.body)).not.toContain(connection.password as string);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("each package page is recorded as one key-scan query event with the keys it answered as its row count, and a failure's credential is withheld from its event", async () => {
    const events = spyOn(querySink, "recordQueryEvent").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const recorded = () => events.mock.calls.map(([input]) => input as QueryEventInput);
    try {
      const connection = connectionOf(WALK);
      const prefix = `${randomUUID()}/`;
      hooksFor(WALK, {
        keyScan: (request) =>
          Promise.resolve(
            request.cursor === "0" ? pageOf(prefix) : { keys: [`${prefix}z`], cursor: "0", types: {}, total: 0 },
          ),
      });
      expect((await post({ connection, pattern: prefix, count: 2 })).status).toBe(200);
      expect((await post({ connection, cursor: "2", pattern: prefix, count: 2 })).status).toBe(200);
      expect(recorded()).toEqual([
        expect.objectContaining({
          source: "key-scan",
          connection: { id: connection.id, name: connection.name, engine: WALK, accessLevel: null },
          statement: `SCAN 0 MATCH ${prefix} COUNT 2`,
          statementType: "OTHER",
          status: "success",
          rowCount: 2,
        }),
        expect.objectContaining({
          source: "key-scan",
          statement: `SCAN 2 MATCH ${prefix} COUNT 2`,
          status: "success",
          rowCount: 1,
        }),
      ]);

      // A failure whose words hold the connection's credential is recorded with the withheld sentence, never the words.
      events.mockClear();
      hooksFor(WALK, {
        keyScan: () => Promise.reject(new Error(`the walk broke for ${connection.password as string}`)),
      });
      expect((await post({ connection })).status).toBe(500);
      expect(recorded()).toEqual([
        expect.objectContaining({ source: "key-scan", status: "error", errorMessage: withheldErrorMessage("Error") }),
      ]);
      expect(JSON.stringify(recorded())).not.toContain(connection.password as string);
    } finally {
      events.mockRestore();
      error.mockRestore();
    }
  });

  test("a package stating levels serves a level page, its folders beside its keys, and is handed the level it was asked for", async () => {
    const connection = connectionOf(LEVELS);
    const prefix = `${randomUUID()}/`;
    const resumed = `after:${randomUUID()}`.replaceAll("-", "_");
    const levelPage = (cursor: string) => ({
      keys: [`${prefix}a`, prefix],
      prefixes: [`${prefix}b/`, `${prefix}a/`],
      types: { [`${prefix}a`]: "variable" },
      cursor,
      total: 0,
    });
    const seen = hooksFor(LEVELS, {
      keyScan: (request) => Promise.resolve(levelPage(request.cursor === "0" ? resumed : "0")),
    });

    // The page reaches the client with its folders, and its cursor, posted back, reaches the package as it came.
    expect(await post({ connection, level: true, pattern: prefix, count: 4 })).toEqual({
      status: 200,
      body: levelPage(resumed),
    });
    expect(await post({ connection, level: true, pattern: prefix, count: 4, cursor: resumed })).toEqual({
      status: 200,
      body: levelPage("0"),
    });
    expect(asked(seen)).toEqual([
      { cursor: "0", pattern: prefix, count: 4, level: true },
      { cursor: resumed, pattern: prefix, count: 4, level: true },
    ]);
    // A level other than the literal true is refused in the route's words before the call.
    expect(await post({ connection, level: "true", pattern: prefix })).toEqual({
      status: 400,
      body: { error: '"level" must be true, or absent for a walk of keys only' },
    });
    expect(asked(seen)).toHaveLength(2);
  });

  test("a level is forwarded to a package whose shape names its level walk's root kind", async () => {
    const connection = connectionOf(ROOTED);
    const prefix = `${randomUUID()}/`;
    const page = { keys: [`${prefix}a`], prefixes: [`${prefix}b/`], types: {}, cursor: "0", total: 0 };
    const seen = hooksFor(ROOTED, { keyScan: () => Promise.resolve(page) });

    expect(await post({ connection, level: true, pattern: prefix, count: 4 })).toEqual({ status: 200, body: page });
    expect(asked(seen)).toEqual([{ cursor: "0", pattern: prefix, count: 4, level: true }]);
  });

  test("a level page that leaves its level is refused as the package's defect, and a package stating no levels is still refused the level before any call", async () => {
    const prefix = `${randomUUID()}/`;
    const outside: Record<string, unknown>[] = [
      // A key one level too deep.
      { keys: [`${prefix}b/c`], prefixes: [] },
      // A folder two levels deep.
      { keys: [], prefixes: [`${prefix}b/c/`] },
      // A folder twice.
      { keys: [], prefixes: [`${prefix}b/`, `${prefix}b/`] },
      // More keys and folders together than the page was asked for.
      { keys: [`${prefix}a`, `${prefix}c`], prefixes: [`${prefix}b/`] },
      // No folders at all.
      { keys: [`${prefix}a`] },
    ];
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const page of outside) {
        hooksFor(LEVELS, { keyScan: async () => ({ cursor: "0", types: {}, total: 0, ...page }) });
        expect([
          page,
          await post({ connection: connectionOf(LEVELS), level: true, pattern: prefix, count: 2 }),
        ]).toEqual([
          page,
          {
            status: 500,
            body: expect.objectContaining({
              error: `${PACKAGE_DEFECT_PREFIX} it broke the rule key-scan-answer-unreadable; the server's log names where.`,
            }),
          },
        ]);
      }
    } finally {
      error.mockRestore();
    }
    // A package whose walk states no levels is refused the level before any call, in the route's words.
    const plain = hooksFor(WALK);
    expect(await post({ connection: connectionOf(WALK), level: true, pattern: prefix })).toEqual({
      status: 400,
      body: {
        error: `${WALK} declares no folder listing: its walk pages keys only, so "level" has nothing to ask for`,
      },
    });
    expect(asked(plain)).toEqual([]);
  });

  test("a package whose walk names a numbered database is handed the database a request names, and its total and clustered flag reach the client", async () => {
    const connection = connectionOf(NUMBERED);
    const key = randomUUID();
    const page = { keys: [`app:${key}`, "app:b", "app:c"], cursor: "17", types: {}, total: 42, clustered: true };
    const seen = hooksFor(NUMBERED, { keyScan: () => Promise.resolve(page) });

    // A glob pattern is trimmed, the number reaches the package as the request named it, and a page past the count
    // under the shape's count hint reaches the client whole, its total and its clustered flag with it.
    expect(await post({ connection, pattern: " app:* ", count: 2, database: 3 })).toEqual({ status: 200, body: page });
    expect(await post({ connection, database: 0 })).toEqual({ status: 200, body: page });
    expect(asked(seen)).toEqual([
      { cursor: "0", pattern: "app:*", count: 2, database: 3 },
      { cursor: "0", count: NUMBERED_SHAPE.defaultCount, database: 0 },
    ]);
    // A number that is no database is refused in the route's words before any call.
    expect(await post({ connection, database: -1 })).toEqual({
      status: 400,
      body: { error: '"database" must be a non-negative integer' },
    });
    expect(asked(seen)).toHaveLength(2);
  });

  test("a request that names no database sends the package no database member", async () => {
    const connection = connectionOf(NUMBERED);
    const seen = hooksFor(NUMBERED, {
      keyScan: () => Promise.resolve({ keys: [], cursor: "0", types: {}, total: 0 }),
    });

    expect(await post({ connection, pattern: "app:*" })).toEqual({
      status: 200,
      body: { keys: [], cursor: "0", types: {}, total: 0 },
    });
    const [request] = asked(seen);
    expect(request).toEqual({ cursor: "0", pattern: "app:*", count: NUMBERED_SHAPE.defaultCount });
    expect(Object.hasOwn(request as object, "database")).toBe(false);
  });

  test("a package whose walk names no database is still refused one before any call", async () => {
    // Its model states a container level, so only the walk's own shape says no number is taken.
    const connection = connectionOf(UNNUMBERED);
    const seen = hooksFor(UNNUMBERED);
    expect(await post({ connection, database: 1 })).toEqual({
      status: 400,
      body: {
        error: `${UNNUMBERED} walks one key space and declares no database level: "database" names the numbered database to walk, and this engine has none to name`,
      },
    });
    expect(asked(seen)).toEqual([]);
  });

  test("the walk runs on the stored connection's own session, whatever database the request names", async () => {
    const stored = String(Math.floor(Math.random() * 100) + 5);
    const connection = { ...connectionOf(NUMBERED), database: stored };
    const seen = hooksFor(NUMBERED, {
      keyScan: () => Promise.resolve({ keys: [], cursor: "0", types: {}, total: 7 }),
    });

    expect((await post({ connection, database: 3 })).status).toBe(200);
    expect((await post({ connection, database: 4 })).status).toBe(200);
    expect((await post({ connection })).status).toBe(200);
    // One session, opened once with the connection's own database; each number travels on its request alone.
    const opens = seen.calls.filter(({ name }) => name === "open").map(({ args }) => args[0] as OpenContext);
    expect(opens).toHaveLength(1);
    expect(opens[0]?.connection.database).toBe(stored);
    expect(asked(seen).map((request) => request.database)).toEqual([3, 4, undefined]);
  });

  test("a walk without level on a package stating levels sends no level key", async () => {
    const prefix = `${randomUUID()}/`;
    const seen = hooksFor(LEVELS);
    expect(await post({ connection: connectionOf(LEVELS), pattern: prefix, count: 2 })).toEqual({
      status: 200,
      body: pageOf(prefix),
    });
    const [request] = asked(seen);
    expect(request).toEqual({ cursor: "0", pattern: prefix, count: 2 });
    expect(Object.hasOwn(request as object, "level")).toBe(false);
  });
});
