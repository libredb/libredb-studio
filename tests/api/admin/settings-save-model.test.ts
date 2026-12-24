/**
 * POST /api/admin/settings for the AI model and its key, over the real service and a store in memory
 * (tests/helpers/fake-settings-store.ts): what becomes of the key at each kind of save, read from both tables, who may
 * change where it goes, and that no answer, event, log line or stored document holds it.
 *
 * Only getSession is replaced, spread over the real @/lib/auth. tests/api/admin/settings-save.test.ts holds the rest of
 * a save.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import { ownAddress } from "@/lib/llm/model-defaults";
import { LLMConfigError } from "@/lib/llm/types";
import * as modelReaders from "@/lib/llm/utils/config";
import type { SettingRow, SettingsAnswer, SettingsRefusal } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { modelDestination } from "@/lib/settings/model-key";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { readSetting } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import { openSetting, sealedDigest } from "@/lib/storage/settings-record";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { startAnsweringModelServer } from "../../helpers/answering-model-server";
import { setEgressFlag } from "../../helpers/egress-flag";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { withKeyFor } from "../../helpers/key-for";
import { changedOutsideStudio, settingsRecord } from "../../helpers/settings-record";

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

const { GET, POST } = await import("@/app/api/admin/settings/route");
const { POST: explain } = await import("@/app/api/ai/explain/route");

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const E = "LLM_MODEL_EFFORT";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const SETTINGS_URL = "http://localhost:3000/api/admin/settings";
const PROXY = "https://proxy.test/v1";
const SIGN_IN_AGAIN = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
const UNSEEN = "This text holds a character that cannot be seen. Type it instead of pasting it.";
const UNUSABLE = "Nothing was saved: some values cannot be used.";
const EFFORT_WITH_GEMINI = "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the gemini provider.";

type Texts = Readonly<Record<string, string>>;

/** The body of a save without its base. */
interface Change {
  readonly set?: Texts;
  readonly unset?: readonly string[];
  readonly startOver?: boolean;
}

const environment = { ...process.env };
let store: FakeSettingsStore;
/** Every line the process writes while a case runs. */
let written: string[];
let spies: { mockRestore(): void }[];

/** A Studio that holds nothing yet, over the same store. */
function restart(): void {
  installStoredSettings(createStoredSettings({ open: async () => store }));
}

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  clearRateLimitState();
  audit.getServerAuditBuffer().clear();
  mockGetSession.mockImplementation(async () => admin(seconds()));
  store = new FakeSettingsStore();
  written = [];
  spies = [
    ...(["log", "info", "warn", "error", "debug"] as const).map((method) =>
      spyOn(console, method).mockImplementation((...line: unknown[]) => {
        written.push(line.map(String).join(" "));
      }),
    ),
    spyOn(factory, "getStorageProvider").mockImplementation(async () => store as unknown as SealedStorageProvider),
  ];
  restart();
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  installStoredSettings(null);
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

const aKey = () => `sk-${randomUUID()}`;

/** Posts as a page does that shows what is stored now. */
function post(body: object): Promise<Response> {
  const sent = withKeyFor(body, store.rows.length === 0 ? {} : newest().values);
  return POST(new Request(SETTINGS_URL, { method: "POST", body: JSON.stringify(sent) }));
}

/** Saves over the newest version. */
async function save(change: Change): Promise<SettingsAnswer> {
  const response = await post({ baseVersion: store.rows.at(-1)?.version ?? 0, ...change });
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return answer as SettingsAnswer;
}

/** Posts over the newest version, and holds that it is refused with this answer and that both tables are untouched. */
async function refused(change: Change, status: number, expected: SettingsRefusal): Promise<void> {
  const before = structuredClone({ rows: store.rows, sealed: store.sealed });
  const response = await post({ baseVersion: store.rows.at(-1)?.version ?? 0, ...change });
  expect(await response.json()).toEqual(expected);
  expect(response.status).toBe(status);
  expect({ rows: store.rows, sealed: store.sealed }).toEqual(before);
}

