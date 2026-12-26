/**
 * Whom a typed key is for: `keyFor` in POST /api/admin/settings and in the test of the AI model, over the real service
 * and a store in memory. A key goes only to the provider and the address the page showed, and the environment, which a
 * restart can change without another version, is a part of both.
 *
 * Only getSession and the question to the model are replaced. tests/components/admin/settings/KeyPlace.test.tsx holds
 * the same from the page.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import type { SettingsSave } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { modelDestination } from "@/lib/settings/model-key";
import * as modelTest from "@/lib/settings/model-test";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import { openSetting } from "@/lib/storage/settings-record";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { captureConsole } from "../../helpers/console-lines";
import { setEgressFlag } from "../../helpers/egress-flag";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { settingsRecord } from "../../helpers/settings-record";

const seconds = () => Math.floor(Date.now() / 1000);
const admin = (signedInAt: number): realAuth.UserPayload => ({ role: "admin", username: "admin", signedInAt });
const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => admin(seconds()));

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const session = await mockGetSession();
    return session ? { kind: "authenticated", session } : { kind: "anonymous" };
  }),
}));

const { POST: save } = await import("@/app/api/admin/settings/route");
const { POST: testModel } = await import("@/app/api/admin/settings/model-test/route");

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const AAA = "http://aaa.test/v1";
const BBB = "http://bbb.test/v1";
const OPENAI = "https://api.openai.com/v1";
const HIDDEN = `http://ada:${randomUUID()}@hidden.test/v1`;

type Texts = Readonly<Record<string, string>>;
type Body = Omit<SettingsSave, "baseVersion" | "keyFor"> & { readonly keyFor?: unknown };

const environment = { ...process.env };
let store: FakeSettingsStore;
let logged: ReturnType<typeof captureConsole>;
let opened: { mockRestore(): void };
let asked: ReturnType<typeof spyOn<typeof modelTest, "testModel">>;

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
  opened = spyOn(factory, "getStorageProvider").mockImplementation(
    async () => store as unknown as SealedStorageProvider,
  );
  asked = spyOn(modelTest, "testModel").mockImplementation(async () => ({ result: "ready", sentence: "It works." }));
  installStoredSettings(createStoredSettings({ open: async () => store }));
  logged = captureConsole();
});

afterEach(() => {
  logged.restore();
  asked.mockRestore();
  opened.mockRestore();
  installStoredSettings(null);
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

const aKey = () => `sk-${randomUUID()}`;
const base = () => store.rows.at(-1)?.version ?? 0;
const stores = (values: Texts) => {
  store.rows = [settingsRecord(1, { values })];
};
const events = () =>
  audit
    .getServerAuditBuffer()
    .getAll()
    .filter(({ type }) => type === "settings");

const SAVED = { word: "saved", action: "save", route: save };
const TESTED = { word: "tested", action: "model-test", route: testModel };
const PURPOSES = [SAVED, TESTED];

const post = ({ route }: typeof SAVED, body: Body & { readonly baseVersion?: number }) =>
  route(
    new Request("http://localhost:3000/api/admin/settings", {
      method: "POST",
      body: JSON.stringify({ baseVersion: base(), ...body }),
    }),
  );

const sentence = (word: string) =>
  `Nothing was ${word}: Studio's environment now gives the AI model another provider or address than the page showed.`;

/** Holds that nothing was written and no model asked, and that the refusal is one event. */
async function refused(purpose: typeof SAVED, body: Body, status: number, reason: string): Promise<string> {
  const before = structuredClone({ rows: store.rows, sealed: store.sealed });
  const seen = events().length;
  const response = await post(purpose, body);
  const answer = (await response.json()) as { error: string; reason: string; version?: number };
  expect({ status: response.status, reason: answer.reason }).toEqual({ status, reason });
  expect({ rows: store.rows, sealed: store.sealed }).toEqual(before);
  expect(asked).not.toHaveBeenCalled();
  expect(events().slice(seen)).toEqual([
    expect.objectContaining({
      action: purpose.action,
      result: "failure",
      reason: reason.replaceAll("-", "_"),
      user: "admin",
    }),
  ]);
  if (reason === "settings-conflict") expect(answer.version).toBe(base());
  return answer.error;
}

