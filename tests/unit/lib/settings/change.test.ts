/**
 * The steps every change of the stored settings shares (src/lib/settings/change.ts), where the route of a save does not
 * reach them: the order of its refusals, the outcome of a draft nobody saves, and orders a save never gives.
 * tests/api/admin/settings-save.test.ts and settings-save-model.test.ts hold a save as a whole.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { UserPayload } from "@/lib/auth";
import { getServerAuditBuffer } from "@/lib/audit";
import {
  carryOut,
  changedSettings,
  type ChangeOrder,
  invalid,
  keyAfter,
  type PlannedChange,
  plannedChange,
  refusedChange,
} from "@/lib/settings/change";
import { EDITABLE_SETTINGS, SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { MODEL_KEY, readModelKey, sealModelKey, type StoredRecord } from "@/lib/settings/model-key";
import { createStoredSettings, installStoredSettings, type SettingsSnapshot } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { captureConsole } from "../../../helpers/console-lines";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { changedOutsideStudio, settingsRecord } from "../../../helpers/settings-record";

const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const LABEL = "LIBREDB_MCP_TOKEN_LABEL";
const ADDRESS = "LIBREDB_MCP_URL";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const PROXY = "https://proxy.test/v1";
const SESSION: UserPayload = { role: "admin", username: "admin" };

const environment = { ...process.env };

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
});

afterEach(() => {
  installStoredSettings(null);
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

/** A record with a key sealed for its values. */
function withKey(values: StoredRecord["values"], key = randomUUID()): StoredRecord {
  const { sealed, digest } = sealModelKey(key, values);
  return { values, secrets: { [MODEL_KEY]: digest }, sealed: { [MODEL_KEY]: sealed } };
}

test("the model's key is the only secret the page edits, so it is the only one a change takes apart", () => {
  const secrets = SETTINGS.filter((setting) => setting.class === "secret" && setting.control !== undefined);
  expect(secrets.map(({ name }) => name)).toEqual([MODEL_KEY]);
  expect([...EDITABLE_SETTINGS].filter(([, { kind }]) => kind === "secret").map(([name]) => name)).toEqual([MODEL_KEY]);
});

describe("refusedChange", () => {
  test("names the first of the names, the locks and the sign-in, and never a value", () => {
    process.env[P] = "openai";
    const set = { [P]: "no such provider", [U]: "no address" };
    const reason = (change: Parameters<typeof refusedChange>[0]) => refusedChange(change, SESSION)?.answer.body.reason;
    expect(reason({ set, unset: ["JWT_SECRET"] })).toBe("settings-invalid");
    expect(reason({ set, unset: [] })).toBe("settings-locked");
    expect(reason({ set: { [U]: "no address" }, unset: [] })).toBe("settings-sign-in-again");
    expect(reason({ set: { [M]: "\n" }, unset: [UPLOAD] })).toBeUndefined();
  });
});

