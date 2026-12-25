/**
 * Which files an administrator's statements may reach on the server, as `LIBREDB_ADMIN_FILE_ACCESS` sets it.
 *
 * - `database`, the default: the connection's own database file and nothing else, as for every other role.
 * - `full`: every file the server process can read or write, through a statement such as ATTACH, on a connection no
 *   other role can use. The launchers of a personal machine set it, where the person who signs in owns the files.
 *
 * It is set in the environment alone, never on Admin, Settings: an administrator does not widen their own reach.
 *
 * The spellings are read as those of `LIBREDB_RUN_CONFIRMATION`: trimmed, one pair of matching surrounding quotes
 * stripped, any letter case. Unset, empty or blank is the default. Any other value is refused: `adminFileAccess` throws,
 * and the boot preflight (`@/lib/config/admin-file-access-preflight`) refuses it before a standalone server serves.
 */
import { DatabaseConfigError } from "@/lib/db/errors";

export type AdminFileAccess = "database" | "full";

/** The refusal of a value outside the accepted spellings, on every read. */
export const INVALID_ADMIN_FILE_ACCESS_SETTING = "Invalid LIBREDB_ADMIN_FILE_ACCESS: expected database or full";

/** The setting as written now, or the value as written when it is none of the accepted spellings: never throws. */
export function adminFileAccessSetting(): AdminFileAccess | { readonly invalid: string } {
  const raw = process.env.LIBREDB_ADMIN_FILE_ACCESS ?? "";
  const trimmed = raw.trim();
  const quoted = /^(["'])([\s\S]*)\1$/.exec(trimmed);
  const spelled = (quoted ? quoted[2] : trimmed).trim().toLowerCase();
  if (spelled === "") return "database";
  return spelled === "database" || spelled === "full" ? spelled : { invalid: raw };
}

/** What an administrator's statements may reach: throws `INVALID_ADMIN_FILE_ACCESS_SETTING` for a refused value. */
export function adminFileAccess(): AdminFileAccess {
  const setting = adminFileAccessSetting();
  if (typeof setting !== "string") throw new DatabaseConfigError(INVALID_ADMIN_FILE_ACCESS_SETTING);
  return setting;
}
