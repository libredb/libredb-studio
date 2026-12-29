/**
 * POST /api/admin/settings/model-test over the real settings service, a store in memory and two real model servers on
 * the loopback address: the one the saved settings name, and the one a draft names. Each refusal is held to its answer,
 * its audit event and to both servers staying unasked, and each test to the key the server received.
 *
 * Only getSession is replaced, spread over the real @/lib/auth. tests/unit/lib/settings/model-test.test.ts holds the
 * result of each answer a server can give.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PROBE_TOOL_NAME } from "@/lib/agent/capability-probe";
import { clearRateLimitState, peekRateLimit } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { validateSettings } from "@/lib/governance/settings";
import { LLMConfigError } from "@/lib/llm/types";
import * as modelReaders from "@/lib/llm/utils/config";
import { sessionPrincipal } from "@/lib/session-principal";
import type { ModelTestAnswer, SettingsRefusal } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import * as modelTest from "@/lib/settings/model-test";
import { SETTINGS_READ_ONLY_SENTENCES } from "@/lib/settings/screen-sentences";
import { createStoredSettings, installedStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { type AnsweringModelServer, refusal, startAnsweringModelServer } from "../../helpers/answering-model-server";
import { captureConsole } from "../../helpers/console-lines";
import { setEgressFlag } from "../../helpers/egress-flag";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { grantedSnapshot } from "../../helpers/governance/granted-snapshot";
import { withKeyFor } from "../../helpers/key-for";
import { changedOutsideStudio } from "../../helpers/settings-record";
import { chatToolCallStream } from "../../isolated/fixtures/agent-transport";

const seconds = () => Math.floor(Date.now() / 1000);
const admin = (signedInAt?: number): realAuth.UserPayload => ({ role: "admin", username: "admin", signedInAt });
const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => admin(seconds()));

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const session = await mockGetSession();
    return session ? { kind: "authenticated", session } : { kind: "anonymous" };
  }),
}));

const { POST } = await import("@/app/api/admin/settings/model-test/route");
const { POST: save } = await import("@/app/api/admin/settings/route");

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const W = "LLM_CONTEXT_WINDOW";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const ROUTE = "http://localhost:3000/api/admin/settings/model-test";
const SIGN_IN_AGAIN = "Nothing was tested: this needs a sign-in from the last 10 minutes.";

type Texts = Readonly<Record<string, string>>;
interface Draft {
  readonly baseVersion?: number;
  readonly set?: Texts;
  readonly unset?: readonly string[];
}
type Event = Partial<Pick<audit.AuditEvent, "action" | "target" | "result" | "settings" | "details" | "reason">>;

const environment = { ...process.env };
let saved: AnsweringModelServer;
let drafted: AnsweringModelServer;
/** The key each request brought, in order, for the server the saved settings name and for the one of a draft. */
let askedSaved: (string | undefined)[];
let askedDrafted: (string | undefined)[];
let toolCall = "";
let store: FakeSettingsStore;
let logged: ReturnType<typeof captureConsole>;
let opened: { mockRestore(): void };

const savedAddress = () => `http://${saved.host}/v1`;
const draftedAddress = () => `http://${drafted.host}/v1`;
const aKey = () => `sk-${randomUUID()}`;

function worksAt(server: AnsweringModelServer, asked: (string | undefined)[]): void {
  server.answer = (response, request) => {
    asked.push(request.headers.authorization?.replace("Bearer ", ""));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(toolCall);
  };
}

beforeAll(async () => {
  [saved, drafted] = await Promise.all([startAnsweringModelServer(), startAnsweringModelServer()]);
  toolCall = await chatToolCallStream(PROBE_TOOL_NAME, '{"acknowledged":true}').text();
});
afterAll(() => Promise.all([saved.stop(), drafted.stop()]));

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  clearRateLimitState();
  mockGetSession.mockImplementation(async () => admin(seconds()));
  store = new FakeSettingsStore();
  installStoredSettings(createStoredSettings({ open: async () => store, waitMs: 40 }));
  opened = spyOn(factory, "getStorageProvider").mockImplementation(
    async () => store as unknown as SealedStorageProvider,
  );
  askedSaved = [];
  askedDrafted = [];
  worksAt(saved, askedSaved);
  worksAt(drafted, askedDrafted);
  audit.getServerAuditBuffer().clear();
  logged = captureConsole();
});

