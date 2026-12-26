/**
 * What the answer of Admin, Settings (src/lib/settings/screen.ts) says of the stored settings: the record as a whole,
 * and each row a stored value reaches. The service is the real one over a store in memory; `WAIT` stands for the 2
 * seconds a caller waits at most.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { type StoredRecord, sealModelKey } from "@/lib/settings/model-key";
import * as loader from "@/lib/seed/operator-loader";
import { SETTINGS } from "@/lib/settings/definitions";
import { settingsAnswer } from "@/lib/settings/screen";
import { SETTINGS_READ_ONLY_SENTENCES, type SettingsReadOnlyReason } from "@/lib/settings/screen-sentences";
import { createStoredSettings, installedStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { MCP_DEFAULT_URL_ENV } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { changedOutsideStudio, settingsRecord, settingsRecordTime } from "../../../helpers/settings-record";

const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const DEFAULT = "2147483648";
const WAIT = 40;
const NOT_SHOWN = "Studio cannot use the stored value, and does not show it.";
const SESSION: UserPayload = { role: "admin", username: "admin" };

const environment = { ...process.env };
let store: FakeSettingsStore;
let spies: { mockRestore(): void }[];

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  store = new FakeSettingsStore();
  spies = [
    spyOn(logger, "info").mockImplementation(() => undefined),
    spyOn(logger, "warn").mockImplementation(() => undefined),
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

/** A Studio that holds nothing yet, over the same store. */
function restart(): void {
  installStoredSettings(createStoredSettings({ open: async () => store, waitMs: WAIT }));
}

const answer = (session = SESSION): Promise<SettingsAnswer> => settingsAnswer(session);

function rowOf({ settings }: SettingsAnswer, name: string): SettingRow {
  return settings.find((setting) => setting.name === name) as SettingRow;
}

