/**
 * The service that holds the stored settings, over a store in memory and clocks the test moves. `WAIT` stands for the
 * 2 seconds a caller waits at most, so nothing here takes that long; tests/live/settings-store-postgres.ts takes them.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createLLMProvider } from "@/lib/llm/factory";
import { logger } from "@/lib/logger";
import type { SettingsDocument } from "@/lib/settings/document";
import { sealModelKey } from "@/lib/settings/model-key";
import {
  createStoredSettings,
  installedStoredSettings,
  installStoredSettings,
  type SettingsChange,
  startStoredSettings,
  type StoredSettingsService,
} from "@/lib/settings/stored";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { readSetting } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import { signDocument } from "@/lib/storage/settings-record";
import { HIGHEST_SETTINGS_VERSION, type SettingsVersionRow } from "@/lib/storage/types";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { type ModelSettingName, NOTHING_FOR_THE_MODEL } from "../../../helpers/stored-settings";

const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const START = Date.UTC(2026, 11, 24, 12);
const HOUR = 3_600_000;
const WAIT = 80;

/** The two clocks of one process: the wall clock, and the one that only runs forward. */
interface Clocks {
  wall: number;
  running: number;
}

const environment = { ...process.env };
let store: FakeSettingsStore;
let lines: string[];
let spies: { mockRestore(): void }[];

