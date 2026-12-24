/** Which provider and address a stored key belongs to (src/lib/settings/model-key.ts), and when it is given out. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  modelDestination,
  readModelKey,
  sameDestination,
  sealModelKey,
  type StoredRecord,
} from "@/lib/settings/model-key";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { sealedDigest, sealSetting } from "@/lib/storage/settings-record";
import { setEgressFlag } from "../../../helpers/egress-flag";

const environment = { ...process.env };

beforeEach(() => {
  for (const name of ["LLM_PROVIDER", "LLM_API_KEY", "LLM_API_URL"]) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
});

afterEach(() => {
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

type Values = StoredRecord["values"];

/** The stored provider and address, each left out where it is null. */
function values(provider: string | null, address: string | null): Values {
  return {
    ...(provider === null ? {} : { LLM_PROVIDER: provider }),
    ...(address === null ? {} : { LLM_API_URL: address }),
  };
}

function setVariables(provider: string | null, address: string | null): void {
  Object.assign(process.env, values(provider, address));
}

/** The record a save of `key` with these values leaves. */
function recordOf(key: string, stored: Values): StoredRecord {
  const { sealed, digest } = sealModelKey(key, stored);
  return { values: stored, secrets: { LLM_API_KEY: digest }, sealed: { LLM_API_KEY: sealed } };
}

const ELSEWHERE = { from: "unknown", reason: "key-elsewhere" } as const;
const GONE = { from: "unknown", reason: "key-gone" } as const;

describe("the destination of a key", () => {
  test.each([
    // Variables: provider, address. Stored: provider, address.
    [null, null, null, null, "gemini", ""],
    [null, null, "openai", null, "openai", ""],
    [null, null, "openai", "https://API.openai.com/v1/", "openai", ""],
    [null, null, "custom", "http://LLM.test:80/v1/", "custom", "http://llm.test/v1"],
    [null, null, "a-newer-one", null, "a-newer-one", ""],
    ["OpenAI", null, "gemini", "https://proxy.test", "openai", "https://proxy.test"],
    [" openai ", null, "custom", null, "gemini", ""],
    ["opnai", null, "openai", null, "gemini", ""],
    ["  ", "  ", "openai", "https://proxy.test", "openai", "https://proxy.test"],
    [null, "https://proxy.test/v1", "openai", null, "openai", "https://proxy.test/v1"],
    [null, "https://proxy.test/v1", "openai", "https://other.test", "openai", "https://proxy.test/v1"],
    [null, " no address ", "custom", null, "custom", "no address"],
  ])("variables %j and %j, stored %j and %j: %j at %j", (variable, url, provider, stored, to, address) => {
    setVariables(variable, url);
    expect(modelDestination(values(provider, stored))).toEqual({ provider: to, address });
  });

  test("neither the key nor the guard in the environment changes it", () => {
    const stored = values("custom", "http://llm.test/v1");
    const before = modelDestination(stored);
    process.env.LLM_API_KEY = randomUUID();
    setEgressFlag("true");
    expect(modelDestination(stored)).toEqual(before);
  });

  test("another spelling is the same one, and another provider or address is not", () => {
    const stored = values("openai", null);
    expect(sameDestination(stored, values("openai", "https://api.openai.com:443/v1/"))).toBe(true);
    expect(sameDestination(stored, values("custom", "https://api.openai.com/v1"))).toBe(false);
    expect(sameDestination(stored, values("openai", "https://proxy.test"))).toBe(false);
    // Only the provider differs: neither has an address of its own here, and both have the same one.
    expect(sameDestination(stored, values("gemini", null))).toBe(false);
    const address = "http://llm.test/v1";
    expect(sameDestination(values("custom", address), values("ollama", address))).toBe(false);
  });
});

describe("a stored key", () => {
  test("opens for the provider and the address it was typed for", () => {
    const key = randomUUID();
    expect(readModelKey(recordOf(key, values("openai", null)))).toEqual({ from: "store", text: key });
  });

  test("the record names none: the default, whatever lies beside it", () => {
    const { sealed } = recordOf(randomUUID(), {});
    expect(readModelKey({ values: {}, secrets: {}, sealed })).toEqual({ from: "default" });
  });

  test("its row is missing, is an older one of the same place, or was changed: it is gone", () => {
    const record = recordOf(randomUUID(), {});
    const older = recordOf(randomUUID(), {});
    const text = record.sealed.LLM_API_KEY;
    const changed = `${text.slice(0, -1)}${text.endsWith("A") ? "B" : "A"}`;
    expect(readModelKey({ ...record, sealed: {} })).toEqual(GONE);
    expect(readModelKey({ ...record, sealed: older.sealed })).toEqual(GONE);
    expect(readModelKey({ ...record, sealed: { LLM_API_KEY: changed } })).toEqual(GONE);
  });

  test("the stored provider or address is another one: it was typed for elsewhere", () => {
    const record = recordOf(randomUUID(), values("openai", null));
    expect(readModelKey({ ...record, values: values("openai", "https://proxy.test") })).toEqual(ELSEWHERE);
    expect(readModelKey({ ...record, values: values("ollama", null) })).toEqual(ELSEWHERE);
    expect(readModelKey({ ...record, values: {} })).toEqual(ELSEWHERE);
  });

  test("a variable makes it another provider or address, and it opens again once the variable is back", () => {
    const key = randomUUID();
    process.env.LLM_PROVIDER = "ollama";
    const record = recordOf(key, {});
    expect(readModelKey(record)).toEqual({ from: "store", text: key });
    delete process.env.LLM_PROVIDER;
    expect(readModelKey(record)).toEqual(ELSEWHERE);
    process.env.LLM_PROVIDER = "ollama";
    process.env.LLM_API_URL = "https://proxy.test";
    expect(readModelKey(record)).toEqual(ELSEWHERE);
    delete process.env.LLM_API_URL;
    expect(readModelKey(record)).toEqual({ from: "store", text: key });
  });

  test("a value sealed for another setting, or none that was sealed, does not open under a digest that fits", () => {
    const { sealed: other } = sealSetting({
      name: "ANOTHER_SECRET",
      value: randomUUID(),
      destination: modelDestination({}),
    });
    for (const sealed of [other, randomUUID()]) {
      const record = { values: {}, secrets: { LLM_API_KEY: sealedDigest(sealed) }, sealed: { LLM_API_KEY: sealed } };
      expect(readModelKey(record)).toEqual(ELSEWHERE);
    }
  });

  test("each spelling of one address opens it", () => {
    const key = randomUUID();
    const record = recordOf(key, values("openai", null));
    for (const address of [
      "https://api.openai.com/v1",
      "https://API.openai.com/v1/",
      "HTTPS://API.OPENAI.COM:443/v1//",
    ]) {
      expect(readModelKey({ ...record, values: values("openai", address) }), address).toEqual({
        from: "store",
        text: key,
      });
      process.env.LLM_API_URL = address;
      expect(readModelKey(record), address).toEqual({ from: "store", text: key });
      delete process.env.LLM_API_URL;
    }
  });
});