describe("the record", () => {
  test("empty: nothing was ever saved", async () => {
    expect((await answer()).record).toEqual({
      state: "empty",
      version: 0,
      heldVersion: 0,
      at: null,
      by: null,
      reason: null,
      sentence: null,
      unknownNames: [],
    });
  });

  test("applied: its version, when and by whom, and in their order the names this version does not edit", async () => {
    const values = { [UPLOAD]: "5", OTHER: "x", LATER: "x" };
    store.rows = [settingsRecord(4, { values, secrets: { LATER_KEY: "digest" } })];
    expect((await answer()).record).toEqual({
      state: "applied",
      version: 4,
      heldVersion: 4,
      at: settingsRecordTime(4),
      by: "ada@example.com",
      reason: null,
      sentence: null,
      unknownNames: ["LATER", "LATER_KEY", "OTHER"],
    });
  });

  test("unread: the store has not answered since the start", async () => {
    store.failWith(new Error("connection refused"));
    const { record, settings } = await answer();
    expect(record).toMatchObject({ state: "unread", version: 0, heldVersion: null, at: null, by: null });
    expect(record.sentence).toBe(
      "The settings store has not answered since Studio started, so Studio does not know what is saved in it.",
    );
    expect(settings.find(({ name }) => name === UPLOAD)).toMatchObject({
      source: "unknown",
      value: null,
      isSet: false,
      default: DEFAULT,
      stored: null,
      problem: unknownSettingSentence(UPLOAD, "unread"),
    });
  });

  test("applied while the store does not answer: what was read last, at once and without asking again", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    await answer();
    const release = store.hang();
    expect((await answer()).record.sentence).toBe(
      "The settings store did not answer the last check. These are the last values Studio read.",
    );
    const { reads } = store;
    const again = await answer();
    expect(store.reads).toBe(reads);
    expect(again.record).toMatchObject({ state: "applied", version: 1 });
    expect(rowOf(again, UPLOAD)).toMatchObject({ source: "store", value: "5" });
    release();
  });

  test("a store that failed is not asked again before the answer", async () => {
    await answer();
    store.failWith(new Error("connection refused"));
    await answer();
    const { reads } = store;
    expect((await answer()).record.sentence).toStartWith("The settings store did not answer");
    expect(store.reads).toBe(reads);
  });

  test("a save another replica made a moment ago is shown", async () => {
    await answer();
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    const { record, settings } = await answer();
    expect(record.version).toBe(1);
    expect(settings.find(({ name }) => name === UPLOAD)?.value).toBe("5");
  });

  test("refused, changed outside Studio: nobody is named, and what Studio holds stays in force", async () => {
    const row = settingsRecord(1, { values: { [UPLOAD]: "5" } });
    store.rows = [row];
    await answer();
    store.rows = [changedOutsideStudio(row, '"5"', '"6"')];
    const running = await answer();
    expect(running.record).toEqual({
      state: "refused",
      version: 1,
      heldVersion: 1,
      at: null,
      by: null,
      reason: "changed",
      sentence:
        "The stored settings were changed outside Studio, or Studio's encryption key changed since they were saved.",
      unknownNames: [],
    });
    expect(rowOf(running, UPLOAD)).toMatchObject({
      source: "store",
      value: "5",
      stored: { value: "6", held: "5", inForce: true },
      problem: null,
    });

    restart();
    const restarted = await answer();
    expect(restarted.record).toMatchObject({ state: "refused", reason: "changed", heldVersion: null });
    expect(rowOf(restarted, UPLOAD)).toMatchObject({
      source: "unknown",
      value: null,
      stored: { value: "6", held: null, inForce: false },
      problem: unknownSettingSentence(UPLOAD, "refused"),
    });
    expect(rowOf(restarted, DOWNLOAD)).toMatchObject({ source: "unknown", stored: null });
  });

  test("refused, deleted: the sentence names both versions, or that none is left", async () => {
    const [first, second] = [settingsRecord(1), settingsRecord(2, { values: { [UPLOAD]: "5", LATER: "x" } })];
    store.rows = [first, second];
    await answer();
    store.rows = [first];
    expect((await answer()).record).toMatchObject({
      state: "refused",
      reason: "deleted",
      version: 1,
      heldVersion: 2,
      at: settingsRecordTime(1),
      by: "ada@example.com",
      sentence:
        "Versions of the stored settings were deleted outside Studio: this Studio holds version 2, the newest in the store is 1.",
      unknownNames: ["LATER"],
    });
    store.rows = [];
    expect((await answer()).record).toMatchObject({
      version: 0,
      at: null,
      sentence:
        "Versions of the stored settings were deleted outside Studio: this Studio holds version 2, and the store holds none.",
    });
  });

  test("refused, older and newer: each with its sentence", async () => {
    store.rows = [settingsRecord(2)];
    await answer();
    store.rows = [settingsRecord(3, { at: settingsRecordTime(1), by: "eve@example.com", values: { LATER: "x" } })];
    expect((await answer()).record).toMatchObject({
      reason: "older",
      version: 3,
      by: "eve@example.com",
      sentence: "The stored settings were replaced outside Studio by an older version than the one this Studio holds.",
      unknownNames: ["LATER"],
    });
    store.rows = [settingsRecord(4, { v: 2, values: { [UPLOAD]: "5" } })];
    const newer = await answer();
    expect(newer.record).toMatchObject({
      reason: "newer",
      version: 4,
      at: null,
      sentence:
        "The stored settings were saved by a newer Studio that this version cannot read. They are not in force.",
    });
    expect(rowOf(newer, UPLOAD).stored).toBeNull();
  });
});

test("a refused record in a store that no longer answers says both", async () => {
  store.rows = [changedOutsideStudio(settingsRecord(1, { values: { [UPLOAD]: "5" } }), '"5"', '"6"')];
  await answer();
  store.failWith(new Error("connection refused"));
  expect((await answer()).record).toMatchObject({
    state: "refused",
    reason: "changed",
    sentence:
      "The stored settings were changed outside Studio, or Studio's encryption key changed since they were saved. The settings store did not answer the last check. These are the last values Studio read.",
  });
});