const newest = (): SettingsDocument => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;

const rowOf = ({ settings }: SettingsAnswer, name: string) =>
  settings.find((setting) => setting.name === name) as SettingRow;

/** Holds that the newest record names a key, that the row beside it is that one, and that it opens to `key`. */
function holdsKey(key: string): void {
  const { values, secrets } = newest();
  expect(Object.keys(store.sealed)).toEqual([K]);
  expect(secrets).toEqual({ [K]: sealedDigest(store.sealed[K]) });
  expect(openSetting(K, store.sealed[K], modelDestination(values))).toBe(key);
  expect(readSetting(K)).toEqual({ from: "store", text: key });
}

/** Holds that neither table has a key. */
function holdsNoKey(): void {
  expect(newest().secrets).toEqual({});
  expect(store.sealed).toEqual({});
  expect(readSetting(K)).toEqual({ from: "default" });
}

/** Saves a setup with a key typed for the proxy, and answers the key. */
async function setUp(): Promise<string> {
  const key = aKey();
  await save({ set: { [P]: "openai", [U]: PROXY, [K]: key } });
  return key;
}

/** Changes the newest record outside Studio, so that it is not in force. */
function changeOutside(from = PROXY, to = "https://other.test/v1"): void {
  const row = store.rows[store.rows.length - 1];
  store.rows = [...store.rows.slice(0, -1), changedOutsideStudio(row, from, to)];
}

test("a saved model answers the next question", async () => {
  const server = await startAnsweringModelServer();
  const asked: (string | undefined)[] = [];
  server.answer = (response, request) => {
    asked.push(request.headers.authorization);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"choices":[{"delta":{"content":"an answer"}}]}\n\ndata: [DONE]\n\n');
  };
  const question = () =>
    explain(
      new NextRequest("http://localhost:3000/api/ai/explain", {
        method: "POST",
        body: JSON.stringify({ query: "SELECT 1" }),
      }),
    );
  try {
    expect((await question()).status).toBe(503);
    const key = aKey();
    await save({ set: { [P]: "custom", [U]: `http://${server.host}/v1/`, [M]: "model-a", [K]: key } });
    const answer = await question();
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("an answer");
    expect(asked).toEqual([`Bearer ${key}`]);
  } finally {
    await server.stop();
  }
});