/** Holds that the key was taken: sealed for the destination in force, or put to the model. */
async function taken(purpose: typeof SAVED, body: Body): Promise<void> {
  const response = await post(purpose, body);
  expect(response.status, await response.clone().text()).toBe(200);
  if (purpose === TESTED) return expect(asked).toHaveBeenCalledTimes(1);
  const { values } = JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;
  expect(openSetting(K, store.sealed[K], modelDestination(values))).toBe(body.set?.[K] as string);
}

const CUSTOM = { [P]: "custom", [U]: AAA, [M]: "m" };

interface Case {
  readonly stored?: Texts;
  readonly variables?: Texts;
  readonly set?: Texts;
  readonly unset?: readonly string[];
  readonly keyFor: { readonly provider: string; readonly address: string | null };
}

const SAME: Record<string, Case> = {
  "the stored address": { stored: CUSTOM, keyFor: { provider: "custom", address: AAA } },
  "another spelling of it, with a slash at its end": {
    stored: CUSTOM,
    keyFor: { provider: "custom", address: " HTTP://AAA.test:80/v1/ " },
  },
  "another spelling of the provider": { stored: CUSTOM, keyFor: { provider: " Custom ", address: AAA } },
  "a typed address in the form it was typed in": {
    stored: CUSTOM,
    set: { [U]: "HTTP://bbb.test/v1/?" },
    keyFor: { provider: "custom", address: "http://bbb.test/v1/?" },
  },
  "an address of a variable": {
    stored: CUSTOM,
    variables: { [U]: `${BBB}/` },
    keyFor: { provider: "custom", address: BBB },
  },
  "a provider of a variable, in its letter case": {
    stored: CUSTOM,
    variables: { [P]: "OpenAI" },
    keyFor: { provider: "openai", address: AAA },
  },
  "the provider's own address where none is set": {
    stored: { [P]: "openai" },
    keyFor: { provider: "openai", address: "" },
  },
  "the provider's own address by name where none is set": {
    stored: { [P]: "openai" },
    keyFor: { provider: "openai", address: OPENAI },
  },
  "no address where a variable has exactly the provider's own": {
    stored: { [P]: "openai" },
    variables: { [U]: OPENAI },
    keyFor: { provider: "openai", address: "" },
  },
  "none after the address is cleared": {
    stored: { [P]: "openai", [U]: AAA },
    unset: [U],
    keyFor: { provider: "openai", address: "" },
  },
  "the default provider over an empty store": { keyFor: { provider: "gemini", address: "" } },
  "a hidden address where the variable's is hidden": {
    stored: CUSTOM,
    variables: { [U]: HIDDEN },
    keyFor: { provider: "custom", address: null },
  },
  "a hidden address where a save would refuse the stored one": {
    stored: { ...CUSTOM, [U]: `${AAA}?a=b` },
    keyFor: { provider: "custom", address: null },
  },
};

const ANOTHER: Record<string, Case> = {
  "a variable came with another address": {
    stored: CUSTOM,
    variables: { [U]: BBB },
    keyFor: { provider: "custom", address: AAA },
  },
  "the variable went and the stored address is back": { stored: CUSTOM, keyFor: { provider: "custom", address: BBB } },
  "a variable came with another provider, the address the same": {
    stored: CUSTOM,
    variables: { [P]: "openai" },
    keyFor: { provider: "custom", address: AAA },
  },
  "a shown address where the variable's is hidden": {
    stored: CUSTOM,
    variables: { [U]: HIDDEN },
    keyFor: { provider: "custom", address: AAA },
  },
  "the hidden address itself, which the page never shows": {
    stored: CUSTOM,
    variables: { [U]: HIDDEN },
    keyFor: { provider: "custom", address: HIDDEN },
  },
  "no address where the variable's is hidden": {
    stored: { [P]: "openai" },
    variables: { [U]: HIDDEN },
    keyFor: { provider: "openai", address: "" },
  },
  "a hidden address where a shown one is in force": { stored: CUSTOM, keyFor: { provider: "custom", address: null } },
  "a hidden address where none is set": { stored: { [P]: "openai" }, keyFor: { provider: "openai", address: null } },
};

