/**
 * `POST /api/db/objects/edit-plan` and `POST /api/db/objects/edit-apply` on an engine an admitted provider package
 * serves, through the real `resolveServedConnection`, the provider factory's real editor cache, the real host core and
 * the real object edit facade (src/lib/api/object-edit-session.ts): a package that offers `objects.edit` plans an edit
 * of one part and applies it on the record's editor session, and Studio decides everything the package does not
 * answer. The plan's identity is Studio's, written from the request and the connection the request resolved; the seal
 * names the connection's server, the Studio session that built the plan and the text the plan read; read-only mode, the
 * two text bounds and the record's offer refuse before the package is opened or called; the apply compares the part's
 * current text with the sealed one before it sends anything, holds the acknowledgement of every consequence and the
 * audit's decision event before the apply call, and answers every outcome the package answers with Studio's duration.
 * A package's words reach the client as its record grants them, and an answer off its form is refused by the host.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets, and every planted value is
 * generated at run time. Only `@/lib/auth` is mocked, its session read from a variable a case may change. Paths are
 * built with `path.join` by the fixture, no file mode, link or line ending is read, and nothing awaits a timer, so
 * every platform reaches the same step. The one case of a real deadline waits on the route's answer alone, which the
 * deadline ends, and settles the package's late answer with a plain value after it.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  EDIT_CHARACTER_LIMIT,
  EDIT_PLAN_EXECUTABLE_LIMIT,
  type EditPlanAnswer,
  type EditRequest,
} from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { digestPreimage, mintPlanToken, verifyPlanToken } from "@/lib/api/object-edit-plan-token";
import { CURRENT_UNREAD_REFUSAL, READ_ONLY_EDIT_REFUSAL } from "@/lib/api/object-edit-session";
import { isObjectEditBuildResponseShape } from "@/lib/api/object-edit-wire";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { type AuditEvent, getServerAuditBuffer } from "@/lib/audit";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { PACKAGE_SENTENCE_WITHHELD } from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { SeedConnectionError } from "@/lib/seed/resolve-connection";
import type { ObjectEditPlan } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import * as admission from "@/lib/query-events/admission";
import * as querySink from "@/lib/query-events/sink";
import type { QueryEventInput } from "@/lib/query-events/types";
import { parseResponseJSON } from "../../../helpers/mock-next";
import { admitSessionPackages, setHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

/** The Studio session the guard answers; a case that posts as another session sets it and restores it. */
const studio: { session: { role: string; username: string; idpSubject?: string; iat: number } } = {
  session: { role: "admin", username: "admin", iat: 1_700_000_000 },
};

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => studio.session),
  readSession: mock(async () => ({ kind: "authenticated", session: studio.session })),
}));

const planRoute = await import("@/app/api/db/objects/edit-plan/route");
const applyRoute = await import("@/app/api/db/objects/edit-apply/route");
const factory = await import("@/lib/db/factory");

/** One object kind of the model below: its source may be edited where `editable`. */
function kindOf(id: string, editable: boolean): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "config",
    label: id,
    labelPlural: `${id}s`,
    sourceLanguage: "plaintext",
    ...(editable ? { acceptsSourceEdits: true as const } : {}),
    enumeratedBy: null,
    machineNames: null,
  };
}

/** No container level, one kind whose source may be edited and one whose source may not. Names no engine of Studio's. */
const EDIT_MODEL: ObjectModel = {
  containerLevels: [],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [kindOf("entry", true), kindOf("note", false)],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
};

/** A package offering the object edit, granted no words; the same granted its words; one offering the source read alone. */
const EDIT = "acmeeditroute";
const WORDS = "acmeeditwords";
const NONE = "acmeeditnone";
const modelled = { edit: (engine: Record<string, unknown>) => (engine.objects = structuredClone(EDIT_MODEL) as never) };
const editing = { offered: ["objects.source", "objects.edit"], ...modelled };
const providers = scratchDirectory("studio-edit-package-");
let records: Map<string, EngineRecord>;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  records = await admitSessionPackages(
    providers,
    [
      { name: "acme-edit-route", engine: EDIT, ...editing },
      { name: "acme-edit-words", engine: WORDS, ...editing },
      { name: "acme-edit-none", engine: NONE, offered: ["objects.source"], ...modelled },
    ],
    { [WORDS]: { ownWords: "scrubbed" } },
  );
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/** What one package's hooks saw, by call name. */
interface Seen {
  readonly calls: { name: string; args: unknown[] }[];
}

/** The names of the calls `seen` recorded. */
const names = (seen: Seen) => seen.calls.map(({ name }) => name);

/** The edit requests `seen` recorded. */
const asked = (seen: Seen) =>
  seen.calls.filter(({ name }) => name === "edit").map(({ args }) => args[1] as EditRequest);