beforeEach(() => {
  const names = [DOWNLOAD, UPLOAD, "STORAGE_PROVIDER", "STORAGE_SQLITE_PATH", ...Object.keys(NOTHING_FOR_THE_MODEL)];
  for (const name of names) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  store = new FakeSettingsStore();
  lines = [];
  spies = (["debug", "info", "warn", "error"] as const).map((level) =>
    spyOn(logger, level).mockImplementation((...said: unknown[]) => {
      lines.push(
        `${level} ${said.map((part) => (part instanceof Error ? part.message : JSON.stringify(part))).join(" ")}`,
      );
    }),
  );
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  installStoredSettings(null);
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

function studio(clocks: Clocks = { wall: START, running: 0 }): { service: StoredSettingsService; clocks: Clocks } {
  const service = createStoredSettings({
    open: async () => store,
    now: () => clocks.wall,
    elapsed: () => clocks.running,
    waitMs: WAIT,
  });
  return { service, clocks };
}

/** A row Studio wrote. */
function genuine(version: number, fields: Partial<Omit<SettingsDocument, "v">> & { v?: unknown } = {}) {
  const document = JSON.stringify({
    v: 1,
    version,
    at: new Date(START - HOUR + version * 1000).toISOString(),
    by: "ada@example.com",
    action: "save",
    changed: [],
    values: {},
    secrets: {},
    ...fields,
  });
  return { version, document, signature: signDocument(document) };
}

function change(base: number, fields: Partial<SettingsChange> = {}): SettingsChange {
  return {
    base,
    by: "ada@example.com",
    action: "save",
    changed: [],
    values: {},
    secrets: {},
    seal: {},
    remove: [],
    ...fields,
  };
}

/** One value of the newest row changed as SQL would change it, its signature left as it was. Answers the row before. */
function edit(from: string, to: string): SettingsVersionRow {
  const row = store.rows[store.rows.length - 1];
  expect(row.document).toContain(from);
  store.rows[store.rows.length - 1] = { ...row, document: row.document.replace(from, to) };
  return row;
}

/** A few turns of the event loop, for what goes on behind a caller that did not wait for it. */
async function turns(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after the other.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Whether `promise` settles without a wait: within a few turns of the event loop. */
function atOnce(promise: Promise<unknown>): Promise<boolean> {
  return Promise.race([promise.then(() => true), turns().then(() => false)]);
}

const stored = (text: string) => ({ from: "store", text }) as const;
/** The one line of a refusal: what is wrong with what the store holds, and what is in force instead. */
const refusal = (cause: string, instead: string, version: number, reason: string) =>
  `warn "What the settings store holds is not applied: ${cause}. ${instead}." {"route":"stored-settings","version":${version},"reason":"${reason}"}`;
const CHANGED = "the newest record was changed outside Studio, or the encryption key changed";
const NONE_STORED = "The settings store holds no version, so the defaults are in force";
const linesWith = (text: string) => lines.filter((line) => line.includes(text));

describe("when the store is read", () => {
  test("a save is in force on this Studio at once and on another after five seconds", async () => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    const here = studio();
    const there = studio();
    await Promise.all([here.service.upToDate(), there.service.upToDate()]);

    const outcome = await here.service.write(change(1, { values: { [UPLOAD]: "7" }, changed: [UPLOAD] }));
    expect(outcome).toEqual({ kind: "saved", version: 2, inForce: true });
    expect(here.service.read(UPLOAD)).toEqual(stored("7"));

    there.clocks.running = 4999;
    await there.service.upToDate();
    expect(there.service.read(UPLOAD)).toEqual(stored("5"));
    there.clocks.running = 5001;
    await there.service.upToDate();
    expect(there.service.read(UPLOAD)).toEqual(stored("7"));
  });

  test("ten callers at once cause one read, and the next within five seconds none", async () => {
    const { service } = studio();
    await Promise.all(Array.from({ length: 10 }, () => service.upToDate()));
    await service.upToDate();
    expect(store.reads).toBe(1);
  });

  test("a wall clock set back does not stop the checks", async () => {
    const { service, clocks } = studio();
    await service.upToDate();
    clocks.wall -= HOUR;
    clocks.running = 5001;
    await service.upToDate();
    expect(store.reads).toBe(2);
  });

  test("the clock between checks is one the wall clock does not move", async () => {
    let time = START;
    const wall = spyOn(Date, "now").mockImplementation(() => time);
    try {
      const service = createStoredSettings({ open: async () => store, waitMs: WAIT });
      await service.upToDate();
      time += HOUR;
      await service.upToDate();
    } finally {
      wall.mockRestore();
    }
    expect(store.reads).toBe(1);
  });

  test("a read afresh is a read however recent the last check is, and two at once never overlap", async () => {
    const { service } = studio();
    await service.upToDate();
    const release = store.hang();
    const before = service.readNow();
    const after = Promise.all([service.readNow(), service.readNow()]);
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    release();
    expect(await before).toBe(true);
    expect(await after).toEqual([true, true]);
    // The two that were asked for while one ran did not take its answer, which was from before the row.
    expect(service.read(UPLOAD)).toEqual(stored("5"));
    expect(store.mostReadsAtOnce).toBe(1);
  });

  test("a read afresh waits for the check that runs and for its own within one wait", async () => {
    const { service } = studio();
    const release = store.hang();
    void service.upToDate();
    const started = performance.now();
    expect(await service.readNow()).toBe(false);
    expect(performance.now() - started).toBeGreaterThanOrEqual(WAIT - 2);
    // It gave up, so it starts no read of its own once the store answers.
    release();
    await turns();
    expect(store.reads).toBe(1);

    const hangsAgain = store.hang();
    expect(await service.readNow()).toBe(false);
    hangsAgain();
  });
});

describe("the wait", () => {
  /** The delays the service asks its timers for, and how to end each: no time passes by itself. */
  function timersByHand(): { delay: number | undefined; end: () => void }[] {
    const asked: { delay: number | undefined; end: () => void }[] = [];
    spies.push(
      spyOn(globalThis, "setTimeout").mockImplementation(((end: () => void, delay?: number) => {
        asked.push({ delay, end });
        return undefined;
      }) as unknown as typeof setTimeout),
    );
    return asked;
  }

  test("is 2 seconds when none is given", async () => {
    const timers = timersByHand();
    const service = createStoredSettings({ open: async () => store });
    await service.upToDate();
    await service.readNow();
    expect(new Set(timers.map((timer) => timer.delay))).toEqual(new Set([2000]));
  });

  test("of a read afresh is one, also when it begins its own check after the one that ran", async () => {
    const { service } = studio();
    const release = store.hang();
    void service.upToDate();
    await turns();
    const timers = timersByHand();
    let answer: boolean | undefined;
    void service.readNow().then((read) => {
      answer = read;
    });
    const [wait] = timers;
    // Its own check hangs too.
    release();
    store.hang();
    await turns();
    expect(store.reads).toBe(2);
    expect(answer).toBeUndefined();
    wait.end();
    await turns();
    expect(answer).toBe(false);
  });
});

describe("a store that does not answer", () => {
  test("holds the first caller for the wait and nobody after it", async () => {
    const { service } = studio();
    const release = store.hang();
    const first = service.upToDate();
    expect(await atOnce(first)).toBe(false);
    expect(service.snapshot().failing).toBe(false);
    await first;
    expect(service.snapshot().failing).toBe(true);
    expect(service.read(UPLOAD)).toEqual({ from: "unknown", reason: "unread" });
    expect(await atOnce(service.upToDate())).toBe(true);
    release();
  });

  test("holds a caller that joins half way for the other half", async () => {
    const { service } = studio();
    const release = store.hang();
    const first = service.upToDate();
    await Bun.sleep(WAIT / 2);
    const second = service.upToDate();
    expect(await atOnce(second)).toBe(false);
    await first;
    expect(await atOnce(second)).toBe(true);
    release();
  });

  test("is asked again five seconds later, by one check at a time, and nobody waits for it", async () => {
    const { service, clocks } = studio();
    store.failWith(new Error("connect ECONNREFUSED"));
    await service.upToDate();
    expect(service.snapshot()).toMatchObject({ held: null, failing: true });
    clocks.running = 4999;
    await service.upToDate();
    expect(store.reads).toBe(1);

    clocks.running = 5001;
    const release = store.hang();
    expect(await atOnce(service.upToDate())).toBe(true);
    clocks.running = 60_000;
    expect(await atOnce(service.upToDate())).toBe(true);
    expect(store.reads).toBe(2);
    release();
  });

  test("restores the values when it comes back, with one line for each change", async () => {
    const { service, clocks } = studio();
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    store.failWith(new Error("connect ECONNREFUSED"));
    await service.upToDate();
    clocks.running = 5001;
    await service.upToDate();
    await turns();
    expect(lines).toEqual([
      'warn "The settings store did not answer. No stored settings are in force." {"route":"stored-settings","reason":"connect ECONNREFUSED"}',
    ]);

    store.failWith(null);
    clocks.running = 10_002;
    // Nobody waits for a store that failed, so this caller goes on with what is known, and the check ends behind it.
    const caller = service.upToDate();
    expect(service.read(UPLOAD)).toEqual({ from: "unknown", reason: "unread" });
    await caller;
    await turns();
    expect(service.read(UPLOAD)).toEqual(stored("5"));
    expect(service.snapshot().failing).toBe(false);
    expect(linesWith("answers again")).toHaveLength(1);
  });

  test("that answers late is failing until it does, and is worth no line", async () => {
    const { service } = studio();
    const release = store.hang();
    await service.upToDate();
    expect(service.snapshot().failing).toBe(true);
    release();
    await turns();
    expect(service.snapshot()).toMatchObject({ held: { version: 0 }, failing: false });
    expect(lines).toEqual([`info "${NONE_STORED}" {"route":"stored-settings"}`]);
  });

  test("that fails after the wait is worth its line once it has failed", async () => {
    const { service } = studio();
    store.failWith(new Error("connect ETIMEDOUT"));
    const release = store.hang();
    await service.upToDate();
    expect(lines).toEqual([]);
    release();
    await turns();
    expect(linesWith("did not answer")).toHaveLength(1);
    expect(linesWith("connect ETIMEDOUT")).toHaveLength(1);
  });

  test("a good check is still good after the wait has passed", async () => {
    const { service } = studio();
    await service.upToDate();
    await Bun.sleep(WAIT * 1.5);
    expect(service.snapshot().failing).toBe(false);
  });

  test("an error is quoted up to 300 characters, and one without a message by its code", async () => {
    const reasons = [
      [new Error("x".repeat(5000)), "x".repeat(300)],
      [
        Object.assign(new AggregateError([new Error("::1"), new Error("127.0.0.1")]), { code: "ECONNREFUSED" }),
        "ECONNREFUSED",
      ],
      [new AggregateError([]), "AggregateError"],
    ] as const;
    for (const [error, reason] of reasons) {
      lines = [];
      store.failWith(error);
      // oxlint-disable-next-line no-await-in-loop -- one Studio after the other.
      await studio().service.upToDate();
      expect(lines[0]).toEndWith(` ${JSON.stringify({ route: "stored-settings", reason })}`);
    }
  });

  test("leaves the values read last in force", async () => {
    const { service, clocks } = studio();
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    await service.upToDate();
    store.failWith(new Error("connect ECONNREFUSED"));
    clocks.running = 5001;
    await service.upToDate();
    expect(service.snapshot()).toMatchObject({ failing: true, storeVersion: 1, refused: null });
    expect(service.read(UPLOAD)).toEqual(stored("5"));
  });

  test("that cannot be opened is opened again at the next check", async () => {
    let opened = 0;
    const service = createStoredSettings({
      open: () => {
        opened += 1;
        if (opened === 1) throw new Error("SQLITE_CANTOPEN");
        return Promise.resolve(store);
      },
      waitMs: WAIT,
    });
    expect(await service.readNow()).toBe(false);
    expect(await service.readNow()).toBe(true);
  });
});

describe("a save", () => {
  test("writes one document with exactly these members, in this order", async () => {
    const { service } = studio();
    await service.upToDate();
    const seal = { A_SECRET: randomUUID() };
    await service.write(
      change(0, { values: { [UPLOAD]: "5" }, changed: [UPLOAD, "A_SECRET"], secrets: { A_SECRET: "digest" }, seal }),
    );
    expect(store.rows[0].document).toBe(
      `{"v":1,"version":1,"at":"2026-12-24T12:00:00.000Z","by":"ada@example.com","action":"save","changed":["${UPLOAD}","A_SECRET"],"values":{"${UPLOAD}":"5"},"secrets":{"A_SECRET":"digest"}}`,
    );
    expect(service.snapshot()).toEqual({
      held: {
        version: 1,
        at: "2026-12-24T12:00:00.000Z",
        by: "ada@example.com",
        values: { [UPLOAD]: "5" },
        secrets: { A_SECRET: "digest" },
      },
      storeVersion: 1,
      refused: null,
      sealed: seal,
      failing: false,
    });
  });

  test("an answer from before a save is not taken for deleted versions", async () => {
    store.rows = [genuine(7, { values: { [UPLOAD]: "5" } })];
    const { service, clocks } = studio();
    await service.upToDate();
    clocks.running = 5001;
    const release = store.hang();
    const check = service.upToDate();
    const save = service.write(change(7, { values: { [UPLOAD]: "9" } }));
    await turns();
    expect(store.rows).toHaveLength(2);
    release();
    await check;
    expect(await save).toEqual({ kind: "saved", version: 8, inForce: true });
    expect(service.snapshot()).toMatchObject({ held: { version: 8 }, refused: null });
    expect(linesWith("not applied")).toEqual([]);
  });

  test("two saves of one base: one is saved, one is a conflict with its number", async () => {
    store.rows = [genuine(7)];
    const [one, two] = [studio(), studio()];
    const outcomes = await Promise.all([one.service.write(change(7)), two.service.write(change(7))]);
    expect(outcomes).toEqual([
      { kind: "saved", version: 8, inForce: true },
      { kind: "conflict", version: 8 },
    ]);
    expect(store.rows).toHaveLength(2);
  });

  test.each(["before", "after"] as const)(
    "a commit whose answer is lost %s it was made is unconfirmed, and the next request reads the store",
    async (when) => {
      store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
      const { service } = studio();
      await service.upToDate();
      store.loseNextCommit(when);
      expect(await service.write(change(1, { values: { [UPLOAD]: "7" } }))).toEqual({ kind: "unconfirmed" });
      const { reads } = store;
      await service.upToDate();
      expect(store.reads).toBe(reads + 1);
      expect(service.read(UPLOAD)).toEqual(stored(when === "before" ? "5" : "7"));
    },
  );

  test("a save that cannot be read back is saved and not in force here", async () => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    const { service } = studio();
    await service.upToDate();
    store.failWith(new Error("connect ECONNREFUSED"));
    const outcome = await service.write(change(1, { values: { [UPLOAD]: "7" } }));
    expect(outcome).toEqual({ kind: "saved", version: 2, inForce: false });
    expect(service.read(UPLOAD)).toEqual(stored("5"));
  });

  test("a save changed outside Studio before it was read back is saved and not in force", async () => {
    const { service } = studio();
    await service.upToDate();
    const save = store.saveSettings.bind(store);
    store.saveSettings = async (write) => {
      await save(write);
      edit('"7"', '"8"');
    };
    const outcome = await service.write(change(0, { values: { [UPLOAD]: "7" } }));
    expect(outcome).toEqual({ kind: "saved", version: 1, inForce: false });
    expect(service.read(UPLOAD)).toEqual({ from: "default" });
  });

  test.each([
    ["over an earlier version", 1, stored("5")],
    ["over an empty store", 0, { from: "default" }],
  ] as const)("a save deleted before it was read back is saved and not in force, %s", async (_, base, reading) => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })].slice(0, base);
    const { service } = studio();
    await service.upToDate();
    const save = store.saveSettings.bind(store);
    store.saveSettings = async (write) => {
      await save(write);
      store.rows.pop();
    };
    const outcome = await service.write(change(base, { values: { [UPLOAD]: "7" } }));
    expect(outcome).toEqual({ kind: "saved", version: base + 1, inForce: false });
    expect(service.read(UPLOAD)).toEqual(reading);
  });

  test("a save that cannot be signed is an error, and nothing is sent", async () => {
    const { service } = studio();
    await service.upToDate();
    process.env.STORAGE_ENCRYPTION_KEY = "short";
    resetStorageEncryptionKey();
    await expect(service.write(change(0))).rejects.toThrow("STORAGE_ENCRYPTION_KEY is too short");
    expect(store.rows).toEqual([]);
  });

  test("times rise along the versions whatever the clocks say", async () => {
    const studios = [0, HOUR, -HOUR].map((off) => studio({ wall: START + off, running: 0 }));
    for (let round = 0; round < 6; round += 1) {
      const { service } = studios[round % 3];
      // oxlint-disable-next-line no-await-in-loop -- they save in turn.
      expect(await service.readNow()).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- they save in turn.
      expect(await service.write(change(round))).toEqual({ kind: "saved", version: round + 1, inForce: true });
    }
    const times = store.rows.map((row) => Date.parse((JSON.parse(row.document) as SettingsDocument).at));
    expect(times).toEqual([START, ...[0, 1, 2, 3, 4].map((later) => START + HOUR + later)]);
    await Promise.all(studios.map(({ service }) => service.readNow()));
    expect(studios.map(({ service }) => service.snapshot().refused)).toEqual([null, null, null]);
  });

  test("a name a newer Studio saved is kept", async () => {
    const sealed = randomUUID();
    store.rows = [genuine(1, { values: { [UPLOAD]: "5", NEWER_VALUE: "x" }, secrets: { NEWER_SECRET: "digest" } })];
    store.sealed = { NEWER_SECRET: sealed };
    const { service } = studio();
    await service.upToDate();
    const { values, secrets } = service.snapshot().held!;
    await service.write(change(1, { values: { ...values, [UPLOAD]: "7" }, secrets }));
    expect(service.snapshot()).toMatchObject({
      held: { version: 2, values: { [UPLOAD]: "7", NEWER_VALUE: "x" }, secrets: { NEWER_SECRET: "digest" } },
      sealed: { NEWER_SECRET: sealed },
    });
  });

  test("no save follows a row at the highest number", async () => {
    store.rows = [{ version: HIGHEST_SETTINGS_VERSION, document: "outside", signature: "outside" }];
    const { service } = studio();
    await service.upToDate();
    expect(service.snapshot()).toMatchObject({
      storeVersion: HIGHEST_SETTINGS_VERSION,
      refused: { reason: "changed", genuine: null, shown: null },
    });
    await expect(service.write(change(HIGHEST_SETTINGS_VERSION))).rejects.toThrow(RangeError);
  });
});