describe.each(PURPOSES)("a key that is to be $word", (purpose) => {
  const bodyOf = ({ set, unset, keyFor }: Case): Body => ({ set: { ...set, [K]: aKey() }, unset, keyFor });
  const setUp = ({ stored, variables }: Case) => {
    if (stored !== undefined) stores(stored);
    Object.assign(process.env, variables);
  };

  test.each(Object.entries(SAME))("is taken for %s", async (_title, given) => {
    setUp(given);
    await taken(purpose, bodyOf(given));
  });

  test.each(Object.entries(ANOTHER))("is refused: %s", async (_title, given) => {
    setUp(given);
    const error = await refused(purpose, bodyOf(given), 409, "settings-conflict");
    expect(error).toBe(sentence(purpose.word));
  });

  test("has to name whom it is for, and nothing else may", async () => {
    stores(CUSTOM);
    const keyFor = { provider: "custom", address: AAA };
    const set = { [K]: aKey() };
    const bodies: Body[] = [
      { set },
      { set, startOver: true },
      ...[null, "custom", [], {}, { provider: "custom" }, { address: AAA }, { ...keyFor, provider: null }].map(
        (other) => ({ set, keyFor: other }),
      ),
      { set, keyFor: { ...keyFor, address: 1 } },
      { set: { [M]: "n" }, keyFor },
      { unset: [K], keyFor },
      { keyFor },
    ];
    for (const body of bodies) {
      clearRateLimitState();
      // oxlint-disable-next-line no-await-in-loop -- one request after the other.
      await refused(purpose, body, 400, "settings-invalid");
    }
  });

  test("is compared after the version, the locks, the sign-in and the values", async () => {
    stores(CUSTOM);
    process.env[U] = BBB;
    const keyFor = { provider: "custom", address: AAA };
    const set = { [K]: aKey() };
    const old = await refused(purpose, { set, keyFor, ...{ baseVersion: 0 } }, 409, "settings-conflict");
    expect(old).toContain("at version 1 now");
    await refused(purpose, { set: { ...set, [U]: AAA }, keyFor }, 409, "settings-locked");
    mockGetSession.mockImplementationOnce(async () => admin(seconds() - 601));
    await refused(purpose, { set, keyFor }, 403, "settings-sign-in-again");
    await refused(purpose, { set: { [K]: "two words" }, keyFor }, 400, "settings-invalid");
    await refused(purpose, { set: { ...set, [M]: "a://b" }, keyFor }, 400, "settings-invalid");
    expect(await refused(purpose, { set, keyFor }, 409, "settings-conflict")).toBe(sentence(purpose.word));
  });

  test("is refused for a stored provider this version does not know, by the name of that setting", async () => {
    stores({ [P]: "later", [M]: "m" });
    const set = { [K]: aKey() };
    // The page shows the default in place of a name it cannot use.
    const body = { set, keyFor: { provider: "gemini", address: "" } };
    await refused(purpose, body, 400, "settings-invalid");
    const { problems } = (await (await post(purpose, body)).json()) as { problems: Texts };
    expect(problems).toEqual({
      [P]: "Studio cannot use the stored value, and does not show it. Choose one of: gemini, openai, ollama, custom.",
    });
    await taken(purpose, { ...body, set: { ...set, [P]: "gemini" } });
  });

  test("no answer, event or log line holds the key or an address", async () => {
    stores(CUSTOM);
    process.env[U] = BBB;
    const key = aKey();
    const response = await post(purpose, { set: { [K]: key }, keyFor: { provider: "custom", address: AAA } });
    const told = [await response.text(), JSON.stringify(events()), logged.text()].join("\n");
    for (const text of [key, "aaa.test", "bbb.test"]) expect(told).not.toContain(text);
  });
});

test("starting over compares with the values it sends", async () => {
  stores(CUSTOM);
  const [row] = store.rows;
  store.rows = [{ ...row, document: row.document.replace("aaa.test", "ccc.test") }];
  const set = { [P]: "custom", [U]: BBB, [K]: aKey() };
  const over = async (address: string) => {
    const response = await post(SAVED, { startOver: true, set, keyFor: { provider: "custom", address } });
    return { status: response.status, reason: ((await response.json()) as { reason?: string }).reason };
  };
  expect(await over("http://ccc.test/v1")).toEqual({ status: 409, reason: "settings-conflict" });
  expect(await over(BBB)).toEqual({ status: 200, reason: undefined });
});
