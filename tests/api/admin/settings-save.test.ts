/**
 * POST /api/admin/settings: a save on Admin, Settings, over the real service and a store in memory
 * (tests/helpers/fake-settings-store.ts). Each refusal is held to its answer, its audit event and the store's rows.
 *
 * Only getSession is replaced, spread over the real @/lib/auth, and for one case the reader of the upload limit. `WAIT` stands for the 2 seconds a caller waits at most.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as realUploadLimits from "@/lib/api/object-upload-limits";
import { clearRateLimitState, consumeRateLimit, limitFor } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import type { SettingRow, SettingsAnswer, SettingsRefusal } from "@/lib/settings/answer";
import { EDITABLE_SETTINGS, SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { SETTINGS_READ_ONLY_SENTENCES, type SettingsReadOnlyReason } from "@/lib/settings/screen-sentences";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { readSetting, type SettingSource } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import { HIGHEST_SETTINGS_VERSION, type SealedStorageProvider } from "@/lib/storage/types";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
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

// Taken once, since the import reads the replacement as soon as there is one.
const { uploadMaxBytes } = realUploadLimits;
/** The reader of the upload limit as a save asks it. */
let uploadReader = uploadMaxBytes;
mock.module("@/lib/api/object-upload-limits", () => ({
  ...realUploadLimits,
  uploadMaxBytes: (source?: SettingSource) => uploadReader(source),
}));

const { GET, POST } = await import("@/app/api/admin/settings/route");

const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const WAIT = 40;
const URL = "http://localhost:3000/api/admin/settings";
const NOTHING_USABLE = "Nothing was saved: some values cannot be used.";

const environment = { ...process.env };
let store: FakeSettingsStore;
/** Every line the process writes while a case runs. */
let written: string[];
let spies: { mockRestore(): void }[];

/** A Studio that holds nothing yet, over the same store. */
function restart(): void {
  installStoredSettings(createStoredSettings({ open: async () => store, waitMs: WAIT }));
}

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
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
  uploadReader = uploadMaxBytes;
  installStoredSettings(null);
  process.env = { ...environment };
  resetStorageEncryptionKey();
});

function post(body: unknown): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return POST(new Request(URL, { method: "POST", body: text, headers: { "Content-Type": "application/json" } }));
}

async function saved(body: unknown): Promise<SettingsAnswer> {
  const response = await post(body);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return answer as SettingsAnswer;
}

const newest = (): SettingsDocument => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;

const rowOf = ({ settings }: SettingsAnswer, name: string) =>
  settings.find((setting) => setting.name === name) as SettingRow;

/** The settings events so far, oldest first, without what every event has. */
function events() {
  return audit
    .getServerAuditBuffer()
    .getAll()
    .filter(({ type }) => type === "settings")
    .map(({ action, target, user, result, settings, reason }) => ({ action, target, user, result, settings, reason }));
}

/** The settings events so far as the lines a log pipeline reads, oldest first, without their id and time. */
function lines() {
  return written
    .filter((line) => line.startsWith('{"schema":'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(({ event }) => event === "settings")
    .map((line) => Object.fromEntries(Object.entries(line).filter(([key]) => key !== "id" && key !== "ts")));
}

/** Posts `body`, and holds that it is refused with this answer and one event, and that the store's rows are untouched. */
async function refused(
  body: unknown,
  status: number,
  expected: SettingsRefusal,
  event: { reason: audit.AuditReason; target: string; action?: string; settings?: string },
): Promise<void> {
  const before = structuredClone({ rows: store.rows, sealed: store.sealed });
  const seen = events().length;
  const response = await post(body);
  expect(await response.json()).toEqual(expected);
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect({ rows: store.rows, sealed: store.sealed }).toEqual(before);
  expect(events().slice(seen)).toEqual([
    { action: "save", user: "admin", result: "failure", settings: undefined, ...event },
  ]);
}

/** A store at version 1, changed outside Studio, with a name this version does not edit and a sealed row. */
function refusedRecord() {
  const row = settingsRecord(1, { values: { [UPLOAD]: "5", LATER: "x" }, secrets: { LATER_KEY: "digest" } });
  store.rows = [row];
  store.sealed = { LATER_KEY: "sealed" };
  return { row, change: () => (store.rows = [changedOutsideStudio(row, '"5"', '"6"')]) };
}

describe("access", () => {
  test("401 without a session, 403 to a user with its audit line, and neither is cached", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const anonymous = await post({ baseVersion: 0 });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("cache-control")).toBe("no-store");
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });
    const user = await post({ baseVersion: 0, set: { [UPLOAD]: "5" } });
    expect(user.status).toBe(403);
    expect(user.headers.get("cache-control")).toBe("no-store");
    expect(await user.json()).toMatchObject({ code: "ADMIN_REQUIRED" });
    expect(audit.getServerAuditBuffer().getAll()).toContainEqual(
      expect.objectContaining({ reason: "insufficient_role", user: "user", target: "POST /api/admin/settings" }),
    );
    expect(store.rows).toEqual([]);
  });

  test("with every limit of the environment at its tightest, ten saves in a row are taken", async () => {
    for (const { name } of SETTINGS) if (/^RATE_LIMIT_\w+_MAX$/.test(name)) process.env[name] = "1";
    for (let version = 0; version < 9; version++) {
      const answer = await saved({ baseVersion: version, set: { [UPLOAD]: String(version), [DOWNLOAD]: "1" } });
      expect(answer.record.version).toBe(version + 1);
    }
    const last = await saved({ baseVersion: 9, unset: [UPLOAD, DOWNLOAD] });
    expect(newest().values).toEqual({});
    expect(rowOf(last, UPLOAD)).toMatchObject({ source: "default", stored: null });
  });
});