afterEach(() => {
  logged.restore();
  opened.mockRestore();
  installStoredSettings(null);
  resetGovernanceState();
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

/** `body` as a page posts it that shows what is stored now. */
function asShown(body: Draft): string {
  const newest = store.rows.at(-1);
  const values = newest === undefined ? {} : (JSON.parse(newest.document) as SettingsDocument).values;
  return JSON.stringify({ baseVersion: store.rows.length, ...withKeyFor(body, values) });
}

/** Posts a text as it is, and a draft on the version the store is at unless it names another. */
function post(body: string | Draft, signal?: AbortSignal): Promise<Response> {
  const text = typeof body === "string" ? body : asShown(body);
  return POST(new Request(ROUTE, { method: "POST", body: text, signal }));
}

async function setUp(texts: Texts): Promise<void> {
  const response = await save(new Request(ROUTE, { method: "POST", body: asShown({ set: texts }) }));
  expect(response.status, await response.text()).toBe(200);
  audit.getServerAuditBuffer().clear();
}

/** Saves a model with a key typed for its address, and answers the key. */
async function setUpWithKey(): Promise<string> {
  const key = aKey();
  await setUp({ [P]: "custom", [U]: savedAddress(), [M]: "model-a", [K]: key });
  return key;
}

const events = () =>
  audit
    .getServerAuditBuffer()
    .getAll()
    .filter(({ type }) => type === "settings");

/** Posts, and holds the status, the one event, that nothing is cached and that both tables are as they were. */
async function posted<Body>(body: string | Draft, status: number, event: Event): Promise<Body> {
  const before = structuredClone({ rows: store.rows, sealed: store.sealed });
  const seen = events().length;
  const response = await post(body);
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect({ rows: store.rows, sealed: store.sealed }).toEqual(before);
  const [one, ...more] = events().slice(seen);
  expect(more).toEqual([]);
  const { action, target, result, settings, details, reason, user } = one;
  expect({ action, target, result, settings, details, reason, user }).toEqual({
    action: "model-test",
    user: "admin",
    target: `version ${store.rows.length}`,
    result: "failure",
    settings: undefined,
    details: undefined,
    reason: undefined,
    ...event,
  });
  return answer as Body;
}

/** Holds a refusal to its answer and its event, and that no server was asked. */
async function refused(body: string | Draft, status: number, expected: SettingsRefusal, event: Event): Promise<void> {
  expect(await posted<SettingsRefusal>(body, status, event)).toEqual(expected);
  expect([...askedSaved, ...askedDrafted]).toEqual([]);
}

const ready = (settings: string | undefined, event: Event = {}): Event => ({
  result: "success",
  settings,
  details: "ready",
  ...event,
});

/** Tests a draft that works, and holds its event, which names no settings for what is in force. */
async function works(draft: Draft, settings: string | undefined, event: Event = {}): Promise<void> {
  expect(await posted<ModelTestAnswer>(draft, 200, ready(settings, event))).toMatchObject({ result: "ready" });
}

const govern = (aiEnabled: boolean) => {
  process.env.GOVERNANCE_SOURCE = "postgres";
  recordGovernanceSnapshot({
    ...grantedSnapshot([], []),
    settings: validateSettings([{ key: "ai.enabled", value: aiEnabled, updated_at: new Date() }], 1),
  });
};

describe("access", () => {
  test("401 without a session, 403 to a user with its audit line, and neither is cached", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const anonymous = await post({});
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "ada" });
    const user = await post({});
    expect([anonymous.status, user.status]).toEqual([401, 403]);
    for (const response of [anonymous, user]) expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await user.json()).toMatchObject({ code: "ADMIN_REQUIRED" });
    expect(audit.getServerAuditBuffer().getAll()).toContainEqual(
      expect.objectContaining({
        type: "permission_denied",
        target: "POST /api/admin/settings/model-test",
        user: "ada",
        reason: "insufficient_role",
      }),
    );
    expect(events()).toEqual([]);
  });

  test("ai.enabled false answers before the limit, and true lets the test through", async () => {
    process.env.RATE_LIMIT_AI_MAX = "1";
    const mayAsk = () => peekRateLimit("ai", sessionPrincipal(admin())).allowed;
    govern(false);
    const response = await post({});
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "AI_DISABLED" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mayAsk()).toBe(true);
    govern(true);
    process.env[P] = "custom";
    process.env[U] = savedAddress();
    await works({}, undefined, { target: "environment" });
    expect(mayAsk()).toBe(false);
  });

  test("it counts with the questions, and a save after it does not", async () => {
    await setUpWithKey();
    process.env.RATE_LIMIT_AI_MAX = "1";
    await works({}, undefined);
    const second = await post({});
    expect([second.status, second.headers.get("cache-control")]).toEqual([429, "no-store"]);
    await setUp({ [M]: "model-b" });
  });
});

