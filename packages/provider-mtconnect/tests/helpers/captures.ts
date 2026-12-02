/**
 * The captures the package's tests answer with: the compose fixture's agent (`mtconnect/agent:2.8.0.4`) at the top of
 * tests/fixtures/mtconnect, and the MTConnect Institute's public demo agent (2.8.0.3) under its own directory, each
 * byte equal to Studio's copy at the parent of the move (b2bb8d028). Their READMEs say how each was taken.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const FIXTURES = path.resolve(import.meta.dir, "..", "fixtures", "mtconnect");

/** One capture of the compose fixture's agent, by name. */
export const capture = (name: string): string => readFileSync(path.join(FIXTURES, `${name}.xml`), "utf8");

/** One capture of the Institute's demo agent, by name. */
export const errorCapture = (name: string): string =>
  readFileSync(path.join(FIXTURES, "2.8.0.3", `${name}.xml`), "utf8");
