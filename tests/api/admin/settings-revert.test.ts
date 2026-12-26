/**
 * GET and POST /api/admin/settings/revert, over the real service and a store in memory
 * (tests/helpers/fake-settings-store.ts): what the preview says against what the write does, what becomes of the key,
 * read from both tables, who may go back, and that no answer, event or log line holds a key or a text nobody may see.
 *
 * Only getSession is replaced, spread over the real @/lib/auth. tests/unit/lib/settings/going-back.test.ts holds each
 * rule of the result.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import { LLMConfigError } from "@/lib/llm/types";
import * as modelReaders from "@/lib/llm/utils/config";
import type { RevertPreview, SettingsAnswer, SettingsRefusal, SettingsRevert } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { SETTINGS_READ_ONLY_SENTENCES } from "@/lib/settings/screen-sentences";
import { sealModelKey } from "@/lib/settings/model-key";
import { createStoredSettings, installedStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { readSetting } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import { sealedDigest } from "@/lib/storage/settings-record";
import { HIGHEST_SETTINGS_VERSION, type SealedStorageProvider } from "@/lib/storage/types";
import { startAnsweringModelServer } from "../../helpers/answering-model-server";
import { setEgressFlag } from "../../helpers/egress-flag";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { withKeyFor } from "../../helpers/key-for";
import { changedOutsideStudio, settingsRecord, settingsRecordTime } from "../../helpers/settings-record";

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

const { GET, POST } = await import("@/app/api/admin/settings/revert/route");
const { GET: getSettings, POST: saveSettings } = await import("@/app/api/admin/settings/route");
const { POST: explain } = await import("@/app/api/ai/explain/route");

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const E = "LLM_MODEL_EFFORT";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const SETTINGS_URL = "http://localhost:3000/api/admin/settings";
const REVERT_URL = `${SETTINGS_URL}/revert`;
const ADDRESS = "LIBREDB_MCP_URL";
const LABEL = "LIBREDB_MCP_TOKEN_LABEL";
const ONE = "https://one.test/api/mcp";
const TWO = "https://two.test/api/mcp";
const PROXY = "https://proxy.test/v1";
const OTHER = "https://other.test/v1";

type Texts = Readonly<Record<string, string>>;

const environment = { ...process.env };
let store: FakeSettingsStore;
/** Every line the process writes while a case runs. */
let written: string[];
let spies: { mockRestore(): void }[];

/** A Studio that holds nothing yet, over the same store. */
function restart(): void {
  installStoredSettings(createStoredSettings({ open: async () => store, waitMs: 40 }));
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
const highest = () => store.rows.at(-1)?.version ?? 0;
const newest = () => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;
const tables = () => structuredClone({ rows: store.rows, sealed: store.sealed });
/** The oldest first. */
const events = () => audit.getServerAuditBuffer().filter({ type: "settings" }).toReversed();

async function save(change: { set?: Texts; unset?: readonly string[] }): Promise<void> {
  const shown = withKeyFor(change, store.rows.length === 0 ? {} : newest().values);
  const body = JSON.stringify({ baseVersion: highest(), ...shown });
  const response = await saveSettings(new Request(SETTINGS_URL, { method: "POST", body }));
  expect(response.status, await response.clone().text()).toBe(200);
}

const ask = (version: number | string) => GET(new Request(`${REVERT_URL}?version=${version}`));

const post = (body: unknown) => POST(new Request(REVERT_URL, { method: "POST", body: JSON.stringify(body) }));

async function previewOf(version: number): Promise<RevertPreview> {
  const before = tables();
  const response = await ask(version);
  expect(response.status, await response.clone().text()).toBe(200);
  expect(tables()).toEqual(before);
  return (await response.json()) as RevertPreview;
}

/** The body that approves `version` over `baseVersion`, as a preview without a key would have it. */
const wanted = (version: number, baseVersion: number): SettingsRevert => ({
  baseVersion,
  version,
  at: settingsRecordTime(version),
  key: "none",
  mcpLabel: "none",
});

/** The body that approves what `preview` said. */
const approved = ({ base, version, at, key, mcpLabel }: RevertPreview): SettingsRevert => ({
  baseVersion: base,
  version,
  at,
  key,
  mcpLabel,
});

/** Goes back as its preview says. */
async function goBack(version: number): Promise<SettingsAnswer> {
  const response = await post(approved(await previewOf(version)));
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as SettingsAnswer;
}

/** Holds that going back is refused with this answer and that both tables are untouched. */
async function refused(body: unknown, status: number, expected: SettingsRefusal): Promise<void> {
  const before = tables();
  const response = await post(body);
  expect(await response.json()).toEqual(expected);
  expect(response.status).toBe(status);
  expect(tables()).toEqual(before);
}

describe("access", () => {
  const both = () => [ask(1), post(wanted(1, 0))];

  test("401 without a session and 403 for a user, with its audit line, for both methods, and nothing is cached", async () => {
    mockGetSession.mockImplementation(async () => null);
    for (const response of await Promise.all(both())) expect(response.status).toBe(401);
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "user" }));
    for (const response of await Promise.all(both())) {
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    const denied = written.filter((line) => line.includes("insufficient_role"));
    expect(denied.map((line) => (JSON.parse(line) as { route: string }).route)).toEqual([
      "GET /api/admin/settings/revert",
      "POST /api/admin/settings/revert",
    ]);
    expect(store.versionReads).toBe(0);
  });
});

