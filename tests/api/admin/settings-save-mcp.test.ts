/**
 * POST /api/admin/settings for the settings of MCP, over the real service and a store in memory
 * (tests/helpers/fake-settings-store.ts): what each of them takes, what locks the switch, and what becomes of the token
 * label. tests/security/mcp-saved-settings.test.ts holds what a saved change does to the tokens.
 *
 * Only getSession is replaced, spread over the real @/lib/auth. tests/api/admin/settings-save.test.ts holds the rest of
 * a save.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as audit from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import type { SettingRow, SettingsAnswer, SettingsRefusal } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { MCP_DEFAULT_URL_ENV, readSetting } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { captureConsole } from "../../helpers/console-lines";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { MCP_ACCEPTED, MCP_READERS, MCP_REFUSED } from "../../helpers/mcp-setting-texts";
import { changedOutsideStudio, settingsRecord } from "../../helpers/settings-record";

const seconds = () => Math.floor(Date.now() / 1000);
const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => null);
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const session = await mockGetSession();
    return session ? { kind: "authenticated", session } : { kind: "anonymous" };
  }),
}));

const { POST } = await import("@/app/api/admin/settings/route");

const ENABLED = "LIBREDB_MCP_ENABLED";
const ADDRESS = "LIBREDB_MCP_URL";
const LABEL = "LIBREDB_MCP_TOKEN_LABEL";
const TTL = "LIBREDB_MCP_TOKEN_TTL_DAYS";
const ONE = "https://one.test/api/mcp";
const TWO = "https://two.test/api/mcp";
const NEW_LABEL = /^studio-\d{4}-\d\d-\d\d-[a-z0-9]{4}$/;

interface Change {
  readonly set?: Readonly<Record<string, string>>;
  readonly unset?: readonly string[];
  readonly startOver?: boolean;
}

const environment = { ...process.env };
let store: FakeSettingsStore;
let log: ReturnType<typeof captureConsole>;
let provider: { mockRestore(): void };

/** A Studio that holds nothing yet, over the same store. */
function restart(): void {
  installStoredSettings(createStoredSettings({ open: async () => store }));
}

/** Signs the administrator in as of `at`, in seconds; undefined is a session that does not say. */
const signIn = (at?: number) =>
  mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin", signedInAt: at }));

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  delete process.env[MCP_DEFAULT_URL_ENV];
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  clearRateLimitState();
  audit.getServerAuditBuffer().clear();
  signIn(seconds());
  store = new FakeSettingsStore();
  log = captureConsole();
  provider = spyOn(factory, "getStorageProvider").mockImplementation(
    async () => store as unknown as SealedStorageProvider,
  );
  restart();
});

afterEach(() => {
  provider.mockRestore();
  log.restore();
  installStoredSettings(null);
  process.env = { ...environment };
  resetStorageEncryptionKey();
});

function post(change: Change): Promise<Response> {
  const body = JSON.stringify({ baseVersion: store.rows.at(-1)?.version ?? 0, ...change });
  return POST(new Request("http://localhost:3000/api/admin/settings", { method: "POST", body }));
}

async function save(change: Change): Promise<SettingsAnswer> {
  const response = await post(change);
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return answer as SettingsAnswer;
}

async function refused(change: Change, status: number, expected: SettingsRefusal): Promise<void> {
  const before = structuredClone(store.rows);
  const response = await post(change);
  expect(await response.json()).toEqual(expected);
  expect(response.status).toBe(status);
  expect(store.rows).toEqual(before);
}

const newest = (): SettingsDocument => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;

const rowOf = ({ settings }: SettingsAnswer, name: string) =>
  settings.find((setting) => setting.name === name) as SettingRow;

/** Puts a record nobody signed into the place of the newest one. */
function changeOutside(): void {
  const row = store.rows[store.rows.length - 1];
  store.rows = [...store.rows.slice(0, -1), changedOutsideStudio(row, '"by":"', '"by":"x')];
}

