/**
 * POST /api/admin/settings/copy over the real service and a store in memory (tests/helpers/fake-settings-store.ts): what
 * is stored, that nothing in force changes before or after the variables are gone, who may copy what, and that no answer,
 * event, log line or stored document holds the key.
 *
 * Only getSession is replaced, spread over the real @/lib/auth. tests/unit/lib/settings/from-environment.test.ts holds
 * which text a copy stores and which variables can go.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { isAgentSwitchedOff } from "@/lib/agent/config";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import { clearRateLimitState, limitFor } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import { comparisonCount } from "@/lib/auth-compare";
import { resolveConfig } from "@/lib/llm/utils/config";
import type { SettingsAnswer, SettingsRefusal } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { modelDestination, sealModelKey } from "@/lib/settings/model-key";
import { SETTINGS_READ_ONLY_SENTENCES } from "@/lib/settings/screen-sentences";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import { openSetting, sealedDigest } from "@/lib/storage/settings-record";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { startAnsweringModelServer } from "../../helpers/answering-model-server";
import { setEgressFlag } from "../../helpers/egress-flag";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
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

const { POST } = await import("@/app/api/admin/settings/copy/route");
const { POST: explain } = await import("@/app/api/ai/explain/route");

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const E = "LLM_MODEL_EFFORT";
const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const ROUTE = "POST /api/admin/settings/copy";
const PROXY = "https://proxy.test/v1";
const UNUSABLE = "Nothing was saved: some values cannot be used.";

type Texts = Readonly<Record<string, string>>;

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

const MCP_NAMES = [
  "LIBREDB_MCP_ENABLED",
  "LIBREDB_MCP_URL",
  "LIBREDB_MCP_TOKEN_LABEL",
  "LIBREDB_MCP_TOKEN_TTL_DAYS",
] as const;

const aKey = () => `sk-${randomUUID()}`;

function post(body: unknown): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return POST(new Request("http://localhost:3000/api/admin/settings/copy", { method: "POST", body: text }));
}

const base = () => store.rows.at(-1)?.version ?? 0;
const newest = (): SettingsDocument => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;
const events = () =>
  audit
    .getServerAuditBuffer()
    .getAll()
    .filter(({ type }) => type === "settings");

/** Copies over the newest version. */
async function copy(...names: string[]): Promise<SettingsAnswer> {
  const response = await post({ baseVersion: base(), names });
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return answer as SettingsAnswer;
}

/** Posts, and holds that it is refused with this answer and one event, and that both tables are untouched. */
async function refused(body: unknown, status: number, expected: SettingsRefusal, event: object): Promise<void> {
  const before = structuredClone({ rows: store.rows, sealed: store.sealed });
  audit.getServerAuditBuffer().clear();
  const response = await post(body);
  expect(await response.json()).toEqual(expected);
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect({ rows: store.rows, sealed: store.sealed }).toEqual(before);
  expect(events()).toEqual([expect.objectContaining({ action: "copy", result: "failure", ...event })]);
}

const invalid = (problems: Texts, error = UNUSABLE): SettingsRefusal => ({
  error,
  reason: "settings-invalid",
  problems,
});

/** Deletes the lines `answer` says can go and starts a new Studio. */
async function deleteLines({ settings }: SettingsAnswer): Promise<string[]> {
  const names = settings.flatMap(({ name, copy: offered }) => (offered?.removable ? [name] : []));
  for (const name of names) delete process.env[name];
  restart();
  return names;
}

/** Puts one record in force that holds `values` and a key sealed for them. */
function hold(values: Texts, key?: string): void {
  const sealed = key === undefined ? null : sealModelKey(key, values);
  store.rows = [settingsRecord(1, { values, secrets: sealed === null ? {} : { [K]: sealed.digest } })];
  store.sealed = sealed === null ? {} : { [K]: sealed.sealed };
}

/** Holds that the newest record names a key, that the row beside it is that one, and that it opens to `key`. */
function holdsKey(key: string): void {
  const { values, secrets } = newest();
  expect(Object.keys(store.sealed)).toEqual([K]);
  expect(secrets).toEqual({ [K]: sealedDigest(store.sealed[K]) });
  expect(openSetting(K, store.sealed[K], modelDestination(values))).toBe(key);
}

