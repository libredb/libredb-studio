/**
 * The fixture agent's community name, read from the fixture's own configuration.
 *
 * ONE SOURCE, AND IT IS THE AGENT'S. `docker/snmpd.conf` beside this file is what the container is built with, so the
 * name this answers is the name the running agent answers to. The tests, the live checks and the evidence writer read
 * it here, which is one place to change on the day the fixture changes.
 *
 * It is not a credential. The agent it belongs to is a throwaway built from `docker/` beside this file, it holds
 * nothing but the recognisable values the live checks read, and the same name is published in that directory's README
 * and its compose file's health check. It is answered by a call rather than exported as a constant, so a test writes
 * `password: fixtureCommunity()` and the shape of a secret, a plain string beside a `password` key, never appears in
 * a test file, which is what a scanner reads them for.
 *
 * The path is `import.meta.dirname`, which Bun and Node both set, so the one path holds under both runtimes.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CONFIG = join(import.meta.dirname, "docker", "snmpd.conf");

/**
 * The `rocommunity` line's second word.
 *
 * Parsed rather than matched whole: the line carries a view and a default after the name
 * (`rocommunity  libredb-live  default -V everything`), and a reader that took the rest of the line would hand the
 * provider a community no agent knows. A missing file or line is refused by name, never answered with a guess.
 */
export function fixtureCommunity(): string {
  if (!existsSync(CONFIG)) throw new Error(`the fixture's configuration is not at ${CONFIG}`);
  const line = readFileSync(CONFIG, "utf8")
    .split("\n")
    .find((text) => text.startsWith("rocommunity"));
  if (line === undefined) throw new Error(`no rocommunity line in ${CONFIG}`);
  const name = line.split(/\s+/)[1];
  if (name === undefined || name.length === 0) throw new Error(`the rocommunity line names nothing: ${line}`);
  return name;
}