describe("control 3.52: the key after going back", () => {
  test("to another address is gone from both tables, and no request leaves for that address", async () => {
    const server = await startAnsweringModelServer();
    let requests = 0;
    server.answer = (response) => {
      requests += 1;
      response.writeHead(500).end();
    };
    try {
      await save({ set: { [P]: "openai", [U]: `http://${server.host}/v1`, [K]: aKey() } });
      await save({ set: { [U]: PROXY, [K]: aKey() } });
      expect(await previewOf(1)).toMatchObject({ key: "removed", needsRecentSignIn: true });
      const answer = await goBack(1);
      expect(newest()).toMatchObject({ version: 3, changed: [U, K] });
      expect(newest().secrets).toEqual({});
      expect(store.sealed).toEqual({});
      expect(readSetting(K)).toEqual({ from: "default" });
      expect(answer.states.ai.on).toBe(false);
      const question = JSON.stringify({ query: "SELECT 1" });
      const asked = await explain(
        new NextRequest("http://localhost:3000/api/ai/explain", { method: "POST", body: question }),
      );
      expect(asked.status).toBe(503);
      expect(requests).toBe(0);
    } finally {
      await server.stop();
    }
  });

  test("that was removed since does not come back, also with its old row put back", async () => {
    await save({ set: { [P]: "openai", [K]: aKey() } });
    const { sealed } = tables();
    await save({ unset: [K], set: { [UPLOAD]: "5" } });
    store.sealed = sealed;
    expect(await previewOf(1)).toMatchObject({ key: "none" });
    await goBack(1);
    expect(newest().changed).toEqual([UPLOAD]);
    expect(newest().secrets).toEqual({});
    expect(readSetting(K)).toEqual({ from: "default" });
  });

  describe("on a Studio that started on a refused record", () => {
    /** Saves a key with version 1, goes on with `since`, and starts Studio over the record of a newer one. */
    async function restarted(since: () => Promise<void> = async () => {}, address = PROXY): Promise<string> {
      const key = aKey();
      await save({ set: { [P]: "openai", [U]: address, [K]: key } });
      await since();
      store.rows.push(settingsRecord(highest() + 1, { v: 2 }));
      restart();
      return key;
    }

    /** Goes back to version 1 and holds that no key is left in either table. */
    async function losesKey(key: RevertPreview["key"]): Promise<void> {
      expect(await previewOf(1)).toMatchObject({ key, needsRecentSignIn: true });
      await goBack(1);
      expect(newest().secrets).toEqual({});
      expect(store.sealed).toEqual({});
      expect(readSetting(K)).toEqual({ from: "default" });
    }

    test("stays where it is the one the version was saved with", async () => {
      const key = await restarted();
      const { sealed } = tables();
      const preview = await previewOf(1);
      expect(preview).toMatchObject({ key: "stays", needsRecentSignIn: true });
      await refused({ ...approved(preview), key: "removed" }, 409, {
        error:
          "Nothing was saved: going back to version 1 does not change what its preview said. Look at the preview again.",
        reason: "settings-conflict",
        version: 2,
      });
      audit.getServerAuditBuffer().clear();
      await goBack(1);
      expect(newest().changed.toSorted()).toEqual([U, P]);
      expect(events()).toMatchObject([{ action: "revert", result: "success", settings: `${P}, ${U}` }]);
      expect(newest().secrets).toEqual({ [K]: sealedDigest(sealed[K]) });
      expect(store.sealed).toEqual(sealed);
      expect(readSetting(K)).toEqual({ from: "store", text: key });
    });

    test("that stays is sent with the next request", async () => {
      const server = await startAnsweringModelServer();
      const sent: (string | undefined)[] = [];
      server.answer = (response, request) => {
        sent.push(request.headers.authorization);
        response.writeHead(401).end();
      };
      try {
        const key = await restarted(undefined, `http://${server.host}/v1`);
        await goBack(1);
        const body = JSON.stringify({ query: "SELECT 1" });
        await explain(new NextRequest("http://localhost:3000/api/ai/explain", { method: "POST", body }));
        expect(sent).toEqual([`Bearer ${key}`]);
      } finally {
        await server.stop();
      }
    });

    test("is gone where another one was saved since", async () => {
      await restarted(() => save({ set: { [K]: aKey() } }));
      await losesKey("removed");
    });

    test("is none where it was removed since", async () => {
      await restarted(() => save({ unset: [K] }));
      await losesKey("none");
    });

    test.each([
      [U, OTHER],
      [P, "gemini"],
    ])("is gone where %s names another place now", async (name, text) => {
      await restarted();
      process.env[name] = text;
      await losesKey("removed");
    });

    test("is gone where another sealed text was put beside the record", async () => {
      await restarted();
      store.sealed = { [K]: sealModelKey(aKey(), { [P]: "openai", [U]: PROXY }).sealed };
      await losesKey("removed");
    });
  });

  test("stays where the address does not change", async () => {
    const key = aKey();
    await save({ set: { [P]: "openai", [M]: "gpt-4o", [K]: key } });
    await save({ set: { [M]: "gpt-4.1" } });
    expect(await previewOf(1)).toMatchObject({ key: "stays", needsRecentSignIn: false });
    await goBack(1);
    expect(newest().secrets).toEqual({ [K]: sealedDigest(store.sealed[K]) });
    expect(readSetting(K)).toEqual({ from: "store", text: key });
  });
});

