/** The boot check of STORAGE_LEGACY_OWNER_PROOF: a value it does not know, or one no sign-in reads, stops the boot by name. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { verifyLegacyOwnerProofAtBoot } from "@/lib/storage/legacy-owner-preflight";

const KEYS = [
  "STORAGE_LEGACY_OWNER_PROOF",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "STORAGE_PROVIDER",
  "GOVERNANCE_SOURCE",
] as const;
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
    const ok = verifyLegacyOwnerProofAtBoot();
    return { ok, exits: exit.mock.calls.flat(), printed: error.mock.calls.flat().join("\n") };
  } finally {
    exit.mockRestore();
    error.mockRestore();
  }
}

const APPLIES = { NEXT_PUBLIC_AUTH_PROVIDER: "oidc", STORAGE_PROVIDER: "sqlite" };

describe("verifyLegacyOwnerProofAtBoot", () => {
  test("passes while the variable is unset or empty, in every mode, and on its two values where they are read", () => {
    const silent = { ok: true, exits: [], printed: "" };
    expect(boot({})).toEqual(silent);
    expect(boot({ STORAGE_LEGACY_OWNER_PROOF: "" })).toEqual(silent);
    expect(boot({ ...APPLIES, STORAGE_LEGACY_OWNER_PROOF: "verified-email" })).toEqual(silent);
    expect(boot({ ...APPLIES, STORAGE_PROVIDER: "postgres", STORAGE_LEGACY_OWNER_PROOF: "email" })).toEqual(silent);
  });

  test("refuses a value it does not know", () => {
    const { ok, exits, printed } = boot({ ...APPLIES, STORAGE_LEGACY_OWNER_PROOF: "username" });
    expect([ok, exits]).toEqual([false, [1]]);
    expect(printed).toContain('STORAGE_LEGACY_OWNER_PROOF is "username"; it must be verified-email or email');
  });

  for (const [name, env] of Object.entries({
    "local sign-in": { ...APPLIES, NEXT_PUBLIC_AUTH_PROVIDER: "local" },
    "openshift sign-in": { ...APPLIES, NEXT_PUBLIC_AUTH_PROVIDER: "openshift" },
    "browser storage": { ...APPLIES, STORAGE_PROVIDER: "local" },
    governance: { ...APPLIES, GOVERNANCE_SOURCE: "postgres" },
  })) {
    test(`refuses it with ${name}, where no sign-in reads it`, () => {
      const { ok, exits, printed } = boot({ ...env, STORAGE_LEGACY_OWNER_PROOF: "email" });
      expect([ok, exits]).toEqual([false, [1]]);
      expect(printed).toContain("STORAGE_LEGACY_OWNER_PROOF is set, but it is read only with");
    });
  }
});