describe("what a draft may be", () => {
  test("a body that is none", async () => {
    const none: SettingsRefusal = { error: "Invalid request body", reason: "settings-invalid", problems: {} };
    const parts = [{ set: [] }, { set: { [M]: 1 } }, { unset: M }, { unset: [1] }];
    const versions = [{}, ...["0", -1, 0.5, null].map((baseVersion) => ({ baseVersion }))];
    const bodies = [...parts.map((part) => ({ baseVersion: 0, ...part })), ...versions].map((body) =>
      JSON.stringify(body),
    );
    for (const body of ["", "null", "[]", ...bodies]) {
      // oxlint-disable-next-line no-await-in-loop -- one request after the other.
      await refused(body, 400, none, { reason: "settings_invalid", target: "version 0" });
    }
  });

  test("a body over 256 KiB, and one of that length", async () => {
    const limit = 256 * 1024;
    const body = (bytes: number) => '{"baseVersion":0}'.padEnd(bytes, " ");
    const error = "The request body is larger than this route reads.";
    const tooLarge: SettingsRefusal = { error, reason: "settings-invalid", problems: {} };
    await refused(body(limit + 1), 413, tooLarge, { reason: "settings_invalid", target: "version 0" });
    expect((await post(body(limit))).status).toBe(200);
  });

  test("on a server that stores no settings", async () => {
    process.env.LIBREDB_STORED_SETTINGS = "false";
    const switchedOff = "settings-switched-off";
    const governance = "settings-governance";
    const local = "settings-local-storage";
    const cases = [
      [switchedOff, () => {}],
      [local, () => (process.env.STORAGE_PROVIDER = "local")],
      [governance, () => govern(true)],
    ] as const;
    installStoredSettings(null);
    for (const [reason, set] of cases) {
      set();
      const expected = { error: SETTINGS_READ_ONLY_SENTENCES[reason], reason };
      // oxlint-disable-next-line no-await-in-loop -- one request after the other.
      await refused({ set: { [M]: "a" } }, 409, expected, {
        reason: "settings_unavailable",
        target: "environment",
        settings: M,
      });
    }
  });

  test("a name of another card, an unknown one and one that is named twice", async () => {
    const problems = {
      [UPLOAD]: "The model test does not take this setting.",
      LIBREDB_MCP_URL: "The model test does not take this setting.",
      NOT_A_SETTING: "The model test does not take this setting.",
      [M]: "Set this setting or clear it, not both.",
    };
    await refused(
      { set: { [UPLOAD]: "5", LIBREDB_MCP_URL: "x", NOT_A_SETTING: "x", [M]: "a" }, unset: [M] },
      400,
      { error: "Nothing was tested: some values cannot be used.", reason: "settings-invalid", problems },
      { reason: "settings_invalid", settings: `${UPLOAD}, LIBREDB_MCP_URL, ${M}, 1 unknown name` },
    );
  });

  test("a value the page does not take, or that a reader refuses", async () => {
    const error = "Nothing was tested: some values cannot be used.";
    const link = "Studio does not send questions to a link-local address.";
    await refused(
      { set: { [U]: "http://169.254.169.254/v1", [P]: "custom" } },
      400,
      { error, reason: "settings-invalid", problems: { [U]: link } },
      { reason: "settings_invalid", settings: `${U}, ${P}` },
    );
    const effort = "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the gemini provider.";
    await refused(
      { set: { LLM_MODEL_EFFORT: "low" } },
      400,
      { error, reason: "settings-invalid", problems: { LLM_MODEL_EFFORT: effort } },
      { reason: "settings_invalid", settings: "LLM_MODEL_EFFORT" },
    );
  });

  test("a value whose reader quotes a hidden one, which the answer does not show", async () => {
    process.env[M] = `https://ada:${randomUUID()}@h.test/x`;
    // As src/lib/agent/model-adapter.ts words it.
    const reader = spyOn(modelReaders, "validModelEffort").mockImplementation(({ modelEffort, model }) => {
      if (modelEffort === undefined) return undefined;
      throw new LLMConfigError(`LLM_MODEL_EFFORT "${modelEffort}" was refused for the model "${model}" (openai).`);
    });
    try {
      const hidden = `Studio cannot use the value of ${M}, and does not show it, because it may hold a password or a key.`;
      await refused(
        { set: { [P]: "openai", LLM_MODEL_EFFORT: "low" } },
        400,
        {
          error: "Nothing was tested: some values cannot be used.",
          reason: "settings-invalid",
          problems: { LLM_MODEL_EFFORT: hidden },
        },
        { reason: "settings_invalid", settings: `${P}, LLM_MODEL_EFFORT` },
      );
    } finally {
      reader.mockRestore();
    }
  });

  test("over a record that is not in force, and over a store that never answered", async () => {
    const change = { set: { [M]: "model-b" } };
    store.failWith(new Error("down"));
    await refused(
      change,
      503,
      { error: "Nothing was tested: the settings store did not answer.", reason: "settings-store-unavailable" },
      { reason: "settings_unavailable", target: "version unknown", settings: M },
    );
    store.failWith(null);
    await setUpWithKey();
    store.rows = [changedOutsideStudio(store.rows[0], "model-a", "model-z")];
    installStoredSettings(createStoredSettings({ open: async () => store }));
    await refused(
      change,
      409,
      {
        error: "Nothing was tested: the stored settings are not in force. Decide about them first.",
        reason: "settings-record-refused",
      },
      { reason: "settings_record_refused", target: "version unknown", settings: M },
    );
  });
});