test("a server that stores settings without the service answers 500 to both methods", async () => {
  installStoredSettings(null);
  for (const response of [await GET(new Request(URL)), await post({ baseVersion: 0, set: { [UPLOAD]: "5" } })]) {
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(written.join("\n")).toContain("The stored settings service is not installed.");
});

test("a storage key that cannot sign is a defect of the server: 500, and nothing is written", async () => {
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID().slice(0, 8);
  resetStorageEncryptionKey();
  const response = await post({ baseVersion: 0, set: { [UPLOAD]: "5" } });
  expect(response.status).toBe(500);
  expect(((await response.json()) as { error: string }).error).toStartWith("STORAGE_ENCRYPTION_KEY is too short");
  expect(store.rows).toEqual([]);
});

describe("a save", () => {
  test("is written, in force at once, answered as GET answers it, and recorded by name", async () => {
    const answer = await saved({ baseVersion: 0, set: { [UPLOAD]: "5" } });
    expect(answer.record).toMatchObject({ state: "applied", version: 1, by: "admin" });
    expect(rowOf(answer, UPLOAD)).toMatchObject({ source: "store", value: "5" });
    expect(readSetting(UPLOAD)).toEqual({ from: "store", text: "5" });
    expect(newest()).toMatchObject({ version: 1, by: "admin", action: "save", changed: [UPLOAD] });
    expect(await (await GET(new Request(URL))).json()).toEqual(answer);
    expect(events()).toEqual([
      { action: "save", target: "version 1", user: "admin", result: "success", settings: UPLOAD, reason: undefined },
    ]);
  });

  test("a value pasted with a line break at its end is saved without it", async () => {
    await saved({ baseVersion: 0, set: { [UPLOAD]: " 1048576\r\n" } });
    expect(newest().values).toEqual({ [UPLOAD]: "1048576" });
  });

  test("keeps the other values, and what a newer Studio saved", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5", LATER: "x" }, secrets: { LATER_KEY: "digest" } })];
    store.sealed = { LATER_KEY: "sealed" };
    await saved({ baseVersion: 1, set: { [DOWNLOAD]: "7" } });
    expect(newest()).toMatchObject({
      values: { [UPLOAD]: "5", [DOWNLOAD]: "7", LATER: "x" },
      secrets: { LATER_KEY: "digest" },
      changed: [DOWNLOAD],
    });
    expect(store.sealed).toEqual({ LATER_KEY: "sealed" });
  });

  test("that changes nothing writes no version and no event", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    const answer = await saved({ baseVersion: 1, set: { [UPLOAD]: "5 " }, unset: [DOWNLOAD] });
    expect(answer.record.version).toBe(1);
    expect((await saved({ baseVersion: 1 })).record.version).toBe(1);
    expect(store.rows).toHaveLength(1);
    expect(events()).toEqual([]);
  });

  test("clearing a value behind a variable is allowed, also behind one nobody can read", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5", [DOWNLOAD]: "5" } })];
    process.env[UPLOAD] = "7";
    process.env[DOWNLOAD] = "2 GiB";
    await saved({ baseVersion: 1, unset: [UPLOAD, DOWNLOAD] });
    expect(newest()).toMatchObject({ values: {}, changed: [UPLOAD, DOWNLOAD] });
  });

  test("a problem that was there before does not hold up another setting, and can be cleared", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "2 GiB" } })];
    const answer = await saved({ baseVersion: 1, set: { [DOWNLOAD]: "7" } });
    expect(rowOf(answer, UPLOAD).problem).not.toBeNull();
    await saved({ baseVersion: 2, unset: [UPLOAD] });
    expect(newest().values).toEqual({ [DOWNLOAD]: "7" });
  });

  test("and a refusal name their settings in the line on stdout", async () => {
    await saved({ baseVersion: 0, set: { [UPLOAD]: "5", [DOWNLOAD]: "7" } });
    expect((await post({ baseVersion: 1, set: { [UPLOAD]: "5" }, unset: ["LATER"] })).status).toBe(400);
    const line = { schema: "libredb.audit.v1", event: "settings", action: "save", actor: "admin", route: "version 1" };
    expect(lines()).toEqual([
      { ...line, outcome: "success", settings: `${UPLOAD}, ${DOWNLOAD}` },
      { ...line, outcome: "failure", reason: "settings_invalid", settings: `${UPLOAD}, 1 unknown name` },
    ]);
  });

  test("an audit event that cannot be written changes nothing of a save", async () => {
    spies.push(
      spyOn(audit, "emitAuditEvent").mockImplementation(() => {
        throw new Error("the sink is gone");
      }),
    );
    expect((await saved({ baseVersion: 0, set: { [UPLOAD]: "5" } })).record.version).toBe(1);
    expect(written.join("\n")).toContain("Failed to record settings audit event");
  });
});

