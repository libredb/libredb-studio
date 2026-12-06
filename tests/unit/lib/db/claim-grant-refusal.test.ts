/**
 * `assertClaimsGranted` (src/lib/db/open-check.ts): an engine whose claims leave a refusal no grant covers, a
 * single-writer file request that is not Studio's grant (docs/providers/CONTRACT.md, clause M-54), is refused at every
 * open by name, read from its record's `grants.ungrantedRefusals`. The record is crafted here; the four entry points
 * that raise it are held by tests/isolated/claim-grant-open-refusal.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { UNGRANTED_SINGLE_WRITER_FILE_SENTENCE } from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { DatabaseConfigError, UnknownProviderError } from "@/lib/db/errors";
import { assertClaimsGranted } from "@/lib/db/open-check";
import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";

/** LibreDB's record as its provider package serves it since #3182: the engine whose record each case crafts. */
const LIBREDB = servingCommittedPackages("provider-libredb").engines.get("libredb") as EngineRecord;

/** LibreDB's record with `ungrantedRefusals` set to `refusal`. */
function refusing(refusal: string): EngineRecord {
  return Object.freeze({ ...LIBREDB, grants: Object.freeze({ ...LIBREDB.grants, ungrantedRefusals: refusal }) });
}

describe("the open refusal of an engine whose claims no grant covers", () => {
  test("assertClaimsGranted refuses an engine whose claims leave a refusal at open, and passes one with none", () => {
    let thrown: unknown;
    try {
      assertClaimsGranted(refusing(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).message).toBe(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE);
    // The error named a provider type for a legacy record alone, and LibreDB's record is its package's since #3182, so
    // it names none; the legacy type naming went with the legacy machinery in M18a (#3204).
    expect((thrown as DatabaseConfigError).provider).toBeUndefined();
    expect(() => assertClaimsGranted(LIBREDB)).not.toThrow();
    // The bundled records refuse no shipped engine.
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect(() => assertClaimsGranted(servedEngineRecord(type))).not.toThrow();
    }
    // A type outside the union is refused by name before any record is read.
    expect(() => assertClaimsGranted(servedEngineRecord("acmefoo"))).toThrow(UnknownProviderError);
  });
});