describe("what is in force", () => {
  test("nothing is known before the first answer", () => {
    const { service } = studio();
    expect(service.read(UPLOAD)).toEqual({ from: "unknown", reason: "unread" });
    expect(service.snapshot()).toEqual({ held: null, storeVersion: 0, refused: null, sealed: {}, failing: false });
  });

  test("an empty store leaves every setting at its default, and says so once", async () => {
    const { service } = studio();
    await service.upToDate();
    expect(service.read(UPLOAD)).toEqual({ from: "default" });
    expect(service.snapshot().held).toEqual({ version: 0, at: null, by: null, values: {}, secrets: {} });
    await service.readNow();
    expect(lines).toEqual([`info "${NONE_STORED}" {"route":"stored-settings"}`]);
  });

  test("a stored value is in force, and a name the record does not hold has its default", async () => {
    store.rows = [genuine(3, { values: { [UPLOAD]: "5" } })];
    const { service } = studio();
    await service.upToDate();
    expect(service.read(UPLOAD)).toEqual(stored("5"));
    expect(service.read(DOWNLOAD)).toEqual({ from: "default" });
    expect(linesWith("in force")).toEqual([
      'info "The stored settings are in force" {"route":"stored-settings","version":3}',
    ]);
  });

  test("a value this version cannot use is unknown and the other is used", async () => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "2 GiB", [DOWNLOAD]: "5" } })];
    const { service } = studio();
    await service.upToDate();
    expect(service.read(UPLOAD)).toEqual({ from: "unknown", reason: "invalid" });
    expect(service.read(DOWNLOAD)).toEqual(stored("5"));
  });

  test("the model, its address and its key are read from one record", async () => {
    const key = randomUUID();
    const values: Readonly<Record<Exclude<ModelSettingName, "LLM_API_KEY">, string>> = {
      LLM_PROVIDER: "openai",
      LLM_MODEL: "gpt-4o",
      LLM_API_URL: "https://proxy.test/v1",
      LLM_MODEL_EFFORT: "low",
      LLM_CONTEXT_WINDOW: "32768",
    };
    const { sealed, digest } = sealModelKey(key, values);
    const { service } = studio();
    await service.write(change(0, { values, secrets: { LLM_API_KEY: digest }, seal: { LLM_API_KEY: sealed } }));

    const other = studio().service;
    const { reads } = store;
    await other.upToDate();
    expect(store.reads).toBe(reads + 1);
    for (const [name, text] of Object.entries({ ...values, LLM_API_KEY: key })) {
      expect(other.read(name as ModelSettingName), name).toEqual(stored(text));
    }
  });

  test("the row of a key that was replaced or deleted is noticed at the next check, without a new version", async () => {
    const [current, older] = [sealModelKey(randomUUID(), {}), sealModelKey(randomUUID(), {})];
    store.rows = [genuine(1, { secrets: { LLM_API_KEY: current.digest } })];
    const changes: Record<string, string>[] = [{ LLM_API_KEY: older.sealed }, {}];
    for (const outside of changes) {
      store.sealed = { LLM_API_KEY: current.sealed };
      const { service, clocks } = studio();
      // oxlint-disable-next-line no-await-in-loop -- one Studio after the other.
      await service.upToDate();
      store.sealed = outside;
      clocks.running = 4999;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await service.upToDate();
      expect(service.read("LLM_API_KEY").from).toBe("store");
      clocks.running = 5001;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await service.upToDate();
      expect(service.read("LLM_API_KEY")).toEqual({ from: "unknown", reason: "key-gone" });
      expect(service.snapshot()).toMatchObject({ held: { version: 1 }, refused: null });
    }
  });

  test("a secret the record names is unknown, and no request leaves without it", async () => {
    store.rows = [genuine(1, { secrets: { LLM_API_KEY: randomUUID(), NEWER_SECRET: randomUUID() } })];
    const { service } = studio();
    await service.upToDate();
    // The store holds no row for the key, and this version has no use for the other.
    expect(service.read("LLM_API_KEY")).toEqual({ from: "unknown", reason: "key-gone" });
    expect(service.read("NEWER_SECRET" as ModelSettingName)).toEqual({ from: "unknown", reason: "invalid" });

    installStoredSettings(service);
    for (const name of Object.keys(NOTHING_FOR_THE_MODEL)) delete process.env[name];
    process.env.LLM_PROVIDER = "custom";
    process.env.LLM_API_URL = "http://llm.test/v1";
    process.env.LLM_MODEL = "a-model";
    const asked = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("")) as never);
    try {
      const question = createLLMProvider().then((provider) =>
        provider.stream({ messages: [{ role: "user", content: "How many?" }] }),
      );
      await expect(question).rejects.toThrow(unknownSettingSentence("LLM_API_KEY", "key-gone"));
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });

  test("the sealed rows are those of the last read, also beside a record that did not change", async () => {
    store.rows = [genuine(1)];
    const { service, clocks } = studio();
    await service.upToDate();
    store.sealed = { A_SECRET: randomUUID() };
    clocks.running = 5001;
    await service.upToDate();
    expect(service.snapshot().sealed).toEqual(store.sealed);
    expect(linesWith("in force")).toHaveLength(1);
  });
});