describe("control 3.52: a save that is refused writes nothing", () => {
  test.each<[SettingsReadOnlyReason, Record<string, string>]>([
    ["settings-governance", { GOVERNANCE_SOURCE: "postgres" }],
    ["settings-local-storage", { STORAGE_PROVIDER: "local" }],
    ["settings-switched-off", { LIBREDB_STORED_SETTINGS: "false" }],
  ])("%s", async (reason, variables) => {
    Object.assign(process.env, variables);
    installStoredSettings(null);
    await refused(
      { baseVersion: 0, set: { [UPLOAD]: "5" } },
      409,
      { error: SETTINGS_READ_ONLY_SENTENCES[reason], reason },
      { reason: "settings_unavailable", target: "version 0", settings: UPLOAD },
    );
  });

  test.each([
    "not JSON",
    "[]",
    {},
    { baseVersion: -1 },
    { baseVersion: 1.5 },
    { baseVersion: "0" },
    { baseVersion: 0, set: [] },
    { baseVersion: 0, set: null },
    { baseVersion: 0, set: { [UPLOAD]: 5 } },
    { baseVersion: 0, unset: UPLOAD },
    { baseVersion: 0, unset: [5] },
    { baseVersion: 0, startOver: "yes" },
  ])("a body it cannot read: %j", async (body) => {
    await refused(
      body,
      400,
      { error: "Invalid request body", reason: "settings-invalid", problems: {} },
      { reason: "settings_invalid", target: "version unknown" },
    );
  });

  test("a body over 256 KiB, declared or not, and one a byte under it", async () => {
    const limit = 256 * 1024;
    const body = (bytes: number) => {
      const around = JSON.stringify({ baseVersion: 0, set: { [UPLOAD]: "" } }).length;
      return JSON.stringify({ baseVersion: 0, set: { [UPLOAD]: "5".repeat(bytes - around) } });
    };
    const event = { reason: "settings_invalid", target: "version unknown" } as const;
    const tooLarge: SettingsRefusal = {
      error: "The request body is larger than this route reads.",
      reason: "settings-invalid",
      problems: {},
    };
    await refused(body(limit + 1), 413, tooLarge, event);
    const declared = new Request(URL, { method: "POST", body: "{}", headers: { "Content-Length": String(limit + 1) } });
    expect((await POST(declared)).status).toBe(413);
    const taken = await post(body(limit));
    expect(taken.status).toBe(400);
    expect(await taken.json()).toMatchObject({ problems: { [UPLOAD]: "A value is at most 4096 characters long." } });
  });

  test("more names than the page has settings, set and cleared ones together", async () => {
    const unreadable: SettingsRefusal = { error: "Invalid request body", reason: "settings-invalid", problems: {} };
    const count = `${EDITABLE_SETTINGS.size + 1} unknown names`;
    const event = { reason: "settings_invalid", target: "version 0", settings: count } as const;
    const names = Array.from({ length: EDITABLE_SETTINGS.size + 1 }, (_, index) => `NAME_${index}`);
    const setting = (some: string[]) => Object.fromEntries(some.map((name) => [name, "5"]));
    for (const more of [
      { set: setting(names) },
      { set: setting(names.slice(1)), unset: names.slice(0, 1) },
      { unset: names },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal compares the events before and after it.
      await refused({ baseVersion: 0, ...more }, 400, unreadable, event);
    }
  });

  test("names the page does not edit, and names given twice", async () => {
    const invalid = (problems: Record<string, string>): SettingsRefusal => ({
      error: NOTHING_USABLE,
      reason: "settings-invalid",
      problems,
    });
    const target = "version 0";
    const reason = "settings_invalid" as const;
    const other = "This page does not edit this setting.";
    const others = (...names: string[]) => invalid(Object.fromEntries(names.map((name) => [name, other])));
    await refused(
      { baseVersion: 0, set: { JWT_SECRET: randomUUID() }, unset: ["constructor"] },
      400,
      others("JWT_SECRET", "constructor"),
      { reason, target, settings: "2 unknown names" },
    );
    await refused({ baseVersion: 0, set: { [UPLOAD]: "5" }, unset: ["LATER"] }, 400, others("LATER"), {
      reason,
      target,
      settings: `${UPLOAD}, 1 unknown name`,
    });
    await refused('{"baseVersion":0,"set":{"__proto__":"5"}}', 400, invalid(JSON.parse(`{"__proto__":"${other}"}`)), {
      reason,
      target,
      settings: "1 unknown name",
    });
    const both = invalid({ [UPLOAD]: "Set this setting or clear it, not both." });
    await refused({ baseVersion: 0, set: { [UPLOAD]: "5" }, unset: [UPLOAD] }, 400, both, {
      reason,
      target,
      settings: UPLOAD,
    });
    const twice = invalid({ [UPLOAD]: "This setting is named twice." });
    await refused({ baseVersion: 0, unset: [UPLOAD, UPLOAD] }, 400, twice, { reason, target, settings: UPLOAD });
    const startOver = invalid({ [UPLOAD]: "Starting over clears what it does not set, so leave this name out." });
    for (const [set, action] of [
      [{}, "discard"],
      [{ [UPLOAD]: "5" }, "start-over"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal compares the events before and after it.
      await refused({ baseVersion: 0, startOver: true, set, unset: [UPLOAD] }, 400, startOver, {
        reason,
        target,
        action,
        settings: UPLOAD,
      });
    }
  });

  test("a new value behind a variable", async () => {
    process.env[UPLOAD] = "7";
    const event = { reason: "settings_locked", target: "version 0" } as const;
    await refused(
      { baseVersion: 0, set: { [UPLOAD]: "5", [DOWNLOAD]: "5" } },
      409,
      {
        error: `Nothing was saved: ${UPLOAD} is set in the environment of the server, which wins over a value saved here.`,
        reason: "settings-locked",
        names: [UPLOAD],
      },
      { ...event, settings: `${UPLOAD}, ${DOWNLOAD}` },
    );
    process.env[DOWNLOAD] = "7";
    await refused(
      { baseVersion: 0, set: { [UPLOAD]: "5", [DOWNLOAD]: "5" } },
      409,
      {
        error: `Nothing was saved: ${UPLOAD} and ${DOWNLOAD} are set in the environment of the server, which wins over a value saved here.`,
        reason: "settings-locked",
        names: [UPLOAD, DOWNLOAD],
      },
      { ...event, settings: `${UPLOAD}, ${DOWNLOAD}` },
    );
  });

  test.each([["hangs"], ["fails"]])("a store that %s", async (how) => {
    if (how === "hangs") store.hang();
    else store.failWith(new Error("connection refused"));
    await refused(
      { baseVersion: 0, set: { [UPLOAD]: "5" } },
      503,
      {
        error: "Nothing was saved: the settings store did not answer.",
        reason: "settings-store-unavailable",
        nothingSaved: true,
      },
      { reason: "settings_unavailable", target: "version 0", settings: UPLOAD },
    );
  });

  test("another base than the store's version, also an empty store's", async () => {
    store.rows = [settingsRecord(8)];
    const conflict = (version: number): SettingsRefusal => ({
      error: `Nothing was saved: the stored settings are at version ${version} now.`,
      reason: "settings-conflict",
      version,
    });
    const set = { [UPLOAD]: "5" };
    const event = { reason: "settings_conflict", settings: UPLOAD } as const;
    await refused({ baseVersion: 7, set }, 409, conflict(8), { ...event, target: "version 7" });
    store.rows = [];
    restart();
    await refused({ baseVersion: 7, set }, 409, conflict(0), { ...event, target: "version 7" });
  });

  // The store answers a number above what JavaScript holds exactly as the nearest one it does.
  test.each([HIGHEST_SETTINGS_VERSION, 2 ** 63])("a newest row no version can follow: %d", async (version) => {
    store.rows = [settingsRecord(version, { at: settingsRecordTime(1) })];
    for (const startOver of [false, true]) {
      await refused(
        { baseVersion: version, set: { [UPLOAD]: "5" }, startOver },
        409,
        {
          error:
            'Nothing was saved: the newest row of settings_versions has the highest number there is. Delete every row whose version is 2147483647 or higher first (docs/STORAGE.md, "The settings tables").',
          reason: "settings-record-refused",
        },
        {
          reason: "settings_record_refused",
          target: `version ${version}`,
          settings: UPLOAD,
          action: startOver ? "start-over" : "save",
        },
      );
    }
  });

  test("a plain save over a record that is not in force, and starting over one that is", async () => {
    const { change } = refusedRecord();
    await refused(
      { baseVersion: 1, set: {}, startOver: true },
      409,
      {
        error: "Nothing was saved: the stored settings are in force again.",
        reason: "settings-conflict",
        version: 1,
      },
      { reason: "settings_conflict", target: "version 1", action: "discard" },
    );
    change();
    await refused(
      { baseVersion: 1, set: { [DOWNLOAD]: "5" } },
      409,
      {
        error: "Nothing was saved: the stored settings are not in force. Decide about them first.",
        reason: "settings-record-refused",
      },
      { reason: "settings_record_refused", target: "version 1", settings: DOWNLOAD },
    );
  });

  test("a value that cannot be used, and the good one beside it", async () => {
    await refused(
      { baseVersion: 0, set: { [UPLOAD]: "2 GiB", [DOWNLOAD]: "5" } },
      400,
      {
        error: NOTHING_USABLE,
        reason: "settings-invalid",
        problems: { [UPLOAD]: "Type a whole number of bytes, or 0: uploads are off." },
      },
      { reason: "settings_invalid", target: "version 0", settings: `${UPLOAD}, ${DOWNLOAD}` },
    );
    expect(readSetting(DOWNLOAD)).toEqual({ from: "default" });
  });

  test("a value the page takes and the setting's own reader refuses", async () => {
    const textOf = (source: SettingSource | undefined, name: typeof UPLOAD | typeof DOWNLOAD) => {
      const reading = source?.(name);
      return reading !== undefined && "text" in reading ? reading.text : null;
    };
    uploadReader = (source) => {
      const upload = textOf(source, UPLOAD);
      if (upload?.startsWith("13")) throw new Error("The upload limit cannot begin with 13");
      if (upload !== null && upload === textOf(source, DOWNLOAD)) throw new Error("Both limits are the same");
      return 1;
    };
    const problem = (sentence: string): SettingsRefusal => ({
      error: NOTHING_USABLE,
      reason: "settings-invalid",
      problems: { [UPLOAD]: sentence },
    });
    const begins = problem("The upload limit cannot begin with 13.");
    const event = { reason: "settings_invalid", target: "version 0" } as const;
    await refused({ baseVersion: 0, set: { [UPLOAD]: "13" } }, 400, begins, { ...event, settings: UPLOAD });

    // One it had before stays on its row and holds up no other setting, and no other bad value takes its place.
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "13" } })];
    const at1 = { ...event, target: "version 1" };
    await refused({ baseVersion: 1, set: { [UPLOAD]: "131" } }, 400, begins, { ...at1, settings: UPLOAD });
    const answer = await saved({ baseVersion: 1, set: { [DOWNLOAD]: "5" } });
    expect(rowOf(answer, UPLOAD).problem).toBe("The upload limit cannot begin with 13.");

    // One that comes to an untouched setting by the change of another does.
    await saved({ baseVersion: 2, set: { [UPLOAD]: "7" } });
    await refused({ baseVersion: 3, set: { [DOWNLOAD]: "7" } }, 400, problem("Both limits are the same."), {
      ...event,
      target: "version 3",
      settings: DOWNLOAD,
    });
  });

  test("the first step that fails answers", async () => {
    const outcome = async (body: unknown) => ((await (await post(body)).json()) as SettingsRefusal).reason;
    const old = async () => admin(seconds() - 610);
    const bad = { [UPLOAD]: "2 GiB" };

    process.env.LIBREDB_STORED_SETTINGS = "false";
    expect(await outcome("not JSON")).toBe("settings-switched-off");
    delete process.env.LIBREDB_STORED_SETTINGS;

    store.failWith(new Error("connection refused"));
    process.env[UPLOAD] = "7";
    expect(await outcome({ baseVersion: 9, set: { [UPLOAD]: "5" }, unset: ["LATER"] })).toBe("settings-invalid");
    expect(await outcome({ baseVersion: 9, set: { [UPLOAD]: "5" } })).toBe("settings-locked");
    delete process.env[UPLOAD];
    mockGetSession.mockImplementation(old);
    expect(await outcome({ baseVersion: 9, startOver: true, unset: ["LATER"] })).toBe("settings-invalid");
    expect(await outcome({ baseVersion: 9, startOver: true })).toBe("settings-sign-in-again");
    mockGetSession.mockImplementation(async () => admin(seconds()));
    expect(await outcome({ baseVersion: 9, set: bad })).toBe("settings-store-unavailable");
    store.failWith(null);

    const { change } = refusedRecord();
    expect(await outcome({ baseVersion: 1, startOver: true, set: bad })).toBe("settings-conflict");
    change();
    expect(await outcome({ baseVersion: 9, set: bad })).toBe("settings-conflict");
    expect(await outcome({ baseVersion: 1, set: bad })).toBe("settings-record-refused");
    store.rows = [settingsRecord(HIGHEST_SETTINGS_VERSION, { v: 2 })];
    expect(await outcome({ baseVersion: 9, set: bad })).toBe("settings-conflict");
    expect(store.rows).toHaveLength(1);
  });

  test("two at once on one base: one is saved, the other is told the version", async () => {
    store.rows = [settingsRecord(1)];
    const answers = await Promise.all(["5", "6"].map((text) => post({ baseVersion: 1, set: { [UPLOAD]: text } })));
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409]);
    const loser = answers.find(({ status }) => status === 409) as Response;
    expect(await loser.json()).toMatchObject({ reason: "settings-conflict", version: 2 });
    expect(store.rows).toHaveLength(2);
    const winner = answers[0].status === 200 ? "5" : "6";
    expect(newest().values).toEqual({ [UPLOAD]: winner });
    expect(events().map(({ result, target }) => [result, target])).toContainEqual(["failure", "version 1"]);
    expect(events()).toHaveLength(2);
  });
});

