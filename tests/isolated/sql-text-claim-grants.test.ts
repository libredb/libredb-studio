/**
 * Each SQL text gate answers Studio's grant of its claim from the engine's register row, never the declaration or the
 * row as written (docs/providers/CONTRACT.md, clauses M-54 and S-8): the query event log redacts a statement by the
 * granted redaction, which the legacy record of its engine holds, and the browser's confirmation gate reads the
 * granted text-not-SQL claim, the granted decides-alone claim and whether the engine's row
 * reviewed its grammar, each from the grants of the engine's catalog entry, which the legacy record's grants
 * (`legacyEngineGrants`) compose.
 *
 * Under tests/isolated because it replaces `@/lib/db/claim-grants` with `mock.module()` before it imports any gate or
 * the legacy records, which holds only while this file is the first in its bun process to evaluate them. The grant
 * module is the real one with `legacyEngineGrants` answering a planted copy of four shipped engines' grants, so every
 * gate below answers differently from its engine's declaration and register row, and only the grant can be what it
 * read. The factory reads only the real exports captured before the mock. The withdrawn decides-alone claim needed a
 * legacy row granting it with a text that is not SQL; Kubernetes' move took the last one (backlog PP380 plants one).
 */
import { describe, expect, mock, test } from "bun:test";
import { LEGACY_KEY } from "@libredb/grant-register";
import type { EngineGrants } from "@/lib/db/claim-grants";

const realGrants = { ...(await import("@/lib/db/claim-grants")) };
const legacyEngineGrants = realGrants.legacyEngineGrants;
const { STUDIO_GRANT_REGISTER } = realGrants;

/** The committed register's legacy row of `engine`. */
const rowOf = (engine: string) => STUDIO_GRANT_REGISTER.rowFor({ legacy: LEGACY_KEY, engine });

/** `id`'s real grants with `edit` written over them, frozen. */
const planted = (id: string, edit: Partial<EngineGrants>): EngineGrants =>
  Object.freeze({ ...legacyEngineGrants(id), ...edit });
const PLANTED: Readonly<Record<string, EngineGrants>> = Object.freeze({
  libredb: planted("libredb", { reviewedGrammar: false }),
  postgres: planted("postgres", { redaction: Object.freeze({ kind: "none" }) }),
});
mock.module("@/lib/db/claim-grants", () => ({
  ...realGrants,
  legacyEngineGrants: (id: string): EngineGrants => PLANTED[id] ?? legacyEngineGrants(id),
}));

const { BUNDLED_SQL_TEXT } = await import("@/lib/db/engine-catalog/sql-text.generated");
const { redactStatement } = await import("@/lib/query-events/redact");
const { hasUnreadableRun, isDangerousQuery } = await import("../helpers/browser-gate-by-type");

describe("the SQL text gates", () => {
  test("each SQL text gate answers Studio's grant of its claim from the register, not the record or the declaration", () => {
    // The declarations and the register rows hold the values the planted grants differ from.
    expect(rowOf("libredb")?.grants.grammarSha256).not.toBeNull();
    expect(rowOf("postgres")?.grants.redaction).toEqual({ kind: "sql", nameQuote: '"' });

    // The planted text-not-SQL row is gone: MongoDB's move took the last legacy row granted text-not-SQL, as
    // Firestore's took the control that read the same text elsewhere (backlog PP380 plants both).
    // A LibreDB statement asks when its row is granted as reviewing no grammar; postgres's row reviewed its grammar, so
    // the same statement does not ask there.
    expect(isDangerousQuery("SELECT 1", "libredb")).toBe(true);
    expect(isDangerousQuery("SELECT 1", "postgres")).toBe(false);
    // The query event log keeps nothing of a postgres statement granted none. The legacy engine whose row granted the
    // SQL redaction this plant differs from left with DuckDB's move into its provider package, and LibreDB's row grants
    // none, so the case of an unplanted SQL grant has no subject here (backlog PP398).
    expect(redactStatement("SELECT 'x' FROM t", "postgres").statement).toBe("?");
  });
});