describe("control 3.52: a test is made on the version the person saw", () => {
  const conflict = (version: number): SettingsRefusal => ({
    error: `Nothing was tested: the stored settings are at version ${version} now.`,
    reason: "settings-conflict",
    version,
  });

  test("an older and a later version reach no server, whatever the draft is", async () => {
    await setUpWithKey();
    await setUp({ [M]: "model-b" });
    const drafts: [Draft, string | undefined][] = [
      [{}, undefined],
      [{ set: { [K]: aKey() } }, K],
      [{ set: { [U]: draftedAddress() } }, U],
      [{ set: { [U]: draftedAddress(), [K]: aKey() } }, `${U}, ${K}`],
      // The version comes before what is wrong with the draft.
      [{ set: { [UPLOAD]: "5" } }, UPLOAD],
    ];
    for (const baseVersion of [0, 1, 3]) {
      for (const [draft, settings] of drafts) {
        clearRateLimitState();
        // oxlint-disable-next-line no-await-in-loop -- one request after the other.
        await refused({ ...draft, baseVersion }, 409, conflict(2), { reason: "settings_conflict", settings });
      }
    }
  });

  test("a key typed for one address does not go to the one another administrator saved meanwhile", async () => {
    await setUp({ [P]: "custom", [U]: savedAddress(), [M]: "model-a" });
    const typed = aKey();
    const seen = { baseVersion: 1, set: { [K]: typed } };
    await setUp({ [U]: draftedAddress() });
    await refused(seen, 409, conflict(2), { reason: "settings_conflict", settings: K });
    await works({ ...seen, baseVersion: 2 }, K);
    expect(askedDrafted).toEqual([typed]);
  });

  test("a save through another server on the store is read once, and tested", async () => {
    await setUpWithKey();
    const here = installedStoredSettings();
    const beside = createStoredSettings({ open: async () => store });
    installStoredSettings(beside);
    await beside.readNow();
    const key = aKey();
    await setUp({ [U]: draftedAddress(), [M]: "model-b", [K]: key });
    installStoredSettings(here);
    const reads = store.reads;
    await works({ baseVersion: 2 }, undefined);
    expect([store.reads - reads, askedDrafted, askedSaved]).toEqual([1, [key], []]);
    // On the version this server is at, the store is not read again.
    await works({ baseVersion: 2, set: { [M]: "model-c" } }, M);
    expect([store.reads - reads, askedDrafted]).toEqual([1, [key, key]]);
  });

  test("a store that does not answer that read leaves nothing tested", async () => {
    await setUpWithKey();
    store.failWith(new Error("down"));
    for (const draft of [{}, { set: { [K]: aKey() } }]) {
      // oxlint-disable-next-line no-await-in-loop -- one request after the other.
      await refused(
        { ...draft, baseVersion: 2 },
        503,
        { error: "Nothing was tested: the settings store did not answer.", reason: "settings-store-unavailable" },
        { reason: "settings_unavailable", settings: "set" in draft ? K : undefined },
      );
    }
  });

  test("a server that stores no settings is at 0, and a version of a store is not its", async () => {
    installStoredSettings(null);
    Object.assign(process.env, { [P]: "custom", [U]: savedAddress(), LIBREDB_STORED_SETTINGS: "false" });
    const reason = "settings-switched-off";
    await refused(
      { baseVersion: 1 },
      409,
      { error: SETTINGS_READ_ONLY_SENTENCES[reason], reason },
      { reason: "settings_unavailable", target: "environment" },
    );
    await works({ baseVersion: 0 }, undefined, { target: "environment" });
  });

  test("a store that never answered is at no version Studio knows", async () => {
    store.failWith(new Error("down"));
    await refused(
      { baseVersion: 1 },
      503,
      { error: "Nothing was tested: the settings store did not answer.", reason: "settings-store-unavailable" },
      { reason: "settings_unavailable", target: "version unknown" },
    );
  });

  test("over a record that is not in force the version is the newest in the store", async () => {
    await setUpWithKey();
    await setUp({ [M]: "model-b" });
    store.rows = [store.rows[0], changedOutsideStudio(store.rows[1], "model-b", "model-z")];
    installStoredSettings(createStoredSettings({ open: async () => store }));
    const event = { target: "version unknown", settings: M };
    const draft = { set: { [M]: "model-c" } };
    await refused({ ...draft, baseVersion: 1 }, 409, conflict(2), { ...event, reason: "settings_conflict" });
    await refused(
      { ...draft, baseVersion: 2 },
      409,
      {
        error: "Nothing was tested: the stored settings are not in force. Decide about them first.",
        reason: "settings-record-refused",
      },
      { ...event, reason: "settings_record_refused" },
    );
  });
});