describe("a save whose outcome is not a plain yes", () => {
  test.each(["before", "after"] as const)("the store ends it with an error %s it wrote", async (when) => {
    store.loseNextCommit(when);
    const response = await post({ baseVersion: 0, set: { [UPLOAD]: "5" } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error:
        "The settings store did not confirm the save, so Studio does not know whether it was written. Load the settings again to see.",
      reason: "settings-store-unavailable",
    });
    expect(events()).toMatchObject([
      { action: "save", target: "version 0", result: "failure", reason: "settings_unavailable" },
    ]);
    const { record } = (await (await GET(new Request(URL))).json()) as SettingsAnswer;
    expect(record.version).toBe(when === "after" ? 1 : 0);
  });

  test("written, and not read again: the answer names the version, and the event is a success", async () => {
    const save = store.saveSettings.bind(store);
    store.saveSettings = async (write) => {
      await save(write);
      store.hang();
    };
    const response = await post({ baseVersion: 0, set: { [UPLOAD]: "5" } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error:
        "Version 1 is saved, but Studio could not read it back from the settings store, so this server does not use it yet. Load the settings again to see what is stored.",
      reason: "settings-store-unavailable",
      version: 1,
    });
    expect(events()).toMatchObject([{ target: "version 1", result: "success", reason: undefined }]);
  });
});

