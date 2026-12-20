import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  accountAllowsRun,
  changeAccount,
  createAccount,
  removeAccount,
  seedAccountsIfEmpty,
} from "@/lib/local-accounts";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";

// Whether the account a run acts as may still read: a run outlives the session that started it, so its drive asks the
// account store again, without the role and the session version a session is held to.

const dir = mkdtempSync(join(tmpdir(), "libredb-account-run-"));
const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_POSTGRES_URL",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "ADMIN_TOTP_SECRET",
  "USER_TOTP_SECRET",
];
const savedEnv: Record<string, string | undefined> = {};
const ENV_ADMIN = "admin@libredb.org";
const RUNNER = "runner@libredb.org";
// Placeholders, not credentials: a realistic literal here is what secret scanners flag.
const TEST_PASSWORD = "password";

beforeAll(() => {
  for (const key of KEYS) savedEnv[key] = process.env[key];
});

afterAll(async () => {
  await closeStorageProvider();
  for (const key of KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("accountAllowsRun with an account store", () => {
  beforeEach(async () => {
    await closeStorageProvider();
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
    delete process.env.ADMIN_TOTP_SECRET;
    delete process.env.USER_TOTP_SECRET;
    process.env.STORAGE_SQLITE_PATH = join(dir, `store-${crypto.randomUUID()}.db`);
    const provider = await getStorageProvider();
    if (!provider) throw new Error("sqlite provider missing");
    await seedAccountsIfEmpty(provider);
    await createAccount(ENV_ADMIN, { email: RUNNER, password: TEST_PASSWORD, role: "user" });
  });

  test("an enabled account may run, whatever its role and session version now are", async () => {
    await changeAccount(ENV_ADMIN, RUNNER, { role: "admin" });
    expect(await accountAllowsRun(RUNNER)).toBe(true);
  });

  test("a disabled or removed account may not", async () => {
    await changeAccount(ENV_ADMIN, RUNNER, { disabled: true });
    const disabled = await accountAllowsRun(RUNNER);
    await removeAccount(ENV_ADMIN, RUNNER);
    expect([disabled, await accountAllowsRun(RUNNER)]).toEqual([false, false]);
  });
});

describe("accountAllowsRun with no account to read", () => {
  beforeEach(async () => {
    await closeStorageProvider();
    delete process.env.STORAGE_SQLITE_PATH;
    delete process.env.STORAGE_POSTGRES_URL;
  });

  test("outside local sign-in no account is read", async () => {
    // A postgres store with no URL fails the moment it is opened, so a true answer proves it was never opened.
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.STORAGE_PROVIDER = "postgres";
    expect(await accountAllowsRun(RUNNER)).toBe(true);
  });

  test("with no account store there is no account to check", async () => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
    delete process.env.STORAGE_PROVIDER;
    expect(await accountAllowsRun(RUNNER)).toBe(true);
  });
});