test("answers 401 without a session, and 403 to a user with a line in the audit log", async () => {
  mockGetSession.mockResolvedValueOnce(null);
  expect((await post({ baseVersion: 0, names: [UPLOAD] })).status).toBe(401);
  mockGetSession.mockResolvedValueOnce({ role: "user", username: "user", signedInAt: seconds() });
  const response = await post({ baseVersion: 0, names: [UPLOAD] });
  expect(response.status).toBe(403);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ error: "Unauthorized. Admin access required.", code: "ADMIN_REQUIRED" });
  const denied = written.filter((line) => line.includes("permission_denied")).map((line) => JSON.parse(line));
  expect(denied).toMatchObject([
    { reason: "no_session", route: ROUTE },
    { reason: "insufficient_role", actor: "user", route: ROUTE },
  ]);
  expect(store.rows).toEqual([]);
});

test("a copied value is used once the variable is gone", async () => {
  process.env[UPLOAD] = " 05 ";
  const answer = await copy(UPLOAD);
  expect(newest()).toMatchObject({ action: "copy", by: "admin", changed: [UPLOAD], values: { [UPLOAD]: "5" } });
  expect(events()).toMatchObject([{ action: "copy", target: "version 1", result: "success", user: "admin" }]);
  expect(answer.settings.find(({ name }) => name === UPLOAD)).toMatchObject({
    source: "environment",
    lockedBy: UPLOAD,
    stored: { value: "5", held: "5", inForce: false },
    copy: { stored: "same", problem: null, removable: true },
  });
  process.env[UPLOAD] = "6";
  expect(uploadMaxBytes()).toBe(6);
  delete process.env[UPLOAD];
  expect(uploadMaxBytes()).toBe(5);
});

test("a switch is copied as the text a save stores, and a rate limit as the number in use", async () => {
  Object.assign(process.env, { LIBREDB_AGENT_ENABLED: "off", RATE_LIMIT_QUERY_MAX: "0050" });
  const answer = await copy("LIBREDB_AGENT_ENABLED", "RATE_LIMIT_QUERY_MAX");
  expect(newest().values).toEqual({ LIBREDB_AGENT_ENABLED: "false", RATE_LIMIT_QUERY_MAX: "50" });
  expect(await deleteLines(answer)).toEqual(["LIBREDB_AGENT_ENABLED", "RATE_LIMIT_QUERY_MAX"]);
  await installed();
  expect([isAgentSwitchedOff(), limitFor("query").max]).toEqual([true, 50]);
});

test("the copied key goes to the same server with the same words once the three lines are gone", async () => {
  const server = await startAnsweringModelServer();
  const asked: unknown[] = [];
  server.answer = (response, request) => {
    asked.push([request.url, request.headers.authorization]);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"choices":[{"delta":{"content":"an answer"}}]}\n\ndata: [DONE]\n\n');
  };
  const question = async () => {
    const body = JSON.stringify({ query: "SELECT 1" });
    const response = await explain(new NextRequest("http://localhost:3000/api/ai/explain", { method: "POST", body }));
    expect(await response.text()).toBe("an answer");
  };
  try {
    const key = aKey();
    Object.assign(process.env, { [K]: key, [P]: "Custom", [U]: `http://${server.host}/v1/` });
    await question();
    const answer = await copy(K);
    await question();
    expect(await deleteLines(answer)).toEqual([P, K, U]);
    await question();
    expect(asked).toEqual(Array.from({ length: 3 }, () => ["/v1/chat/completions", `Bearer ${key}`]));
  } finally {
    await server.stop();
  }
});

