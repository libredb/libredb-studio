/**
 * Boot-time check of `LIBREDB_ADMIN_FILE_ACCESS` (`@/lib/config/admin-file-access`): a value outside the accepted
 * spellings refuses every database request by name at run time, so it refuses the boot instead. The variable never
 * holds a secret, so the banner quotes the value, through `JSON.stringify`, so a control character cannot write a line.
 */
import { adminFileAccessSetting } from "@/lib/config/admin-file-access";

/**
 * Returns true when the variable is unset, empty or one of the accepted spellings; otherwise prints a banner, exits
 * with status 1 and returns false.
 */
export function verifyAdminFileAccessAtBoot(): boolean {
  const setting = adminFileAccessSetting();
  if (typeof setting === "string") return true;
  console.error(
    [
      "",
      "============================================================",
      " LibreDB Studio cannot start: LIBREDB_ADMIN_FILE_ACCESS is invalid",
      ` Got ${JSON.stringify(setting.invalid)}; it must be database, the default when unset, or full.`,
      " Studio cannot tell which files an administrator's statements may reach, so boot stops here.",
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}