describe("what a save takes", () => {
  test.each(MCP_ACCEPTED)("%s from %j is stored as %j and read back as that", async (name, typed, text) => {
    const answer = await save({ set: { [name]: typed } });
    expect(newest().values).toEqual({ [name]: text });
    expect(rowOf(answer, name)).toMatchObject({ source: "store", value: text, problem: null });
    expect(readSetting(name)).toEqual({ from: "store", text });
    expect(MCP_READERS[name]()).toEqual(MCP_READERS[name](() => ({ from: "store", text: typed })));
  });

  test.each(MCP_REFUSED)("%s refuses %j", async (name, typed, problem) => {
    await refused({ set: { [name]: typed } }, 400, {
      error: "Nothing was saved: some values cannot be used.",
      reason: "settings-invalid",
      problems: { [name]: problem },
    });
  });

  test("the switch alone is saved, and the state says what is missing", async () => {
    const { states } = await save({ set: { [ENABLED]: "true" } });
    expect(states.mcp.on).toBe(false);
    expect(states.mcp.sentence).toContain("LIBREDB_MCP_URL is not set");
    expect(states.mcp.sentence).toContain("LIBREDB_MCP_TOKEN_LABEL is not set");
    const all = await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-a" } });
    expect(all.states.mcp).toEqual({ on: true, sentence: null });
  });

  const AGAIN: SettingsRefusal = {
    error: "Nothing was saved: this needs a sign-in from the last 10 minutes.",
    reason: "settings-sign-in-again",
  };

  test("the address and the label need a sign-in from the last ten minutes", async () => {
    await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-a" } });
    for (const at of [seconds() - 601, undefined]) {
      signIn(at);
      for (const [name, text] of [
        [ADDRESS, "https://two.test/api/mcp"],
        [LABEL, "team-b"],
      ]) {
        await refused({ set: { [name]: text } }, 403, AGAIN);
        await refused({ set: { [ENABLED]: "true", [name]: text } }, 403, AGAIN);
        await refused({ unset: [name] }, 403, AGAIN);
      }
    }
    signIn(seconds() - 590);
    await save({ set: { [ADDRESS]: "https://two.test/api/mcp", [LABEL]: "team-b" } });
  });

  test("each row says whether a change of it needs one", async () => {
    const { settings } = await save({ set: { [ENABLED]: "true" } });
    const needing = settings.filter(({ needsRecentSignIn }) => needsRecentSignIn).map(({ name }) => name);
    expect(needing.sort()).toEqual([ADDRESS, LABEL, "LLM_API_KEY", "LLM_API_URL", "LLM_PROVIDER"].sort());
  });

  test("a save of another setting leaves a held label with spaces around it as it stands", async () => {
    store.rows = [settingsRecord(1, { values: { [ADDRESS]: ONE, [LABEL]: " team-a " } })];
    restart();
    await save({ set: { RATE_LIMIT_AI_MAX: "50" } });
    expect(newest().values).toEqual({ [ADDRESS]: ONE, [LABEL]: " team-a ", RATE_LIMIT_AI_MAX: "50" });
  });

  test("the switch and the lifetime need none, and starting over does", async () => {
    await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-a" } });
    signIn(seconds() - 601);
    await save({ set: { [ENABLED]: "true" } });
    await save({ set: { [ENABLED]: "false", [TTL]: "7" } });
    await save({ unset: [ENABLED, TTL] });
    changeOutside();
    restart();
    expect((await post({ startOver: true, set: { [ENABLED]: "true" } })).status).toBe(403);
  });
});

describe("a save behind a variable", () => {
  test.each([
    ["KUBERNETES_ACCESS_REVIEW", "on", "on"],
    ["NEXT_PUBLIC_AUTH_PROVIDER", "openshift", "set to a sign-in mode other than local and oidc"],
  ])("%s=%s locks the switches of MCP and the agent, and none of the other three", async (variable, value, is) => {
    process.env[variable] = value;
    for (const name of [ENABLED, "LIBREDB_AGENT_ENABLED"]) {
      await refused({ set: { [name]: "true", [TTL]: "7" } }, 409, {
        error: `Nothing was saved: ${name} cannot be changed here while ${variable} is ${is} in the environment of the server.`,
        reason: "settings-locked",
        names: [name],
      });
    }
    await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-a", [TTL]: "7" } });
    expect(newest().values).toEqual({ [ADDRESS]: ONE, [LABEL]: "team-a", [TTL]: "7" });
  });

  test("the switch's own variable is named before the one that holds MCP", async () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    process.env[ENABLED] = "true";
    const response = await post({ set: { [ENABLED]: "false" } });
    expect(((await response.json()) as SettingsRefusal).error).toBe(
      `Nothing was saved: ${ENABLED} is set in the environment of the server, which wins over a value saved here.`,
    );
  });
});