describe("the key takes the provider and the address in force with it", () => {
  test("both, named in the event and in the version", async () => {
    const key = aKey();
    Object.assign(process.env, { [K]: key, [P]: "OpenAI", [U]: `${PROXY}/` });
    await copy(K);
    expect(newest()).toMatchObject({ values: { [P]: "openai", [U]: PROXY }, changed: [P, U, K] });
    holdsKey(key);
  });

  test("a stored one that is not in force goes", async () => {
    const key = aKey();
    hold({ [P]: "openai", [U]: PROXY, [UPLOAD]: "5" }, aKey());
    process.env[K] = key;
    await copy(K);
    expect(newest()).toMatchObject({ values: { [UPLOAD]: "5" }, changed: [P, U, K] });
    expect(newest().values).not.toHaveProperty(P);
    holdsKey(key);
  });

  test("the same key for another place is stored again for this one", async () => {
    const key = aKey();
    hold({ [P]: "openai" }, key);
    process.env[K] = key;
    await copy(K);
    expect(newest()).toMatchObject({ values: {}, changed: [P, K] });
    holdsKey(key);
  });

  test("with the private network guard on the address stays in the environment and the key opens", async () => {
    setEgressFlag("true");
    const key = aKey();
    hold({ [U]: "https://other.test/v1" });
    Object.assign(process.env, { [K]: key, [P]: "custom", [U]: PROXY });
    const answer = await copy(K);
    expect(newest()).toMatchObject({ values: { [P]: "custom", [U]: "https://other.test/v1" }, changed: [P, K] });
    const before = resolveConfig();
    expect(await deleteLines(answer)).toEqual([P, K]);
    await installed();
    expect(resolveConfig()).toEqual(before);
    delete process.env[U];
    await refused(
      { baseVersion: 2, names: [U] },
      400,
      invalid({ [U]: "LLM_API_URL is not set in the environment of the server, so there is nothing to copy." }),
      { reason: "settings_invalid" },
    );
  });

  test("one that cannot be copied stops the key", async () => {
    Object.assign(process.env, { [K]: aKey(), [P]: "opnai" });
    await refused(
      { baseVersion: 0, names: [K] },
      400,
      invalid({ [P]: "Choose one of: gemini, openai, ollama, custom." }),
      { reason: "settings_invalid", target: "version 0" },
    );
  });
});

/** Waits until the service has read the store. */
async function installed(): Promise<void> {
  const { settingsUpToDate } = await import("@/lib/settings/values");
  await settingsUpToDate();
}

/**
 * Over every combination of key, provider, address and guard, what the store holds before, and every set of names the
 * page can send: nothing in force changes when they are copied, and nothing when the lines the answer names are gone.
 */
describe("nothing in force changes by a copy, nor by deleting the lines", () => {
  const KEY = aKey();
  const pick = <Value>(...values: readonly Value[]) => values;
  const inForce = () => {
    try {
      const { apiUrl, ...config } = resolveConfig();
      return { ...config, address: apiUrl?.toLowerCase().replace(/\/$/, "") };
    } catch (error) {
      return (error as Error).message;
    }
  };
  const setups = pick(undefined, KEY).flatMap((key) =>
    pick(undefined, "OpenAI", "ollama").flatMap((provider) =>
      pick(undefined, "https://Proxy.test/v1/").flatMap((address) =>
        pick(undefined, "true").map((guard) => ({
          title: [key && "key", provider, address && "address", guard && "guard"].filter(Boolean).join(", ") || "none",
          set: { ...(key && { [K]: key }), ...(provider && { [P]: provider }), ...(address && { [U]: address }) },
          guard,
        })),
      ),
    ),
  );
  const before: readonly (readonly [Texts, string?])[] = [
    [{}],
    [{ [P]: "openai", [U]: PROXY, [E]: "low" }, KEY],
    [{ [P]: "custom", [U]: "https://other.test/v1" }, aKey()],
    [{ [P]: "gemini" }, KEY],
  ];

  test.each(setups)("$title", async ({ set, guard }) => {
    setEgressFlag(guard);
    const wrong: unknown[] = [];
    const all = Object.keys(set);
    const choices = Array.from({ length: 2 ** all.length - 1 }, (_, at) =>
      all.filter((_name, bit) => ((at + 1) >> bit) & 1),
    );
    /* oxlint-disable no-await-in-loop -- one Studio after the other. */
    for (const [values, key] of before) {
      for (const names of choices) {
        Object.assign(process.env, set);
        clearRateLimitState();
        hold(values, key);
        restart();
        await installed();
        const first = inForce();
        const response = await post({ baseVersion: 1, names });
        const answer = (await response.json()) as SettingsAnswer & SettingsRefusal;
        const second = inForce();
        const kept =
          guard !== undefined &&
          (names.includes(U) ||
            (set[P] === "ollama" && set[U] === undefined && (names.includes(P) || names.includes(K))));
        if (response.status !== (kept ? 400 : 200)) wrong.push({ values, names, status: response.status, answer });
        if (response.status === 200) {
          const gone = await deleteLines(answer);
          await installed();
          // Whatever was copied can go, but the two that wait for the key.
          const waits = set[K] !== undefined && !gone.includes(K);
          const stays = names.filter((name) => !gone.includes(name));
          if (stays.some((name) => name === K || !waits)) wrong.push({ values, names, stays });
          if (names.includes(K) && !gone.includes(K)) wrong.push({ values, names, gone });
        }
        const third = inForce();
        if (!Bun.deepEquals([first, first], [second, third])) wrong.push({ values, names, first, second, third });
      }
    }
    /* oxlint-enable no-await-in-loop */
    expect(wrong).toEqual([]);
  });
});