describe("control 3.52: a change that is only tested", () => {
  const tested = (change: Parameters<typeof refusedChange>[0], session = SESSION) =>
    refusedChange(change, session, "tested")?.answer;
  const recent = (): UserPayload => ({ ...SESSION, signedInAt: Math.floor(Date.now() / 1000) });

  test("each refusal says that nothing was tested, and otherwise what a save says", () => {
    process.env[P] = "openai";
    const changes: Parameters<typeof refusedChange>[0][] = [
      { set: { [M]: "a" }, unset: [M] },
      { set: { [P]: "gemini" }, unset: [] },
      { set: { [U]: PROXY }, unset: [] },
    ];
    const errors = changes.map((change) => [
      refusedChange(change, SESSION)?.answer.body.error,
      tested(change)?.body.error,
    ]);
    expect(errors).toEqual([
      ["Nothing was saved: some values cannot be used.", "Nothing was tested: some values cannot be used."],
      [
        "Nothing was saved: LLM_PROVIDER is set in the environment of the server, which wins over a value saved here.",
        "Nothing was tested: LLM_PROVIDER is set in the environment of the server, which wins over a value saved here.",
      ],
      [
        "Nothing was saved: this needs a sign-in from the last 10 minutes.",
        "Nothing was tested: this needs a sign-in from the last 10 minutes.",
      ],
    ]);
  });

  test("it takes the settings of the model alone", () => {
    const notTaken = [UPLOAD, "NOT_A_SETTING", "JWT_SECRET"].map((name) => [
      name,
      "The model test does not take this setting.",
    ]);
    expect(
      tested({ set: { [UPLOAD]: "5", NOT_A_SETTING: "x", [M]: "a" }, unset: ["JWT_SECRET", M] }, recent()),
    ).toEqual({
      status: 400,
      body: {
        error: "Nothing was tested: some values cannot be used.",
        reason: "settings-invalid",
        problems: { ...Object.fromEntries(notTaken), [M]: "Set this setting or clear it, not both." },
      },
    });
    const all = SETTINGS.filter(({ group }) => group === "ai").map(({ name }) => name);
    expect(all).toHaveLength(6);
    expect(tested({ set: {}, unset: all }, recent())).toBeUndefined();
  });

  test("a lock comes before the sign-in, and the sign-in before a value is looked at", () => {
    process.env[P] = "openai";
    expect(tested({ set: { [P]: "gemini", [U]: "no address" }, unset: [] })?.status).toBe(409);
    expect(tested({ set: { [U]: "no address" }, unset: [] })?.status).toBe(403);
    expect(tested({ set: { [U]: "no address" }, unset: [] }, recent())).toBeUndefined();
  });
});

test("a change with more names than there are settings is refused as a whole", () => {
  const names = Array.from({ length: EDITABLE_SETTINGS.size }, (_, at) => `NAME_${at}`);
  const set = { [UPLOAD]: "5" };
  expect(refusedChange({ set, unset: names }, SESSION)).toEqual(invalid({}, "Invalid request body"));
  expect(Object.keys(refusedChange({ set, unset: names.slice(1) }, SESSION)?.answer.body.problems ?? {})).toEqual(
    names.slice(1),
  );
});

describe("changedSettings", () => {
  test("a typed key stands beside the record and in none of its texts, and the stored one is out of it", () => {
    const typed = `sk-${randomUUID()}`;
    const { record, typedKey, problems } = changedSettings(withKey({ [P]: "openai" }), {
      set: { [MODEL_KEY]: ` ${typed}\n`, [M]: "gpt-4o" },
      unset: [],
    });
    expect(typedKey).toBe(typed);
    expect(problems).toEqual({});
    expect(record).toEqual({ values: { [P]: "openai", [M]: "gpt-4o" }, secrets: {}, sealed: {} });
  });

  test("a key that cannot be one is a problem and not a typed key", () => {
    const { typedKey, problems } = changedSettings(withKey({}), { set: { [MODEL_KEY]: "two words" }, unset: [] });
    expect(typedKey).toBeUndefined();
    expect(Object.keys(problems)).toEqual([MODEL_KEY]);
  });

  test("the stored key stays with its provider and address, and what a newer Studio saved stays with it", () => {
    const held = withKey({ [P]: "openai", LATER: "x" });
    const later = { ...held, secrets: { ...held.secrets, LATER_KEY: "d" }, sealed: { ...held.sealed, LATER_KEY: "s" } };
    const stays = changedSettings(later, { set: { [U]: "https://api.openai.com/v1/" }, unset: [] });
    expect(stays.record).toEqual({ ...later, values: { ...held.values, [U]: "https://api.openai.com/v1" } });
    const moved = changedSettings(later, { set: { [U]: PROXY }, unset: [] });
    expect(moved.record).toMatchObject({ secrets: { LATER_KEY: "d" }, sealed: { LATER_KEY: "s" } });
    expect(moved.record.sealed).not.toHaveProperty(MODEL_KEY);
  });
});

