/**
 * What going back to an earlier version changes (src/lib/settings/going-back.ts), worked out over the stored settings as
 * a process has them. tests/api/admin/settings-revert.test.ts holds the preview and the write.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { goingBackTo } from "@/lib/settings/going-back";
import { MODEL_KEY, sealModelKey, type StoredRecord } from "@/lib/settings/model-key";
import type { SettingsSnapshot } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { setEgressFlag } from "../../../helpers/egress-flag";

const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const E = "LLM_MODEL_EFFORT";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const PROXY = "https://proxy.test/v1";
const OTHER = "https://other.test/v1";

type Values = StoredRecord["values"];

const environment = { ...process.env };

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
});

afterEach(() => {
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

/** A record whose key was typed for `place`, by default for its own values. */
function withKey(values: Values, place = values): StoredRecord {
  const { sealed, digest } = sealModelKey(randomUUID(), place);
  return { values, secrets: { [MODEL_KEY]: digest }, sealed: { [MODEL_KEY]: sealed } };
}

/** The version to go back to; it names a key as every version does that was saved with one. */
function version(values: Values, secrets: Values = {}): SettingsDocument {
  const at = "2026-12-24T11:02:41.518Z";
  return { v: 1, version: 5, at, by: "ada@example.com", action: "save", changed: [], values, secrets };
}

/** Version 7 in force, or held while the store holds a refused record. */
function holding(record: StoredRecord, refused: SettingsSnapshot["refused"] = null): SettingsSnapshot {
  const { values, secrets, sealed } = record;
  const held = { version: 7, at: "2026-12-24T12:00:00.000Z", by: "ada@example.com", values, secrets };
  return { held, storeVersion: 7, refused, sealed, failing: false };
}

/** The rest of a plan that seals nothing, removes nothing and has no problem. */
const NOTHING_ELSE = { seal: {}, remove: [], problems: {} };

const CHANGED: SettingsSnapshot["refused"] = { reason: "changed", genuine: null, shown: { [P]: "openai" } };

describe("the values", () => {
  test("are those of the version, with the names this Studio does not know, and no other", () => {
    const state = holding({ values: { [M]: "gpt-4o", [UPLOAD]: "7", NOW: "a" }, secrets: {}, sealed: {} });
    const { planned, key, needsRecentSignIn } = goingBackTo(version({ [UPLOAD]: "5", LATER: " x " }), state);
    expect(planned).toEqual({
      values: { [UPLOAD]: "5", LATER: " x " },
      secrets: {},
      seal: {},
      remove: [],
      problems: {},
    });
    expect(key).toBe("none");
    // What a name this Studio does not know decides is not known either.
    expect(needsRecentSignIn).toBe(true);
  });

  test("include those behind a variable", () => {
    process.env[UPLOAD] = "9";
    const { planned } = goingBackTo(version({ [UPLOAD]: "5" }), holding({ values: {}, secrets: {}, sealed: {} }));
    expect(planned.values).toEqual({ [UPLOAD]: "5" });
  });

  test("are stored as a save would store them", () => {
    const state = holding({ values: {}, secrets: {}, sealed: {} });
    expect(goingBackTo(version({ [UPLOAD]: " 05 " }), state).planned.values).toEqual({ [UPLOAD]: "5" });
  });

  test("a text this version does not accept, and values a reader refuses together, are problems", () => {
    const state = holding({ values: {}, secrets: {}, sealed: {} });
    const { problems } = goingBackTo(version({ [UPLOAD]: "2 GiB", [P]: "gemini", [E]: "low" }), state).planned;
    expect(Object.keys(problems).toSorted()).toEqual([E, UPLOAD]);
  });

  test("what is wrong now already and does not change holds nothing up", () => {
    const state = holding({ values: { [UPLOAD]: "2 GiB", [M]: "gpt-4o" }, secrets: {}, sealed: {} });
    const { planned } = goingBackTo(version({ [UPLOAD]: "2 GiB", [M]: "gpt-4.1" }), state);
    expect(planned.values).toEqual({ [UPLOAD]: "2 GiB", [M]: "gpt-4.1" });
    expect(planned.problems).toEqual({});
  });
});

