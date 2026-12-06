/**
 * The statement redaction the query event log keeps a statement's text by is composed per event from the engine
 * record's grant of its redaction (`EngineGrants.redaction`, read from the engine's register row): a `sql` and a `none`
 * redaction as granted, and a `command` redaction with the reader it names bound through Studio's grammar function
 * table under the record's legacy engine's id for a legacy record, and, for a package engine, through the package's
 * function table by the name its grant states, so the log reads the grant and never a request.
 *
 * The module sits beside the grammar rows rather than in them, because the browser bundles the grammar module
 * (src/lib/db/sql-grammar/index.ts), and the server catalog's closure holds the grant reader and the register package,
 * which stay on the server; the last test holds that boundary.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import type { StatementRedaction } from "@libredb/provider-sdk/manifest";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { SQL_GRAMMAR_FUNCTIONS, type SqlGrammarFunctions } from "@/lib/db/sql-grammar";
import { LEGACY_KEY, readGrantRegister } from "@libredb/grant-register";
import { REDACTED_VALUE } from "@/lib/db/sql-grammar/shared";
import { composeStatementRedaction } from "@/lib/db/sql-grammar/statement-redaction";
import { logger } from "@/lib/logger";
import { commandRedactionRecord, PLANTED_REDACTION_READER } from "../../../helpers/planted-redaction-readers";
import { counting } from "../../../helpers/planted-request-readers";
import { throwing } from "../../../helpers/planted-seed-checks";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { valueImportClosure, valueImportsOf } from "../../../helpers/value-import-closure";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");
const STATEMENT_REDACTION = "src/lib/db/sql-grammar/statement-redaction.ts";
const REDACTOR = "src/lib/query-events/redact.ts";
const GRAMMAR_MODULE = "src/lib/db/sql-grammar/index.ts";
const SERVER_CATALOG = "src/lib/db/server-catalog.ts";
const GRANT_READER = "src/lib/db/claim-grants.ts";

/** Every `.ts` and `.tsx` module under src, repository-relative with forward slashes on every platform. */
function sourceModules(): string[] {
  return readdirSync(join(REPO_ROOT, "src"), { recursive: true, encoding: "utf8" })
    .map((file) => `src/${file.split("\\").join("/")}`)
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"))
    .sort();
}

/** Each legacy engine whose record is granted a command redaction, with the reader the grant names, in id order. */
function commandRedacted(): { readonly id: string; readonly reader: string }[] {
  return legacyEngineIds().flatMap((id) => {
    const { redaction } = servedEngineRecord(id).grants;
    return redaction.kind === "command" ? [{ id, reader: redaction.reader }] : [];
  });
}

/** `engine`'s record with its granted redaction replaced by `redaction`, which may be one no register row grants. */
function grantingRedaction(engine: EngineRecord, redaction: unknown): EngineRecord {
  return Object.freeze({
    ...engine,
    grants: Object.freeze({ ...engine.grants, redaction: redaction as EngineRecord["grants"]["redaction"] }),
  });
}

describe("the statement redaction composed from the engine record's grant", () => {
  // Every legacy record's statement redaction had LibreDB's as its last subject: no engine is served by the legacy
  // path since LibreDB's move into its provider package (#3182), and the legacy rows go with the legacy machinery
  // (backlog PP398).

  // A command reader bound through Studio's function table is bound only for a legacy record's type, and LibreDB's was
  // the last (#3182); a package's command redaction reads its own row (backlog PP398).

  test("a package engine granted a command redaction is redacted by its bound reader, and a throw keeps nothing", () => {
    const marker = `marker-${randomUUID()}`;
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const counted = counting((text: string) => `KEPT ${text.length}`);
      const record = commandRedactionRecord("acmecommand", counted.reader as ProviderFunction);
      expect(record.grants.redaction).toEqual({ kind: "command", reader: PLANTED_REDACTION_READER });
      const redaction = composeStatementRedaction(record);
      expect(Object.isFrozen(redaction)).toBe(true);
      if (redaction.kind !== "command") throw new Error(`the package engine's redaction composed to ${redaction.kind}`);
      // The reader the package exports answers the text kept, handed the statement alone.
      expect(redaction.read(`GET ${marker}`)).toBe(`KEPT ${`GET ${marker}`.length}`);
      expect(counted.calls).toEqual([{ self: undefined, args: [`GET ${marker}`] }]);
      expect(logged).not.toHaveBeenCalled();

      // A reader that throws keeps nothing of the statement: the none redaction's answer.
      const throwingRecord = commandRedactionRecord("acmecommandthrows", throwing(new Error(marker)));
      const failing = composeStatementRedaction(throwingRecord);
      if (failing.kind !== "command") throw new Error(`the package engine's redaction composed to ${failing.kind}`);
      expect(failing.read(`GET ${marker}`)).toBe(REDACTED_VALUE);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });
});

describe("the statement redaction stays on the server", () => {
  test("only the query event log's redactor imports the statement redaction, and the grammar module the browser bundles reaches neither it, the server catalog nor the grant reader", () => {
    expect(sourceModules().filter((module) => valueImportsOf(module).includes(STATEMENT_REDACTION))).toEqual([
      REDACTOR,
    ]);
    const closure = valueImportClosure(GRAMMAR_MODULE);
    expect(closure.unresolved).toEqual([]);
    for (const target of [STATEMENT_REDACTION, SERVER_CATALOG, GRANT_READER]) {
      expect({ target, reached: closure.modules.includes(target) }).toEqual({ target, reached: false });
    }
    // The control: the walk sees the server catalog and the grant reader where they are reached.
    const redactor = valueImportClosure(REDACTOR);
    for (const target of [STATEMENT_REDACTION, SERVER_CATALOG]) {
      expect({ target, reached: redactor.modules.includes(target) }).toEqual({ target, reached: true });
    }
    expect(valueImportClosure("src/lib/db/server-catalog-compose.ts").modules).toContain(GRANT_READER);
  });
});
