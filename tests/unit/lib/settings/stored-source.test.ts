/**
 * What the stored record says for each setting (src/lib/settings/stored-source.ts), and which variable of the
 * environment keeps a stored value out of force.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolveConfig } from "@/lib/llm/utils/config";
import type { EditableSettingName } from "@/lib/settings/definitions";
import { sealModelKey, type StoredRecord } from "@/lib/settings/model-key";
import { lockOf } from "@/lib/settings/locks";
import { judgeStoredText, storedSource } from "@/lib/settings/stored-source";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { settingSource } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { setEgressFlag } from "../../../helpers/egress-flag";
import type { ModelSettingName } from "../../../helpers/stored-settings";

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const G = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";

const environment = { ...process.env };

beforeEach(() => {
  for (const name of [K, P, U, "LLM_MODEL", "LLM_MODEL_EFFORT", "LLM_CONTEXT_WINDOW", UPLOAD]) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
});

afterEach(() => {
  process.env = { ...environment };
  setEgressFlag(process.env[G]);
  resetStorageEncryptionKey();
});

function recordOf(values: Partial<Record<EditableSettingName, string>>, key?: string): StoredRecord {
  if (key === undefined) return { values, secrets: {}, sealed: {} };
  const { sealed, digest } = sealModelKey(key, values);
  return { values, secrets: { [K]: digest }, sealed: { [K]: sealed } };
}

const stored = (text: string) => ({ from: "store", text }) as const;
const DEFAULT = { from: "default" } as const;
const INVALID = { from: "unknown", reason: "invalid" } as const;
const HELD = { from: "unknown", reason: "address-held" } as const;

describe("what the record says", () => {
  test("a setting it does not hold has its default", () => {
    const source = storedSource(recordOf({}));
    for (const name of [K, P, U, "LLM_MODEL", UPLOAD] as const) expect(source(name), name).toEqual(DEFAULT);
  });

  test("each setting of the model has its stored text", () => {
    const values: Readonly<Record<Exclude<ModelSettingName, typeof K>, string>> = {
      LLM_PROVIDER: "openai",
      LLM_MODEL: "gpt-4o",
      LLM_API_URL: "https://proxy.test/v1",
      LLM_MODEL_EFFORT: "low",
      LLM_CONTEXT_WINDOW: "32768",
    };
    const key = randomUUID();
    const source = storedSource(recordOf(values, key));
    for (const [name, text] of Object.entries(values))
      expect(source(name as ModelSettingName), name).toEqual(stored(text));
    expect(source(K)).toEqual(stored(key));
  });

  test("a value this version cannot use is unknown, and no other is", () => {
    const source = storedSource(
      recordOf({
        LLM_PROVIDER: "a-newer-one",
        LLM_API_URL: "https://ada@proxy.test",
        LLM_MODEL_EFFORT: "extreme",
        LLM_CONTEXT_WINDOW: "32k",
        LLM_MODEL: "gpt-4o",
        [UPLOAD]: "2 GiB",
      }),
    );
    for (const name of [P, U, "LLM_MODEL_EFFORT", "LLM_CONTEXT_WINDOW", UPLOAD] as const) {
      expect(source(name), name).toEqual(INVALID);
    }
    expect(source("LLM_MODEL")).toEqual(stored("gpt-4o"));
  });

  test("a key no request can carry is unknown", () => {
    expect(storedSource(recordOf({}, `${randomUUID()}\n${randomUUID()}`))(K)).toEqual(INVALID);
  });

  test("a key that stands among the plain values is never read", () => {
    expect(storedSource(recordOf({ [K]: randomUUID() }))(K)).toEqual(DEFAULT);
  });

  test("a spelling the page would not have stored is unknown", () => {
    const source = storedSource(
      recordOf({
        LLM_PROVIDER: "Ollama",
        LLM_API_URL: "HTTP://Host.test:80/v1/",
        LLM_MODEL: " gpt-4o",
        [UPLOAD]: "05",
      }),
    );
    for (const name of [P, U, "LLM_MODEL", UPLOAD] as const) expect(source(name), name).toEqual(INVALID);
  });

  test("a model's name the page would refuse is unknown, and the environment stays free", () => {
    for (const name of ["m".repeat(257), "../x"]) {
      expect(storedSource(recordOf({ LLM_MODEL: name }))("LLM_MODEL"), name).toEqual(INVALID);
      process.env.LLM_MODEL = name;
      expect(settingSource(storedSource(recordOf({})))("LLM_MODEL")).toEqual({ from: "environment", text: name });
      delete process.env.LLM_MODEL;
    }
  });
});

describe("one judgement of a stored text", () => {
  test("it answers the text a save would store, and what keeps the stored one from being used", () => {
    expect(judgeStoredText(UPLOAD, "5")).toEqual({ text: "5", problem: null });
    expect(judgeStoredText(UPLOAD, "05")).toEqual({ text: "5", problem: unknownSettingSentence(UPLOAD, "invalid") });
    // The third letter is a Cyrillic one.
    expect(judgeStoredText(U, "https://ap\u0456.test/v1")).toEqual({
      text: "https://xn--ap-ioc.test/v1",
      problem: unknownSettingSentence(U, "invalid"),
    });
    expect(judgeStoredText(UPLOAD, "2 GiB")).toEqual({
      text: null,
      problem: "Type a whole number of bytes, or 0: uploads are off.",
    });
  });
});

/** Where a value comes from while the store holds one and the environment, where it is set, another. */
type Read = "stored" | "variable" | "default" | "held";