/** A plan of `text` as a package answers it: a command whose payload is the reader's whole text, over `preimage`. */
function planOf(text: string, preimage: string): EditPlanAnswer {
  return {
    built: true,
    strategy: "replace-in-place-command",
    unit: {
      medium: "command",
      name: "PUT",
      arguments: ["entry"],
      payload: { text, language: "plaintext", segments: [{ from: "user", start: 0, end: text.length }] },
      payloadLabel: "value",
    },
    session: [],
    revision: { check: "compared", token: `rev-${randomUUID()}`, basis: "the value's digest", scope: "server" },
    consequences: [],
    preimage: { text: preimage, language: "plaintext" },
  };
}

/** Hooks for `engine`'s package that open a fresh handle, close, and answer each edit request with `edit`. */
function hooksFor(
  engine: string,
  edit: (request: EditRequest) => Promise<unknown>,
  open: () => Promise<unknown> = () => Promise.resolve({ handle: { session: randomUUID() } }),
): Seen {
  const seen: Seen = { calls: [] };
  const push =
    (name: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      seen.calls.push({ name, args });
      return answer(...args);
    };
  setHooks(engine, {
    open: push("open", open),
    close: push("close", () => Promise.resolve()),
    edit: push("edit", (_handle, request) => edit(request as EditRequest)),
  });
  return seen;
}

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `conn-${randomUUID()}`,
    name: "Edit",
    type: engine,
    host: "edit.local",
    database: "one",
    password: randomUUID(),
    ...fields,
  };
}