describe("the history", () => {
  test("holds the newest 20 of 25, newest first, each with who, when and which names", async () => {
    store.rows = Array.from({ length: 25 }, (_, index) => settingsRecord(index + 1, { changed: [UPLOAD, "LATER"] }));
    const { history } = await answer();
    expect(history?.map(({ version }) => version)).toEqual(Array.from({ length: 20 }, (_, index) => 25 - index));
    expect(history?.[0]).toEqual({
      version: 25,
      state: "genuine",
      at: settingsRecordTime(25),
      by: "ada@example.com",
      action: "save",
      wentBackTo: null,
      changed: [UPLOAD, "LATER"],
    });
  });

  test("a version that went back names the other, and an action of a later Studio is answered as it is", async () => {
    store.rows = [settingsRecord(1), settingsRecord(2, { action: "revert", wentBackTo: 1 })];
    store.rows.push(settingsRecord(3, { action: "merge" }));
    expect((await answer()).history).toMatchObject([
      { version: 3, action: "merge", wentBackTo: null },
      { version: 2, action: "revert", wentBackTo: 1 },
      { version: 1, action: "save", wentBackTo: null },
    ]);
  });

  test("a changed or a newer version shows its number and nothing it says", async () => {
    const marker = `marker-${randomUUID()}`;
    const says = { by: marker, action: marker, changed: [marker], values: { [UPLOAD]: marker } };
    const row = settingsRecord(1, { ...says, secrets: { A_SECRET: "one" } });
    store.rows = [changedOutsideStudio(row, "one", "two"), settingsRecord(2, { v: 2, ...says }), settingsRecord(3)];
    const read = await answer();
    const nothing = { at: null, by: null, action: null, wentBackTo: null, changed: [] };
    expect(read.history?.slice(1)).toEqual([
      { version: 2, state: "newer", ...nothing },
      { version: 1, state: "changed", ...nothing },
    ]);
    expect(JSON.stringify(read)).not.toContain(marker);
  });

  test("no line holds a value or a digest", async () => {
    const [value, digest, unknown] = [randomUUID(), randomUUID(), randomUUID()];
    const says = { values: { [UPLOAD]: value, LATER: unknown }, secrets: { A_SECRET: digest } };
    store.rows = [settingsRecord(1, says), settingsRecord(2)];
    const text = JSON.stringify(await answer());
    expect([value, digest, unknown].filter((marker) => text.includes(marker))).toEqual([]);
  });

  test("is there over a refused record too, each version judged by itself", async () => {
    const row = settingsRecord(2, { values: { [UPLOAD]: "5" } });
    store.rows = [settingsRecord(1), changedOutsideStudio(row, '"5"', '"6"')];
    const { record, history } = await answer();
    expect(record.state).toBe("refused");
    expect(history?.map(({ state }) => state)).toEqual(["changed", "genuine"]);
  });

  test("is empty in a store that holds no version", async () => {
    expect((await answer()).history).toEqual([]);
  });

  test("is null from a store that does not answer, which is not asked for it", async () => {
    store.rows = [settingsRecord(1)];
    store.failWith(new Error("connection refused"));
    expect((await answer()).history).toBeNull();
    expect((await answer()).history).toBeNull();
    expect(store.versionReads).toBe(0);
  });

  test("is null when only its own read fails, and the rest of the answer stands", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    store.listSettingsVersions = () => Promise.reject(new Error("canceling statement due to statement timeout"));
    const read = await answer();
    expect(read.history).toBeNull();
    expect(read.record).toMatchObject({ state: "applied", version: 1, sentence: null });
    expect(rowOf(read, UPLOAD).value).toBe("5");
  });

  test("a version another replica saves after the record was read is the one the whole answer is about", async () => {
    store.rows = [settingsRecord(1)];
    const list = store.listSettingsVersions.bind(store);
    store.listSettingsVersions = (limit) => {
      if (store.rows.length === 1) store.rows.push(settingsRecord(2, { values: { [UPLOAD]: "5" } }));
      return list(limit);
    };
    const read = await answer();
    expect(read.record).toMatchObject({ state: "applied", version: 2, heldVersion: 2 });
    expect(read.history?.map(({ version }) => version)).toEqual([2, 1]);
    expect(rowOf(read, UPLOAD).value).toBe("5");
  });

  test("a version another request reads while the list is on its way is in the list too", async () => {
    store.rows = [settingsRecord(1)];
    const list = store.listSettingsVersions.bind(store);
    store.listSettingsVersions = async (limit) => {
      const listed = await list(limit);
      if (store.rows.length === 1) {
        store.rows.push(settingsRecord(2));
        await installedStoredSettings()?.readNow();
      }
      return listed;
    };
    const read = await answer();
    expect(read.record.version).toBe(2);
    expect(read.history?.map(({ version }) => version)).toEqual([2, 1]);
  });

  test("is null from a store whose list never agrees with its newest version, which is asked three times", async () => {
    store.rows = [settingsRecord(1)];
    const list = store.listSettingsVersions.bind(store);
    let asked = 0;
    store.listSettingsVersions = async (limit) => {
      asked += 1;
      if (asked > 20) throw new Error("The list was asked too often.");
      return (await list(limit)).slice(1);
    };
    const read = await answer();
    expect(read.history).toBeNull();
    expect(read.record).toMatchObject({ state: "applied", version: 1, sentence: null });
    expect(asked).toBe(3);
  });

  test("and the record agree about a version that is changed under its number while the list is on its way", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    const list = store.listSettingsVersions.bind(store);
    let asked = 0;
    store.listSettingsVersions = async (limit) => {
      asked += 1;
      const listed = await list(limit);
      if (asked === 1) {
        store.rows = [changedOutsideStudio(store.rows[0], '"5"', '"6"')];
        await installedStoredSettings()?.readNow();
      }
      return listed;
    };
    const read = await answer();
    expect(read.record).toMatchObject({ state: "refused", version: 1 });
    expect(read.history).toMatchObject([{ version: 1, state: "changed" }]);
  });

  test("a store that goes away after its list showed another version leaves the values read last, without a list", async () => {
    store.rows = [settingsRecord(1)];
    const list = store.listSettingsVersions.bind(store);
    store.listSettingsVersions = (limit) => {
      store.rows.push(settingsRecord(2));
      const listed = list(limit);
      store.failWith(new Error("connection refused"));
      return listed;
    };
    const read = await answer();
    expect(read.history).toBeNull();
    expect(read.record).toMatchObject({ version: 1, heldVersion: 1 });
    expect(read.record.sentence).toStartWith("The settings store did not answer");
  });
});