/**
 * Every combination of a key (K), a provider (P) and an address (U) in the environment and the private network guard (G):
 * the variable that locks each field, and where the provider and the address come from.
 */
const LOCKS: readonly {
  readonly set: string;
  readonly key: string | null;
  readonly provider: string | null;
  readonly address: string | null;
  readonly providerRead: Read;
  readonly addressRead: Read;
}[] = [
  { set: "", key: null, provider: null, address: null, providerRead: "stored", addressRead: "stored" },
  { set: "G", key: null, provider: null, address: G, providerRead: "stored", addressRead: "held" },
  { set: "U", key: null, provider: null, address: U, providerRead: "stored", addressRead: "variable" },
  { set: "UG", key: null, provider: null, address: U, providerRead: "stored", addressRead: "variable" },
  { set: "P", key: null, provider: P, address: null, providerRead: "variable", addressRead: "stored" },
  { set: "PG", key: null, provider: P, address: G, providerRead: "variable", addressRead: "held" },
  { set: "PU", key: null, provider: P, address: U, providerRead: "variable", addressRead: "variable" },
  { set: "PUG", key: null, provider: P, address: U, providerRead: "variable", addressRead: "variable" },
  { set: "K", key: K, provider: K, address: K, providerRead: "default", addressRead: "default" },
  { set: "KG", key: K, provider: K, address: K, providerRead: "default", addressRead: "default" },
  { set: "KU", key: K, provider: K, address: U, providerRead: "default", addressRead: "variable" },
  { set: "KUG", key: K, provider: K, address: U, providerRead: "default", addressRead: "variable" },
  { set: "KP", key: K, provider: P, address: K, providerRead: "variable", addressRead: "default" },
  { set: "KPG", key: K, provider: P, address: K, providerRead: "variable", addressRead: "default" },
  { set: "KPU", key: K, provider: P, address: U, providerRead: "variable", addressRead: "variable" },
  { set: "KPUG", key: K, provider: P, address: U, providerRead: "variable", addressRead: "variable" },
];

describe("a stored value behind the environment", () => {
  test("the table holds each combination once", () => {
    expect(new Set(LOCKS.map(({ set }) => set)).size).toBe(16);
  });

  test.each(LOCKS)("set: $set", ({ set, key, provider, address, providerRead, addressRead }) => {
    const variables = { [K]: randomUUID(), [P]: "ollama", [U]: "https://variable.test/v1" };
    if (set.includes("K")) process.env[K] = variables[K];
    if (set.includes("P")) process.env[P] = variables[P];
    if (set.includes("U")) process.env[U] = variables[U];
    if (set.includes("G")) setEgressFlag("true");

    expect({ key: lockOf(K), provider: lockOf(P), address: lockOf(U) }).toEqual({ key, provider, address });
    for (const name of ["LLM_MODEL", "LLM_MODEL_EFFORT", "LLM_CONTEXT_WINDOW", UPLOAD] as const) {
      expect(lockOf(name), name).toBeNull();
    }

    const values = { [P]: "openai", [U]: "https://stored.test/v1" };
    const source = settingSource(storedSource(recordOf(values)));
    const reading = (name: typeof P | typeof U, read: Read) =>
      ({
        stored: stored(values[name]),
        variable: { from: "environment", text: variables[name] },
        default: DEFAULT,
        held: HELD,
      })[read];
    expect(source(P)).toEqual(reading(P, providerRead) as never);
    expect(source(U)).toEqual(reading(U, addressRead) as never);
  });

  test("a setting is locked by its own variable", () => {
    process.env.LLM_MODEL = "gpt-4o";
    expect(lockOf("LLM_MODEL")).toBe("LLM_MODEL");
    expect(lockOf(UPLOAD)).toBeNull();
  });
});

describe("with the private network guard on", () => {
  beforeEach(() => setEgressFlag("true"));

  const address = (values: Partial<Record<EditableSettingName, string>>) =>
    settingSource(storedSource(recordOf(values)))(U);

  test("a stored provider without an address of its own on the internet needs one in the environment", () => {
    expect(address({ [P]: "ollama" })).toEqual(HELD);
    expect(address({ [P]: "custom" })).toEqual(HELD);
    process.env[U] = "http://llm.test/v1";
    expect(address({ [P]: "custom" })).toEqual({ from: "environment", text: "http://llm.test/v1" });
  });

  test("another stored provider is asked at its own address", () => {
    expect(address({ [P]: "openai" })).toEqual(DEFAULT);
    expect(address({ [P]: "gemini" })).toEqual(DEFAULT);
    expect(address({})).toEqual(DEFAULT);
  });

  test("a provider in the environment works as before", () => {
    process.env[P] = "ollama";
    expect(address({})).toEqual(DEFAULT);
    expect(resolveConfig(undefined, settingSource(storedSource(recordOf({})))).apiUrl).toBe(
      "http://localhost:11434/v1",
    );
    // Also over a stored provider, which is not in force.
    expect(address({ [P]: "custom" })).toEqual(DEFAULT);
  });

  test("a guard nobody can read gives no address", () => {
    setEgressFlag("perhaps");
    expect(() => address({ [U]: "https://stored.test/v1" })).toThrow("Invalid DB_HTTP_BLOCK_PRIVATE_HOSTS");
  });
});
