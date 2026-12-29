/**
 * The boot check of STORAGE_POSTGRES_URL's TLS keys: a setting Studio does not take stops the boot by name. The auth
 * preflight runs it only while STORAGE_PROVIDER selects that store (tests/unit/lib/config/auth-preflight.test.ts).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { verifyStorageUrlAtBoot } from "@/lib/storage/url-preflight";

const KEYS = ["STORAGE_POSTGRES_URL"] as const;
const PASSWORD = "s3cr3t-pw";
let saved: (string | undefined)[];

beforeEach(() => {
  saved = KEYS.map((key) => process.env[key]);
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  KEYS.forEach((key, index) => {
    const value = saved[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
});

function boot(env: Partial<Record<(typeof KEYS)[number], string>>): { ok: boolean; exits: unknown[]; printed: string } {
  Object.assign(process.env, env);
  const exit = spyOn(process, "exit").mockImplementation((() => {}) as never);
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const ok = verifyStorageUrlAtBoot();
    return { ok, exits: exit.mock.calls.flat(), printed: error.mock.calls.flat().join("\n") };
  } finally {
    exit.mockRestore();
    error.mockRestore();
  }
}

const REFUSED_URL = `postgresql://studio:${PASSWORD}@db.example.com:5432/app?sslmode=prefer`;

describe("verifyStorageUrlAtBoot", () => {
  test("passes a URL whose TLS keys Studio takes, and an unset URL, which the first storage request names", () => {
    const silent = { ok: true, exits: [], printed: "" };
    expect(boot({})).toEqual(silent);
    expect(boot({ STORAGE_POSTGRES_URL: "" })).toEqual(silent);
    expect(boot({ STORAGE_POSTGRES_URL: "postgresql://studio@db.example.com/app?sslmode=verify-full" })).toEqual(
      silent,
    );
    // Studio sets neither key on the storage pool, so both reach the driver as written.
    expect(
      boot({
        STORAGE_POSTGRES_URL: "postgresql://studio@db.example.com/app?application_name=studio&statement_timeout=0",
      }),
    ).toEqual(silent);
  });

  test("refuses a TLS setting Studio does not take with a banner naming the variable and the fix, never the URL", () => {
    const { ok, exits, printed } = boot({ STORAGE_POSTGRES_URL: REFUSED_URL });
    expect([ok, exits]).toEqual([false, [1]]);
    expect(printed).toContain("LibreDB Studio cannot start: STORAGE_POSTGRES_URL cannot be used");
    expect(printed).toContain(
      "STORAGE_POSTGRES_URL sets sslmode=prefer, which Studio does not take: use disable, require, verify-ca, verify-full, verify-system or no-verify",
    );
    expect(printed).not.toContain(PASSWORD);
    expect(printed).not.toContain("db.example.com");
  });

  test("refuses a key that names an option Studio sets for the pool, with the banner naming the key, never the URL", () => {
    for (const [query, key] of [
      ["max=20", "max"],
      ["idleTimeoutMillis=1", "idleTimeoutMillis"],
      ["connectionTimeoutMillis=1", "connectionTimeoutMillis"],
    ] as const) {
      const { ok, exits, printed } = boot({
        STORAGE_POSTGRES_URL: `postgresql://studio:${PASSWORD}@db.example.com:5432/app?${query}`,
      });
      expect({ query, ok, exits }).toEqual({ query, ok: false, exits: [1] });
      expect(printed).toContain("LibreDB Studio cannot start: STORAGE_POSTGRES_URL cannot be used");
      expect(printed).toContain(`STORAGE_POSTGRES_URL sets ${key}, which Studio sets itself: remove it from the URL`);
      expect(printed).not.toContain(PASSWORD);
      expect(printed).not.toContain("db.example.com");
    }
  });

  test("refuses a URL of only blanks and line breaks as empty", () => {
    for (const url of ["\n", " \t\r\n"]) {
      const { ok, exits, printed } = boot({ STORAGE_POSTGRES_URL: url });
      expect({ url, ok, exits }).toEqual({ url, ok: false, exits: [1] });
      expect(printed).toContain("STORAGE_POSTGRES_URL is empty");
    }
  });

  test("refuses a URL of only Studio's TLS keys, which names no server for Studio to read", () => {
    const { ok, exits, printed } = boot({ STORAGE_POSTGRES_URL: "?sslmode=disable" });
    expect([ok, exits]).toEqual([false, [1]]);
    expect(printed).toContain(
      "STORAGE_POSTGRES_URL holds only sslmode, sslrootcert, sslcert and sslkey, so it names no host, and Studio reads no PGHOST: write the host, user and database before them, such as postgresql://studio@db.example.com/studio?sslmode=verify-full",
    );
  });
});