test("the key of the environment is compared in constant time, for its row and for the copy", async () => {
  process.env[K] = aKey();
  await copy(K);
  const before = comparisonCount();
  await copy(K);
  // Once for the plan and once for the row.
  expect(comparisonCount() - before).toBe(2);
});

test("an equal value writes nothing, the key too", async () => {
  const key = aKey();
  Object.assign(process.env, { [K]: key, [P]: "openai", [UPLOAD]: "5" });
  await copy(K, UPLOAD);
  const before = structuredClone({ rows: store.rows, sealed: store.sealed });
  audit.getServerAuditBuffer().clear();
  const answer = await copy(P, K, UPLOAD);
  expect(answer.record.version).toBe(1);
  expect({ rows: store.rows, sealed: store.sealed }).toEqual(before);
  expect(events()).toEqual([]);
});

test("the names a newer Studio saved, its secrets and what is not copied stay as they are", async () => {
  hold({ LATER: "x", [DOWNLOAD]: "7" }, aKey());
  const row = store.sealed[K];
  const { secrets } = newest();
  store.rows = [
    settingsRecord(1, { values: { LATER: "x", [DOWNLOAD]: "7" }, secrets: { ...secrets, LATER_KEY: "d" } }),
  ];
  store.sealed = { ...store.sealed, LATER_KEY: "s" };
  process.env[UPLOAD] = "5";
  await copy(UPLOAD);
  expect(newest()).toMatchObject({
    values: { LATER: "x", [DOWNLOAD]: "7", [UPLOAD]: "5" },
    secrets: { ...secrets, LATER_KEY: "d" },
    changed: [UPLOAD],
  });
  expect(store.sealed).toEqual({ [K]: row, LATER_KEY: "s" });
});