/** The status and body `route` answers for `body`. */
async function post(
  route: { POST: (request: never) => Promise<Response> },
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  const response = await route.POST(
    new Request("http://localhost:3000/api/db/objects/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<unknown>(response) };
}

/** The plan request of `text` for the entry `key` on `connection`. */
const planBody = (connection: Record<string, unknown>, key: string, text: string) => ({
  connection,
  path: [key],
  kind: "entry",
  partId: "value",
  text,
});

/** A built plan's response. */
interface Built {
  readonly built: true;
  readonly plan: ObjectEditPlan;
  readonly preimage: { readonly text: string; readonly language: string };
  readonly planToken: string;
}

describe("POST /api/db/objects/edit-plan on a provider package's engine", () => {
  test("a planted package's object plans, and the plan's identity is Studio's", async () => {
    const connection = connectionOf(EDIT);
    const key = `key-${randomUUID()}`;
    const text = `value ${randomUUID()}`;
    const preimage = `stored ${randomUUID()}`;
    const answer = planOf(text, preimage);
    const seen = hooksFor(EDIT, async () => answer);

    const planned = await post(planRoute, planBody(connection, key, text));
    expect(planned.status).toBe(200);
    expect(isObjectEditBuildResponseShape(planned.body)).toBe(true);
    const { plan, preimage: answered, planToken } = planned.body as Built;
    // The package's unit, pins, revision and consequences; Studio's version, id, time, engine, address and server.
    const { built: _built, preimage: _preimage, ...sent } = answer as Extract<EditPlanAnswer, { built: true }>;
    const fingerprint = await connectionFingerprint(
      connection as never,
      (records.get(EDIT) as EngineRecord).connection.fingerprintFields,
    );
    expect(plan as unknown).toEqual({
      planVersion: 1,
      planId: expect.any(String),
      issuedAt: expect.any(String),
      connectionFingerprint: fingerprint,
      type: EDIT,
      path: [key],
      kind: "entry",
      partId: "value",
      ...sent,
    });
    expect(JSON.stringify(answer)).not.toContain(plan.planId);
    expect(answered).toEqual({ text: preimage, language: "plaintext" });

    // The package was asked for the reader's text of the part, on the editor's session opened once.
    expect(names(seen)).toEqual(["open", "edit"]);
    expect(asked(seen)).toEqual([{ action: "plan", path: [key], kind: "entry", partId: "value", text }]);
    expect(factory.getProviderCacheStats().connections).toContain(connection.id as string);

    // The seal names the server, the session that built the plan and the text the plan read.
    const session = { username: "admin" };
    expect(await verifyPlanToken(planToken, plan, { fingerprint, session, preimage: "sealed" })).toEqual({
      valid: true,
      preimage: await digestPreimage(preimage),
    });
  });

  test("a plan whose request leaves while the package plans answers the leave, and the package's failure afterwards is logged by its kind and code alone", async () => {
    const connection = connectionOf(EDIT);
    const secret = randomUUID();
    const reached = Promise.withResolvers<void>();
    const planning = Promise.withResolvers<never>();
    hooksFor(EDIT, () => {
      reached.resolve();
      return planning.promise;
    });
    const warned: unknown[][] = [];
    const logged = Promise.withResolvers<void>();
    const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
      warned.push(args);
      if (args[0] === "An object edit call Studio stopped waiting for failed afterwards") logged.resolve();
    });
    try {
      const leaving = new AbortController();
      const posting = post(planRoute, planBody(connection, `key-${randomUUID()}`, "text"), leaving.signal);
      await reached.promise;
      leaving.abort(new Error("the reader closed the tab"));
      const left = await posting;
      expect(left.status).toBe(499);

      planning.reject(new Error(secret));
      await logged.promise;
      expect(
        warned.filter(([line]) => line === "An object edit call Studio stopped waiting for failed afterwards"),
      ).toEqual([
        [
          "An object edit call Studio stopped waiting for failed afterwards",
          { route: "api/db/objects/edit-plan", action: "plan", kind: "internal", code: "INTERNAL_ERROR" },
        ],
      ]);
      expect(JSON.stringify(warned)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });

  test("a package that does not offer the edit is refused by the record before any open, on both routes", async () => {
    // A plan sealed on an engine that offers the edit, posted to the apply route on one that does not.
    const built = await sealedPlan(EDIT, connectionOf(EDIT));
    const seen = hooksFor(NONE, async () => planOf("x", "y"));
    const connection = connectionOf(NONE);
    expect(await post(planRoute, planBody(connection, "k", "text"))).toEqual({
      status: 400,
      body: expect.objectContaining({
        error: "This connection's engine offers no object edit plan in this LibreDB Studio, so Studio opened nothing.",
        code: "FACET_NOT_OFFERED",
        outcome: "not-sent",
      }),
    });
    expect(await post(applyRoute, applyBody(connection, built))).toEqual({
      status: 400,
      body: expect.objectContaining({
        error: "This connection's engine offers no object edit in this LibreDB Studio, so Studio opened nothing.",
        code: "FACET_NOT_OFFERED",
        outcome: "not-sent",
      }),
    });
    expect(names(seen)).toEqual([]);
  });

  test("read-only mode refuses the plan before the package is opened or called", async () => {
    const seen = hooksFor(EDIT, async (request) => planOf((request as { text: string }).text, "stored"));
    const refused = await post(planRoute, planBody(connectionOf(EDIT, { readOnly: true }), "k", "text"));
    expect(refused).toEqual({ status: 200, body: { built: false, refusal: READ_ONLY_EDIT_REFUSAL } });
    expect(isObjectEditBuildResponseShape(refused.body)).toBe(true);
    expect(names(seen)).toEqual([]);

    // The control: the same post without the mode reaches the package.
    expect((await post(planRoute, planBody(connectionOf(EDIT), "k", "text"))).status).toBe(200);
    expect(names(seen)).toEqual(["open", "edit"]);
  });

  test("a text past the edit bound is 413 before any open", async () => {
    const seen = hooksFor(EDIT, async () => planOf("x", "y"));
    const text = "x".repeat(EDIT_CHARACTER_LIMIT + 1);
    expect(await post(planRoute, planBody(connectionOf(EDIT), "k", text))).toEqual({
      status: 413,
      body: { error: `this edit is ${text.length} characters and this route carries at most ${EDIT_CHARACTER_LIMIT}` },
    });
    expect(names(seen)).toEqual([]);
  });

  test("a plan past the executable bound is the package's defect, and no token is minted", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const wrap = "w".repeat(EDIT_PLAN_EXECUTABLE_LIMIT);
      hooksFor(EDIT, async (request) => {
        const { text } = request as { text: string };
        return {
          ...planOf(text, "stored"),
          unit: {
            medium: "statement",
            steps: [
              {
                text: `${wrap}${text}`,
                language: "plaintext",
                segments: [
                  { from: "provider", text: wrap },
                  { from: "user", start: 0, end: text.length },
                ],
              },
            ],
          },
        };
      });
      const defect = await post(planRoute, planBody(connectionOf(EDIT), "k", "text"));
      expect(defect.status).toBe(500);
      expect((defect.body as { error: string }).error).toStartWith(PACKAGE_DEFECT_PREFIX);
      expect((defect.body as { error: string }).error).toContain("edit-answer-unreadable");
      expect(JSON.stringify(defect.body)).not.toContain("planToken");
    } finally {
      error.mockRestore();
    }
  });

  test("a plan answer off its form is refused by the host, and no token is minted", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // A package that writes the plan's address itself, a member Studio writes, and one whose payload is not the
      // reader's text.
      const offForm: ((text: string) => unknown)[] = [
        (text) => ({ ...planOf(text, "stored"), path: ["elsewhere"] }),
        (text) => planOf(`${text} and more`, "stored"),
        (text) => ({
          ...planOf(text, "stored"),
          preimage: { text: "cut", language: "plaintext", truncated: { limit: 3, reason: "cut" } },
        }),
      ];
      for (const answer of offForm) {
        const seen = hooksFor(EDIT, async (request) => answer((request as { text: string }).text));
        const defect = await post(planRoute, planBody(connectionOf(EDIT), "k", "text"));
        expect(defect.status).toBe(500);
        expect((defect.body as { error: string }).error).toBe(
          `${PACKAGE_DEFECT_PREFIX} it broke the rule edit-answer-unreadable; the server's log names where.`,
        );
        expect(names(seen)).toEqual(["open", "edit"]);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a build refusal reaches the client as the record grants the package its words", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [EDIT, WORDS]) {
        const own = `the text names another entry ${randomUUID()}`;
        const refusal = { refusal: "identity", sentence: own, code: "E42", hint: own, at: { within: "none" } };
        hooksFor(engine, async () => ({ built: false, refusal }));
        const answered = await post(planRoute, planBody(connectionOf(engine), "k", "text"));
        expect([engine, answered]).toEqual([
          engine,
          {
            status: 200,
            body: {
              built: false,
              refusal:
                engine === WORDS
                  ? refusal
                  : {
                      refusal: "identity",
                      sentence: PACKAGE_SENTENCE_WITHHELD,
                      hint: PACKAGE_SENTENCE_WITHHELD,
                      at: { within: "none" },
                    },
            },
          },
        ]);
        expect(isObjectEditBuildResponseShape(answered.body)).toBe(true);
      }
    } finally {
      warn.mockRestore();
    }
  });

  test("a package's own error on a plan is answered as its record grants, and logged once", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [EDIT, WORDS]) {
        error.mockClear();
        const own = `the plan broke ${randomUUID()}`;
        hooksFor(engine, () => Promise.reject(new Error(own)));
        const failed = await post(planRoute, planBody(connectionOf(engine), "k", "text"));
        expect([engine, failed.status]).toEqual([engine, 500]);
        const answered = (failed.body as { error: string }).error;
        if (engine === WORDS) expect(answered).toBe(own);
        else {
          expect(answered).toMatch(
            /^The provider package's object edit plan failed \(.+\); the server's log holds its words\.$/,
          );
          expect(answered).not.toContain(own);
        }
        expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's object edit plan failed"]);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a kind the session's model does not state editable is refused in the route's words", async () => {
    const seen = hooksFor(EDIT, async () => planOf("x", "y"));
    const displayName = (records.get(EDIT) as EngineRecord).displayName;
    expect(await post(planRoute, { ...planBody(connectionOf(EDIT), "k", "text"), kind: "note" })).toEqual({
      status: 400,
      body: expect.objectContaining({
        error: `${displayName} does not apply an edited definition for the kind "note"`,
      }),
    });
    expect(names(seen)).toEqual(["open"]);
  });
});

