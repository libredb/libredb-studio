/**
 * The server's dependencies of the provider install screen (src/lib/provider-install/screen-dependencies.ts): the
 * restart facts are the ones the process holds, and a fact the boot should have recorded or refused is raised, never
 * replaced by a default.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { bootstrapAuth, forgetAuthSecretOrigins } from "@/lib/auth-bootstrap";
import { SCREEN_DEPENDENCIES } from "@/lib/provider-install/screen-dependencies";

const KEYS = ["JWT_SECRET", "ADMIN_PASSWORD", "LIBREDB_DATA_PERSISTENCE", "STORAGE_PROVIDER"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  forgetAuthSecretOrigins();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("SCREEN_DEPENDENCIES.restartFacts", () => {
  test("reads where the secrets came from, the declared persistence and whether the replicas share the store", () => {
    process.env.JWT_SECRET = "s".repeat(48);
    process.env.ADMIN_PASSWORD = String(Date.now());
    process.env.LIBREDB_DATA_PERSISTENCE = " Ephemeral ";
    process.env.STORAGE_PROVIDER = "postgres";
    bootstrapAuth();
    expect(SCREEN_DEPENDENCIES.restartFacts()).toMatchObject({
      authSecrets: { jwtSecret: "environment", adminPassword: "environment" },
      dataPersistence: "ephemeral",
      sharedStore: true,
      agentLocalLedger: false,
    });
  });

  test("raises before the auth bootstrap recorded the secrets' origins", () => {
    expect(() => SCREEN_DEPENDENCIES.restartFacts()).toThrow("before the auth bootstrap ran");
  });

  test("raises under a persistence value the store-mode preflight refuses", () => {
    process.env.JWT_SECRET = "s".repeat(48);
    process.env.ADMIN_PASSWORD = String(Date.now());
    process.env.LIBREDB_DATA_PERSISTENCE = "sometimes";
    bootstrapAuth();
    expect(() => SCREEN_DEPENDENCIES.restartFacts()).toThrow("LIBREDB_DATA_PERSISTENCE is invalid");
  });

  test("a plan id is 32 lowercase hex characters, new each time", () => {
    const [a, b] = [SCREEN_DEPENDENCIES.randomId(), SCREEN_DEPENDENCIES.randomId()];
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});