describe("a copy that is refused", () => {
  test("one problem stops the whole copy, and each name has its sentence", async () => {
    Object.assign(process.env, { [UPLOAD]: "2 GiB", [DOWNLOAD]: "5", [E]: "low" });
    await refused(
      { baseVersion: 0, names: [DOWNLOAD, UPLOAD, E, M] },
      400,
      invalid({
        [UPLOAD]: "Type a whole number of bytes, or 0: uploads are off.",
        [E]: "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the gemini provider.",
        [M]: "LLM_MODEL is not set in the environment of the server, so there is nothing to copy.",
      }),
      { reason: "settings_invalid", target: "version 0", settings: [DOWNLOAD, UPLOAD, E, M].join(", ") },
    );
  });

  test("a value the page does not show is neither stored nor in the answer", async () => {
    const marker = randomUUID();
    const hidden = "Studio does not show this value, because it may hold a password or a key, so it is not copied.";
    process.env[UPLOAD] = "5";
    for (const [name, text] of [
      [M, `ada:${marker}@h.test/m`],
      [M, `h.test/m?key=${marker}`],
      [M, `m#${marker}`],
      [U, `https://h.test/v1/k:${marker}@x`],
      [U, `https://h.test/@${marker}:8/x`],
    ]) {
      process.env[name] = text;
      // oxlint-disable-next-line no-await-in-loop -- one event for each.
      await refused({ baseVersion: 0, names: [UPLOAD, name] }, 400, invalid({ [name]: hidden }), {
        reason: "settings_invalid",
      });
      delete process.env[name];
    }
    process.env[M] = `m#${marker}`;
    expect(JSON.stringify([await copy(UPLOAD), store.rows, written])).not.toContain(marker);
  });

  test("an effort is judged with the stored provider it is used with", async () => {
    hold({ [P]: "openai" });
    process.env[E] = "Low";
    await copy(E);
    expect(newest().values).toEqual({ [P]: "openai", [E]: "low" });
  });

  test("a body larger than a save may have", async () => {
    process.env[UPLOAD] = "5";
    const limit = 256 * 1024;
    const body = JSON.stringify({ baseVersion: 0, names: [UPLOAD] });
    expect((await post(body.padEnd(limit))).status).toBe(200);
    store.rows = [];
    restart();
    await refused(body.padEnd(limit + 1), 413, invalid({}, "The request body is larger than this route reads."), {
      reason: "settings_invalid",
      target: "version unknown",
    });
  });

  test("a body that is not one of a copy", async () => {
    process.env[UPLOAD] = "5";
    const bodies: unknown[] = [
      "[",
      [],
      { names: [UPLOAD] },
      { baseVersion: -1, names: [UPLOAD] },
      { baseVersion: 0.5, names: [UPLOAD] },
      { baseVersion: "0", names: [UPLOAD] },
      { baseVersion: 0 },
      { baseVersion: 0, names: [] },
      { baseVersion: 0, names: UPLOAD },
      { baseVersion: 0, names: [UPLOAD, 5] },
    ];
    for (const body of bodies) {
      // oxlint-disable-next-line no-await-in-loop -- one event for each.
      await refused(body, 400, invalid({}, "Invalid request body"), { reason: "settings_invalid" });
    }
  });

  test("a name the page does not edit, and one named twice", async () => {
    Object.assign(process.env, { [UPLOAD]: "5", JWT_SECRET: randomUUID() });
    await refused(
      { baseVersion: 0, names: [UPLOAD, "JWT_SECRET", UPLOAD] },
      400,
      invalid({ JWT_SECRET: "This page does not edit this setting.", [UPLOAD]: "This setting is named twice." }),
      { reason: "settings_invalid", settings: `${UPLOAD}, 1 unknown name` },
    );
  });

  test("the key, the provider and the address need a sign-in from the last ten minutes, and the rest none", async () => {
    // The provider cannot be copied, and an old session is not told so.
    Object.assign(process.env, { [K]: aKey(), [P]: " openai", [U]: PROXY, [UPLOAD]: "5" });
    const bearer = { role: "admin", username: "admin", idpSubject: "ada", idpIssuer: "https://id.test" } as const;
    for (const session of [admin(seconds() - 610), admin(), bearer]) {
      mockGetSession.mockImplementation(async () => session);
      for (const name of [K, P, U]) {
        // oxlint-disable-next-line no-await-in-loop -- one event for each.
        await refused(
          { baseVersion: 0, names: [UPLOAD, name] },
          403,
          {
            error: "Nothing was saved: this needs a sign-in from the last 10 minutes.",
            reason: "settings-sign-in-again",
          },
          { reason: "settings_sign_in_again" },
        );
      }
    }
    await copy(UPLOAD);
    mockGetSession.mockImplementation(async () => admin(seconds() - 590));
    await copy(U);
    expect(newest().values).toEqual({ [UPLOAD]: "5", [U]: PROXY });
  });

  test("the address and the label of MCP need such a sign-in too, and its switch and lifetime none", async () => {
    const [enabled, address, label, lifetime] = MCP_NAMES;
    const given = "https://one.test/api/mcp";
    Object.assign(process.env, { [enabled]: "true", [address]: given, [label]: "team-a", [lifetime]: "7" });
    mockGetSession.mockImplementation(async () => admin(seconds() - 601));
    for (const name of [address, label]) {
      // oxlint-disable-next-line no-await-in-loop -- one event for each.
      await refused(
        { baseVersion: 0, names: [enabled, name] },
        403,
        {
          error: "Nothing was saved: this needs a sign-in from the last 10 minutes.",
          reason: "settings-sign-in-again",
        },
        { reason: "settings_sign_in_again" },
      );
    }
    await copy(enabled, lifetime);
    expect(newest().values).toEqual({ [enabled]: "true", [lifetime]: "7" });
  });

  test("another version, a record that is not in force, and a store that does not answer", async () => {
    process.env[UPLOAD] = "5";
    hold({ [UPLOAD]: "6" });
    await refused(
      { baseVersion: 0, names: [UPLOAD] },
      409,
      {
        error: "Nothing was saved: the stored settings are at version 1 now.",
        reason: "settings-conflict",
        version: 1,
      },
      { reason: "settings_conflict" },
    );
    store.rows = [changedOutsideStudio(store.rows[0], '"6"', '"7"')];
    restart();
    await refused(
      { baseVersion: 1, names: [UPLOAD] },
      409,
      {
        error: "Nothing was saved: the stored settings are not in force. Decide about them first.",
        reason: "settings-record-refused",
      },
      { reason: "settings_record_refused" },
    );
    store.failWith(new Error("connection refused"));
    await refused(
      { baseVersion: 1, names: [UPLOAD] },
      503,
      {
        error: "Nothing was saved: the settings store did not answer.",
        reason: "settings-store-unavailable",
        nothingSaved: true,
      },
      { reason: "settings_unavailable" },
    );
  });

  test("a server that stores no settings", async () => {
    process.env[UPLOAD] = "5";
    process.env.LIBREDB_STORED_SETTINGS = "false";
    installStoredSettings(null);
    await refused(
      { baseVersion: 0, names: [UPLOAD] },
      409,
      { error: SETTINGS_READ_ONLY_SENTENCES["settings-switched-off"], reason: "settings-switched-off" },
      { reason: "settings_unavailable" },
    );
  });
});