describe("control 3.52: the key after a save", () => {
  test("a typed key is sealed for the provider and the address of the result, and replaces the one before", async () => {
    const first = await setUp();
    holdsKey(first);
    expect(newest()).toMatchObject({ values: { [P]: "openai", [U]: PROXY }, changed: [P, U, K] });
    const sealed = store.sealed[K];

    const second = aKey();
    const answer = await save({ set: { [U]: "https://other.test/v1", [K]: second } });
    holdsKey(second);
    expect(store.sealed[K]).not.toBe(sealed);
    expect(newest().changed).toEqual([U, K]);
    expect(rowOf(answer, K)).toMatchObject({ source: "store", isSet: true, value: null });
  });

  test("the same key typed again is a change, so nobody learns whether a guess is right", async () => {
    const key = await setUp();
    await save({ set: { [K]: key } });
    expect(newest()).toMatchObject({ version: 2, changed: [K] });
    holdsKey(key);
  });

  test("a cleared key is gone from both tables", async () => {
    await setUp();
    await save({ unset: [K] });
    holdsNoKey();
    expect(newest()).toMatchObject({ values: { [P]: "openai", [U]: PROXY }, changed: [K] });
  });

  test("another spelling of the same address, and any other setting, leave the key as it is", async () => {
    const key = await setUp();
    const { sealed } = structuredClone(store);
    await save({ set: { [U]: "HTTPS://PROXY.test:443/v1/", [M]: "gpt-4o", [UPLOAD]: "5" } });
    expect(store.sealed).toEqual(sealed);
    expect(newest().changed).toEqual([M, UPLOAD]);
    holdsKey(key);

    // The provider's own address and none are the same place.
    const own = aKey();
    await save({ unset: [U], set: { [K]: own } });
    await save({ set: { [U]: "https://api.openai.com/v1" } });
    expect(newest().changed).toEqual([U]);
    holdsKey(own);
  });

  test("a save of the file limits leaves the key's row untouched, also while the key does not open here", async () => {
    await setUp();
    const { sealed } = structuredClone(store);
    const { secrets } = newest();
    process.env[U] = "https://other.test/v1";
    expect(readSetting(K)).toEqual({ from: "unknown", reason: "key-elsewhere" });
    await save({ set: { [UPLOAD]: "5" } });
    expect(store.sealed).toEqual(sealed);
    expect(newest()).toMatchObject({ secrets, changed: [UPLOAD] });

    // Neither does one whose row is gone.
    delete process.env[U];
    store.sealed = {};
    await save({ set: { [UPLOAD]: "6" } });
    expect(readSetting(K)).toEqual({ from: "unknown", reason: "key-gone" });
    expect(newest()).toMatchObject({ secrets, changed: [UPLOAD] });
    expect(store.sealed).toEqual({});
  });

  test.each<[string, { set?: Texts; unset?: string[] }]>([
    ["another provider", { set: { [P]: "custom" } }],
    ["another address", { set: { [U]: "https://other.test/v1" } }],
    ["the provider's own address", { unset: [U] }],
    ["the default provider", { unset: [P] }],
  ])("%s without a new key removes the one that is stored", async (_which, change) => {
    await setUp();
    const answer = await save(change);
    holdsNoKey();
    expect(newest().changed).toEqual([change.unset?.[0] ?? Object.keys(change.set ?? {})[0], K]);
    expect(rowOf(answer, K)).toMatchObject({ source: "unset", isSet: false, stored: null });
  });

  test("starting over with the provider and the address of the key keeps it", async () => {
    const key = await setUp();
    // A Studio that runs still holds the record that names the key.
    changeOutside();
    store.sealed.LATER_KEY = "sealed";
    const { sealed } = structuredClone(store);
    await save({ startOver: true, set: { [P]: "openai", [U]: PROXY } });
    holdsKey(key);
    expect(store.sealed[K]).toBe(sealed[K]);
    // Every sealed row that goes is named, also one no record names.
    expect(newest()).toMatchObject({ action: "start-over", changed: [U, "LATER_KEY"] });
  });

  test.each<[string, () => Change]>([
    ["removed", () => ({ unset: [K] })],
    ["replaced", () => ({ set: { [K]: aKey() } })],
  ])(
    "starting over does not bring back a key that was %s here, though a genuine record names it",
    async (_how, change) => {
      await setUp();
      const older = structuredClone({ rows: store.rows, sealed: store.sealed });
      await save(change());
      store.rows = older.rows;
      store.sealed = older.sealed;
      await save({ startOver: true, set: { [P]: "openai", [U]: PROXY } });
      holdsNoKey();
      expect(newest().changed).toEqual([K]);
    },
  );

  test("starting over names a key that only the refused record names, also when its row is gone", async () => {
    await setUp();
    const { rows } = structuredClone(store);
    await save({ unset: [K] });
    store.rows = rows;
    await save({ startOver: true, set: { [P]: "openai", [U]: PROXY } });
    expect(newest().changed).toEqual([K]);
  });

  test("a typed key takes nothing from the secrets a newer Studio saved", async () => {
    store.rows = [settingsRecord(1, { secrets: { LATER_KEY: "digest" } })];
    store.sealed = { LATER_KEY: "sealed" };
    await save({ set: { [K]: aKey() } });
    expect(newest().secrets).toEqual({ LATER_KEY: "digest", [K]: sealedDigest(store.sealed[K]) });
    expect(store.sealed.LATER_KEY).toBe("sealed");
  });

  test("a save of another setting leaves a row that no record names, and does not name it", async () => {
    await setUp();
    const { sealed } = structuredClone(store);
    await save({ unset: [K] });
    store.sealed = sealed;
    await save({ set: { [UPLOAD]: "5" } });
    expect(newest().changed).toEqual([UPLOAD]);
    expect(store.sealed).toEqual(sealed);
  });

  test("starting over removes a key that does not open for the result, one that was replaced and one nobody names", async () => {
    await setUp();
    changeOutside();
    await save({ startOver: true, set: { [P]: "openai", [U]: "https://other.test/v1" } });
    holdsNoKey();
    expect(newest().changed).toContain(K);

    await setUp();
    const older = store.sealed[K];
    await save({ set: { [K]: aKey() } });
    store.sealed[K] = older;
    changeOutside();
    await save({ startOver: true, set: { [P]: "openai", [U]: PROXY } });
    holdsNoKey();

    // After a restart nobody vouches for the record that names it.
    await setUp();
    changeOutside();
    restart();
    await save({ startOver: true, set: { [P]: "openai", [U]: PROXY } });
    holdsNoKey();
    expect(newest().changed).toEqual([U, K]);
  });

  test("clearing a key also takes out a row that no record names", async () => {
    await setUp();
    const row = store.sealed[K];
    await save({ unset: [K] });
    store.sealed[K] = row;
    await save({ unset: [K] });
    holdsNoKey();
    expect(newest()).toMatchObject({ version: 3, changed: [K] });
  });

  test("starting over takes a new key", async () => {
    await setUp();
    changeOutside();
    restart();
    const key = aKey();
    await save({ startOver: true, set: { [P]: "openai", [K]: key } });
    holdsKey(key);
    expect(newest().changed).toContain(K);
  });

  test("discarding removes the key", async () => {
    await setUp();
    changeOutside();
    await save({ startOver: true, set: {} });
    holdsNoKey();
    expect(newest()).toMatchObject({ action: "discard", values: {}, changed: [P, U, K] });
  });

  test.each<[string, Texts, Texts]>([
    ["alone, for the default provider", {}, {}],
    ["with the default provider and its own address", { [P]: "gemini", [U]: ownAddress("gemini") as string }, {}],
    ["for a provider and an address of the environment", {}, { [P]: "openai", [U]: PROXY }],
  ])(
    "discarding removes a key that opens without any stored value, where it names it: %s",
    async (_which, values, variables) => {
      Object.assign(process.env, variables);
      await save({ set: { ...values, [K]: aKey(), [UPLOAD]: "5" } });
      store.rows = [changedOutsideStudio(store.rows[0], '"5"', '"6"')];
      await save({ startOver: true, set: {}, unset: [K] });
      holdsNoKey();
      expect(newest()).toMatchObject({ action: "discard", values: {} });
      expect(newest().changed).toContain(K);
      expect(audit.getServerAuditBuffer().getRecent(1)[0].settings?.split(", ")).toContain(K);
    },
  );

  test("a key that is all there is stays with the values in force, and goes where it is named", async () => {
    const key = aKey();
    const onlyKey = async () => {
      await save({ set: { [K]: key } });
      changeOutside('"by":"admin"', '"by":"other"');
    };
    // The event says what the record says.
    const told = () =>
      audit
        .getServerAuditBuffer()
        .getAll()
        .filter(({ type }) => type === "settings")
        .at(-1)?.action;
    await onlyKey();
    await save({ startOver: true, set: {} });
    holdsKey(key);
    expect(newest().action).toBe("start-over");
    expect(told()).toBe("start-over");

    await onlyKey();
    await save({ startOver: true, set: {}, unset: [K] });
    holdsNoKey();
    expect(newest()).toMatchObject({ action: "discard", values: {} });
    expect(told()).toBe("discard");
  });

  test.each<[string, Change]>([
    ["cleared", { unset: [K] }],
    ["moved to another provider", { set: { [P]: "custom" } }],
  ])("a key that is %s goes from the store too while its sealed rows are too long to read", async (_how, change) => {
    await setUp();
    const read = store.readNewestSettings.bind(store);
    // Too long together, as src/lib/storage/settings-row.ts bounds them.
    spies.push(spyOn(store, "readNewestSettings").mockImplementation(async () => ({ ...(await read()), sealed: {} })));
    store.sealed.LATER_KEY = "sealed";
    await save({ set: { [UPLOAD]: "5" } });
    expect(Object.keys(store.sealed)).toEqual([K, "LATER_KEY"]);
    await save(change);
    expect(newest().secrets).toEqual({});
    expect(newest().changed).toContain(K);
    // Studio saw no row, so one that the record does not name stays.
    expect(store.sealed).toEqual({ LATER_KEY: "sealed" });
  });

  test("a save is answered also while the directory of the agent's ledger does not answer", async () => {
    const ledger = mkdtempSync(path.join(tmpdir(), "libredb-save-ledger-"));
    process.env.WORKFLOW_LOCAL_DATA_DIR = ledger;
    const { promise: silence, resolve: end } = Promise.withResolvers<void>();
    spies.push(spyOn(fsPromises, "writeFile").mockImplementation(() => silence));
    try {
      const { states, record } = await save({ set: { [P]: "ollama" } });
      expect(record.version).toBe(1);
      expect(states.ai.on).toBe(true);
      expect(states.agent.sentence).toContain("did not answer within 2 seconds");
    } finally {
      end();
      rmSync(ledger, { recursive: true, force: true });
    }
  });
});

