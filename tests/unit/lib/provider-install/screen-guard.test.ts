/**
 * Whether the provider install screen may write the set here (src/lib/provider-install/screen-guard.ts): in store mode,
 * which the boot install records, it may; in off mode the reason names what keeps it read-only, governance first,
 * then a store-less deployment, then the switch, so the screen never offers a switch the preflight would refuse.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { forgetProviderInstallConfig, recordProviderInstallConfig } from "@/lib/provider-install/install-outcome";
import { installUnavailable } from "@/lib/provider-install/screen-guard";
import { INSTALL_UNAVAILABLE_SENTENCES } from "@/lib/provider-install/screen-sentences";

const KEYS = ["GOVERNANCE_SOURCE", "STORAGE_PROVIDER"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  forgetProviderInstallConfig();
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  forgetProviderInstallConfig();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("installUnavailable", () => {
  test("store mode, recorded by the boot install, is available whatever else the environment says", () => {
    recordProviderInstallConfig({ directory: "/i", grantsFile: null, installer: "/m.mjs", bundledDirectory: "/b" });
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(installUnavailable()).toBeNull();
  });

  test("off mode names governance first, then local storage, then the switch", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(installUnavailable()).toBe("install-governance");
    delete process.env.GOVERNANCE_SOURCE;
    expect(installUnavailable()).toBe("install-local-storage");
    process.env.STORAGE_PROVIDER = "sqlite";
    expect(installUnavailable()).toBe("install-switch-off");
  });

  test("each reason has a sentence that names what to change", () => {
    expect(Object.keys(INSTALL_UNAVAILABLE_SENTENCES).sort()).toEqual([
      "install-governance",
      "install-local-storage",
      "install-switch-off",
    ]);
    expect(INSTALL_UNAVAILABLE_SENTENCES).toEqual({
      "install-governance":
        "Installing providers is off while governance is on: GOVERNANCE_SOURCE is set, so its values decide which providers Studio serves.",
      "install-local-storage":
        "Installing providers needs a server store. Set STORAGE_PROVIDER to sqlite, libredb or postgres, then LIBREDB_PROVIDER_INSTALL=store with LIBREDB_PROVIDER_INSTALL_DIR, and restart Studio.",
      "install-switch-off":
        "Installing providers is off. Set LIBREDB_PROVIDER_INSTALL=store with LIBREDB_PROVIDER_INSTALL_DIR, and restart Studio.",
    });
  });
});