test("the sealed rows are seen where no version is left beside them", async () => {
  store.rows = [genuine(2)];
  store.sealed = { A_SECRET: randomUUID() };
  const running = studio();
  await running.service.upToDate();
  store.rows = [];
  await running.service.readNow();
  expect(running.service.snapshot()).toMatchObject({ refused: { reason: "deleted" }, sealed: store.sealed });
  const started = studio();
  await started.service.upToDate();
  expect(started.service.snapshot()).toMatchObject({ held: { version: 0 }, refused: null, sealed: store.sealed });
});

describe("control 3.51: a record Studio did not sign is not applied", () => {
  test("a changed value is refused and the last values stay; putting the row back brings it into force", async () => {
    store.rows = [genuine(2, { values: { [UPLOAD]: "5" } })];
    const { service } = studio();
    await service.upToDate();
    const before = edit('"5"', '"6"');
    await service.readNow();
    await service.readNow();
    expect(service.read(UPLOAD)).toEqual(stored("5"));
    expect(service.snapshot()).toMatchObject({
      held: { version: 2 },
      storeVersion: 2,
      refused: { reason: "changed", genuine: null, shown: { [UPLOAD]: "6" } },
    });
    expect(linesWith("not applied")).toEqual([refusal(CHANGED, "Version 2 stays in force", 2, "changed")]);

    store.rows = [before];
    await service.readNow();
    expect(service.snapshot()).toMatchObject({ held: { version: 2 }, refused: null });
    expect(linesWith("are in force")).toHaveLength(2);
  });

  test("a Studio that starts on it applies none", async () => {
    store.rows = [genuine(2, { values: { [UPLOAD]: "5" } })];
    edit('"5"', '"6"');
    const { service } = studio();
    await service.upToDate();
    expect(service.snapshot().held).toBeNull();
    expect(service.read(UPLOAD)).toEqual({ from: "unknown", reason: "refused" });
    // Also a setting the record does not name, since nobody can say what it held.
    expect(service.read(DOWNLOAD)).toEqual({ from: "unknown", reason: "refused" });
    expect(lines).toEqual([refusal(CHANGED, "No stored settings are in force", 2, "changed")]);

    // Deleting the refused rows brings the defaults, which is worth a warning.
    lines = [];
    store.rows = [];
    await service.readNow();
    expect(service.read(UPLOAD)).toEqual({ from: "default" });
    expect(lines).toEqual([`warn "${NONE_STORED}" {"route":"stored-settings"}`]);
  });

  test("a store that was empty keeps the defaults when a record is refused", async () => {
    const { service } = studio();
    await service.upToDate();
    store.rows = [{ ...genuine(1), signature: "outside" }];
    await service.readNow();
    expect(linesWith("not applied")).toEqual([refusal(CHANGED, "The defaults stay in force", 1, "changed")]);
  });

  test("a record that claims a newer form is refused as changed when nobody signed it", async () => {
    store.rows = [{ ...genuine(1, { v: 2 }), signature: "outside" }];
    const { service } = studio();
    await service.upToDate();
    expect(service.snapshot().refused?.reason).toBe("changed");
  });

  test("an unusable key is another failure than a store that does not answer", async () => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    const { service } = studio();
    store.failWith(new Error("connect ECONNREFUSED"));
    await service.readNow();
    const key = process.env.STORAGE_ENCRYPTION_KEY!;
    process.env.STORAGE_ENCRYPTION_KEY = "short";
    resetStorageEncryptionKey();
    store.failWith(null);
    expect(await service.readNow()).toBe(false);
    expect(await service.readNow()).toBe(false);
    expect(service.snapshot()).toMatchObject({ held: null, refused: null, failing: true });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith('warn "The settings store did not answer. ');
    expect(lines[1]).toStartWith('warn "The stored settings could not be checked. No stored settings are in force."');
    expect(lines[1]).toContain("STORAGE_ENCRYPTION_KEY is too short");

    process.env.STORAGE_ENCRYPTION_KEY = key;
    resetStorageEncryptionKey();
    expect(await service.readNow()).toBe(true);
    expect(service.read(UPLOAD)).toEqual(stored("5"));
    expect(linesWith("can be checked again")).toHaveLength(1);
    expect(linesWith("answers again")).toEqual([]);
  });

  test("a record signed with another key is refused", async () => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "5" } })];
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    resetStorageEncryptionKey();
    const { service } = studio();
    await service.upToDate();
    expect(service.snapshot().refused?.reason).toBe("changed");
  });

  test("a genuine record under another number, or one that is no settings record, is refused", async () => {
    const { service } = studio();
    store.rows = [{ ...genuine(1), version: 4 }];
    await service.readNow();
    expect(service.snapshot()).toMatchObject({ storeVersion: 4, refused: { reason: "changed", genuine: null } });

    store.rows = [genuine(1)];
    await service.readNow();
    expect(service.snapshot().refused).toBeNull();
    store.rows = [{ ...store.rows[0], version: 9 }];
    await service.readNow();
    expect(service.snapshot()).toMatchObject({ held: { version: 1 }, refused: { reason: "changed" } });

    store.rows = [{ version: 1, document: "[]", signature: signDocument("[]") }];
    await service.readNow();
    expect(service.snapshot().refused).toEqual({ reason: "changed", genuine: null, shown: null });
  });

  test("a record of a newer Studio is refused by name", async () => {
    store.rows = [genuine(1, { v: 2, values: { [UPLOAD]: "5" } })];
    const { service } = studio();
    await service.upToDate();
    expect(service.snapshot().refused).toEqual({ reason: "newer", genuine: null, shown: null });
    expect(service.read(UPLOAD)).toEqual({ from: "unknown", reason: "refused" });
    const cause = "a newer Studio saved the newest record in a form this version cannot read";
    expect(lines).toEqual([refusal(cause, "No stored settings are in force", 1, "newer")]);
  });
});