describe("a row", () => {
  const CONTROL = { kind: "number", min: 1, max: null, zero: "uploads are off", unit: "bytes" } as const;

  test("a setting the page edits has its control, and one it does not has none", async () => {
    const read = await answer();
    expect(rowOf(read, UPLOAD)).toMatchObject({ control: CONTROL, lockedBy: null, stored: null, source: "default" });
    expect(rowOf(read, "LLM_API_KEY").control).toEqual({ kind: "secret" });
    expect(rowOf(read, "JWT_SECRET").control).toBeNull();
  });

  test("a stored value, and one behind a variable", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({
      source: "store",
      value: "5",
      isSet: true,
      default: DEFAULT,
      lockedBy: null,
      stored: { value: "5", held: "5", inForce: true },
      problem: null,
    });
    process.env[UPLOAD] = "7";
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({
      source: "environment",
      value: "7",
      lockedBy: UPLOAD,
      stored: { value: "5", held: "5", inForce: false },
    });
    process.env[UPLOAD] = "  ";
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({ source: "store", value: "5", lockedBy: null });
  });

  test("a stored value this version cannot use says what to type and is not in force", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "2 GiB" } })];
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({
      source: "store",
      value: null,
      isSet: true,
      stored: { value: null, held: null, inForce: false },
      problem: `${NOT_SHOWN} Type a whole number of bytes, or 0: uploads are off.`,
    });
  });

  test("a spelling a save would not have stored is shown as a save stores it and is not in force", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "05" } })];
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({
      source: "store",
      value: "5",
      stored: { inForce: false, value: "5", valueLeftOut: null, held: "5", heldLeftOut: null },
      problem: `The stored value of ${UPLOAD} cannot be used. An administrator can change it on Admin, Settings.`,
    });
  });

  test("each side says why a save cannot take it over, also behind a variable", async () => {
    const unusable =
      "its value cannot be used, and is not shown here. Type a whole number of bytes, or 0: uploads are off.";
    const sides = async () => rowOf(await answer(), UPLOAD).stored;
    const row = settingsRecord(1, { values: { [UPLOAD]: "5" } });
    store.rows = [row];
    expect(await sides()).toMatchObject({ valueLeftOut: null, heldLeftOut: null });
    store.rows = [changedOutsideStudio(row, '"5"', '"9 GB"')];
    expect(await sides()).toMatchObject({ value: null, valueLeftOut: unusable, held: "5", heldLeftOut: null });
    process.env[UPLOAD] = "7";
    expect(await sides()).toMatchObject({ valueLeftOut: unusable, heldLeftOut: null });
    store.rows = [changedOutsideStudio(row, '"5"', '"https://ada:pw@example.com"')];
    expect(await sides()).toMatchObject({ value: null, valueLeftOut: unusable, held: "5" });
    restart();
    expect(await sides()).toMatchObject({ held: null, heldLeftOut: null });
  });

  test("a stored text that may hold a password is not shown", async () => {
    const secret = randomUUID();
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: `https://ada:${secret}@example.com` } })];
    const read = await answer();
    expect(rowOf(read, UPLOAD)).toMatchObject({ value: null, isSet: true, stored: { value: null, held: null } });
    expect(JSON.stringify(read)).not.toContain(secret);
  });

  test.each([
    ["a control character", "\u0007"],
    ["a line break", "\n"],
    ["a line separator", "\u2028"],
    ["a mark that turns the direction", "\u202e"],
    ["an isolate", "\u2066"],
    ["a zero-width space", "\u200b"],
    ["a word joiner", "\u2060"],
    ["a filler that looks like a space", "\u3164"],
    ["an annotation mark", "\ufff9"],
  ])("a stored text that holds %s is not shown", async (_which, character) => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: `5${character}5` } })];
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({
      value: null,
      isSet: true,
      stored: { value: null, held: null, inForce: false },
    });
  });

  test("a variable nobody can read has the reader's sentence, which repeats no hidden value", async () => {
    process.env[UPLOAD] = "2 GiB";
    expect(rowOf(await answer(), UPLOAD)).toMatchObject({ source: "environment", value: "2 GiB" });
    expect(rowOf(await answer(), UPLOAD).problem).toEndWith('got "2 GiB".');
    const secret = randomUUID();
    process.env[UPLOAD] = `https://ada:${secret}@example.com`;
    const hidden = rowOf(await answer(), UPLOAD);
    expect(hidden).toMatchObject({
      value: null,
      problem: `Studio cannot use the value of ${UPLOAD}, and does not show it, because it may hold a password or a key.`,
    });
  });
});