describe("control 3.52: deciding about a record that is not in force", () => {
  test("needs a sign-in from the last ten minutes", async () => {
    refusedRecord().change();
    // The last is the session of an identity provider's access token, which never carries the time.
    const bearer = {
      role: "admin",
      username: "admin",
      idpSubject: "ada",
      idpIssuer: "https://id.example.com",
    } as const;
    for (const session of [admin(seconds() - 610), admin(), bearer]) {
      mockGetSession.mockImplementation(async () => session);
      await refused(
        { baseVersion: 1, startOver: true, set: { [UPLOAD]: "5" } },
        403,
        {
          error: "Nothing was saved: this needs a sign-in from the last 10 minutes.",
          reason: "settings-sign-in-again",
        },
        { reason: "settings_sign_in_again", target: "version 1", action: "start-over", settings: UPLOAD },
      );
    }
    mockGetSession.mockImplementation(async () => admin(seconds() - 590));
    await saved({ baseVersion: 1, startOver: true, set: { [UPLOAD]: "5" } });
  });

  test("starting over writes the given values and drops the rest", async () => {
    refusedRecord().change();
    const answer = await saved({ baseVersion: 1, startOver: true, set: { [UPLOAD]: "6", [DOWNLOAD]: "7" } });
    expect(answer.record).toMatchObject({ state: "applied", version: 2, unknownNames: [] });
    expect(newest()).toMatchObject({
      action: "start-over",
      values: { [UPLOAD]: "6", [DOWNLOAD]: "7" },
      secrets: {},
      changed: [DOWNLOAD, "LATER_KEY"],
    });
    expect(store.sealed).toEqual({});
    expect(events()).toMatchObject([
      { action: "start-over", target: "version 2", result: "success", settings: `${DOWNLOAD}, 2 unknown names` },
    ]);
  });

  type Rows = ReturnType<typeof settingsRecord>[];
  const first = () => settingsRecord(1, { values: { [UPLOAD]: "5" } });
  // An older record and deleted rows are refused only by a Studio that still holds a later one.
  test.each<[string, "running" | "restarted", () => Rows]>([
    ["changed", "running", () => [changedOutsideStudio(first(), '"5"', '"6"')]],
    ["changed", "restarted", () => [changedOutsideStudio(first(), '"5"', '"6"')]],
    ["deleted", "running", () => []],
    ["older", "running", () => [settingsRecord(2, { at: settingsRecordTime(0) })]],
    ["newer", "running", () => [settingsRecord(2, { v: 2 })]],
    ["newer", "restarted", () => [settingsRecord(2, { v: 2 })]],
  ])("a sealed row no record names is named before and after it goes: %s, %s", async (reason, studio, rows) => {
    store.rows = [first()];
    if (studio === "running") await GET(new Request(URL));
    store.rows = rows();
    store.sealed = { LATER_KEY: "sealed", "Your session ended": "sealed" };
    const { record } = (await (await GET(new Request(URL))).json()) as SettingsAnswer;
    expect(record).toMatchObject({ reason, unknownNames: ["LATER_KEY"] });
    await saved({ baseVersion: record.version, startOver: true });
    expect(store.sealed).toEqual({});
    expect(newest().changed.filter((name) => name !== UPLOAD)).toEqual(["LATER_KEY"]);
    expect(events().at(-1)?.settings).toEndWith("1 unknown name");
  });

  test("starting over removes the rows the store hands over none of, and a plain save removes none of them", async () => {
    const read = store.readNewestSettings.bind(store);
    // Too long together, as src/lib/storage/settings-row.ts bounds them.
    spies.push(spyOn(store, "readNewestSettings").mockImplementation(async () => ({ ...(await read()), sealed: {} })));
    const sealed = { LATER_KEY: "sealed", OTHER_KEY: "sealed" };
    store.sealed = { ...sealed };
    await saved({ baseVersion: 0, set: { [UPLOAD]: "5" } });
    expect(store.sealed).toEqual(sealed);
    store.rows = [changedOutsideStudio(store.rows[0], '"5"', '"6"')];
    await saved({ baseVersion: 1, startOver: true });
    expect(store.sealed).toEqual({});
  });

  test("the secrets of an earlier genuine record are named, also without a sealed row", async () => {
    store.rows = [settingsRecord(1)];
    await GET(new Request(URL));
    store.rows = [settingsRecord(2, { at: settingsRecordTime(0), values: { LATER: "x" }, secrets: { OLD_KEY: "d" } })];
    const { record } = (await (await GET(new Request(URL))).json()) as SettingsAnswer;
    expect(record).toMatchObject({ reason: "older", unknownNames: ["LATER", "OLD_KEY"] });
    await saved({ baseVersion: 2, startOver: true });
    expect(newest().changed).toEqual(["LATER", "OLD_KEY"]);
    expect(events().at(-1)).toMatchObject({ settings: "2 unknown names" });
  });

  test("a new record says nothing a record Studio did not sign made up, and with nothing known names what it sets", async () => {
    const { row } = refusedRecord();
    store.sealed = {};
    store.rows = [changedOutsideStudio(row, '"LATER":"x"', '"MADE_UP":"x","SIGN_IN_AGAIN":"y"')];
    await saved({ baseVersion: 1, startOver: true, set: { [UPLOAD]: "5" } });
    expect(newest().changed).toEqual([]);
    expect(events().at(-1)).toMatchObject({ settings: "2 unknown names" });
    store.rows = [settingsRecord(3, { v: 2 })];
    restart();
    await saved({ baseVersion: 3, startOver: true, set: { [UPLOAD]: "5" } });
    expect(newest().changed).toEqual([UPLOAD]);
  });

  test("discarding writes an empty version", async () => {
    refusedRecord().change();
    await saved({ baseVersion: 1, startOver: true, set: {}, unset: [] });
    expect(newest()).toMatchObject({ action: "discard", values: {}, secrets: {}, changed: [UPLOAD, "LATER_KEY"] });
    expect(store.sealed).toEqual({});
    expect(readSetting(UPLOAD)).toEqual({ from: "default" });
    expect(events()).toMatchObject([{ action: "discard", target: "version 2" }]);
  });

  test("keeping sends the held values, also one behind a variable nobody can read", async () => {
    const { change } = refusedRecord();
    await GET(new Request(URL));
    change();
    process.env[UPLOAD] = "2 GiB";
    const { settings } = (await (await GET(new Request(URL))).json()) as SettingsAnswer;
    const held = settings.flatMap(({ name, stored }) => (stored === null ? [] : [[name, stored.held]]));
    expect(held).toEqual([[UPLOAD, "5"]]);
    await saved({ baseVersion: 1, startOver: true, set: Object.fromEntries(held) });
    expect(newest()).toMatchObject({ values: { [UPLOAD]: "5" }, changed: ["LATER", UPLOAD, "LATER_KEY"] });
    expect(newest().secrets).toEqual({});
  });

  test("a value that cannot be used is refused behind a variable too", async () => {
    refusedRecord().change();
    process.env[UPLOAD] = "7";
    await refused(
      { baseVersion: 1, startOver: true, set: { [UPLOAD]: "2 GiB" } },
      400,
      {
        error: NOTHING_USABLE,
        reason: "settings-invalid",
        problems: { [UPLOAD]: "Type a whole number of bytes, or 0: uploads are off." },
      },
      { reason: "settings_invalid", target: "version 1", action: "start-over", settings: UPLOAD },
    );
  });

  test("after every row was deleted the base is 0", async () => {
    store.rows = [settingsRecord(3, { values: { [UPLOAD]: "5" } })];
    await GET(new Request(URL));
    store.rows = [];
    const answer = await saved({ baseVersion: 0, startOver: true, set: { [UPLOAD]: "5" } });
    expect(answer.record).toMatchObject({ state: "applied", version: 1 });
  });
});