describe("control 3.52: a drafted address never gets a key that is not typed with it", () => {
  test("while the key is in the environment a drafted address reaches no server, with the guard on too", async () => {
    await setUp({ [P]: "custom", [U]: savedAddress() });
    process.env[K] = aKey();
    const locked = {
      error:
        "Nothing was tested: LLM_API_URL cannot be changed here while LLM_API_KEY is set in the environment of the server.",
      reason: "settings-locked",
      names: [U],
    } as const;
    const event = { reason: "settings_locked", settings: U } as const;
    await refused({ set: { [U]: draftedAddress() } }, 409, locked, event);
    setEgressFlag("true");
    await refused({ set: { [U]: draftedAddress() } }, 409, locked, event);
    delete process.env[K];
    const guarded = locked.error.replace("LLM_API_KEY is set", "DB_HTTP_BLOCK_PRIVATE_HOSTS is on");
    await refused({ set: { [U]: draftedAddress() } }, 409, { ...locked, error: guarded }, event);
  });

  test("a key in the environment goes to the address in force, also where the draft clears the stored setup", async () => {
    await setUpWithKey();
    const key = aKey();
    Object.assign(process.env, { [K]: key, [P]: "custom", [U]: savedAddress() });
    await works({ set: { [M]: "model-b" } }, M);
    await works({ unset: [K, P, U] }, `${K}, ${P}, ${U}`);
    expect(askedSaved).toEqual([key, key]);
    expect(askedDrafted).toEqual([]);
  });

  test("the saved key goes to the place it was typed for", async () => {
    const key = await setUpWithKey();
    await works({ set: { [M]: "model-b", [W]: "32768" } }, `${M}, ${W}`);
    await works({ set: { [U]: `HTTP://${saved.host}/v1///` } }, U);
    expect(askedSaved).toEqual([key, key]);
  });

  test("another address gets none of it", async () => {
    await setUpWithKey();
    await works({ set: { [U]: draftedAddress() } }, U);
    expect(askedDrafted).toEqual([undefined]);
    drafted.answer = refusal(401, {});
    expect(
      await posted<ModelTestAnswer>({ set: { [U]: draftedAddress() } }, 200, { settings: U, details: "key-refused" }),
    ).toEqual({
      result: "key-refused",
      sentence: "The server asks for a key (HTTP 401), and none is set for this address. Set the key and test again.",
      status: 401,
    });
    // Another path of the same server is another place too.
    await works({ set: { [U]: `http://${saved.host}/other` } }, U);
    expect(askedSaved).toEqual([undefined]);
  });

  test("another provider gets none of it, and one that needs a key is not asked", async () => {
    await setUpWithKey();
    const answer = await posted<ModelTestAnswer>({ set: { [P]: "openai" } }, 200, {
      settings: P,
      details: "configuration",
    });
    // Without where to set it, which is the page the answer is read on.
    expect(answer).toEqual({ result: "configuration", sentence: "OpenAI API key is required." });
    const custom = await posted<ModelTestAnswer>({ set: { [P]: "custom" }, unset: [U] }, 200, {
      settings: `${P}, ${U}`,
      details: "configuration",
    });
    expect(custom).toEqual({ result: "configuration", sentence: "Custom provider requires an API address." });
    expect(askedSaved).toEqual([]);
  });

  test("a typed key goes where it was typed for, and a cleared one nowhere", async () => {
    await setUpWithKey();
    const typed = aKey();
    await works({ set: { [U]: draftedAddress(), [K]: ` ${typed} ` } }, `${U}, ${K}`);
    expect(askedDrafted).toEqual([typed]);
    await works({ unset: [K] }, K);
    expect(askedSaved).toEqual([undefined]);
  });
});