describe("the token label after a change", () => {
  const lastEvent = () =>
    audit
      .getServerAuditBuffer()
      .getAll()
      .filter(({ type }) => type === "settings")
      .at(-1);

  /** Holds that the newest version has a label of Studio's own, and that the change says so everywhere. */
  function replaced(answer: SettingsAnswer, before: string | undefined): void {
    const label = newest().values[LABEL];
    expect(label).toMatch(NEW_LABEL);
    expect(label).not.toBe(before);
    expect(newest().changed).toContain(LABEL);
    expect(rowOf(answer, LABEL)).toMatchObject({ source: "store", value: label });
  }

  beforeEach(async () => {
    await save({ set: { [ENABLED]: "true", [ADDRESS]: ONE, [LABEL]: "team-a" } });
    expect(newest().values[LABEL]).toBe("team-a");
  });

  test("another address, or none, puts a new one in its place", async () => {
    replaced(await save({ set: { [ADDRESS]: TWO } }), "team-a");
    expect(newest().changed.toSorted()).toEqual([LABEL, ADDRESS]);
    expect(lastEvent()?.settings?.split(", ").toSorted()).toEqual([LABEL, ADDRESS]);
    const second = newest().values[LABEL];
    replaced(await save({ unset: [ADDRESS] }), second);
    const third = newest().values[LABEL];
    replaced(await save({ set: { [ADDRESS]: ONE } }), third);
  });

  test("one typed in the same save stays as it was typed", async () => {
    await save({ set: { [ADDRESS]: TWO, [LABEL]: " team-b " } });
    expect(newest().values[LABEL]).toBe("team-b");
    await save({ set: { [ADDRESS]: ONE, [LABEL]: "team-b" } });
    expect(newest().values[LABEL]).toBe("team-b");
  });

  test("the same address in another spelling, and every other setting, leave it", async () => {
    await save({ set: { [ADDRESS]: "HTTPS://ONE.test:443/api/mcp", [TTL]: "7" } });
    await save({ set: { [ENABLED]: "false" }, unset: [TTL] });
    expect(newest().values[LABEL]).toBe("team-a");
  });

  test("where none is stored, none is written", async () => {
    await save({ unset: [LABEL] });
    await save({ set: { [ADDRESS]: TWO } });
    expect(newest().values).not.toHaveProperty(LABEL);
  });

  test("a stored address behind a variable changes nothing in force, so the label stays", async () => {
    process.env[ADDRESS] = TWO;
    await save({ unset: [ADDRESS] });
    expect(newest().values).toEqual({ [ENABLED]: "true", [LABEL]: "team-a" });
  });

  test("the launcher's address counts as one in force", async () => {
    process.env[MCP_DEFAULT_URL_ENV] = ONE;
    await save({ unset: [ADDRESS] });
    expect(newest().values[LABEL]).toBe("team-a");
    replaced(await save({ set: { [ADDRESS]: TWO } }), "team-a");
    const second = newest().values[LABEL];
    replaced(await save({ unset: [ADDRESS] }), second);
  });

  test("starting over keeps the label this Studio holds with its address, and no other", async () => {
    changeOutside();
    await save({ startOver: true, set: { [ADDRESS]: ONE, [LABEL]: "team-a" } });
    expect(newest().values[LABEL]).toBe("team-a");
    changeOutside();
    replaced(await save({ startOver: true, set: { [ADDRESS]: ONE, [LABEL]: "team-b" } }), "team-b");
    const held = newest().values[LABEL];
    changeOutside();
    replaced(await save({ startOver: true, set: { [ADDRESS]: TWO, [LABEL]: held } }), held);
  });

  test("starting over after a restart keeps none, and writes none that was not asked for", async () => {
    changeOutside();
    restart();
    replaced(await save({ startOver: true, set: { [ADDRESS]: ONE, [LABEL]: "team-a" } }), "team-a");
    changeOutside();
    await save({ startOver: true, set: { [ADDRESS]: ONE } });
    expect(newest().values).toEqual({ [ADDRESS]: ONE });
    changeOutside();
    await save({ startOver: true, set: {} });
    expect(newest().values).toEqual({});
  });
});