describe("the row of the MCP address", () => {
  const ADDRESS = "LIBREDB_MCP_URL";
  const LAUNCHER_URL = "http://127.0.0.1:3000/api/mcp";
  const unknown = (reason: "unread" | "refused") => ({
    source: "unknown",
    value: null,
    isSet: false,
    stored: null,
    problem: unknownSettingSentence(ADDRESS, reason),
  });

  beforeEach(() => {
    process.env[MCP_DEFAULT_URL_ENV] = LAUNCHER_URL;
  });

  test("a store that has not answered yet leaves the address unknown, not the launcher's", async () => {
    store.failWith(new Error("connection refused"));
    const read = await answer();
    expect(rowOf(read, ADDRESS)).toMatchObject(unknown("unread"));
    expect(rowOf(read, "LIBREDB_MCP_TOKEN_TTL_DAYS")).toMatchObject({ source: "unknown", value: null, default: "30" });
  });

  test("so does a refused record", async () => {
    store.rows = [changedOutsideStudio(settingsRecord(1, { values: { [UPLOAD]: "5" } }), '"5"', '"6"')];
    expect(rowOf(await answer(), ADDRESS)).toMatchObject(unknown("refused"));
  });

  test("a store that holds none leaves the launcher's address, and a variable comes before all", async () => {
    expect(rowOf(await answer(), ADDRESS)).toMatchObject({ source: "launcher", value: LAUNCHER_URL, isSet: true });
    store.failWith(new Error("connection refused"));
    restart();
    process.env[ADDRESS] = "https://studio.example.com/api/mcp";
    expect(rowOf(await answer(), ADDRESS)).toMatchObject({ source: "environment", value: process.env[ADDRESS] });
  });

  test("a stored address comes before the launcher's, which stays the default", async () => {
    store.rows = [settingsRecord(1, { values: { [ADDRESS]: "https://stored.test/api/mcp" } })];
    expect(rowOf(await answer(), ADDRESS)).toMatchObject({
      source: "store",
      value: "https://stored.test/api/mcp",
      isSet: true,
      default: LAUNCHER_URL,
      control: { kind: "address" },
      problem: null,
    });
  });

  test("a stored address that is not used is not shown, and nothing takes its place", async () => {
    const secret = randomUUID();
    store.rows = [settingsRecord(1, { values: { [ADDRESS]: `https://ada:${secret}@stored.test/api/mcp` } })];
    const read = await answer();
    expect(rowOf(read, ADDRESS)).toMatchObject({
      source: "store",
      value: null,
      isSet: true,
      stored: { inForce: false },
    });
    expect(rowOf(read, ADDRESS).problem).toEndWith("An address cannot hold a user name or a password.");
    expect(JSON.stringify(read)).not.toContain(secret);
  });

  test("a launcher's address that may hold a password is not shown, also as the default", async () => {
    const secret = randomUUID();
    process.env[MCP_DEFAULT_URL_ENV] = `http://ada:${secret}@127.0.0.1:3000/api/mcp`;
    const read = await answer();
    expect(rowOf(read, ADDRESS)).toMatchObject({ source: "launcher", value: null, isSet: true, default: null });
    expect(JSON.stringify(read)).not.toContain(secret);
  });

  test("a stored switch behind a hold is not in force, and its row names the variable", async () => {
    store.rows = [settingsRecord(1, { values: { LIBREDB_MCP_ENABLED: "true", LIBREDB_AGENT_ENABLED: "true" } })];
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    const read = await answer();
    for (const name of ["LIBREDB_MCP_ENABLED", "LIBREDB_AGENT_ENABLED"]) {
      expect(rowOf(read, name)).toMatchObject({
        lockedBy: "KUBERNETES_ACCESS_REVIEW",
        stored: { value: "true", held: "true", inForce: false, usedOnce: "KUBERNETES_ACCESS_REVIEW is off" },
      });
      expect(rowOf(read, name).problem).toStartWith("KUBERNETES_ACCESS_REVIEW is on");
    }
  });

  test.each([
    ["KUBERNETES_ACCESS_REVIEW", "on"],
    ["NEXT_PUBLIC_AUTH_PROVIDER", "openshift"],
  ])(
    "while %s=%s holds the features off, a stored switch that is not known says that first",
    async (variable, value) => {
      const texts = { LIBREDB_MCP_ENABLED: "maybe", LIBREDB_AGENT_ENABLED: "maybe" };
      const unusable = settingsRecord(1, { values: texts });
      for (const row of [unusable, changedOutsideStudio(unusable, '"by":"', '"by":"x')]) {
        store.rows = [row];
        delete process.env[variable];
        restart();
        const free = await answer();
        process.env[variable] = value;
        const held = await answer();
        for (const name of Object.keys(texts)) {
          // The control: without the hold the row speaks of the stored settings.
          expect(rowOf(free, name).problem).toContain("stored");
          expect(rowOf(held, name).problem).toStartWith(variable);
          expect(rowOf(held, name).problem).not.toContain("stored");
        }
      }
    },
  );
});