test("the refusal of a save shows no value of a variable that its row hides", async () => {
  const secret = randomUUID();
  process.env[M] = `https://ada:${secret}@h.test/x`;
  // As src/lib/agent/model-adapter.ts words it.
  spies.push(
    spyOn(modelReaders, "validModelEffort").mockImplementation(({ modelEffort, model }) => {
      if (modelEffort === undefined) return undefined;
      throw new LLMConfigError(`LLM_MODEL_EFFORT "${modelEffort}" was refused for the model "${model}" (openai).`);
    }),
  );
  await refused({ set: { [P]: "openai", [E]: "low" } }, 400, {
    error: UNUSABLE,
    reason: "settings-invalid",
    problems: {
      [E]: `Studio cannot use the value of ${M}, and does not show it, because it may hold a password or a key.`,
    },
  });
});

test("a typed text that cannot be used is told as it is, also where its variable is hidden", async () => {
  await setUp();
  changeOutside();
  process.env[M] = `https://ada:${randomUUID()}@h.test/x`;
  await refused({ startOver: true, set: { [M]: "https://h.test/x" } }, 400, {
    error: UNUSABLE,
    reason: "settings-invalid",
    problems: { [M]: "Type the name of a model, not an address." },
  });
});

describe("control 3.52: who may change where the key goes", () => {
  const again: SettingsRefusal = { error: SIGN_IN_AGAIN, reason: "settings-sign-in-again" };
  // The session of an identity provider's access token never carries the time of a sign-in.
  const bearer = { role: "admin", username: "admin", idpSubject: "ada", idpIssuer: "https://id.test" } as const;

  test("the key, the provider and the address need a sign-in from the last ten minutes, before any value is judged", async () => {
    await setUp();
    for (const session of [admin(seconds() - 610), admin(), bearer]) {
      mockGetSession.mockImplementation(async () => session);
      const changes: readonly Change[] = [
        { set: { [K]: aKey() } },
        { set: { [P]: "gemini" } },
        { set: { [U]: PROXY } },
        { set: { [U]: "no address", [UPLOAD]: "2 GiB" } },
        ...[K, P, U].map((name) => ({ unset: [name] })),
      ];
      for (const change of changes) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other.
        await refused(change, 403, again);
      }
    }
    mockGetSession.mockImplementation(async () => admin(seconds() - 590));
    await save({ set: { [K]: aKey(), [P]: "custom" }, unset: [U] });
  });

  test("clearing one behind a variable needs it too, and the model alone does not", async () => {
    await setUp();
    process.env[P] = "openai";
    mockGetSession.mockImplementation(async () => admin(seconds() - 610));
    await refused({ unset: [P] }, 403, again);
    await save({ set: { [M]: "gpt-4o", [E]: "low", LLM_CONTEXT_WINDOW: "32768" } });
    expect(newest().changed).toEqual([M, E, "LLM_CONTEXT_WINDOW"]);
  });

  test("a key in the environment refuses a provider and an address, and a stored one can be cleared", async () => {
    await setUp();
    process.env[K] = aKey();
    await refused({ set: { [P]: "custom", [U]: PROXY, [M]: "m" } }, 409, {
      error:
        "Nothing was saved: LLM_PROVIDER and LLM_API_URL cannot be changed here while LLM_API_KEY is set in the environment of the server.",
      reason: "settings-locked",
      names: [P, U],
    });
    process.env[P] = "openai";
    await refused({ set: { [K]: aKey(), [P]: "custom", [U]: PROXY } }, 409, {
      error:
        "Nothing was saved: LLM_API_KEY and LLM_PROVIDER are set in the environment of the server, which wins over a value saved here. LLM_API_URL cannot be changed here while LLM_API_KEY is set in the environment of the server.",
      reason: "settings-locked",
      names: [K, P, U],
    });
    // The provider of the environment is the stored one, so only the address changes where the key goes.
    await save({ unset: [P] });
    expect(newest()).toMatchObject({ values: { [U]: PROXY }, changed: [P] });
    await save({ unset: [U] });
    expect(newest()).toMatchObject({ values: {}, secrets: {}, changed: [U, K] });
  });

  test("with the private network guard on an address is refused, and a stored one can be cleared", async () => {
    await save({ set: { [U]: PROXY } });
    setEgressFlag("true");
    await refused({ set: { [U]: "https://other.test/v1" } }, 409, {
      error:
        "Nothing was saved: LLM_API_URL cannot be changed here while DB_HTTP_BLOCK_PRIVATE_HOSTS is on in the environment of the server.",
      reason: "settings-locked",
      names: [U],
    });
    await save({ unset: [U] });
    expect(newest().values).toEqual({});
  });
});