/** The object edit events the audit ring holds, oldest first. */
const editEvents = (): AuditEvent[] =>
  getServerAuditBuffer()
    .getAll()
    .filter((event) => event.type === "object_edit");

/**
 * `connection` under a new id: the same server by the fingerprint, which frames no id, and a new key of the editor
 * cache, so a case that asserts the package was not opened sees an open the route would make.
 */
const reopened = (connection: Record<string, unknown>) => ({ ...connection, id: `conn-${randomUUID()}` });

/** A sealed plan of `engine`'s entry on `connection`, over `preimage`, as the plan route answers it. */
async function sealedPlan(
  engine: string,
  connection: Record<string, unknown>,
  options: { readonly preimage?: string; readonly consequences?: unknown[] } = {},
): Promise<Built & { readonly text: string; readonly stored: string }> {
  const text = `value ${randomUUID()}`;
  const stored = options.preimage ?? `stored ${randomUUID()}`;
  hooksFor(engine, async () => ({ ...planOf(text, stored), consequences: options.consequences ?? [] }));
  const planned = await post(planRoute, planBody(connection, `key-${randomUUID()}`, text));
  if (planned.status !== 200) throw new Error(`the plan was not built: ${JSON.stringify(planned.body)}`);
  return { ...(planned.body as Built), text, stored };
}

/**
 * Hooks for `engine`'s package past its plan: the current read answers `current`, the part's text as it was read at
 * the plan unless a case says otherwise, and the apply answers `apply`, applied unless a case says otherwise.
 */
function applyHooks(
  engine: string,
  stored: string,
  options: { current?: () => Promise<unknown>; apply?: (request: EditRequest) => Promise<unknown> } = {},
): Seen {
  return hooksFor(engine, (request) => {
    if (request.action === "current") {
      return (options.current ?? (async () => ({ current: { text: stored, language: "plaintext" } })))();
    }
    if (request.action === "apply") {
      return (options.apply ?? (async () => ({ outcome: "applied", revision: request.revision })))(request);
    }
    throw new Error("a plan is not asked past the plan");
  });
}

/** The apply body of `built` on `connection`. */
const applyBody = (connection: Record<string, unknown>, built: Built, extra: Record<string, unknown> = {}) => ({
  connection,
  plan: built.plan,
  planToken: built.planToken,
  ...extra,
});