describe("rows that were deleted or replaced", () => {
  test("deleting the newest rows, or all of them, is noticed, and the values stay", async () => {
    const all = [1, 2, 3].map((version) => genuine(version, { values: { [UPLOAD]: String(version) } }));
    store.rows = all;
    const { service } = studio();
    await service.upToDate();

    store.rows = all.slice(0, 2);
    await service.readNow();
    expect(service.read(UPLOAD)).toEqual(stored("3"));
    expect(service.snapshot()).toMatchObject({
      held: { version: 3 },
      storeVersion: 2,
      refused: { reason: "deleted", genuine: { version: 2 }, shown: { [UPLOAD]: "2" } },
    });

    store.rows = [];
    await service.readNow();
    expect(service.read(UPLOAD)).toEqual(stored("3"));
    expect(service.snapshot()).toMatchObject({
      storeVersion: 0,
      sealed: {},
      refused: { reason: "deleted", genuine: null, shown: null },
    });
    const cause = "the newest versions were deleted outside Studio";
    expect(linesWith("not applied")).toEqual(
      [2, 0].map((version) => refusal(cause, "Version 3 stays in force", version, "deleted")),
    );

    store.rows = all;
    await service.readNow();
    expect(service.snapshot().refused).toBeNull();
  });

  test("a Studio that starts afterwards uses what is there", async () => {
    store.rows = [genuine(1, { values: { [UPLOAD]: "1" } })];
    const { service } = studio();
    await service.upToDate();
    expect(service.read(UPLOAD)).toEqual(stored("1"));
  });

  test("an older record under the same number, or a higher one, is refused as older", async () => {
    store.rows = [genuine(3)];
    const { service } = studio();
    await service.upToDate();
    const { at } = service.snapshot().held!;
    for (const version of [3, 9]) {
      store.rows = [genuine(version, { at: at!, by: "eve@example.com", values: { [UPLOAD]: "9" } })];
      // oxlint-disable-next-line no-await-in-loop -- one row after the other.
      await service.readNow();
      expect(service.snapshot()).toMatchObject({
        held: { version: 3 },
        refused: { reason: "older", genuine: { version, by: "eve@example.com" }, shown: { [UPLOAD]: "9" } },
      });
      const cause = "the newest record is not later than the one in force";
      expect(lines.at(-1)).toBe(refusal(cause, "Version 3 stays in force", version, "older"));
    }
  });

  test("the next save after a deletion is taken by every replica, also from a clock an hour behind", async () => {
    const all = [1, 2, 3].map((version) => genuine(version, { at: new Date(START + version).toISOString() }));
    store.rows = all;
    const behind = studio({ wall: START - HOUR, running: 0 });
    const other = studio();
    await Promise.all([behind.service.readNow(), other.service.readNow()]);
    store.rows = all.slice(0, 1);
    await Promise.all([behind.service.readNow(), other.service.readNow()]);
    expect(other.service.snapshot().refused?.reason).toBe("deleted");

    const save = change(1, { action: "start-over", values: { [UPLOAD]: "7" } });
    expect(await behind.service.write(save)).toEqual({ kind: "saved", version: 2, inForce: true });
    await other.service.readNow();
    expect(other.service.snapshot()).toMatchObject({ held: { version: 2 }, refused: null });
    expect(other.service.read(UPLOAD)).toEqual(stored("7"));
  });

  test("a save over a genuine record that is refused is later than that record too", async () => {
    // Its number is lower and its time later than anything this clock says.
    store.rows = [genuine(5, { at: new Date(START + 2 * HOUR).toISOString() })];
    const { service } = studio();
    await service.upToDate();
    store.rows = [genuine(2, { at: new Date(START + HOUR).toISOString() })];
    await service.readNow();
    await service.write(change(2));
    const [, written] = store.rows;
    expect((JSON.parse(written.document) as SettingsDocument).at).toBe(new Date(START + 2 * HOUR + 1).toISOString());
  });
});