describe("control 3.52: a sign-in from ten minutes ago", () => {
  const again: SettingsRefusal = { error: SIGN_IN_AGAIN, reason: "settings-sign-in-again" };
  const bearer = { role: "admin", username: "admin", idpSubject: "ada", idpIssuer: "https://id.test" } as const;

  test("the key, the provider and the address need it, set or cleared, and before a value is judged", async () => {
    await setUpWithKey();
    const drafts: Draft[] = [
      { set: { [K]: aKey() } },
      { set: { [P]: "custom" } },
      { set: { [U]: "no address" } },
      ...[K, P, U].map((name) => ({ unset: [name] })),
    ];
    for (const session of [admin(seconds() - 601), admin(), bearer]) {
      mockGetSession.mockImplementation(async () => session);
      for (const draft of drafts) {
        clearRateLimitState();
        const [name] = [...Object.keys(draft.set ?? {}), ...(draft.unset ?? [])];
        // oxlint-disable-next-line no-await-in-loop -- one request after the other.
        await refused(draft, 403, again, { reason: "settings_sign_in_again", settings: name });
      }
    }
  });

  test("a sign-in within them is enough, and the model alone needs none", async () => {
    const key = await setUpWithKey();
    mockGetSession.mockImplementation(async () => admin(seconds() - 595));
    await works({ set: { [U]: draftedAddress() } }, U);
    mockGetSession.mockImplementation(async () => admin(seconds() - 601));
    await works({ set: { [M]: "model-b" } }, M);
    await works({}, undefined);
    expect(askedSaved).toEqual([key, key]);
  });
});