describe("control 3.52: the setup as a whole", () => {
  const effortProblem: SettingsRefusal = {
    error: UNUSABLE,
    reason: "settings-invalid",
    problems: { [E]: EFFORT_WITH_GEMINI },
  };

  test("one that lacks a part is saved", async () => {
    await save({ set: { [P]: "openai" } });
    await save({ set: { [P]: "custom" } });
    expect(newest().values).toEqual({ [P]: "custom" });
  });

  test("an effort the provider does not take is refused, whichever of the two is changed", async () => {
    await refused({ set: { [E]: "low" } }, 400, effortProblem);
    await save({ set: { [P]: "openai", [E]: "low" } });
    await refused({ set: { [P]: "gemini" } }, 400, effortProblem);
    await refused({ unset: [P] }, 400, effortProblem);
  });

  test("one that was wrong before does not hold up the file limits", async () => {
    process.env[E] = "extreme";
    const answer = await save({ set: { [UPLOAD]: "5" } });
    expect(rowOf(answer, E).problem).toStartWith('Unknown LLM_MODEL_EFFORT "extreme".');
    delete process.env[E];
    store.rows.push(settingsRecord(2, { at: new Date(Date.now() + 1000).toISOString(), values: { [E]: "low" } }));
    await save({ set: { [UPLOAD]: "6" } });
    expect(newest().values).toEqual({ [E]: "low", [UPLOAD]: "6" });
    // The same text again is not another one, and another wrong one is this save's to answer for.
    await save({ set: { [E]: "low", [UPLOAD]: "7" } });
    await refused({ set: { [E]: "high" } }, 400, effortProblem);
  });

  test("a provider that is refused is no reason against the effort beside it", async () => {
    await refused({ set: { [P]: "opnai", [E]: "low" } }, 400, {
      error: UNUSABLE,
      reason: "settings-invalid",
      problems: { [P]: "Choose one of: gemini, openai, ollama, custom." },
    });
  });

  describe.each([
    ["while Studio runs", (): void => undefined],
    ["after a restart", () => restart()],
  ] as const)("an effort that does not fit holds nothing up, %s", (when, before) => {
    test("one in the environment, when the provider is cleared", async () => {
      process.env[E] = "low";
      await setUp();
      before();
      await save({ unset: [P] });
      expect(newest().values).toEqual({ [U]: PROXY });
    });

    test.each<[string, Texts]>([
      ["discarding", {}],
      ["keeping", { [P]: "openai", [U]: PROXY }],
    ])("one in the environment, when a refused record is decided by %s", async (_way, set) => {
      process.env[E] = "low";
      await setUp();
      changeOutside();
      before();
      await save({ startOver: true, set });
      expect(newest().values).toEqual(set);
    });

    test("a stored one, when a key in the environment decides the provider", async () => {
      await setUp();
      await save({ set: { [E]: "low" } });
      process.env[K] = aKey();
      changeOutside();
      before();
      const keep = { startOver: true, set: { [P]: "openai", [U]: PROXY, [E]: "low" } };
      if (when === "while Studio runs") {
        await save(keep);
        expect(newest().values).toEqual(keep.set);
      } else {
        // This Studio holds no text then, so each of these is a new one.
        await refused(keep, 400, effortProblem);
        await save({ startOver: true, set: {} });
        expect(newest().values).toEqual({});
      }
    });
  });

  test("a save answers for no variable and quotes none", async () => {
    const secret = randomUUID();
    process.env[E] = `https://ada:${secret}@h.test/x`;
    // The provider of a newer Studio, so the effort was not judged before.
    store.rows = [settingsRecord(1, { values: { [P]: "a-newer-one" } })];
    const answer = await save({ set: { [P]: "openai" } });
    expect(rowOf(answer, E).problem).toEndWith("because it may hold a password or a key.");
    expect(JSON.stringify(answer)).not.toContain(secret);
  });
});