describe("the key", () => {
  test("stays as it is where its provider and address do not change", () => {
    const now = withKey({ [P]: "openai", [U]: PROXY, [M]: "gpt-4o" });
    const back = goingBackTo(version({ [P]: "openai", [U]: PROXY }, { [MODEL_KEY]: "another digest" }), holding(now));
    expect(back).toMatchObject({ key: "stays", needsRecentSignIn: false });
    expect(back.planned).toEqual({ values: { [P]: "openai", [U]: PROXY }, secrets: now.secrets, ...NOTHING_ELSE });
  });

  test("is removed where the version has another address, and the version's own key is not asked for", () => {
    const before = withKey({ [P]: "openai", [U]: OTHER });
    const now = withKey({ [P]: "openai", [U]: PROXY });
    const back = goingBackTo(version(before.values, before.secrets), holding(now));
    expect(back).toMatchObject({ key: "removed", needsRecentSignIn: true });
    expect(back.planned).toEqual({ values: before.values, secrets: {}, ...NOTHING_ELSE, remove: [MODEL_KEY] });
  });

  test("another spelling of one address keeps it", () => {
    const now = withKey({ [P]: "openai" });
    for (const address of ["https://api.openai.com/v1", "HTTPS://API.openai.com:443/v1/"]) {
      expect(goingBackTo(version({ [P]: "openai", [U]: address }), holding(now)).key).toBe("stays");
    }
  });

  test("one that was typed for the address of the version opens there again", () => {
    const now = withKey({ [P]: "openai", [U]: OTHER }, { [P]: "openai", [U]: PROXY });
    const back = goingBackTo(version({ [P]: "openai", [U]: PROXY }), holding(now));
    expect(back).toMatchObject({ key: "stays", needsRecentSignIn: true });
    expect(back.planned.secrets).toEqual(now.secrets);
  });

  test("the address follows the environment", () => {
    process.env[U] = PROXY;
    const now = withKey({ [P]: "openai" });
    const back = goingBackTo(version({ [P]: "openai", [U]: OTHER }), holding(now));
    expect(back).toMatchObject({ key: "stays", needsRecentSignIn: true });
  });

  test("a removed one does not come back, also with its old row in the store again", () => {
    const before = withKey({ [P]: "openai", [U]: PROXY });
    const now: StoredRecord = { values: before.values, secrets: {}, sealed: before.sealed };
    const back = goingBackTo(version(before.values, before.secrets), holding(now));
    expect(back.key).toBe("none");
    expect(back.planned).toEqual({ values: before.values, secrets: {}, ...NOTHING_ELSE });
  });

  test("a key of a newer Studio stays, and only the names in force count", () => {
    const now = withKey({ [P]: "openai" });
    const later = {
      ...now,
      secrets: { ...now.secrets, LATER_KEY: "digest" },
      sealed: { ...now.sealed, LATER_KEY: "sealed" },
    };
    const { planned } = goingBackTo(version({ [P]: "openai", [M]: "m" }, { EARLIER_KEY: "digest" }), holding(later));
    expect(planned).toMatchObject({ secrets: later.secrets, remove: [] });
  });
});

describe("over a record that is not in force", () => {
  test("a Studio that holds one keeps its key where it opens for the version, and every other row goes", () => {
    const now = withKey({ [P]: "openai" });
    const state = holding({ ...now, sealed: { ...now.sealed, LATER_KEY: "sealed" } }, CHANGED);
    const back = goingBackTo(version({ [P]: "openai", LATER: "x" }), state);
    expect(back).toMatchObject({ key: "stays", needsRecentSignIn: true });
    expect(back.planned).toMatchObject({
      values: { [P]: "openai", LATER: "x" },
      secrets: now.secrets,
      remove: { allBut: [MODEL_KEY] },
    });
    const moved = goingBackTo(version({ [P]: "gemini" }), state);
    expect(moved.key).toBe("removed");
    expect(moved.planned).toEqual({ values: { [P]: "gemini" }, secrets: {}, ...NOTHING_ELSE, remove: { allBut: [] } });
  });

  describe("a Studio that holds none", () => {
    const NEWER: SettingsSnapshot["refused"] = { reason: "newer", genuine: null, shown: null };
    const nothingHeld = (sealed: Values, refused = NEWER): SettingsSnapshot => ({
      ...holding({ values: {}, secrets: {}, sealed }, refused),
      held: null,
    });

    test("keeps the key the version was saved with, over each record", () => {
      const before = withKey({ [P]: "openai", [U]: PROXY });
      for (const refused of [NEWER, CHANGED]) {
        const state = nothingHeld({ ...before.sealed, LATER_KEY: "sealed" }, refused);
        const back = goingBackTo(version(before.values, { ...before.secrets, EARLIER_KEY: "digest" }), state);
        expect(back).toMatchObject({ key: "stays", needsRecentSignIn: true });
        expect(back.planned).toEqual({
          values: before.values,
          secrets: before.secrets,
          ...NOTHING_ELSE,
          remove: { allBut: [MODEL_KEY] },
        });
      }
    });

    test("removes one that is not the version's, though it is for the same place", () => {
      const before = withKey({ [P]: "openai" });
      const other = withKey({ [P]: "openai" });
      for (const named of [before.secrets, {}]) {
        const back = goingBackTo(version(before.values, named), nothingHeld(other.sealed));
        expect(back.key).toBe("removed");
        expect(back.planned).toMatchObject({ secrets: {}, remove: { allBut: [] } });
      }
    });

    test("has none where the version's was removed since", () => {
      const before = withKey({ [P]: "openai" });
      const back = goingBackTo(version(before.values, before.secrets), nothingHeld({}));
      expect(back.key).toBe("none");
      expect(back.planned.secrets).toEqual({});
    });

    test("removes the version's own where a variable names another place now", () => {
      const before = withKey({ [P]: "openai", [U]: PROXY });
      for (const [name, text] of [
        [U, OTHER],
        [P, "gemini"],
      ]) {
        process.env[name] = text;
        const back = goingBackTo(version(before.values, before.secrets), nothingHeld(before.sealed));
        delete process.env[name];
        expect(back.key, name).toBe("removed");
        expect(back.planned.secrets, name).toEqual({});
      }
    });
  });
});