describe("plannedChange", () => {
  const state = (sealed: StoredRecord["sealed"]): SettingsSnapshot => ({
    held: null,
    storeVersion: 0,
    refused: null,
    sealed,
    failing: false,
  });

  test("seals a typed key for the values of the result and names it by its digest", () => {
    const typedKey = randomUUID();
    const record: StoredRecord = { values: { [P]: "openai" }, secrets: { LATER_KEY: "d" }, sealed: { LATER_KEY: "s" } };
    const { seal, secrets, ...rest } = plannedChange(state({ LATER_KEY: "s", OTHER: "o", [MODEL_KEY]: "old" }), {
      record,
      typedKey,
      problems: {},
      startOver: false,
    });
    expect(secrets.LATER_KEY).toBe("d");
    expect(readModelKey({ values: record.values, secrets, sealed: seal })).toEqual({ from: "store", text: typedKey });
    expect(rest).toEqual({ values: record.values, remove: ["OTHER"], problems: {} });
  });

  test("without a typed key it seals nothing, and every row the record does not keep goes", () => {
    const record = withKey({ [P]: "openai" });
    const changed = { record, typedKey: undefined, problems: { [M]: "Not this one." }, startOver: false };
    expect(plannedChange(state({ ...record.sealed, OTHER: "o" }), changed)).toEqual({
      values: record.values,
      secrets: record.secrets,
      seal: {},
      remove: ["OTHER"],
      problems: changed.problems,
    });
  });

  test("starting over leaves it to the store which rows go, all but the key it keeps or writes", () => {
    const kept = { record: withKey({ [P]: "openai" }), typedKey: undefined, problems: {}, startOver: true };
    const empty = { ...kept, record: { values: {}, secrets: {}, sealed: {} } };
    // The store hands over no row where they are too long together.
    expect(plannedChange(state({}), empty).remove).toEqual({ allBut: [] });
    expect(plannedChange(state({ ...kept.record.sealed, OTHER: "o" }), kept).remove).toEqual({ allBut: [MODEL_KEY] });
    expect(plannedChange(state({ OTHER: "o" }), { ...empty, typedKey: randomUUID() }).remove).toEqual({
      allBut: [MODEL_KEY],
    });
  });
});

describe("control 3.52: the key that is left for a draft", () => {
  const values = { [P]: "openai", [U]: PROXY };

  test.each<[string, Parameters<typeof changedSettings>[1], "stored" | "typed" | "none"]>([
    ["only the model", { set: { [M]: "gpt-4o" }, unset: [] }, "stored"],
    ["the same address in another spelling", { set: { [U]: "HTTPS://PROXY.test:443/v1/" }, unset: [] }, "stored"],
    ["another address", { set: { [U]: "https://other.test/v1" }, unset: [] }, "none"],
    ["the provider's own address", { set: {}, unset: [U] }, "none"],
    ["another provider", { set: { [P]: "custom" }, unset: [] }, "none"],
    ["a cleared key", { set: {}, unset: [MODEL_KEY] }, "none"],
    ["a new key", { set: { [MODEL_KEY]: "typed" }, unset: [] }, "typed"],
    ["a new key and another address", { set: { [MODEL_KEY]: "typed", [U]: "https://o.test" }, unset: [] }, "typed"],
  ])("%s", (_which, change, left) => {
    const held = withKey(values);
    const typed = `sk-${randomUUID()}`;
    const set = MODEL_KEY in change.set ? { ...change.set, [MODEL_KEY]: typed } : change.set;
    const { record, typedKey, problems } = changedSettings(held, { ...change, set });
    expect(problems).toEqual({});
    expect(record.secrets).toEqual(left === "stored" ? held.secrets : {});
    expect(record.sealed).toEqual(left === "stored" ? held.sealed : {});
    expect(typedKey).toBe(left === "typed" ? typed : undefined);
    expect(JSON.stringify(record)).not.toContain(typed);
  });
});