describe("a stored text is shown as a save stores it", () => {
  const decide = async (texts: Texts) => {
    const rowsOf = async () => (await (await GET(new Request(SETTINGS_URL))).json()) as SettingsAnswer;
    const shown = await rowsOf();
    for (const [name, text] of Object.entries(texts)) expect(rowOf(shown, name).stored?.value, name).toBe(text);
    await save({ startOver: true, set: texts });
    expect(newest().values).toEqual(texts);
  };

  test.each([
    // The Cyrillic letter that looks like an a.
    ["https://api.open\u0430i.com/v1", "https://api.xn--openi-7ve.com/v1"],
    ["http://0x7f000001/v1", "http://127.0.0.1/v1"],
  ])("the address %j of a record nobody signed", async (written, text) => {
    store.rows = [changedOutsideStudio(settingsRecord(1, { values: { [U]: PROXY } }), PROXY, written)];
    await decide({ [U]: text });
  });

  test("an address a save refuses is not shown", async () => {
    const written = "https://h.test/\u3164x";
    store.rows = [changedOutsideStudio(settingsRecord(1, { values: { [U]: PROXY } }), PROXY, written)];
    const answer = (await (await GET(new Request(SETTINGS_URL))).json()) as SettingsAnswer;
    expect(rowOf(answer, U).stored).toEqual({
      value: null,
      valueLeftOut: `its value cannot be used, and is not shown here. ${UNSEEN}`,
      held: null,
      heldLeftOut: null,
      inForce: false,
      usedOnce: null,
    });
  });

  test.each(["accounts/fireworks/models/m#accounts/acme/deployments/d1", "qwen3@sha256:4abc"])(
    "the model %s, saved, kept over a changed record and put in force after a restart",
    async (model) => {
      const answer = await save({ set: { [U]: PROXY, [M]: model } });
      expect(rowOf(answer, M)).toMatchObject({ source: "store", value: model, stored: { value: model, held: model } });
      changeOutside();
      const refusedRecord = (await (await GET(new Request(SETTINGS_URL))).json()) as SettingsAnswer;
      expect(rowOf(refusedRecord, M).stored).toEqual({
        value: model,
        valueLeftOut: null,
        held: model,
        heldLeftOut: null,
        inForce: true,
        usedOnce: null,
      });
      const [first] = structuredClone(store.rows);
      await save({ startOver: true, set: { [U]: PROXY, [M]: model } });
      expect(readSetting(M)).toEqual({ from: "store", text: model });

      store.rows = [first];
      restart();
      await decide({ [U]: "https://other.test/v1", [M]: model });
    },
  );
});

