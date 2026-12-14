/**
 * The boot install's outcome (src/lib/provider-install/install-outcome.ts): recorded once per process on globalThis, its
 * failure logged once at error with the digest, each rule and sentence and what is served instead, and an adopted set
 * whose lock admission refuses as a whole turned into an explicit `install-directory-refused` failure.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { logger } from "@/lib/logger";
import {
  forgetProviderInstallOutcome,
  logInstallFailure,
  providerInstallOutcome,
  recordProviderInstallOutcome,
  refuseInstalledSet,
  servedSentence,
} from "@/lib/provider-install/install-outcome";

const DIGEST = "a".repeat(64);
const OLDER = "b".repeat(64);
let error: ReturnType<typeof spyOn>;

beforeEach(() => {
  forgetProviderInstallOutcome();
  error = spyOn(logger, "error").mockImplementation(() => {});
});

afterEach(() => {
  error.mockRestore();
  forgetProviderInstallOutcome();
});

describe("the outcome", () => {
  test("is null before a boot install, kept on globalThis under a registered symbol once recorded, and forgotten", () => {
    expect(providerInstallOutcome()).toBeNull();
    const outcome = { bootedAt: "2026-12-15T00:00:00.000Z", served: null, failure: null };
    recordProviderInstallOutcome(outcome);
    expect(providerInstallOutcome()).toEqual(outcome);
    expect(Object.isFrozen(providerInstallOutcome())).toBe(true);
    expect((globalThis as Record<symbol, unknown>)[Symbol.for("libredb-studio.provider-install-outcome")]).toEqual(
      outcome,
    );
    forgetProviderInstallOutcome();
    expect(providerInstallOutcome()).toBeNull();
  });

  test("what a replica serves is named in words", () => {
    expect(servedSentence(null)).toBe("the bundled provider packages alone");
    expect(servedSentence({ version: 3, digest: DIGEST, directory: "/x" })).toBe(
      `provider set version 3 (${DIGEST}) with the bundled provider packages`,
    );
  });

  test("a failure is logged once at error with the failed digest, each rule and sentence and what is served", () => {
    logInstallFailure({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 2, digest: OLDER, directory: "/install/set-b" },
      failure: {
        failedDigest: DIGEST,
        refusals: [{ rule: "install-registry", sentence: "the registry did not answer" }],
      },
    });
    expect(error.mock.calls).toEqual([
      [
        `The desired provider set could not be installed, so this replica serves provider set version 2 (${OLDER}) with the bundled provider packages`,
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

describe("an adopted set whose lock admission refuses as a whole", () => {
  test("is recorded and logged as install-directory-refused, the bundled packages served alone", () => {
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 4, digest: DIGEST, directory: "/install/set-a" },
      failure: null,
    });
    expect(refuseInstalledSet("/install/set-a", "the lock is not JSON")).toBe(true);
    const failure = {
      failedDigest: DIGEST,
      refusals: [{ rule: "install-directory-refused", sentence: "/install/set-a: the lock is not JSON" }],
    };
    expect(providerInstallOutcome()).toEqual({ bootedAt: "2026-12-15T00:00:00.000Z", served: null, failure });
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

  test("a refused fallback keeps the desired set's digest and refusals before its own", () => {
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 2, digest: OLDER, directory: "/install/set-b" },
      failure: { failedDigest: DIGEST, refusals: [{ rule: "install-timeout", sentence: "late" }] },
    });
    expect(refuseInstalledSet("/install/set-b", "a digest differs")).toBe(true);
    expect(providerInstallOutcome()?.failure).toEqual({
      failedDigest: DIGEST,
      refusals: [
        { rule: "install-timeout", sentence: "late" },
        { rule: "install-directory-refused", sentence: "/install/set-b: a digest differs" },
      ],
    });
  });

  test("an operator directory that is no adopted set is not the install's: nothing changes", () => {
    expect(refuseInstalledSet("/operator", "bad")).toBe(false);
    recordProviderInstallOutcome({ bootedAt: "2026-12-15T00:00:00.000Z", served: null, failure: null });
    expect(refuseInstalledSet("/operator", "bad")).toBe(false);
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 1, digest: DIGEST, directory: "/install/set-a" },
      failure: null,
    });
    expect(refuseInstalledSet("/operator", "bad")).toBe(false);
    expect(providerInstallOutcome()?.failure).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });
});
