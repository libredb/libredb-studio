/**
 * Redis's command redaction of a key-scan page's statement: the Redis half of a case split out of the shared test
 * tests/api/db-keys-scan.test.ts ("governance: a page without a pattern records no MATCH, and redacted capture keeps no
 * cursor or pattern"), whose route harness reached Redis's redaction only because its stand-in engine was Redis. The two
 * statements are the ones the key scan route composes for a page without a pattern and a page with one; the assertion
 * is now made on Redis's redaction reader (`REDIS_REDACTION_READER`) itself. The rule over every engine stays in that
 * file, held on the legacy stand-in's record: redacted capture records the composed walk as the engine's redaction
 * reads it. Redis's switch removes tests/unit/db/redis/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { REDIS_REDACTION_READER } from "@/lib/db/providers/keyvalue/redis-sql-grammar";

describe("POST /api/db/keys/scan under governance", () => {
  test("Redis's command redaction withholds every argument of a key-scan page's statement", () => {
    const statements = ["SCAN 0 COUNT 500", "SCAN 17 MATCH secret:customer-42:* COUNT 500"].map((text) =>
      REDIS_REDACTION_READER(text),
    );
    expect(statements).toEqual(["SCAN ? ? ?", "SCAN ? ? ? ? ?"]);
    expect(JSON.stringify(statements)).not.toContain("customer-42");
  });
});