test("a server whose boot installed no service answers 500 and stores nothing", async () => {
  installStoredSettings(null);
  process.env[UPLOAD] = "5";
  const response = await post({ baseVersion: 0, names: [UPLOAD] });
  expect(response.status).toBe(500);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(store.rows).toEqual([]);
});

test("nothing repeats a key: no answer, event, log line or document", async () => {
  const marker = randomUUID();
  const texts: string[] = [];
  const tell = async (names: readonly string[], baseVersion = base()) => {
    const response = await post({ baseVersion, names });
    texts.push(await response.text());
    return response.status;
  };
  Object.assign(process.env, { [K]: `sk-${marker}`, [P]: "openai", [U]: `https://ada:${marker}@h.test/v1` });
  expect(await tell([K])).toBe(400);
  Object.assign(process.env, { [U]: `https://h.test/v1?key=${marker}`, [P]: `sk-${marker}`, [E]: marker, [M]: PROXY });
  expect(await tell([K, U, P, E, M])).toBe(400);
  // An answer that shows the settings shows this one, which is no secret.
  for (const name of [P, U, E]) delete process.env[name];
  expect(await tell([K], 7)).toBe(409);
  store.loseNextCommit("before");
  expect(await tell([K])).toBe(503);
  expect(await tell([K])).toBe(200);
  expect(await tell([K])).toBe(200);
  holdsKey(`sk-${marker}`);
  process.env[K] = `sk-${marker} ${marker}`;
  expect(await tell([K])).toBe(400);
  const everything = [...texts, ...written, JSON.stringify(events()), JSON.stringify(store.rows)].join("\n");
  expect(everything).toContain(K);
  expect(everything).not.toContain(marker);
  expect(everything).not.toContain(store.sealed[K]);
});

test("after a copy the provider and the address are said to be used once the key's variable is gone, and then theirs", async () => {
  Object.assign(process.env, { [K]: aKey(), [P]: "custom", [U]: PROXY });
  for (const names of [
    [P, U],
    [P, U, K],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- the second copy goes over the first.
    const { settings } = await copy(...names);
    const rowOf = (name: string) => settings.find((row) => row.name === name);
    for (const name of [P, U]) {
      expect(rowOf(name)?.copy?.stored).toBe("same");
      expect(rowOf(name)?.stored?.usedOnce).toBe(`${K} and ${name} are gone from the environment`);
    }
  }
});
