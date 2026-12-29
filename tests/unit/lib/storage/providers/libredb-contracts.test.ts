import { afterAll, afterEach, beforeAll, beforeEach, describe, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { logger } from "@/lib/logger";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { openLibreDbStore } from "../../../../helpers/libredb-store";
import { OWNER_CLAIM_STORE_CONTRACT } from "../../../../helpers/owner-claim-store-contract";
import { PASSKEY_STORE_CONTRACT } from "../../../../helpers/passkey-store-contract";
import { PROVIDER_SET_STORE_CONTRACT } from "../../../../helpers/provider-set-store-contract";
import { SETTINGS_STORE_CONTRACT } from "../../../../helpers/settings-store-contract";

// The contracts the SQL stores pass (sqlite-*.test.ts, tests/live/*-store-postgres.ts), over a real file per case.

const ENVIRONMENT = ["STORAGE_ENCRYPTION_KEY", "STORAGE_ENCRYPTION_REQUIRE_V2"] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const name of ENVIRONMENT) saved[name] = process.env[name];
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  delete process.env.STORAGE_ENCRYPTION_REQUIRE_V2;
  resetStorageEncryptionKey();
});

afterAll(() => {
  for (const name of ENVIRONMENT) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetStorageEncryptionKey();
});

// The decorator's initialize logs the store's envelope state once per provider; that line is not under test here.
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(logger, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("LibreDB passkey store contract", () => {
  for (const c of PASSKEY_STORE_CONTRACT) test(c.name, () => c.run(() => openLibreDbStore((provider) => provider)));
});

describe("LibreDB provider set store contract", () => {
  for (const c of PROVIDER_SET_STORE_CONTRACT) {
    test(c.name, () => c.run(() => openLibreDbStore((provider) => provider)));
    test(`${c.name}, through the credential decorator`, () => c.run(() => openLibreDbStore(withCredentialEncryption)));
  }
});

describe("LibreDB settings store contract", () => {
  for (const c of SETTINGS_STORE_CONTRACT) {
    test(c.name, () => c.run(() => openLibreDbStore((provider) => provider)));
    test(`${c.name}, through the credential decorator`, () => c.run(() => openLibreDbStore(withCredentialEncryption)));
  }
});

describe("LibreDB owner claim store contract", () => {
  for (const c of OWNER_CLAIM_STORE_CONTRACT)
    test(c.name, () => c.run(() => openLibreDbStore(withCredentialEncryption)));
});