describe("the preview", () => {
  test("names the version, its base, and each value that changes, with what keeps it out of force", async () => {
    store.rows = [
      settingsRecord(1, { by: "bob@example.com", values: { [M]: "gpt-4o", [UPLOAD]: "5" } }),
      settingsRecord(2, { values: { [M]: "gpt-4.1", [DOWNLOAD]: "7" } }),
    ];
    process.env[UPLOAD] = "9";
    expect(await previewOf(1)).toEqual({
      version: 1,
      at: (JSON.parse(store.rows[0].document) as SettingsDocument).at,
      by: "bob@example.com",
      base: 2,
      nowKnown: true,
      changes: [
        { name: M, label: "Model", now: "gpt-4.1", after: "gpt-4o", shown: true, lockedBy: null },
        { name: DOWNLOAD, label: "Largest download", now: "7", after: null, shown: true, lockedBy: null },
        { name: UPLOAD, label: "Largest upload", now: null, after: "5", shown: true, lockedBy: UPLOAD },
      ],
      key: "none",
      mcpLabel: "none",
      problems: {},
      needsRecentSignIn: false,
    });
    expect(events()).toEqual([]);
  });

  /** What each case has in the store, with the version it goes back to. */
  const FIXTURES: readonly (readonly [string, () => Promise<number>])[] = [
    [
      "another model",
      async () => {
        await save({ set: { [P]: "openai", [M]: "gpt-4o", [K]: aKey() } });
        await save({ set: { [M]: "gpt-4.1", [UPLOAD]: "5" } });
        return 1;
      },
    ],
    [
      "another address",
      async () => {
        await save({ set: { [P]: "openai", [U]: OTHER, [K]: aKey() } });
        await save({ set: { [U]: PROXY, [K]: aKey() } });
        return 1;
      },
    ],
    [
      "names this Studio does not know",
      async () => {
        store.rows = [settingsRecord(1, { values: { LATER: "x" } }), settingsRecord(2, { values: { NOW: "y" } })];
        return 1;
      },
    ],
    [
      "a refused record, after a restart",
      async () => {
        await save({ set: { [P]: "openai", [K]: aKey() } });
        await save({ set: { [U]: PROXY, [K]: aKey() } });
        store.rows[1] = changedOutsideStudio(store.rows[1], PROXY, OTHER);
        restart();
        return 1;
      },
    ],
    [
      "a refused record that says the version's own values, still running",
      async () => {
        await save({ set: { [P]: "openai", [U]: OTHER } });
        await save({ set: { [U]: PROXY, [M]: "gpt-4.1", [K]: aKey() } });
        store.rows[1] = changedOutsideStudio(store.rows[1], PROXY, OTHER);
        return 1;
      },
    ],
    [
      "the newest version deleted, still running",
      async () => {
        await save({ set: { [P]: "openai", [U]: OTHER } });
        await save({ set: { [U]: PROXY, [M]: "gpt-4.1", [K]: aKey() } });
        store.rows.pop();
        return 1;
      },
    ],
    [
      "a record of a newer Studio, still running",
      async () => {
        await save({ set: { [UPLOAD]: "5" } });
        await save({ set: { [P]: "openai", [U]: PROXY } });
        store.rows.push(settingsRecord(3, { v: 2 }));
        return 1;
      },
    ],
  ];

  /** What each case saves, with the variables it sets then, and the label after going back to the first. */
  test.each<[string, readonly Texts[], Texts, RevertPreview["mcpLabel"]]>([
    ["another label", [{ [ADDRESS]: ONE, [LABEL]: "team-a" }, { [LABEL]: "team-b" }], {}, "kept"],
    [
      "another address",
      [
        { [ADDRESS]: ONE, [LABEL]: "team-a" },
        { [ADDRESS]: TWO, [LABEL]: "team-a" },
      ],
      {},
      "new",
    ],
    ["another file limit", [{ [ADDRESS]: ONE, [LABEL]: "team-a", [UPLOAD]: "5" }, { [UPLOAD]: "6" }], {}, "same"],
    [
      "another address behind a variable",
      [
        { [ADDRESS]: ONE, [LABEL]: "team-a" },
        { [ADDRESS]: TWO, [LABEL]: "team-a" },
      ],
      { [ADDRESS]: "https://three.test/api/mcp" },
      "same",
    ],
    [
      "another label behind a variable",
      [{ [ADDRESS]: ONE, [LABEL]: "team-a" }, { [LABEL]: "team-b" }],
      { [LABEL]: "of-the-environment" },
      "kept",
    ],
    [
      "another address, with the label behind a variable",
      [
        { [ADDRESS]: ONE, [LABEL]: "team-a" },
        { [ADDRESS]: TWO, [LABEL]: "team-b" },
      ],
      { [LABEL]: "of-the-environment" },
      "new",
    ],
    ["no label", [{ [ADDRESS]: ONE }, { [ADDRESS]: TWO, [LABEL]: "team-a" }], {}, "none"],
  ])("says of the label of the MCP tokens what becomes of it: %s", async (_what, saves, behind, becomes) => {
    for (const set of saves) await save({ set });
    Object.assign(process.env, behind);
    const before = newest().values[LABEL];
    const { changes, mcpLabel } = await previewOf(1);
    expect(mcpLabel).toBe(becomes);
    const line = changes.find(({ name }) => name === LABEL);
    await goBack(1);
    const { values, changed } = newest();
    const old = (JSON.parse(store.rows[0].document) as SettingsDocument).values;
    expect({ ...values, [LABEL]: null }).toEqual({ ...old, [LABEL]: null });
    if (becomes === "new") {
      const lockedBy = behind[LABEL] === undefined ? null : LABEL;
      expect(line).toEqual({
        name: LABEL,
        label: "Token label",
        now: before,
        after: null,
        shown: true,
        lockedBy,
        renewed: true,
      });
      expect(values[LABEL]).toStartWith("studio-");
      expect(changed).toContain(LABEL);
    } else {
      expect(line?.renewed).toBeUndefined();
      expect(line === undefined).toBe(before === values[LABEL]);
      expect(values[LABEL]).toBe(becomes === "kept" ? before : old[LABEL]);
    }
  });

  test("shows no label it made up, also where another value stops the version", async () => {
    store.rows = [
      settingsRecord(1, { values: { [ADDRESS]: TWO, [LABEL]: "team-a", [UPLOAD]: "2 GiB" } }),
      settingsRecord(2, { values: { [ADDRESS]: ONE } }),
      settingsRecord(3, { values: { [ADDRESS]: TWO, [LABEL]: "two\nlines" } }),
      settingsRecord(4, { values: { [ADDRESS]: ONE, [LABEL]: "team-b" } }),
    ];
    const stopped = await previewOf(1);
    expect(Object.keys(stopped.problems)).toEqual([UPLOAD]);
    expect(stopped.changes.find(({ name }) => name === LABEL)).toMatchObject({ after: null, renewed: true });
    expect(JSON.stringify(stopped)).not.toContain("studio-");
    // The version's own that cannot be used stops nothing: it would not be taken anyway.
    const unusable = await previewOf(3);
    expect(unusable.problems).toEqual({});
    expect(unusable.changes).toEqual([
      { name: ADDRESS, label: "MCP address", now: ONE, after: TWO, shown: true, lockedBy: null },
      { name: LABEL, label: "Token label", now: "team-b", after: null, shown: true, lockedBy: null, renewed: true },
    ]);
    // With none stored now it would be, so it is the problem, and none is made in its place.
    store.rows.push(settingsRecord(5, { values: { [ADDRESS]: ONE } }));
    const taken = await previewOf(3);
    expect(Object.keys(taken.problems)).toEqual([LABEL]);
    expect(taken.changes).toEqual([
      { name: ADDRESS, label: "MCP address", now: ONE, after: TWO, shown: true, lockedBy: null },
      { name: LABEL, label: "Token label", now: null, after: null, shown: false, lockedBy: null },
    ]);
  });

  test("changes nothing for a version that differs in the label of the MCP tokens alone, and shows neither label", async () => {
    await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-a" } });
    await save({ set: { [LABEL]: "team-b" } });
    mockGetSession.mockImplementation(async () => admin(seconds() - 601));
    const preview = await previewOf(1);
    expect(preview).toMatchObject({ changes: [], mcpLabel: "kept", problems: {}, needsRecentSignIn: false });
    expect(JSON.stringify(preview)).not.toMatch(/team-[ab]/);
  });

  /** The values in force, or those the newest record says where this Studio holds none. */
  const valuesNow = (): Texts => installedStoredSettings()?.snapshot().held?.values ?? newest().values;

  test.each(FIXTURES)("says what the write does: %s", async (_what, prepare) => {
    const version = await prepare();
    const before = { values: valuesNow(), key: store.sealed[K] };
    const { changes, key, nowKnown } = await previewOf(version);
    expect(nowKnown).toBe(true);
    await goBack(version);
    const after = newest();
    const names = Object.keys({ ...before.values, ...after.values });
    const differs = names.filter((name) => before.values[name] !== after.values[name]);
    expect(changes.map(({ name }) => name).toSorted()).toEqual(differs.toSorted());
    for (const { name, shown, ...change } of changes) {
      const texts = [before.values[name] ?? null, after.values[name] ?? null];
      expect([change.now, change.after]).toEqual(shown ? texts : [null, null]);
    }
    expect(store.sealed).toEqual(key === "stays" ? { [K]: before.key } : {});
    expect(after.secrets[K] !== undefined).toBe(key === "stays");
  });

  test("shows no text of a name this Studio does not know, and none a save would refuse", async () => {
    const [unknown, address] = [randomUUID(), `https://ada:${randomUUID()}@example.com/v1`];
    store.rows = [settingsRecord(1, { values: { LATER: unknown, [U]: address } }), settingsRecord(2)];
    const response = await ask(1);
    const text = await response.text();
    const { changes, problems } = JSON.parse(text) as RevertPreview;
    expect(changes).toEqual([
      { name: U, label: "API address", now: null, after: null, shown: false, lockedBy: null },
      { name: "LATER", label: null, now: null, after: null, shown: false, lockedBy: null },
    ]);
    expect(Object.keys(problems)).toEqual([U]);
    await post(wanted(1, 2));
    const everything = [text, ...written, JSON.stringify(events())].join("\n");
    expect([unknown, address].filter((marker) => everything.includes(marker))).toEqual([]);
  });

  test("says that it does not know what is stored now where nobody can read it", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } }), settingsRecord(2, { v: 2 })];
    restart();
    expect(await previewOf(1)).toMatchObject({ nowKnown: false, changes: [{ name: UPLOAD, now: null, after: "5" }] });
  });

  test("is about the store as it is, however recent the last read was", async () => {
    store.rows = [settingsRecord(1), settingsRecord(2)];
    expect(await previewOf(1)).toMatchObject({ base: 2, changes: [] });
    store.rows.push(settingsRecord(3, { values: { [UPLOAD]: "5" } }));
    expect(await previewOf(1)).toMatchObject({ base: 3, changes: [{ name: UPLOAD, now: "5", after: null }] });
  });

  test("names each other secret that goes over a refused record, and none that stays", async () => {
    const digest = randomUUID();
    const later = { secrets: { LATER_KEY: digest } };
    store.rows = [settingsRecord(1), settingsRecord(2, later)];
    store.sealed = { LATER_KEY: "sealed", LEFT_KEY: "sealed" };
    expect((await previewOf(1)).changes).toEqual([]);
    store.rows[1] = changedOutsideStudio(store.rows[1], digest, randomUUID());
    const gone = { label: null, now: null, after: null, shown: false, lockedBy: null };
    expect(await previewOf(1)).toMatchObject({ key: "none" });
    expect((await previewOf(1)).changes).toEqual([
      { name: "LATER_KEY", ...gone },
      { name: "LEFT_KEY", ...gone },
    ]);
    await goBack(1);
    expect(store.sealed).toEqual({});
    expect(newest().changed.toSorted()).toEqual(["LATER_KEY", "LEFT_KEY"]);
  });

  test("puts the names this version does not edit in their order, values and secrets alike", async () => {
    const later = { values: { UNHEARD: "x" }, secrets: { LATER_KEY: randomUUID() } };
    store.rows = [settingsRecord(1), changedOutsideStudio(settingsRecord(2, later), '"x"', '"y"')];
    store.sealed = { LATER_KEY: "sealed" };
    expect((await previewOf(1)).changes.map(({ name }) => name)).toEqual(["LATER_KEY", "UNHEARD"]);
  });

  test("is refused as the write is for a version it cannot take, without an event", async () => {
    store.rows = [settingsRecord(1), settingsRecord(2, { v: 2 }), settingsRecord(3)];
    store.rows[0] = changedOutsideStudio(store.rows[0], "ada", "eve");
    const bad = "Name a version as a whole number from 1 to 2147483647.";
    for (const text of ["", "0", "1.5", "1e1", "-1", " 1", "x", String(HIGHEST_SETTINGS_VERSION + 1)]) {
      // oxlint-disable-next-line no-await-in-loop -- one question after the other.
      const response = await ask(encodeURIComponent(text));
      expect(response.status, text).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await response.json()).toEqual({ error: bad, reason: "settings-invalid", problems: {} });
    }
    const errors = await Promise.all([1, 2, 9].map(async (version) => (await ask(version)).json()));
    expect(errors).toEqual([
      { error: CHANGED_VERSION, reason: "settings-record-refused" },
      {
        error: "Version 2 was saved by a newer Studio that this version cannot read.",
        reason: "settings-record-refused",
      },
      { error: "The store holds no version 9.", reason: "settings-record-refused" },
    ]);
    store.failWith(new Error("connection refused"));
    const response = await ask(3);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "The settings store did not answer.",
      reason: "settings-store-unavailable",
    });
    expect(events()).toEqual([]);
  });
});