describe("keyAfter", () => {
  test("none, stays and removed", () => {
    const values = { [P]: "openai", [U]: PROXY };
    const record = withKey(values);
    const elsewhere = { [P]: "openai" };
    expect(keyAfter({ ...record, secrets: {} }, values, values)).toBe("none");
    expect(keyAfter(record, values, { ...values, [M]: "gpt-4o" })).toBe("stays");
    expect(keyAfter(record, values, elsewhere)).toBe("removed");
    // Back to the place it was typed for, from values it does not open for.
    expect(keyAfter(record, elsewhere, values)).toBe("stays");
    // It does not open for either, and nothing about its place changes.
    expect(keyAfter(record, elsewhere, { ...elsewhere, [M]: "gpt-4o" })).toBe("stays");
    // With nothing in force before, only a key that opens stays.
    expect(keyAfter(record, null, values)).toBe("stays");
    expect(keyAfter(record, null, elsewhere)).toBe("removed");
  });
});

describe("carryOut", () => {
  let store: FakeSettingsStore;
  let log: ReturnType<typeof captureConsole>;

  beforeEach(() => {
    store = new FakeSettingsStore();
    installStoredSettings(createStoredSettings({ open: async () => store }));
    getServerAuditBuffer().clear();
    log = captureConsole();
  });
  afterEach(() => log.restore());

  const planned: PlannedChange = { values: { [UPLOAD]: "5" }, secrets: {}, seal: {}, remove: [], problems: {} };
  const order = (fields: Partial<ChangeOrder>): ChangeOrder => ({
    action: "revert",
    base: 1,
    names: [UPLOAD],
    whenRefused: "go-on",
    plan: async () => planned,
    ...fields,
  });
  const newest = () => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;

  test("an order that goes on is carried out over a record in force and over a refused one, also with its own values", async () => {
    const own = settingsRecord(1, { values: { [UPLOAD]: "7" } });
    store.rows = [own];
    expect((await carryOut(order({}), SESSION)).status).toBe(200);
    expect(newest()).toMatchObject({ version: 2, action: "revert", changed: [UPLOAD], values: planned.values });

    store.rows = [own, changedOutsideStudio(store.rows[1], '"5"', '"6"')];
    expect((await carryOut(order({ base: 2 }), SESSION)).status).toBe(200);
    expect(newest()).toMatchObject({ version: 3, values: planned.values });
  });

  test("a refusal of the plan ends the change with its answer and its event, and nothing is written", async () => {
    store.rows = [settingsRecord(1)];
    const write = spyOn(store, "saveSettings");
    const refusal = invalid({ [UPLOAD]: "Not this one." });
    for (const plan of [async () => refusal, async () => ({ ...planned, problems: { [UPLOAD]: "Not this one." } })]) {
      // oxlint-disable-next-line no-await-in-loop -- one change after the other.
      expect(await carryOut(order({ plan }), SESSION)).toEqual(refusal.answer);
    }
    expect(write).not.toHaveBeenCalled();
    expect(getServerAuditBuffer().getAll()).toMatchObject(
      Array.from({ length: 2 }, () => ({ action: "revert", target: "version 1", reason: "settings_invalid" })),
    );
  });
});

describe("the MCP token label of a result", () => {
  const values = { [ADDRESS]: "https://one.test/api/mcp", [LABEL]: "team-a" };
  const state = {
    held: { values, secrets: {}, sealed: {} },
    sealed: {},
    refused: null,
  } as unknown as SettingsSnapshot;
  /** The label written for a result of a change that does not say who wrote the label, as one that takes a whole record. */
  const labelOf = (result: Readonly<Record<string, string>>) =>
    plannedChange(state, {
      record: { values: result, secrets: {}, sealed: {} },
      typedKey: undefined,
      problems: {},
      startOver: false,
    }).values[LABEL];

  test("a change that does not say a person typed it keeps only the held one with its address", () => {
    expect(labelOf({ ...values, [UPLOAD]: "1" })).toBe("team-a");
    expect(labelOf({ ...values, [LABEL]: "team-b" })).toStartWith("studio-");
    expect(labelOf({ ...values, [ADDRESS]: "https://two.test/api/mcp" })).toStartWith("studio-");
    expect(labelOf({ [ADDRESS]: "https://two.test/api/mcp" })).toBeUndefined();
  });
});