test("no answer, event or log line holds a value that was refused", async () => {
  const markers: string[] = [];
  const marker = () => {
    markers.push(randomUUID());
    return markers[markers.length - 1];
  };
  const said: string[] = [];
  const send = async (body: unknown, status: number) => {
    const response = await post(body);
    expect(response.status).toBe(status);
    said.push(await response.text());
  };
  const keyFor = { provider: marker(), address: marker() };
  await send({ baseVersion: 0, set: { [UPLOAD]: marker(), LLM_API_KEY: marker() }, keyFor }, 400);
  await send({ baseVersion: 0, set: { [UPLOAD]: marker(), [DOWNLOAD]: `${marker()}\n1` } }, 400);
  await send({ baseVersion: 0, set: { [UPLOAD]: [marker()] } }, 400);
  await send(`{"baseVersion":0,"set":{"${UPLOAD}":"${marker()}"`, 400);
  await send({ baseVersion: 3, set: { [UPLOAD]: marker() } }, 409);
  refusedRecord().change();
  await send({ baseVersion: 1, set: { [UPLOAD]: marker() } }, 409);
  await send({ baseVersion: 1, set: { [UPLOAD]: marker() }, startOver: true }, 400);
  process.env[UPLOAD] = "7";
  await send({ baseVersion: 1, set: { [UPLOAD]: marker() } }, 409);
  store.failWith(new Error("connection refused"));
  await send({ baseVersion: 1, set: { [DOWNLOAD]: marker() } }, 503);
  const everything = [...said, ...written, JSON.stringify(audit.getServerAuditBuffer().getAll())].join("\n");
  expect(everything).toContain("settings_locked");
  expect(markers.filter((text) => everything.includes(text))).toEqual([]);
});