describe("earlier versions", () => {
  /** A row somebody without the key wrote or changed: the signature is another text's. */
  const forged = (row: SettingsVersionRow): SettingsVersionRow => ({ ...row, signature: signDocument("another text") });

  test("each version is judged alone, newest first", async () => {
    const first = genuine(1, { values: { [UPLOAD]: "1" } });
    const row = genuine(2, { values: { [UPLOAD]: "2" } });
    store.rows = [
      first,
      { ...row, document: row.document.replace('"2"', '"3"') },
      { ...genuine(1), version: 3 },
      genuine(4, { v: 2 }),
    ];
    const { service } = studio();
    const document = JSON.parse(first.document) as SettingsDocument;
    expect(await service.versions(20)).toEqual([
      { version: 4, kind: "newer" },
      { version: 3, kind: "changed" },
      { version: 2, kind: "changed" },
      { version: 1, kind: "genuine", document },
    ]);
    expect(await service.versions(1)).toEqual([{ version: 4, kind: "newer" }]);
    expect(await service.version(1)).toEqual({ version: 1, kind: "genuine", document });
    expect(await service.version(2)).toEqual({ version: 2, kind: "changed" });
    expect(await service.version(4)).toEqual({ version: 4, kind: "newer" });
    // Neither read takes part in what is in force.
    expect(service.snapshot()).toMatchObject({ held: null, refused: null, failing: false });
  });

  test("a version is genuine or not whatever this Studio holds", async () => {
    store.rows = [genuine(1), genuine(2)];
    const { service } = studio();
    await service.upToDate();
    store.rows = [genuine(1), genuine(2, { at: new Date(START - 2 * HOUR).toISOString() }), forged(genuine(3))];
    await service.readNow();
    expect(service.snapshot().refused?.reason).toBe("changed");
    expect((await service.versions(20))?.map(({ kind }) => kind)).toEqual(["changed", "genuine", "genuine"]);
  });

  test("a version that is not there is absent, and an empty store has none", async () => {
    const { service } = studio();
    expect(await service.version(3)).toBe("absent");
    expect(await service.versions(20)).toEqual([]);
  });

  test("a store that hangs answers null after the wait, and the values in force are not in doubt", async () => {
    const { service } = studio();
    await service.upToDate();
    const release = store.hang();
    const started = performance.now();
    expect(await Promise.all([service.versions(20), service.version(1)])).toEqual([null, null]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(WAIT - 2);
    expect(service.snapshot().failing).toBe(false);
    expect(linesWith("No answer within")).toHaveLength(2);
    release();
  });

  test("a store that fails, or that cannot be opened, answers null, and the log says why", async () => {
    const { service } = studio();
    store.failWith(new Error("connect ECONNREFUSED"));
    expect([await service.versions(20), await service.version(1)]).toEqual([null, null]);
    const line =
      'warn "Earlier versions of the stored settings could not be read" {"route":"stored-settings","reason":"connect ECONNREFUSED"}';
    expect(lines).toEqual([line, line]);
    const closed = createStoredSettings({
      open: () => {
        throw new Error("SQLITE_CANTOPEN");
      },
      waitMs: WAIT,
    });
    expect(await closed.versions(20)).toBeNull();
  });

  test("a number no version has is an error, and nothing is asked", async () => {
    const { service } = studio();
    for (const number of [0, 1.5, HIGHEST_SETTINGS_VERSION + 1]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      await expect(service.versions(number)).rejects.toThrow(RangeError);
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      await expect(service.version(number)).rejects.toThrow(RangeError);
    }
    expect(store.versionReads).toBe(0);
    expect(lines).toEqual([]);
  });

  test("a version says which one it went back to, as its last member", async () => {
    const { service } = studio();
    await service.upToDate();
    await service.write(change(0, { values: { [UPLOAD]: "5" } }));
    await service.write(change(1, { action: "revert", wentBackTo: 1, values: { [UPLOAD]: "5" } }));
    expect(store.rows[0].document).not.toContain("wentBackTo");
    expect(store.rows[1].document).toEndWith(`"values":{"${UPLOAD}":"5"},"secrets":{},"wentBackTo":1}`);
    expect(await service.version(2)).toMatchObject({ kind: "genuine", document: { action: "revert", wentBackTo: 1 } });
    expect(service.snapshot()).toMatchObject({ held: { version: 2 }, refused: null });
  });
});

test("no log line holds a value, a sealed text or a digest", async () => {
  const markers = Array.from({ length: 5 }, () => `marker-${randomUUID()}`);
  const [value, digest, sealed, changedTo, name] = markers;
  store.rows = [genuine(1, { values: { [UPLOAD]: value }, secrets: { A_SECRET: digest } })];
  store.sealed = { A_SECRET: sealed };
  const { service } = studio();
  await service.upToDate();
  service.read(UPLOAD);
  const row = edit(value, changedTo);
  await service.readNow();
  store.rows = [row];
  await service.readNow();
  store.loseNextCommit("before");
  await service.write(change(1, { values: { [UPLOAD]: value, [name]: value }, seal: { A_SECRET: sealed } }));
  await service.write(change(0, { values: { [UPLOAD]: value } }));
  await service.write(change(1, { values: { [UPLOAD]: value } }));
  store.rows = [];
  await service.readNow();
  expect(lines.length).toBeGreaterThan(4);
  expect(markers.filter((marker) => lines.some((line) => line.includes(marker)))).toEqual([]);
});

describe("the service of this process", () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "stored-settings-"));
  });

  afterEach(async () => {
    await factory.closeStorageProvider();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test("starting it reads the server store, and the readers then answer from it", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_SQLITE_PATH = path.join(directory, "store.db");
    const { document, signature } = genuine(1, { values: { [UPLOAD]: "5" } });
    await (await factory.getStorageProvider())!.saveSettings({ base: 0, document, signature, seal: {}, remove: [] });

    expect(installedStoredSettings()).toBeNull();
    await startStoredSettings();
    expect(installedStoredSettings()?.snapshot().storeVersion).toBe(1);
    expect(readSetting(UPLOAD)).toEqual(stored("5"));
    installStoredSettings(null);
    expect(readSetting(UPLOAD)).toEqual({ from: "default" });
  });

  test("starting it over a store that fails resolves all the same", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    // The path of a directory opens as no database.
    process.env.STORAGE_SQLITE_PATH = directory;
    await startStoredSettings();
    expect(installedStoredSettings()?.snapshot()).toMatchObject({ held: null, failing: true });
  });
});