describe("the rows of the model", () => {
  const K = "LLM_API_KEY";
  const PROXY = "https://proxy.test/v1";
  const VALUES = { LLM_PROVIDER: "openai", LLM_API_URL: PROXY } as const;

  /** Puts a record with a key typed for `VALUES` into the store, and answers the key. */
  function storeKey(values: StoredRecord["values"] = VALUES, key = randomUUID() as string): string {
    const { sealed, digest } = sealModelKey(key, VALUES);
    store.rows = [settingsRecord(1, { values, secrets: { [K]: digest } })];
    store.sealed = { [K]: sealed };
    return key;
  }

  test("a stored key that opens is set, and no part of the answer holds it", async () => {
    const key = storeKey();
    const read = await answer();
    expect(rowOf(read, K)).toMatchObject({
      source: "store",
      value: null,
      isSet: true,
      lockedBy: null,
      stored: { value: null, held: null, inForce: true, usedOnce: null },
      problem: null,
    });
    expect(read.record.unknownNames).toEqual([]);
    const text = JSON.stringify(read);
    for (const secret of [key, store.sealed[K]]) expect(text).not.toContain(secret);
  });

  test("one that is not used says why, and that it is stored", async () => {
    storeKey();
    const unused = {
      source: "unknown",
      value: null,
      isSet: false,
      stored: { value: null, held: null, inForce: false },
    };
    process.env.LLM_API_URL = "https://other.test/v1";
    expect(rowOf(await answer(), K)).toMatchObject({ ...unused, problem: unknownSettingSentence(K, "key-elsewhere") });
    delete process.env.LLM_API_URL;
    store.sealed = {};
    expect(rowOf(await answer(), K)).toMatchObject({ ...unused, problem: unknownSettingSentence(K, "key-gone") });
    // One a save would refuse, though it opens.
    restart();
    storeKey(VALUES, `${randomUUID()} ${randomUUID()}`);
    expect(rowOf(await answer(), K)).toMatchObject({ ...unused, problem: unknownSettingSentence(K, "invalid") });
  });

  test("a name the record holds as a secret and this version does not says that it cannot be used", async () => {
    store.rows = [settingsRecord(1, { secrets: { LLM_MODEL: "digest" } })];
    expect(rowOf(await answer(), "LLM_MODEL")).toMatchObject({
      source: "unknown",
      value: null,
      problem: unknownSettingSentence("LLM_MODEL", "invalid"),
    });
  });

  test("a refused record says that there is a key where Studio signed the name or a sealed one lies there", async () => {
    storeKey();
    const [row] = store.rows;
    store.rows = [changedOutsideStudio(row, "openai", "custom")];
    restart();
    // Deciding about the record takes the sealed row away, whoever named it.
    expect(rowOf(await answer(), K)).toMatchObject({ source: "unknown", stored: { inForce: false } });
    store.sealed = {};
    expect(rowOf(await answer(), K)).toMatchObject({ source: "unknown", stored: null });
    store.rows = [settingsRecord(2)];
    restart();
    await answer();
    store.rows = [row];
    expect(rowOf(await answer(), K)).toMatchObject({ source: "unset", stored: { inForce: false } });
  });

  test("a key in the environment locks the provider and the address, and the guard locks the address", async () => {
    storeKey();
    process.env[K] = randomUUID();
    const read = await answer();
    expect(rowOf(read, K)).toMatchObject({
      source: "environment",
      value: null,
      lockedBy: K,
      stored: { inForce: false, usedOnce: `${K} is gone from the environment` },
    });
    for (const name of ["LLM_PROVIDER", "LLM_API_URL"] as const) {
      expect(rowOf(read, name), name).toMatchObject({
        source: "default",
        lockedBy: K,
        stored: {
          value: VALUES[name],
          held: VALUES[name],
          inForce: false,
          usedOnce: `${K} is gone from the environment`,
        },
      });
    }
    delete process.env[K];
    setEgressFlag("true");
    expect(rowOf(await answer(), "LLM_API_URL")).toMatchObject({
      source: "unknown",
      lockedBy: "DB_HTTP_BLOCK_PRIVATE_HOSTS",
      stored: { value: PROXY, held: PROXY, inForce: false, usedOnce: "DB_HTTP_BLOCK_PRIVATE_HOSTS is off" },
      problem: unknownSettingSentence("LLM_API_URL", "address-held"),
    });
  });

  test("the defaults of the model and the address follow the provider in force, also a stored one", async () => {
    const defaults = async () =>
      ["LLM_MODEL", "LLM_API_URL"].map(
        (
          (read) => (name) =>
            rowOf(read, name).default
        )(await answer()),
      );
    store.rows = [settingsRecord(1, { values: { LLM_PROVIDER: "ollama" } })];
    expect(await defaults()).toEqual(["llama3.2", "http://localhost:11434/v1"]);
    process.env.LLM_PROVIDER = "openai";
    expect(await defaults()).toEqual(["gpt-4o", "https://api.openai.com/v1"]);
  });

  test("a stored text in another spelling than a save stores is not in force", async () => {
    store.rows = [settingsRecord(1, { values: { LLM_PROVIDER: "OpenAI" } })];
    expect(rowOf(await answer(), "LLM_PROVIDER")).toMatchObject({
      source: "store",
      value: "openai",
      stored: { value: "openai", held: "openai", inForce: false },
      problem: unknownSettingSentence("LLM_PROVIDER", "invalid"),
    });
  });

  test("a sealed row that no record in force names is not a stored key", async () => {
    storeKey();
    store.rows = [settingsRecord(1)];
    expect(rowOf(await answer(), K).stored).toBeNull();
  });

  test("a stored model with an address in it is neither used nor shown", async () => {
    const secret = randomUUID();
    store.rows = [settingsRecord(1, { values: { LLM_MODEL: `https://ada:${secret}@h.test/v1` } })];
    const read = await answer();
    expect(rowOf(read, "LLM_MODEL")).toMatchObject({
      value: null,
      stored: { value: null, held: null, inForce: false },
      problem: `${NOT_SHOWN} Type the name of a model, not an address.`,
    });
    expect(JSON.stringify(read)).not.toContain(secret);
  });

  test("an address in the environment that no call can use says so", async () => {
    process.env.LLM_API_URL = "localhost:11434/v1";
    expect(rowOf(await answer(), "LLM_API_URL")).toMatchObject({
      value: "localhost:11434/v1",
      problem:
        "LLM_API_URL has to be an address that begins with http:// or https:// and holds no user name and no password.",
    });
  });

  test("the example text as the key says so, and any other key of the environment has no problem", async () => {
    process.env[K] = "your_api_key_here";
    expect(rowOf(await answer(), K)).toMatchObject({
      value: null,
      isSet: true,
      problem:
        "This is the example text of .env.example and no key. Delete the line LLM_API_KEY from the environment of the server to type the key here.",
    });
    process.env[K] = `${randomUUID()}?a#b`;
    expect(rowOf(await answer(), K)).toMatchObject({ value: null, isSet: true, problem: null });
  });
});

