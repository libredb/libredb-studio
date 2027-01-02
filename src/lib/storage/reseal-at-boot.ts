/**
 * STORAGE_ENCRYPTION_RESEAL, the operator's re-seal of the server store (docs/STORAGE.md, "Re-sealing the store").
 *
 * Set on every server once every server runs this version, without STORAGE_ENCRYPTION_REQUIRE_V2, and removed after one
 * restart (while it is set without STORAGE_ENCRYPTION_REQUIRE_V2, every start that finds no credential_envelope row
 * re-seals the store as it is then): the first start backs the store up completely, re-seals every stored credential
 * as a version 2 envelope bound to its place, and records that version 1 is retired; any other replica starting at the
 * same time waits on the store's lock and finds nothing to do. It follows ADMIN_PASSWORD_RESET (an environment variable
 * plus a restart) and the boot preflights (a banner and exit status 1 on refusal), and runs in src/instrumentation.ts
 * register() after the preflights and before the server serves.
 *
 * Unset, empty, `false`, `0` and `off` do nothing. `true`, `1` and `on`, in any letter case, re-seal, and refuse the
 * boot when a version 1 value does not open under the key in use; `leave-unopened` re-seals and retires version 1 over
 * such values, leaving them as they are (./envelope-settings.ts). Any other value refuses the boot by name rather than
 * being skipped: a requested migration that cannot be read must not pass silently. So does setting it with
 * STORAGE_PROVIDER=local, which has no server store. A re-seal that does not complete refuses the boot with the error,
 * among them a re-seal that refuses to retire version 1 (./reseal.ts, `ResealRefused`): over version 1 values the key
 * in use does not open, unless it is `leave-unopened`, and, whatever it is, over values of connections whose engine
 * this server does not serve, one that is on it and not in use among them. The error's message names stored connections
 * by text a stored record chose (an id, a type, a field name), so the banner writes it as the logger writes a value, in
 * one line (`sanitizeLogValue`).
 * The banner does not claim the store is unchanged: a failure inside the transaction rolls back, but a connection lost
 * at the commit cannot tell this process whether the commit happened, so it says to start again with the variable set,
 * which reports the store's state.
 *
 * STORAGE_ENCRYPTION_REQUIRE_V2, read in the same step, refuses version 1 and unsealed values whatever the store
 * records (./encrypting-provider.ts). With it set, the start is refused by name unless the store records version 1 as
 * retired, and that check runs before any re-seal step: while it is set, the re-seal runs only on a store that records
 * it, where there is nothing to re-seal, so the re-seal itself never runs. The upgrade is therefore two starts: the
 * re-seal without it, then it without the re-seal. Its values, and local mode, are refused as STORAGE_ENCRYPTION_RESEAL's
 * are, and both values are read before the store is opened.
 *
 * It lives apart from the storage modules so that `process.exit` and the banner never reach the published package.
 */

import { sanitizeLogValue } from "@/lib/logged-text";
import { logger } from "@/lib/logger";
import { getStorageProvider } from "./factory";
import {
  type InvalidStorageSetting,
  requiresVersionTwo,
  type ResealSetting,
  resealSetting,
  VERSION_TWO_NOT_RECORDED,
} from "./envelope-settings";
import { getStorageProviderType, SERVER_STORES } from "./provider-type";
import { resealStore } from "./reseal";

/**
 * Why the version 1 values a leave-unopened re-seal left stay out of reach once version 1 is retired, and the only ways
 * back.
 */
export const UNOPENED_ADVICE =
  "Version 1 is retired now, so they are refused as retired even once the key that sealed them is back, and a second re-seal finds nothing to do. Such a value comes back only by stopping every server, restoring the key that sealed it, deleting the store's storage_meta row credential_envelope, starting once with STORAGE_ENCRYPTION_RESEAL set and STORAGE_ENCRYPTION_REQUIRE_V2 not set, and then setting STORAGE_ENCRYPTION_REQUIRE_V2 again, or from the backup above (docs/STORAGE.md, Re-sealing the store).";

/** Logged when STORAGE_ENCRYPTION_RESEAL is set and the store records the re-seal already. */
const ALREADY_RETIRED_LINE =
  "STORAGE_ENCRYPTION_RESEAL: this store retired version 1 already, so no stored credential was read or re-sealed and nothing was backed up.";

/** Logged after every start with STORAGE_ENCRYPTION_RESEAL set that the store passed. */
const REMOVE_RESEAL_LINE =
  "STORAGE_ENCRYPTION_RESEAL: remove it now, and start with STORAGE_ENCRYPTION_REQUIRE_V2=true from now on; while STORAGE_ENCRYPTION_RESEAL is set without STORAGE_ENCRYPTION_REQUIRE_V2, every start that finds no credential_envelope row re-seals the store as it is then.";

function logAlreadyRetired(): void {
  logger.warn(ALREADY_RETIRED_LINE, { route: "storage-reseal" });
  logger.warn(REMOVE_RESEAL_LINE, { route: "storage-reseal" });
}