describe("an empty draft tests what is in force", () => {
  test("the saved settings, also those this Studio still holds under a refused record", async () => {
    const key = await setUpWithKey();
    await works({ set: {}, unset: [] }, undefined);
    store.rows = [changedOutsideStudio(store.rows[0], "model-a", "model-z")];
    await works({}, undefined);
    expect(askedSaved).toEqual([key, key]);
  });

  test("the model alone, whatever the settings of MCP are and while a hold keeps MCP off", async () => {
    const key = await setUpWithKey();
    Object.assign(process.env, { LIBREDB_MCP_ENABLED: "maybe", LIBREDB_MCP_URL: "x", LIBREDB_MCP_TOKEN_TTL_DAYS: "0" });
    await works({}, undefined);
    await works({ set: { [M]: "model-b" } }, M);
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    await works({}, undefined);
    expect(askedSaved).toEqual([key, key, key]);
  });

  test("the environment on every server that stores no settings", async () => {
    installStoredSettings(null);
    const key = aKey();
    Object.assign(process.env, { [K]: key, [P]: "custom", [U]: savedAddress(), LIBREDB_STORED_SETTINGS: "false" });
    await works({}, undefined, { target: "environment" });
    process.env.STORAGE_PROVIDER = "local";
    await works({}, undefined, { target: "environment" });
    expect(askedSaved).toEqual([key, key]);
  });

  test("nothing set up, a store that never answered, and a record that is refused after a restart", async () => {
    const configuration = (sentence: string, target: string) =>
      posted<ModelTestAnswer>({}, 200, { details: "configuration", target }).then((answer) =>
        expect(answer).toEqual({ result: "configuration", sentence: expect.stringContaining(sentence) }),
      );
    expect(await posted<ModelTestAnswer>({}, 200, { details: "configuration" })).toEqual({
      result: "configuration",
      sentence: "Gemini API key is required.",
    });
    installStoredSettings(createStoredSettings({ open: async () => store }));
    store.failWith(new Error("down"));
    await configuration("Studio could not read its stored settings", "version unknown");
    store.failWith(null);
    await setUpWithKey();
    store.rows = [changedOutsideStudio(store.rows[0], "model-a", "model-z")];
    installStoredSettings(createStoredSettings({ open: async () => store }));
    await configuration("The stored settings are not in force", "version unknown");
    expect(askedSaved).toEqual([]);
  });

  test("a sentence of a reader leaves out a value that may hold a password, as the page does", async () => {
    const hidden = randomUUID();
    process.env[W] = `https://ada:${hidden}@h.test`;
    const answer = await posted<ModelTestAnswer>({}, 200, { details: "configuration" });
    expect(answer.sentence).toBe(
      "Studio cannot use the value of LLM_CONTEXT_WINDOW, and does not show it, because it may hold a password or a key.",
    );
  });
});