describe("a server that stores no settings", () => {
  test.each<[SettingsReadOnlyReason, Record<string, string>]>([
    ["settings-governance", { GOVERNANCE_SOURCE: "postgres" }],
    ["settings-local-storage", { STORAGE_PROVIDER: "local" }],
    ["settings-switched-off", { LIBREDB_STORED_SETTINGS: "false" }],
  ])("%s: says why, reads nothing and warns of nothing", async (reason, variables) => {
    installStoredSettings(null);
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    Object.assign(process.env, variables, { LIBREDB_DATA_PERSISTENCE: "ephemeral" });
    const read = await answer();
    expect(read.readOnly).toEqual({ reason, sentence: SETTINGS_READ_ONLY_SENTENCES[reason] });
    expect(read.record).toMatchObject({ state: "none", version: 0, heldVersion: null, sentence: null });
    expect(read.warnings).toEqual([]);
    expect(read.history).toEqual([]);
    expect(read.settings.filter(({ stored }) => stored !== null)).toEqual([]);
    expect([store.reads, store.versionReads]).toEqual([0, 0]);
  });

  test("a server that stores them without the service is a defect of the boot", async () => {
    installStoredSettings(null);
    await expect(answer()).rejects.toThrow("The stored settings service is not installed.");
  });
});