function refuse(lines: string[]): false {
  console.error(
    [
      "",
      "============================================================",
      ...lines,
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}

/**
 * With STORAGE_ENCRYPTION_REQUIRE_V2 set, checks that the store records version 1 as retired, before any re-seal step,
 * and runs no re-seal; without it, runs the re-seal when STORAGE_ENCRYPTION_RESEAL asks for it. Returns true when the
 * boot goes on (nothing asked, a check that passed, a re-seal that succeeded or a store already retired); otherwise
 * prints a banner, exits with status 1 and returns false. Both values are read before the store is opened.
 */
export async function resealStoreAtBoot(): Promise<boolean> {
  let reseal: ResealSetting;
  let requireV2: boolean;
  try {
    reseal = resealSetting();
  } catch (error) {
    return refuse([
      " LibreDB Studio cannot start: STORAGE_ENCRYPTION_RESEAL is invalid",
      ` Got ${JSON.stringify((error as InvalidStorageSetting).raw)}; it must be true, on or 1 to re-seal the stored credentials,`,
      " leave-unopened to re-seal and retire version 1 over values the key in use does not open,",
      " or false, off, 0 or unset to start without re-sealing.",
      " A requested re-seal that cannot be read must not be skipped, so boot stops here.",
    ]);
  }
  try {
    requireV2 = requiresVersionTwo();
  } catch (error) {
    return refuse([
      " LibreDB Studio cannot start: STORAGE_ENCRYPTION_REQUIRE_V2 is invalid",
      ` Got ${JSON.stringify((error as InvalidStorageSetting).raw)}; it must be true, on or 1 to refuse version 1 and unsealed`,
      " credentials whatever the store holds, or false, off, 0 or unset to let the store's record decide.",
      " A setting about stored credentials that cannot be read must not be taken as off, so boot stops here.",
    ]);
  }
  if (reseal === "off" && !requireV2) return true;
  if (getStorageProviderType() === "local") {
    const variable = reseal === "off" ? "STORAGE_ENCRYPTION_REQUIRE_V2" : "STORAGE_ENCRYPTION_RESEAL";
    return refuse([
      ` LibreDB Studio cannot start: ${variable} is set, but STORAGE_PROVIDER is local`,
      ` There is no server store. Remove ${variable}, or set STORAGE_PROVIDER`,
      ` to ${SERVER_STORES}.`,
    ]);
  }
  if (requireV2) {
    if (!(await checkVersionTwoAtBoot())) return false;
    // The store records the re-seal, so a requested one has nothing to do there.
    if (reseal !== "off") logAlreadyRetired();
    return true;
  }
  return resealAtBoot(reseal === "leave-unopened");
}

/**
 * With STORAGE_ENCRYPTION_REQUIRE_V2 set: the store must record version 1 as retired, before any re-seal step and
 * before the server serves.
 */
async function checkVersionTwoAtBoot(): Promise<boolean> {
  try {
    // Not null: the storage provider names a server store here.
    const provider = (await getStorageProvider())!;
    if ((await provider.readEnvelopeState()) !== "v1-retired") throw new Error(VERSION_TWO_NOT_RECORDED);
    return true;
  } catch (error) {
    return refuse([
      " LibreDB Studio cannot start: the STORAGE_ENCRYPTION_REQUIRE_V2 check did not pass",
      ` ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

/** The re-seal itself; true when it succeeded or the store was retired already. */
async function resealAtBoot(leaveUnopened: boolean): Promise<boolean> {
  try {
    // Not null: the storage provider names a server store here.
    const provider = (await getStorageProvider())!;
    const report = await resealStore(provider, new Date(), { leaveUnopened });
    if (report.kind === "already-retired") {
      logAlreadyRetired();
      return true;
    }
    logger.warn(
      `STORAGE_ENCRYPTION_RESEAL: backed up the store to ${report.backup}, re-sealed ${report.resealed} value(s) and kept ${report.kept} already sealed for their place; version 1 is retired.`,
      { route: "storage-reseal" },
    );
    if (report.unopened.length > 0) {
      logger.warn(
        `STORAGE_ENCRYPTION_RESEAL: left ${report.unopened.length} value(s) as they were, because they open nowhere here: ${report.unopened.join(", ")}. They are malformed, or sealed as v2 for another place or under another key, which retiring version 1 does not change.`,
        { route: "storage-reseal" },
      );
    }
    if (report.unopenedVersionOne.length > 0) {
      logger.warn(
        `STORAGE_ENCRYPTION_RESEAL: left ${report.unopenedVersionOne.length} version 1 value(s) as they were, because they do not open under the key in use and STORAGE_ENCRYPTION_RESEAL is leave-unopened: ${report.unopenedVersionOne.join(", ")}. ${UNOPENED_ADVICE}`,
        { route: "storage-reseal" },
      );
    }
    if (report.refused.length > 0) {
      logger.warn(
        `STORAGE_ENCRYPTION_RESEAL: left ${report.refused.length} value(s) as they were, because they are not text, sit beside a value sealed as v2, or belong to a connection whose engine this server does not serve: ${report.refused.join(", ")}.`,
        { route: "storage-reseal" },
      );
    }
    if (report.unread.length > 0) {
      logger.warn(
        `STORAGE_ENCRYPTION_RESEAL: left ${report.unread.length} row(s) or element(s) unread, because they are not connections or nest too deep to bind: ${report.unread.join(", ")}.`,
        { route: "storage-reseal" },
      );
    }
    logger.warn(REMOVE_RESEAL_LINE, { route: "storage-reseal" });
    return true;
  } catch (error) {
    return refuse([
      " LibreDB Studio cannot start: the credential re-seal did not complete",
      ` ${sanitizeLogValue(error instanceof Error ? error.message : String(error))}`,
      " The re-seal commits in one transaction. A failure inside it rolls every change back, and a",
      " failure before it (opening the store, reading its state, the key, the backup) changed no stored credential.",
      " A database connection lost at the commit may have lost only the answer to a commit that happened.",
      " Fix the cause and start again with STORAGE_ENCRYPTION_RESEAL still set: that run reports the",
      " store's state, retired already or re-sealed now. Where the store is a file, a run that stopped",
      " after its backup leaves that copy of the store beside the store file.",
    ]);
  }
}
