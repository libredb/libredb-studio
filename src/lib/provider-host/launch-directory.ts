/**
 * The directory Studio was started from, and the value a package is handed for a variable its manifest declares as a
 * path (`runtime.env[].path`).
 *
 * `LIBREDB_LAUNCH_DIRECTORY` is Studio's own, not an operator setting: a launcher that runs the server from another
 * working directory states the directory it was run from in it, so a relative path the operator set keeps meaning what
 * it meant where they typed it. A channel whose launcher states none (an image, a system package, the desktop shell)
 * leaves it unset, and a declared path variable is then handed as set.
 *
 * `packageEnvironment` in ./open-context is the one caller: it reads the launch directory here at each read of a
 * declared path variable, so a change of it is seen by the next read.
 */
import path from "node:path";
import { DatabaseConfigError } from "@/lib/db/errors";

/** The variable a launcher states the directory it was run from in. */
export const LAUNCH_DIRECTORY_VARIABLE = "LIBREDB_LAUNCH_DIRECTORY";

/** The launch directory as Studio's process holds it now, or undefined where no launcher stated one. */
export function launchDirectory(): string | undefined {
  return process.env[LAUNCH_DIRECTORY_VARIABLE];
}

/**
 * The value a package is handed for a variable its manifest declares as a path: `value` resolved against
 * `launchDirectory` where `value` is relative and not blank and a launch directory is stated, and `value` as set
 * otherwise (absolute, blank, unset, or no launch directory).
 *
 * @throws {DatabaseConfigError} When a launch directory is stated and is not an absolute path, whatever `value` is, so
 *   a launcher that states a wrong one is refused at the first read and never resolves a value against it.
 */
export function declaredPathValue(value: string | undefined, launchDirectory: string | undefined): string | undefined {
  if (launchDirectory === undefined) return value;
  if (!path.isAbsolute(launchDirectory)) {
    throw new DatabaseConfigError(
      `${LAUNCH_DIRECTORY_VARIABLE} must be an absolute path to resolve a provider's relative path setting against, and it is not.`,
    );
  }
  if (value === undefined || value.trim() === "" || path.isAbsolute(value)) return value;
  return path.resolve(launchDirectory, value);
}
