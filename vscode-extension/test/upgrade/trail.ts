// The upgrade leg's trail (scripts/upgrade-check.mjs): the stub and the driver each append one timestamped line per
// step to the file LIBREDB_UPGRADE_TRAIL names, as the step starts and as it ends. Each line is written synchronously,
// so a VS Code the leg stops at its timeout keeps every line written before the stop, and the trail's last line says
// where the phase was.
import { appendFileSync } from "node:fs";

/** The environment variable that names the phase's trail file. */
export const TRAIL_VARIABLE = "LIBREDB_UPGRADE_TRAIL";

/** Appends `<ISO time> <who> <step>` to the trail; throws when no trail is named, since the leg always names one. */
export function trail(who: "stub" | "driver", step: string): void {
  const file = process.env[TRAIL_VARIABLE];
  if (file === undefined) throw new Error(`${TRAIL_VARIABLE} names no trail file.`);
  appendFileSync(file, `${new Date().toISOString()} ${who} ${step}\n`);
}

/** The first line of an error, for a trail line. */
export function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}