describe("POST /api/db/objects/edit-apply on a provider package's engine", () => {
  test("a planted package's plan applies, and the package is handed the sealed plan and never the text", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    getServerAuditBuffer().clear();
    const seen = applyHooks(EDIT, built.stored);

    const applied = await post(applyRoute, applyBody(connection, built));
    expect(applied).toEqual({
      status: 200,
      body: { outcome: "applied", revision: built.plan.revision, duration: expect.any(Number) },
    });
    const { plan } = built;
    const address = { path: plan.path, kind: plan.kind, partId: plan.partId };
    // The part's current text first, then the sealed plan, which carries no text of the reader's beside its unit.
    expect(asked(seen)).toEqual([
      { action: "current", ...address },
      {
        action: "apply",
        ...address,
        strategy: plan.strategy,
        unit: plan.unit,
        session: plan.session,
        revision: plan.revision,
        consequences: plan.consequences,
      },
    ]);
    expect(Object.keys(asked(seen)[1] as object)).not.toContain("text");
    // The decision event and the outcome event share the plan's id and carry none of its text.
    const events = editEvents();
    expect(events.map(({ action, result, correlationId }) => [action, result, correlationId])).toEqual([
      ["PLAN", "success", plan.planId],
      [plan.strategy, "success", plan.planId],
    ]);
    expect(JSON.stringify(events)).not.toContain(built.text);
  });

  test("read-only mode refuses the apply before the package is opened or called, with one audit event", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    getServerAuditBuffer().clear();
    const events = spyOn(querySink, "recordQueryEvent").mockImplementation(() => undefined);
    try {
      const seen = applyHooks(EDIT, built.stored);
      const refused = await post(applyRoute, applyBody({ ...reopened(connection), readOnly: true }, built));
      expect(refused).toEqual({
        status: 200,
        body: { outcome: "refused", refusal: READ_ONLY_EDIT_REFUSAL, duration: 0 },
      });
      expect(names(seen)).toEqual([]);
      expect(editEvents().map(({ result, reason }) => [result, reason])).toEqual([["failure", "object_edit_refused"]]);
      expect(events).not.toHaveBeenCalled();

      // The control: the same plan and token without the mode reach the package.
      expect((await post(applyRoute, applyBody(connection, built))).status).toBe(200);
      expect(asked(seen).map(({ action }) => action)).toEqual(["current", "apply"]);
    } finally {
      events.mockRestore();
    }
  });

  test("a plan token from another connection is refused", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    getServerAuditBuffer().clear();
    const seen = applyHooks(EDIT, built.stored);
    // The same connection, id included, on another database: another server by the fingerprint.
    expect(await post(applyRoute, applyBody({ ...connection, database: "two" }, built))).toEqual({
      status: 400,
      body: { error: "this preview was built against a different connection", code: "EDIT_PLAN_INVALID" },
    });
    expect(names(seen)).toEqual([]);
    expect(editEvents().map(({ result, reason }) => [result, reason])).toEqual([
      ["failure", "object_edit_plan_invalid"],
    ]);
    expect((await post(applyRoute, applyBody(connection, built))).status).toBe(200);
  });

  test("a plan token from another user is refused", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const seen = applyHooks(EDIT, built.stored);
    const builder = studio.session;
    try {
      for (const other of [
        { ...builder, username: "auditor" },
        { ...builder, idpSubject: randomUUID(), idpIssuer: "https://idp.example.test" },
      ]) {
        studio.session = other;
        expect(await post(applyRoute, applyBody(reopened(connection), built))).toEqual({
          status: 400,
          body: { error: "this preview was built in another Studio session", code: "EDIT_PLAN_INVALID" },
        });
      }
    } finally {
      studio.session = builder;
    }
    expect(names(seen)).toEqual([]);
    expect((await post(applyRoute, applyBody(connection, built))).status).toBe(200);
  });

  test("a plan token for another object is refused", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const seen = applyHooks(EDIT, built.stored);
    for (const moved of [{ path: ["another"] }, { kind: "note" }, { partId: "comment" }]) {
      const body = applyBody(reopened(connection), { ...built, plan: { ...built.plan, ...moved } });
      expect([moved, await post(applyRoute, body)]).toEqual([
        moved,
        {
          status: 400,
          body: { error: "this preview no longer matches the plan it was issued for", code: "EDIT_PLAN_INVALID" },
        },
      ]);
    }
    expect(names(seen)).toEqual([]);
    expect((await post(applyRoute, applyBody(connection, built))).status).toBe(200);
  });

  test("a stale preimage is refused at apply, and the apply is never called", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const moved = `moved ${randomUUID()}`;
    const changed: unknown[] = [
      // Another text, and the text the plan read cut, whose digest Studio cannot hold equal to the sealed one.
      { text: moved, language: "plaintext" },
      { text: built.stored, language: "plaintext", truncated: { limit: built.stored.length, reason: "cut" } },
    ];
    for (const current of changed) {
      getServerAuditBuffer().clear();
      const seen = applyHooks(EDIT, built.stored, { current: async () => ({ current }) });
      expect(await post(applyRoute, applyBody(connection, built))).toEqual({
        status: 200,
        body: {
          outcome: "conflict",
          conflict: "object-changed",
          current:
            (current as { truncated?: unknown }).truncated === undefined
              ? current
              : {
                  ...(current as object),
                  truncated: { limit: built.stored.length, reason: PACKAGE_SENTENCE_WITHHELD },
                },
          duration: expect.any(Number),
        },
      });
      expect(asked(seen).map(({ action }) => action)).toEqual(["current"]);
      expect(editEvents().map(({ result, reason }) => [result, reason])).toEqual([
        ["success", undefined],
        ["failure", "object_edit_conflict"],
      ]);
    }
    // The control: the text the plan read, whole, lets the apply through.
    const seen = applyHooks(EDIT, built.stored);
    expect((await post(applyRoute, applyBody(connection, built))).status).toBe(200);
    expect(asked(seen).map(({ action }) => action)).toEqual(["current", "apply"]);
  });

  test("a current read that fails or is off its form refuses the apply as a guard, and sends nothing", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const current of [
        () => Promise.reject(new Error(randomUUID())),
        async () => ({ current: { text: built.stored } }),
      ]) {
        getServerAuditBuffer().clear();
        const seen = applyHooks(EDIT, built.stored, { current });
        expect(await post(applyRoute, applyBody(connection, built))).toEqual({
          status: 200,
          body: { outcome: "refused", refusal: CURRENT_UNREAD_REFUSAL, duration: expect.any(Number) },
        });
        expect(asked(seen).map(({ action }) => action)).toEqual(["current"]);
        expect(editEvents().map(({ result, reason }) => [result, reason])).toEqual([
          ["success", undefined],
          ["failure", "object_edit_guard_refused"],
        ]);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a validly sealed plan above the executable bound is refused here too", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const seen = applyHooks(EDIT, built.stored);
    // The bound moving after the mint, simulated as the legacy route's test does: a plan over it, sealed by Studio.
    const over = "o".repeat(EDIT_PLAN_EXECUTABLE_LIMIT + 1);
    const plan: ObjectEditPlan = {
      ...built.plan,
      unit: {
        medium: "statement",
        steps: [{ text: over, language: "plaintext", segments: [{ from: "provider", text: over }] }],
      },
    };
    const planToken = await mintPlanToken(plan, {
      session: { username: "admin" },
      preimage: await digestPreimage(built.stored),
    });
    expect(await post(applyRoute, { connection: reopened(connection), plan, planToken })).toEqual({
      status: 400,
      body: {
        error: `this apply would send ${over.length} characters and this server sends at most ${EDIT_PLAN_EXECUTABLE_LIMIT}`,
      },
    });
    expect(names(seen)).toEqual([]);
  });

  test("an unacknowledged consequence is refused before any open", async () => {
    const connection = connectionOf(EDIT);
    const consequence = { loses: "replaces-whole-container", fact: { source: "KEYS", observed: "entry" } };
    const built = await sealedPlan(EDIT, connection, { consequences: [consequence] });
    const seen = applyHooks(EDIT, built.stored);
    expect(await post(applyRoute, applyBody(reopened(connection), built))).toEqual({
      status: 400,
      body: {
        error:
          "this apply destroys something the plan warned about and the request did not acknowledge: replaces-whole-container",
      },
    });
    expect(names(seen)).toEqual([]);
    const acknowledged = applyBody(connection, built, { acknowledged: ["replaces-whole-container"] });
    expect((await post(applyRoute, acknowledged)).status).toBe(200);
  });

  test("every outcome the package answers reaches the client, with Studio's duration", async () => {
    const connection = connectionOf(WORDS);
    const built = await sealedPlan(WORDS, connection);
    const revision = built.plan.revision;
    const lost = [{ loses: "replaces-whole-container", fact: { source: "KEYS", observed: "entry" } }];
    const outcomes: unknown[] = [
      { outcome: "applied", revision },
      { outcome: "applied-with-collateral", lost, revision },
      { outcome: "applied-elsewhere", undone: false, wrote: "entry" },
      { outcome: "conflict", conflict: "object-changed", current: { text: "moved", language: "plaintext" } },
      { outcome: "conflict", conflict: "engine-refused-concurrent", sentence: "another write won", code: "E1" },
      { outcome: "refused", refusal: { refusal: "definition", sentence: "not a value", at: { within: "none" } } },
      { outcome: "interrupted", committed: "rolled-back", sentence: "the write was undone" },
    ];
    for (const outcome of outcomes) {
      applyHooks(WORDS, built.stored, { apply: async () => outcome });
      const applied = await post(applyRoute, applyBody(connection, built));
      expect(applied).toEqual({ status: 200, body: { ...(outcome as object), duration: expect.any(Number) } });
      expect((applied.body as { duration: number }).duration).toBeGreaterThanOrEqual(0);
    }
  });

  test("an apply answer off its form is interrupted, never trusted", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // A duration is Studio's, and a hybrid of two outcomes is no outcome.
      for (const answer of [
        { outcome: "applied", revision: built.plan.revision, duration: 1 },
        { outcome: "applied", revision: built.plan.revision, undone: true },
      ]) {
        applyHooks(EDIT, built.stored, { apply: async () => answer });
        const applied = await post(applyRoute, applyBody(connection, built));
        expect(applied.status).toBe(200);
        expect(applied.body).toMatchObject({ outcome: "interrupted", committed: "unknown" });
      }
    } finally {
      error.mockRestore();
    }
  });

  test("an apply that throws is interrupted, never a 500, and a caller that leaves does not stop it", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      applyHooks(EDIT, built.stored, { apply: () => Promise.reject(new Error(randomUUID())) });
      const thrown = await post(applyRoute, applyBody(connection, built));
      expect(thrown.status).toBe(200);
      expect(thrown.body).toMatchObject({ outcome: "interrupted", committed: "unknown" });
    } finally {
      error.mockRestore();
    }

    // The caller leaves once the apply has reached the package; the apply's answer is still the one answered.
    const leaving = new AbortController();
    let reached: () => void = () => undefined;
    const atApply = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let finish: (answer: unknown) => void = () => undefined;
    const answered = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    applyHooks(EDIT, built.stored, {
      apply: () => {
        reached();
        return answered;
      },
    });
    const posting = post(applyRoute, applyBody(connection, built), leaving.signal);
    await atApply;
    leaving.abort(new Error("the reader closed the tab"));
    finish({ outcome: "applied", revision: built.plan.revision });
    expect(await posting).toEqual({
      status: 200,
      body: { outcome: "applied", revision: built.plan.revision, duration: expect.any(Number) },
    });
  });

  test("the decision event precedes the apply call, and an unauditable apply never happens", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const seen = applyHooks(EDIT, built.stored);
    const sink = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink is down");
    });
    try {
      expect((await post(applyRoute, applyBody(reopened(connection), built))).status).toBe(500);
    } finally {
      sink.mockRestore();
    }
    // The session was opened for the editability check, and nothing was read or sent.
    expect(names(seen)).toEqual(["open"]);
  });

  test("governance: one object-edit event per apply, and refuse mode answers 503 before the decision event", async () => {
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const events = spyOn(querySink, "recordQueryEvent").mockImplementation(() => undefined);
    const recorded = () => events.mock.calls.map(([input]) => input as QueryEventInput);
    try {
      applyHooks(EDIT, built.stored);
      expect((await post(applyRoute, applyBody(connection, built))).status).toBe(200);
      expect(recorded()).toHaveLength(1);
      expect(recorded()[0]).toMatchObject({
        source: "object-edit",
        status: "success",
        correlationId: built.plan.planId,
        statement: `PUT entry ${built.text}`,
        connection: { id: connection.id, engine: EDIT },
      });

      // A refusal's engine code is recorded only where the record grants the package its words.
      for (const engine of [EDIT, WORDS]) {
        const own = connectionOf(engine);
        const refusedPlan = await sealedPlan(engine, own);
        events.mockClear();
        const refusal = { refusal: "definition", sentence: "not a value", code: "E7", at: { within: "none" } };
        applyHooks(engine, refusedPlan.stored, { apply: async () => ({ outcome: "refused", refusal }) });
        expect((await post(applyRoute, applyBody(own, refusedPlan))).status).toBe(200);
        expect(recorded().map(({ status, errorCode }) => [status, errorCode])).toEqual([
          ["error", engine === WORDS ? "E7" : undefined],
        ]);
      }

      // Refuse mode: 503 before the decision event, one refused event, and nothing read or sent.
      events.mockClear();
      getServerAuditBuffer().clear();
      const gate = spyOn(admission, "admitQueryExecution").mockImplementation(() => {
        throw new SeedConnectionError("Query execution is unavailable", 503, "AUDIT_UNAVAILABLE" as never);
      });
      try {
        const seen = applyHooks(EDIT, built.stored);
        const refused = await post(applyRoute, applyBody(connection, built));
        expect(refused.status).toBe(503);
        expect(refused.body).toMatchObject({ code: "AUDIT_UNAVAILABLE" });
        expect(asked(seen)).toEqual([]);
        expect(editEvents()).toEqual([]);
        expect(recorded().map(({ status, errorCode }) => [status, errorCode])).toEqual([
          ["refused", "AUDIT_UNAVAILABLE"],
        ]);
      } finally {
        gate.mockRestore();
      }
    } finally {
      events.mockRestore();
    }
  });

  test("an apply core refuses before the call answers that nothing was sent, and the package is never called", async () => {
    // The apply's deadline already passed when it starts, and a path one level deeper than the model admits: each is
    // refused by the real edit call before any call, outcome not-sent.
    const beforeTheCall: ((real: HostCore) => HostCore["editCall"])[] = [
      (real) => (session, request, ctx, ports) =>
        real.editCall(session, request, request.action === "apply" ? { ...ctx, deadline: Date.now() - 1 } : ctx, ports),
      (real) => (session, request, ctx, ports) =>
        real.editCall(
          session,
          request.action === "apply" ? { ...request, path: [...request.path, "deeper"] } : request,
          ctx,
          ports,
        ),
    ];
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const events = spyOn(querySink, "recordQueryEvent").mockImplementation(() => undefined);
    try {
      for (const editCall of beforeTheCall) {
        const connection = connectionOf(EDIT);
        const built = await sealedPlan(EDIT, connection);
        getServerAuditBuffer().clear();
        events.mockClear();
        const seen = applyHooks(EDIT, built.stored);
        const answered = await withCore(
          (real) => ({ ...real, editCall: editCall(real) as HostCore["editCall"] }),
          () => post(applyRoute, applyBody(connection, built)),
        );
        expect(answered).toEqual({
          status: 200,
          body: {
            outcome: "refused",
            refusal: {
              refusal: "guard",
              sentence:
                "Studio refused this apply before calling the provider package, so it sent nothing to the database and nothing changed.",
              at: { within: "none" },
            },
            duration: expect.any(Number),
          },
        });
        expect(asked(seen).map(({ action }) => action)).toEqual(["current"]);
        expect(editEvents().map(({ action, result, reason }) => [action, result, reason])).toEqual([
          ["PLAN", "success", undefined],
          [built.plan.strategy, "failure", "object_edit_guard_refused"],
        ]);
        expect(
          events.mock.calls.map(([input]) => [(input as QueryEventInput).status, (input as QueryEventInput).errorCode]),
        ).toEqual([["error", undefined]]);
      }
    } finally {
      events.mockRestore();
      error.mockRestore();
    }

    // The control: an apply the package itself fails was sent, so whether it was applied is unknown.
    const connection = connectionOf(EDIT);
    const built = await sealedPlan(EDIT, connection);
    const failed = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      applyHooks(EDIT, built.stored, { apply: () => Promise.reject(new Error(randomUUID())) });
      expect((await post(applyRoute, applyBody(connection, built))).body).toMatchObject({
        outcome: "interrupted",
        committed: "unknown",
      });
    } finally {
      failed.mockRestore();
    }
  });

  test("an unavailable revision reaches the package's apply without a reason, whatever the record grants", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [EDIT, WORDS]) {
        const connection = connectionOf(engine);
        const text = `value ${randomUUID()}`;
        const stored = `stored ${randomUUID()}`;
        const reason = `no token here ${randomUUID()}`;
        hooksFor(engine, async () => ({ ...planOf(text, stored), revision: { check: "unavailable", reason } }));
        const planned = await post(planRoute, planBody(connection, `key-${randomUUID()}`, text));
        expect([engine, planned.status]).toEqual([engine, 200]);
        const seen = applyHooks(engine, stored, {
          apply: async () => ({ outcome: "applied", revision: { check: "unavailable", reason } }),
        });
        expect((await post(applyRoute, applyBody(connection, planned.body as Built))).status).toBe(200);
        expect([engine, (asked(seen)[1] as { revision: unknown }).revision]).toEqual([
          engine,
          { check: "unavailable" },
        ]);
      }
    } finally {
      warn.mockRestore();
    }
  });

  test("Studio's withheld sentence is never logged as the package's reason", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const connection = connectionOf(EDIT);
      const text = `value ${randomUUID()}`;
      const stored = `stored ${randomUUID()}`;
      const reason = `no token here ${randomUUID()}`;
      hooksFor(EDIT, async () => ({ ...planOf(text, stored), revision: { check: "unavailable", reason } }));
      const planned = await post(planRoute, planBody(connection, `key-${randomUUID()}`, text));
      // The client reads Studio's sentence in the package's place, and the log holds the package's own reason.
      expect((planned.body as Built).plan.revision).toEqual({
        check: "unavailable",
        reason: PACKAGE_SENTENCE_WITHHELD,
      });
      expect(warn.mock.calls).toEqual([
        ["A provider package's answer gave a reason", { route: "api/db/objects/edit-plan", reason }],
      ]);

      // The package answers the revision it was handed.
      applyHooks(EDIT, stored);
      const applied = await post(applyRoute, applyBody(connection, planned.body as Built));
      expect(applied.status).toBe(200);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(PACKAGE_SENTENCE_WITHHELD);
      // The revision it was handed carries no reason, which is not an applied answer's form.
      expect(applied.body).toMatchObject({ outcome: "interrupted", committed: "unknown" });
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  // The route waits for the real deadline: the connection's statement timeout of 1 ms, which the facade reads as its
  // floor, plus the 10 s slack every facade call adds (`EXECUTE_SLACK_MS`), so this case takes about 10 s and states
  // its own bound of 30 s, past bun's 5 s default, for a slow runner.
  test("an apply whose deadline passes is answered as the deadline, end to end", async () => {
    const connection = connectionOf(EDIT, { queryTimeout: 1 });
    const built = await sealedPlan(EDIT, connection);
    getServerAuditBuffer().clear();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    let reached: () => void = () => undefined;
    const atApply = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let finish: (answer: unknown) => void = () => undefined;
    const late = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    try {
      applyHooks(EDIT, built.stored, {
        apply: () => {
          reached();
          return late;
        },
      });
      const answered = await post(applyRoute, applyBody(connection, built));
      await atApply;
      expect(answered).toEqual({
        status: 200,
        body: {
          outcome: "interrupted",
          committed: "unknown",
          sentence:
            "The object edit apply did not answer within the statement timeout of 0.1 seconds and 10 seconds more " +
            "for the engine's own answer, so Studio stopped waiting for it. Whether it was applied is unknown. " +
            "Re-read the object before trying again: a retry would be a second apply.",
          duration: expect.any(Number),
        },
      });
      expect((answered.body as { duration: number }).duration).toBeGreaterThanOrEqual(10_000);
      expect(editEvents().map(({ result, reason }) => [result, reason])).toEqual([
        ["success", undefined],
        ["failure", "object_edit_interrupted"],
      ]);
    } finally {
      // The package's late answer, settled with a plain value once the route answered; the core drops it.
      finish({ outcome: "applied", revision: built.plan.revision });
      error.mockRestore();
    }
  }, 30_000);
});

/** Runs `body` with a core `make` builds around the real one installed, then puts the real one back. */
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