describe("the warnings", () => {
  beforeEach(() => {
    process.env.STORAGE_PROVIDER = "postgres";
    process.env.STORAGE_POSTGRES_URL = "postgresql://studio@db.example.com/studio";
    spies.push(
      spyOn(loader, "loadOperatorSources").mockImplementation(
        async () => ({ entries: [] }) as unknown as loader.OperatorLoad,
      ),
    );
  });

  test("are asked of the store the settings are in", async () => {
    expect((await answer()).warnings).toEqual([]);
    store.storeRoleIsSuperuser = (async () => true) as unknown as typeof store.storeRoleIsSuperuser;
    expect((await answer()).warnings.map(({ id }) => id)).toEqual(["store-role"]);
  });

  test("a version that arrives while they are asked is the one the whole answer is about", async () => {
    store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5" } })];
    store.storeRoleIsSuperuser = async () => {
      store.rows = [settingsRecord(2, { values: { [DOWNLOAD]: "7" } })];
      await installedStoredSettings()?.readNow();
      return null;
    };
    const read = await answer();
    expect(read.record.version).toBe(2);
    expect(rowOf(read, UPLOAD)).toMatchObject({ source: "default", stored: null });
    expect(rowOf(read, DOWNLOAD)).toMatchObject({
      source: "store",
      value: "7",
      stored: { value: "7", held: "7", inForce: true },
    });
  });

  test("ask nothing of a store that does not answer", async () => {
    let asked = 0;
    store.storeRoleIsSuperuser = async () => {
      asked += 1;
      return null;
    };
    store.failWith(new Error("connection refused"));
    expect((await answer()).warnings.map(({ id }) => id)).toEqual(["store-role-unchecked"]);
    expect(asked).toBe(0);
  });
});

test("a row says what a copy of its variable would do, and only where it can be copied", async () => {
  Object.assign(process.env, { [UPLOAD]: "5", LLM_MODEL: "https://h.test/m", RATE_LIMIT_ANON_MAX: "9" });
  store.rows = [settingsRecord(1, { values: { [UPLOAD]: "5", [DOWNLOAD]: "6" } })];
  const copiesOf = ({ settings }: SettingsAnswer) =>
    settings.flatMap(({ name, copy }) => (copy === null ? [] : [[name, copy]]));
  expect(copiesOf(await answer())).toEqual([
    ["LLM_MODEL", { stored: "none", problem: "Type the name of a model, not an address.", removable: false }],
    [UPLOAD, { stored: "same", problem: null, removable: true }],
  ]);
  store.failWith(new Error("connection refused"));
  expect(copiesOf(await answer())).toEqual([]);
  store.failWith(null);
  process.env.LIBREDB_STORED_SETTINGS = "false";
  expect(copiesOf(await answer())).toEqual([]);
});

test("the answer says whether the sign-in is recent", async () => {
  const now = Math.floor(Date.now() / 1000);
  expect((await answer({ ...SESSION, signedInAt: now - 590 })).signedInRecently).toBe(true);
  expect((await answer({ ...SESSION, signedInAt: now - 610 })).signedInRecently).toBe(false);
  expect((await answer()).signedInRecently).toBe(false);
});