describe("the rate limits", () => {
  /** Each limit at the fewest requests in the longest window the page takes. */
  const TIGHTEST = Object.fromEntries(
    [...EDITABLE_SETTINGS].flatMap(([name, control]) =>
      name.startsWith("RATE_LIMIT_") && control.kind === "number"
        ? [[name, String(name.endsWith("_MAX") ? control.min : control.max)]]
        : [],
    ),
  );

  test.each(["on the page", "in the environment"])(
    "at their tightest, set %s, they keep no administrator from the page that changes them",
    async (place) => {
      expect(Object.keys(TIGHTEST)).toHaveLength(16);
      if (place === "on the page") await saved({ baseVersion: 0, set: TIGHTEST });
      else Object.assign(process.env, TIGHTEST);
      for (const bucket of ["ai", "query", "upload", "import", "paste"] as const) {
        expect(consumeRateLimit(bucket, "admin").allowed, bucket).toBe(true);
        expect(consumeRateLimit(bucket, "admin"), bucket).toMatchObject({ allowed: false, retryAfterSeconds: 86_400 });
      }

      const answer = (await (await GET(new Request(URL))).json()) as SettingsAnswer;
      expect(rowOf(answer, "RATE_LIMIT_QUERY_MAX").value).toBe("1");
      await saved({ baseVersion: answer.record.version, unset: Object.keys(TIGHTEST) });
      expect(consumeRateLimit("query", "admin").allowed).toBe(place === "on the page");
    },
  );

  test("a saved limit is in force for the next request", async () => {
    await saved({ baseVersion: 0, set: { RATE_LIMIT_LOGIN_MAX: "3", RATE_LIMIT_LOGIN_WINDOW_SEC: "900" } });
    expect(limitFor("login_client")).toEqual({ max: 3, windowSeconds: 900 });
  });

  test("a sign-in limit that could keep an administrator out is refused with the reason", async () => {
    const response = await post({
      baseVersion: 0,
      set: { RATE_LIMIT_LOGIN_ACCOUNT_MAX: "1", RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC: "3600" },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as SettingsRefusal).problems).toEqual({
      RATE_LIMIT_LOGIN_ACCOUNT_MAX:
        "Type a whole number of attempts from 3 to 1000000, or 0: no limit. A lower limit could keep you out of Studio after one or two failed sign-ins.",
      RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC:
        "Type a whole number of seconds from 1 to 900. A longer window could keep you out of Studio for more than 15 minutes.",
    });
    expect(store.rows).toEqual([]);
  });

  test("a variable whose number Studio does not use as it is holds up no save of another setting", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = "5000000";
    const answer = await saved({ baseVersion: 0, set: { RATE_LIMIT_QUERY_WINDOW_SEC: "120", [UPLOAD]: "5" } });
    expect(rowOf(answer, "RATE_LIMIT_QUERY_MAX").problem).toBe("Studio uses 1000000 instead of this value.");
    expect(limitFor("query")).toEqual({ max: 1_000_000, windowSeconds: 120 });
  });

  test("a variable locks its own number and leaves the other one of the limit open", async () => {
    process.env.RATE_LIMIT_AI_MAX = "50";
    const both = { RATE_LIMIT_AI_MAX: "10", RATE_LIMIT_AI_WINDOW_SEC: "120" };
    const locked = await post({ baseVersion: 0, set: both });
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ reason: "settings-locked", names: ["RATE_LIMIT_AI_MAX"] });
    await saved({ baseVersion: 0, set: { RATE_LIMIT_AI_WINDOW_SEC: "120" } });
    expect(limitFor("ai")).toEqual({ max: 50, windowSeconds: 120 });
  });
});