describe("the MCP token label", () => {
  const LABEL = "LIBREDB_MCP_TOKEN_LABEL";
  const ADDRESS = "LIBREDB_MCP_URL";
  const ONE = "https://one.test/api/mcp";
  const record = (values: Values): StoredRecord => ({ values: { [ADDRESS]: ONE, ...values }, secrets: {}, sealed: {} });
  const back = (values: Values, state: SettingsSnapshot) => {
    const { planned, mcpLabel, needsRecentSignIn } = goingBackTo(version({ [ADDRESS]: ONE, ...values }), state);
    return { label: planned.values[LABEL], problems: planned.problems, mcpLabel, needsRecentSignIn };
  };
  const refused = (label: string): SettingsSnapshot["refused"] => ({
    reason: "changed",
    genuine: null,
    shown: { [ADDRESS]: ONE, [LABEL]: label },
  });
  const MADE = expect.stringMatching(/^studio-/);
  const WITHOUT = { problems: {}, needsRecentSignIn: false };

  test("is the one of now where the version has another one, also one that cannot be used", () => {
    const state = holding(record({ [LABEL]: "team-b" }));
    for (const older of ["team-a", "two\nlines"]) {
      expect(back({ [LABEL]: older }, state)).toEqual({ ...WITHOUT, label: "team-b", mcpLabel: "kept" });
    }
    expect(back({ [LABEL]: "team-b" }, state)).toEqual({ ...WITHOUT, label: "team-b", mcpLabel: "same" });
  });

  test("is none where the version has none, and a new one where only the version has one", () => {
    const asked = { needsRecentSignIn: true };
    const { label, ...rest } = back({}, holding(record({ [LABEL]: "team-b" })));
    expect(label).toBeUndefined();
    expect(rest).toEqual({ ...WITHOUT, ...asked, mcpLabel: "none" });
    const none = holding(record({}));
    expect(back({ [LABEL]: "team-a" }, none)).toEqual({ ...WITHOUT, ...asked, label: MADE, mcpLabel: "new" });
    const { problems, mcpLabel } = back({ [LABEL]: "two\nlines" }, none);
    expect(Object.keys(problems)).toEqual([LABEL]);
    expect(mcpLabel).toBe("none");
  });

  test("is a new one where the address changes", () => {
    const state = holding(record({ [LABEL]: "team-b", [ADDRESS]: "https://two.test/api/mcp" }));
    expect(back({ [LABEL]: "team-a" }, state)).toEqual({
      ...WITHOUT,
      label: MADE,
      mcpLabel: "new",
      needsRecentSignIn: true,
    });
  });

  test("over a record that is not in force stays where it is held and that record shows the same one", () => {
    const now = record({ [LABEL]: "team-b" });
    const asked = { needsRecentSignIn: true };
    expect(back({ [LABEL]: "team-a" }, holding(now, refused("team-b")))).toEqual({
      ...WITHOUT,
      ...asked,
      label: "team-b",
      mcpLabel: "kept",
    });
    const renewed = { ...WITHOUT, ...asked, label: MADE, mcpLabel: "new" } as const;
    expect(back({ [LABEL]: "team-a" }, holding(now, refused("team-c")))).toEqual(renewed);
    // Also where that record shows the label of the version.
    expect(back({ [LABEL]: "team-a" }, holding(now, refused("team-a")))).toEqual(renewed);
    const started = { ...holding(now, refused("team-b")), held: null };
    expect(back({ [LABEL]: "team-a" }, started)).toEqual(renewed);
  });
});

describe("a recent sign-in", () => {
  test("is needed for the provider and the address and for nothing else the page edits", () => {
    const state = holding({ values: { [P]: "openai", [U]: PROXY, [M]: "gpt-4o" }, secrets: {}, sealed: {} });
    const needed = (values: Values) => goingBackTo(version(values), state).needsRecentSignIn;
    expect(needed({ [P]: "openai", [U]: PROXY, [M]: "gpt-4.1", [UPLOAD]: "5" })).toBe(false);
    expect(needed({ [P]: "openai", [M]: "gpt-4o" })).toBe(true);
    expect(needed({ [P]: "gemini", [U]: PROXY, [M]: "gpt-4o" })).toBe(true);
    // Also where the text itself cannot be used, so nobody learns that before signing in.
    expect(needed({ [P]: "no such provider", [U]: PROXY, [M]: "gpt-4o" })).toBe(true);
  });
});
