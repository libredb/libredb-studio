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
 * every platform reaches the same step.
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
import { digestPreimage, verifyPlanToken } from "@/lib/api/object-edit-plan-token";
import { READ_ONLY_EDIT_REFUSAL } from "@/lib/api/object-edit-session";
import { isObjectEditBuildResponseShape } from "@/lib/api/object-edit-wire";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { PACKAGE_SENTENCE_WITHHELD } from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { ObjectEditPlan } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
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
const factory = await import("@/lib/db/factory");

/** One object kind of the model below: its source may be edited where `editable`. */
function kindOf(id: string, editable: boolean): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "config",
    label: id,
    labelPlural: `${id}s`,
    hasSource: true,
    sourceLanguage: "plaintext",
    hasColumns: false,
    acceptsSourceEdits: editable,
    childKinds: [],
    attachedTo: null,
    acceptsRowWrites: false,
    enumeratedBy: null,
    countIsListing: false,
    machineNames: null,
    group: null,
  };
}

/** No container level, one kind whose source may be edited and one whose source may not. Names no engine of Studio's. */
const EDIT_MODEL: ObjectModel = {
  containerLevels: [],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [kindOf("entry", true), kindOf("note", false)],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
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
): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  const response = await route.POST(
    new Request("http://localhost:3000/api/db/objects/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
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

  test("a package that does not offer the edit is refused by the record before any open, on both routes", async () => {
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