test("a sentence that quotes the variable of another setting leaves its value out too", async () => {
  const hidden = randomUUID();
  Object.assign(process.env, {
    [P]: "openai",
    [K]: aKey(),
    [M]: `https://ada:${hidden}@h.test/m`,
    LLM_MODEL_EFFORT: "low",
  });
  const answer = await posted<ModelTestAnswer>({}, 200, { details: "configuration" });
  expect(JSON.stringify(answer)).not.toContain(hidden);
  expect(answer.sentence).toBe(
    "Studio cannot use the value of LLM_MODEL, and does not show it, because it may hold a password or a key.",
  );
});

test("a cancelled test ends the request to the model, and is one event", async () => {
  await setUpWithKey();
  const arrived = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  saved.answer = (response) => {
    response.once("close", closed.resolve);
    arrived.resolve();
  };
  const caller = new AbortController();
  const answer = post({}, caller.signal);
  await arrived.promise;
  caller.abort();
  await closed.promise;
  const response = await answer;
  expect([response.status, response.headers.get("cache-control")]).toEqual([499, "no-store"]);
  expect(await response.json()).toEqual({ error: "The test was cancelled.", reason: "settings-test-cancelled" });
  expect(events()).toMatchObject([{ result: "failure", details: "cancelled" }]);
});

test("a test says how long it took, and a log that fails does not turn its answer around", async () => {
  await setUpWithKey();
  await works({}, undefined);
  expect(events()[0].duration).toBeGreaterThanOrEqual(0);
  const failing = spyOn(audit, "emitAuditEvent").mockImplementation(() => {
    throw new Error("sink down");
  });
  try {
    expect((await post({})).status).toBe(200);
  } finally {
    failing.mockRestore();
  }
  expect(logged.text()).toContain("Failed to record settings audit event");
});

test("a failure of Studio itself is a 500 that is not cached, and one event", async () => {
  const broken = spyOn(modelTest, "testModel").mockRejectedValue(new TypeError("a defect"));
  try {
    for (const body of [{}, { set: { [M]: "model-b" } }]) {
      // oxlint-disable-next-line no-await-in-loop -- one request after the other.
      const response = await post(body);
      expect([response.status, response.headers.get("cache-control")]).toEqual([500, "no-store"]);
    }
    expect(events()).toMatchObject([
      { result: "failure", details: "failed", duration: expect.any(Number) },
      { result: "failure", settings: M, details: "failed", duration: expect.any(Number) },
    ]);
  } finally {
    broken.mockRestore();
  }
});

test("no key, address or word of the server is in an answer, an event or a log line", async () => {
  const marker = `marker-${randomUUID()}`;
  const key = await setUpWithKey();
  const typed = aKey();
  const texts: string[] = [];
  for (const server of [saved, drafted]) {
    server.answer = (response) => {
      response.writeHead(500, marker, { "x-said": marker });
      response.end(JSON.stringify({ error: { message: `${marker} ${key} ${typed} ${draftedAddress()}` } }));
    };
  }
  const drafts: Draft[] = [
    {},
    { set: { [U]: draftedAddress(), [K]: typed } },
    { set: { [U]: `${typed} ${marker}`, [K]: `${typed} ${marker}` } },
    { set: { [typed]: marker } },
  ];
  // oxlint-disable-next-line no-await-in-loop -- one request after the other.
  for (const draft of drafts) texts.push(await (await post(draft)).text());
  expect(texts[1]).toContain("unreachable");
  // The answer to an unknown name gives that name back to whoever typed it, and to nobody else.
  const told = [...texts.slice(0, 3), JSON.stringify(events()), logged.text()].join("\n");
  for (const text of [marker, key, typed, saved.host, drafted.host]) expect(told).not.toContain(text);
});
