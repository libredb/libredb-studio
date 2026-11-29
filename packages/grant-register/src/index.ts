/**
 * The grant register: the schema of the rows that grant an engine's claims (`./register.schema.json`, docs/providers/
 * CONTRACT.md, clauses M-54 and M-84), their reader, and the committed register, LibreDB's reviewed legacy rows of the
 * engines Studio still serves through its legacy adapter; a package engine's row travels in its providers lock entry,
 * never here. The reader, its types and the row rules live in `./parse`, which this module re-exports; this module adds
 * only the read of the committed register, `./register.json`, so a module that imports `@libredb/grant-register/parse`
 * instead carries none of its rows.
 */
import committed from "./register.json";
import { type GrantRegister, parseGrantRegister } from "./parse";

export * from "./parse";

/** Reads the committed register, `./register.json`, through `parseGrantRegister`. */
export function readGrantRegister(legacyEngines: readonly string[]): GrantRegister {
  return parseGrantRegister(committed, legacyEngines);
}