test("nothing repeats a key: no answer, event, log line or document", async () => {
  const marker = randomUUID();
  const key = `sk-${marker}`;
  const texts: string[] = [];
  const tell = async (change: object) => {
    const response = await post({ baseVersion: store.rows.at(-1)?.version ?? 0, ...change });
    texts.push(await response.text());
    return response.status;
  };
  expect(await tell({ set: { [P]: "openai", [K]: key } })).toBe(200);
  expect(openSetting(K, store.sealed[K], modelDestination(newest().values))).toBe(key);
  // Each refusal in the order of the steps, with the key in its field or where it does not belong.
  expect(await tell({ set: { [K]: key, NOT_A_SETTING: key } })).toBe(400);
  expect(await tell({ set: { [K]: key }, unset: [K] })).toBe(400);
  process.env[K] = `sk-${marker}-environment`;
  expect(await tell({ set: { [K]: key } })).toBe(409);
  delete process.env[K];
  mockGetSession.mockImplementationOnce(async () => admin());
  expect(await tell({ set: { [K]: key } })).toBe(403);
  expect(await tell({ baseVersion: 7, set: { [K]: key } })).toBe(409);
  expect(await tell({ set: { [K]: `${key} ${key}` } })).toBe(400);
  expect(await tell({ set: { [K]: key, [UPLOAD]: "2 GiB" } })).toBe(400);
  for (const text of [`https://ada:${marker}@h.test/v1`, `https://h.test/v1?key=${marker}`, key]) {
    // oxlint-disable-next-line no-await-in-loop -- one save after the other.
    expect(await tell({ set: { [U]: text, [P]: key, [E]: key, LLM_CONTEXT_WINDOW: key } })).toBe(400);
  }
  store.loseNextCommit("after");
  expect(await tell({ set: { [K]: key } })).toBe(503);
  const [, row] = store.rows;
  store.rows[1] = changedOutsideStudio(row, "openai", "custom");
  expect(await tell({ set: { [K]: key } })).toBe(409);
  texts.push(await (await GET(new Request(SETTINGS_URL))).text());
  expect(await tell({ startOver: true, set: { [K]: key } })).toBe(200);

  const events = audit.getServerAuditBuffer().getAll();
  expect(events.filter(({ type }) => type === "settings")).toHaveLength(texts.length - 1);
  const everything = [...texts, ...written, JSON.stringify(events), JSON.stringify(store.rows)].join("\n");
  expect(everything).toContain(K);
  expect(everything).not.toContain(marker);
  for (const sealed of Object.values(store.sealed)) expect(everything).not.toContain(sealed);
});
