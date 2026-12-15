/**
 * Whether the provider installer can run: `LIBREDB_PROVIDER_INSTALLER` names an absolute path to a file, and the
 * module its child admission runs, `providers-admit.mjs`, is beside it (scripts/build-install-module.mjs names it so).
 * Without that module every trial and install ends with no report, so the boot preflight (./install-preflight.ts)
 * refuses the boot, and the screen's catalog and plan routes (./screen.ts) refuse before any child runs.
 */
import * as fs from "node:fs";
import path from "node:path";

/** The installer's child admission module, beside the installer. */
export const ADMISSION_MODULE = "providers-admit.mjs";

/** What keeps the installer from running, or null. */
export type InstallerProblem = "not-a-file" | "admission-missing";

function isFile(file: string): boolean {
  return fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false })?.isFile() === true;
}

/** The problem of the installer at `installer`; see the module's docblock. */
export function installerProblem(installer: string): InstallerProblem | null {
  if (!path.isAbsolute(installer) || !isFile(installer)) return "not-a-file";
  return isFile(path.join(/* turbopackIgnore: true */ path.dirname(installer), ADMISSION_MODULE))
    ? null
    : "admission-missing";
}