const CHANGED_VERSION =
  "Version 1 was changed outside Studio, or Studio's encryption key changed since it was saved. Studio cannot say who saved it.";

describe("going back", () => {
  test("writes the older values as a new version that names the other, in force at once, with one event", async () => {
    await save({ set: { [UPLOAD]: "5" } });
    await save({ set: { [UPLOAD]: "7", [DOWNLOAD]: "7" } });
    audit.getServerAuditBuffer().clear();
    const answer = await goBack(1);
    expect(newest()).toMatchObject({ version: 3, action: "revert", wentBackTo: 1, values: { [UPLOAD]: "5" } });
    expect(answer.record).toMatchObject({ state: "applied", version: 3 });
    expect(answer.history?.[0]).toMatchObject({ version: 3, action: "revert", wentBackTo: 1 });
    expect(readSetting(UPLOAD)).toEqual({ from: "store", text: "5" });
    expect(events()).toMatchObject([
      {
        action: "revert",
        target: "version 3",
        details: "to version 1",
        result: "success",
        settings: `${UPLOAD}, ${DOWNLOAD}`,
      },
    ]);
  });

  test("to the same values writes no version and no event", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } }), settingsRecord(2, { values: { [UPLOAD]: "5" } })];
    expect((await previewOf(1)).changes).toEqual([]);
    expect((await goBack(1)).record.version).toBe(2);
    expect(store.rows).toHaveLength(2);
    expect(events()).toEqual([]);
  });

  test("writes a name this Studio does not know again", async () => {
    store.rows = [settingsRecord(1, { values: { LATER: "x" } }), settingsRecord(2)];
    await goBack(1);
    expect(newest()).toMatchObject({ values: { LATER: "x" }, changed: ["LATER"] });
    expect(events()).toMatchObject([{ settings: "1 unknown name" }]);
  });

  test("leaves a refused record, after a restart too", async () => {
    await save({ set: { [UPLOAD]: "5" } });
    await save({ set: { [UPLOAD]: "7" } });
    store.rows[1] = changedOutsideStudio(store.rows[1], '"7"', '"9"');
    restart();
    expect(await previewOf(1)).toMatchObject({
      base: 2,
      needsRecentSignIn: true,
      changes: [{ name: UPLOAD, now: "9", after: "5" }],
    });
    const { record } = await goBack(1);
    expect(record).toMatchObject({ state: "applied", version: 3, heldVersion: 3 });
    expect(readSetting(UPLOAD)).toEqual({ from: "store", text: "5" });
  });
});

