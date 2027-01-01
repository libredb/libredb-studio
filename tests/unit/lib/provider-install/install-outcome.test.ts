/**
 * The boot install's outcome (src/lib/provider-install/install-outcome.ts): recorded once per process on globalThis, its
 * failure logged once at error with the digest and each rule and sentence, the bundled packages served alone, and an
 * installed set whose lock admission refuses as a whole turned into an explicit `install-directory-refused` failure.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { logger } from "@/lib/logger";
import {
  forgetProviderInstallConfig,
  forgetProviderInstallOutcome,
  providerInstallConfig,
  recordProviderInstallConfig,
  logInstallFailure,
  providerInstallOutcome,
  recordProviderInstallOutcome,
  refuseInstalledSet,
} from "@/lib/provider-install/install-outcome";

const DIGEST = "a".repeat(64);
let error: ReturnType<typeof spyOn>;

beforeEach(() => {
  forgetProviderInstallOutcome();
  error = spyOn(logger, "error").mockImplementation(() => {});
});

afterEach(() => {
  error.mockRestore();
  forgetProviderInstallOutcome();
});

describe("the store-mode config", () => {
  test("is null in off mode, kept on globalThis once the boot install records what the preflight checked, and forgotten", () => {
    forgetProviderInstallConfig();
    expect(providerInstallConfig()).toBeNull();
    const config = { directory: "/srv/i", grantsFile: null, installer: "/opt/i.mjs", bundledDirectory: "/app/p" };
    recordProviderInstallConfig(config);
    expect(providerInstallConfig()).toEqual(config);
    expect(Object.isFrozen(providerInstallConfig())).toBe(true);
    expect((globalThis as Record<symbol, unknown>)[Symbol.for("libredb-studio.provider-install-config")]).toEqual(
      config,
    );
    forgetProviderInstallConfig();
    expect(providerInstallConfig()).toBeNull();
  });
});

describe("the outcome", () => {
  test("is null before a boot install, kept on globalThis under a registered symbol once recorded, and forgotten", () => {
    expect(providerInstallOutcome()).toBeNull();
    const outcome = { bootedAt: "2026-12-15T00:00:00.000Z", served: null, applied: null, failure: null };
    recordProviderInstallOutcome(outcome);
    expect(providerInstallOutcome()).toEqual(outcome);
    expect(Object.isFrozen(providerInstallOutcome())).toBe(true);
    expect((globalThis as Record<symbol, unknown>)[Symbol.for("libredb-studio.provider-install-outcome")]).toEqual(
      outcome,
    );
    forgetProviderInstallOutcome();
    expect(providerInstallOutcome()).toBeNull();
  });

  test("a failure is logged once at error with the failed digest, each rule and sentence, the bundled packages served alone", () => {
    logInstallFailure({
      failedDigest: DIGEST,
      refusals: [{ rule: "install-registry", sentence: "the registry did not answer" }],
    });
    expect(error.mock.calls).toEqual([
      [
        "The desired provider set could not be installed, so this replica serves the bundled provider packages alone",
        undefined,
        {
          route: "provider-install",
          failedDigest: DIGEST,
          refusals: ["install-registry: the registry did not answer"],
        },
      ],
    ]);
  });
});

describe("an installed set whose lock admission refuses as a whole", () => {
  test("is recorded and logged as install-directory-refused, the bundled packages served alone", () => {
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 4, digest: DIGEST, directory: "/install/set-a" },
      applied: { version: 4, digest: DIGEST },
      failure: null,
    });
    expect(refuseInstalledSet("/install/set-a", "the lock is not JSON")).toBe(true);
    const failure = {
      failedDigest: DIGEST,
      refusals: [{ rule: "install-directory-refused", sentence: "/install/set-a: the lock is not JSON" }],
    };
    expect(providerInstallOutcome()).toEqual({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: null,
      applied: null,
      failure,
    });
    expect(error.mock.calls).toEqual([
      [
        "The desired provider set could not be installed, so this replica serves the bundled provider packages alone",
        undefined,
        {
          route: "provider-install",
          failedDigest: DIGEST,
          refusals: ["install-directory-refused: /install/set-a: the lock is not JSON"],
        },
      ],
    ]);
  });

  test("an operator directory that is no adopted set is not the install's: nothing changes", () => {
    expect(refuseInstalledSet("/operator", "bad")).toBe(false);
    recordProviderInstallOutcome({ bootedAt: "2026-12-15T00:00:00.000Z", served: null, applied: null, failure: null });
    expect(refuseInstalledSet("/operator", "bad")).toBe(false);
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 1, digest: DIGEST, directory: "/install/set-a" },
      applied: { version: 1, digest: DIGEST },
      failure: null,
    });
    expect(refuseInstalledSet("/operator", "bad")).toBe(false);
    expect(providerInstallOutcome()?.failure).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });
});
