/**
 * The statement redaction the query event log keeps a statement's text by, composed per event from the engine
 * record's grant of its `sqlText.redaction` claim, `EngineGrants.redaction` (src/lib/db/claim-grants.ts), which the
 * engine's register row grants for the grammar it reviewed (docs/providers/CONTRACT.md, clauses M-54 and S-7): a
 * `sql` and a `none` redaction as granted, and a `command` redaction with the reader it names, bound through the
 * package's function table by the name the grant states (`readPackageKeptStatement` in
 * src/lib/provider-host/package-functions.ts). It holds no table keyed by engine.
 *
 * It sits beside the grammar rows rather than in them because the browser bundles ./index.ts, while the server
 * catalog's closure holds the grant reader and the register package, which stay on the server; so only the query
 * event log's redactor, src/lib/query-events/redact.ts, loads this module
 * (tests/unit/db/sql-grammar/statement-redaction.test.ts), and the grammar rows hold no redaction.
 */
import type { EngineRecord } from "@/lib/db/server-catalog";
import { readPackageKeptStatement } from "@/lib/provider-host/package-functions";
import { REDACTED_VALUE } from "./shared";
import type { SqlRedaction } from "./types";

/**
 * The statement redaction `engine`'s record grants: a `sql` and a `none` redaction as granted, and a `command`
 * redaction with the reader it names, bound through the package's function table by `readPackageKeptStatement`, whose
 * failure keeps nothing of the statement, the `none` redaction's answer, `REDACTED_VALUE`. Frozen. A host defect, a
 * grant naming another reader than the manifest states at the slot or a function admission did not copy, is
 * `readPackageKeptStatement`'s, thrown when a statement is read.
 */
export function composeStatementRedaction(engine: EngineRecord): SqlRedaction {
  const granted = engine.grants.redaction;
  switch (granted.kind) {
    case "sql":
      return Object.freeze({ kind: "sql", nameQuote: granted.nameQuote });
    case "command":
      return Object.freeze({
        kind: "command",
        read: (text: string) => {
          const kept = readPackageKeptStatement(engine, text);
          return kept.kind === "read" ? kept.statement : REDACTED_VALUE;
        },
      });
    case "none":
      return Object.freeze({ kind: "none" });
  }
}