describe("a refusal of going back", () => {
  test.each([
    ["no object", "text"],
    ["no version", { ...wanted(1, 1), version: undefined }],
    ["a version of zero", wanted(0, 1)],
    ["a version in text", { ...wanted(1, 1), version: "1" }],
    ["a version past the highest", { ...wanted(1, 1), version: HIGHEST_SETTINGS_VERSION + 1 }],
    ["no base", { ...wanted(1, 1), baseVersion: undefined }],
    ["a base below zero", wanted(1, -1)],
    ["no time of the version", { ...wanted(1, 1), at: undefined }],
    ["no word about the key", { ...wanted(1, 1), key: undefined }],
    ["another word about the key", { ...wanted(1, 1), key: "kept" }],
    ["no word about the label", { ...wanted(1, 1), mcpLabel: undefined }],
    ["another word about the label", { ...wanted(1, 1), mcpLabel: "stays" }],
  ])("of a body that is none: %s", async (_what, body) => {
    store.rows = [settingsRecord(1)];
    await refused(body, 400, { error: "Invalid request body", reason: "settings-invalid", problems: {} });
    expect(events()).toMatchObject([{ action: "revert", target: "version unknown", reason: "settings_invalid" }]);
  });

  test("of a body over the limit", async () => {
    const response = await post({ ...wanted(1, 0), more: "x".repeat(256 * 1024) });
    expect(response.status).toBe(413);
    expect(((await response.json()) as SettingsRefusal).error).toBe(
      "The request body is larger than this route reads.",
    );
  });

  test("on a server that stores no settings, for the preview too", async () => {
    process.env.LIBREDB_STORED_SETTINGS = "false";
    const reason = "settings-switched-off";
    const expected = { error: SETTINGS_READ_ONLY_SENTENCES[reason], reason } as const;
    await refused(wanted(1, 0), 409, expected);
    const response = await ask(1);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(expected);
  });

  test("of a version that is not there, was changed or is a newer Studio's", async () => {
    store.rows = [settingsRecord(1), settingsRecord(2, { v: 2 }), settingsRecord(3)];
    store.rows[0] = changedOutsideStudio(store.rows[0], "ada", "eve");
    const reason = "settings-record-refused";
    await refused(wanted(1, 3), 409, { error: CHANGED_VERSION, reason });
    const newer = "Version 2 was saved by a newer Studio that this version cannot read.";
    await refused(wanted(2, 3), 409, { error: newer, reason });
    await refused(wanted(9, 3), 409, { error: "The store holds no version 9.", reason });
    expect(events()).toMatchObject([
      { target: "version 3", details: "to version 1", reason: "settings_record_refused" },
      { target: "version 3", details: "to version 2", reason: "settings_record_refused" },
      { target: "version 3", details: "to version 9", reason: "settings_record_refused" },
    ]);
  });

  test("of a version saved over in between is a conflict with its number", async () => {
    store.rows = [settingsRecord(1), settingsRecord(2), settingsRecord(3)];
    await refused(wanted(1, 2), 409, {
      error: "Nothing was saved: the stored settings are at version 3 now.",
      reason: "settings-conflict",
      version: 3,
    });
  });

  test("where the preview said something else is a conflict: another version under the number, or another end of the key", async () => {
    const conflict: SettingsRefusal = {
      error:
        "Nothing was saved: going back to version 1 does not change what its preview said. Look at the preview again.",
      reason: "settings-conflict",
      version: 2,
    };
    await save({ set: { [P]: "openai", [K]: aKey() } });
    await save({ set: { [UPLOAD]: "5", [K]: aKey() } });
    store.rows[1] = changedOutsideStudio(store.rows[1], '"5"', '"6"');
    const running = await previewOf(1);
    expect(running.key).toBe("stays");
    // Another replica, which started on the refused record.
    restart();
    await refused(approved(running), 409, conflict);

    const preview = await previewOf(1);
    store.rows[0] = settingsRecord(1, { values: { [P]: "openai", [M]: "gpt-4o" } });
    await refused(approved(preview), 409, conflict);
    expect(events()).toMatchObject([
      { action: "save" },
      { action: "save" },
      { action: "revert", reason: "settings_conflict", details: "to version 1" },
      { action: "revert", reason: "settings_conflict", details: "to version 1" },
    ]);
    await goBack(1);
  });

  describe("where the label would end otherwise than its preview said", () => {
    const conflict = (version: number): SettingsRefusal => ({
      error:
        "Nothing was saved: going back to version 1 does not change what its preview said. Look at the preview again.",
      reason: "settings-conflict",
      version,
    });

    test("is a conflict on a replica that started on the refused record, though the key ends the same", async () => {
      await save({ set: { [P]: "openai", [K]: aKey(), [M]: "gpt-4o", [ADDRESS]: ONE, [LABEL]: "team-a" } });
      await save({ set: { [M]: "gpt-4.1" } });
      store.rows[1] = changedOutsideStudio(store.rows[1], "gpt-4.1", "gpt-4.2");
      const running = await previewOf(1);
      expect(running).toMatchObject({ key: "stays", mcpLabel: "same" });
      restart();
      await refused(approved(running), 409, conflict(2));
      expect(await previewOf(1)).toMatchObject({ key: "stays", mcpLabel: "new" });
      await goBack(1);
      expect(newest().values[LABEL]).toStartWith("studio-");
    });

    test("is a conflict on a replica with another address in its environment", async () => {
      await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-a" } });
      await save({ set: { [ADDRESS]: TWO } });
      process.env[ADDRESS] = TWO;
      const behind = await previewOf(1);
      expect(behind.mcpLabel).toBe("kept");
      delete process.env[ADDRESS];
      await refused(approved(behind), 409, conflict(2));
      expect((await previewOf(1)).mcpLabel).toBe("new");
      await goBack(1);
    });
  });

  test("of values a reader refuses together, with the reader's sentence in both methods", async () => {
    store.rows = [settingsRecord(1, { values: { [P]: "openai", [E]: "low" } }), settingsRecord(2)];
    process.env[P] = "gemini";
    const problems = {
      [E]: "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the gemini provider.",
    };
    expect((await previewOf(1)).problems).toEqual(problems);
    const error = "Nothing was saved: some values cannot be used.";
    await refused(wanted(1, 2), 400, { error, reason: "settings-invalid", problems });
  });

  test("of a value whose reader quotes a hidden one, which neither method shows", async () => {
    store.rows = [settingsRecord(1, { values: { [P]: "openai", [E]: "low" } }), settingsRecord(2)];
    process.env[M] = `https://ada:${randomUUID()}@h.test/x`;
    // As src/lib/agent/model-adapter.ts words it.
    spies.push(
      spyOn(modelReaders, "validModelEffort").mockImplementation(({ modelEffort, model }) => {
        if (modelEffort === undefined) return undefined;
        throw new LLMConfigError(`LLM_MODEL_EFFORT "${modelEffort}" was refused for the model "${model}" (openai).`);
      }),
    );
    const problems = {
      [E]: `Studio cannot use the value of ${M}, and does not show it, because it may hold a password or a key.`,
    };
    expect((await previewOf(1)).problems).toEqual(problems);
    const error = "Nothing was saved: some values cannot be used.";
    await refused(wanted(1, 2), 400, { error, reason: "settings-invalid", problems });
  });

  test("from a store that does not answer, or not for the version alone", async () => {
    store.rows = [settingsRecord(1), settingsRecord(2)];
    const expected: SettingsRefusal = {
      error: "Nothing was saved: the settings store did not answer.",
      reason: "settings-store-unavailable",
      nothingSaved: true,
    };
    const read = store.readSettingsVersion.bind(store);
    store.readSettingsVersion = () => Promise.reject(new Error("canceling statement due to statement timeout"));
    await refused(wanted(1, 2), 503, expected);
    store.readSettingsVersion = read;
    store.failWith(new Error("connection refused"));
    await refused(wanted(1, 2), 503, expected);
  });

  test("without a recent sign-in: another address of MCP, but not its switch, lifetime and label alone", async () => {
    const [address, label] = ["LIBREDB_MCP_URL", "LIBREDB_MCP_TOKEN_LABEL"];
    const now = { [address]: "https://one.test/api/mcp", [label]: "team-a", LIBREDB_MCP_ENABLED: "true" };
    store.rows = [
      settingsRecord(1, { values: { ...now, [address]: "https://two.test/api/mcp" } }),
      settingsRecord(2, { values: { [address]: now[address], LIBREDB_MCP_ENABLED: "true" } }),
      settingsRecord(3, {
        values: { ...now, [label]: "team-b", LIBREDB_MCP_ENABLED: "false", LIBREDB_MCP_TOKEN_TTL_DAYS: "7" },
      }),
      settingsRecord(4, { values: now }),
    ];
    mockGetSession.mockImplementation(async () => admin(seconds() - 601));
    for (const older of [1, 2]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal after the other.
      expect((await previewOf(older)).needsRecentSignIn).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await refused(wanted(older, 4), 403, {
        error: "Nothing was saved: this needs a sign-in from the last 10 minutes.",
        reason: "settings-sign-in-again",
      });
    }
    expect((await previewOf(3)).needsRecentSignIn).toBe(false);
    await goBack(3);
  });

  test("without a recent sign-in: another provider or address, a key that goes and a refused record, before any problem", async () => {
    store.rows = [
      settingsRecord(1, { values: { [P]: "openai" } }),
      settingsRecord(2, { values: { [P]: "no such provider" } }),
      settingsRecord(3, { values: { [UPLOAD]: "5" } }),
      settingsRecord(4),
    ];
    const again: SettingsRefusal = {
      error: "Nothing was saved: this needs a sign-in from the last 10 minutes.",
      reason: "settings-sign-in-again",
    };
    // An identity provider's access token says no time of a sign-in.
    for (const session of [admin(seconds() - 601), admin()]) {
      mockGetSession.mockImplementation(async () => session);
      // oxlint-disable-next-line no-await-in-loop -- one refusal after the other.
      await refused(wanted(1, 4), 403, again);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await refused(wanted(2, 4), 403, again);
    }
    // A limit alone needs none.
    await goBack(3);
    store.rows[4] = changedOutsideStudio(store.rows[4], '"5"', '"6"');
    await refused(wanted(3, 5), 403, again);
    mockGetSession.mockImplementation(async () => admin(seconds() - 599));
    await goBack(3);
  });
});

test("no answer, event or log line holds a key, its sealed text or a digest", async () => {
  const [first, second] = [aKey(), aKey()];
  await save({ set: { [P]: "openai", [U]: OTHER, [K]: first } });
  const sealedFirst = store.sealed[K];
  await save({ set: { [U]: PROXY, [K]: second } });
  const sealedSecond = store.sealed[K];
  const said = [JSON.stringify(await previewOf(1)), JSON.stringify(await goBack(1))];
  const everything = [...said, ...written, JSON.stringify(audit.getServerAuditBuffer().getAll())].join("\n");
  const markers = [first, second, sealedFirst, sealedSecond, sealedDigest(sealedFirst), sealedDigest(sealedSecond)];
  expect(markers.filter((marker) => everything.includes(marker))).toEqual([]);
});

test("a failure nobody expected is a 500 for both methods", async () => {
  installStoredSettings(null);
  const responses = await Promise.all([ask(1), post(wanted(1, 0))]);
  expect(responses.map(({ status }) => status)).toEqual([500, 500]);
});
