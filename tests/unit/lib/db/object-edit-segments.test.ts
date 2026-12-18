import { describe, expect, test } from "bun:test";
import { providerRanges } from "@/lib/db/object-edit";
import type { ObjectEditStep } from "@/lib/db/types";

/** The PostgreSQL guard prefix, at EXACTLY the measured length of 40 characters. */
const PG_PREFIX = "DO $libredb$ BEGIN NULL; END $libredb$;\n";

const PG_USER_TEXT = "CREATE OR REPLACE FUNCTION app.f() RETURNS int LANGUAGE sql AS $$\n  SELECT 1\n$$;";

const PG_STEP: ObjectEditStep = {
  text: `${PG_PREFIX}${PG_USER_TEXT}`,
  language: "pgsql",
  segments: [
    { from: "provider", text: PG_PREFIX },
    { from: "user", start: 0, end: PG_USER_TEXT.length },
  ],
};

/** Trino 476: ` OR REPLACE` is spliced after the first token, which ends at offset 6. */
const TRINO_USER_TEXT = "CREATE FUNCTION memory.app.plus_one(x bigint)\n  RETURNS bigint\n  RETURN x + 1";

const TRINO_STEP: ObjectEditStep = {
  text: `${TRINO_USER_TEXT.slice(0, 6)} OR REPLACE${TRINO_USER_TEXT.slice(6)}`,
  language: "sql",
  segments: [
    { from: "user", start: 0, end: 6 },
    { from: "provider", text: " OR REPLACE" },
    { from: "user", start: 6, end: TRINO_USER_TEXT.length },
  ],
};

/**
 * Redis 8.10.0: no splice at all, so the payload is one user segment and the map is the identity.
 *
 * `end` is `REDIS_TEXT.length` and never a literal: the only safe spelling of an offset into a
 * literal is an expression over that literal.
 */
const REDIS_TEXT = "#!lua name=libredb_probe\nredis.register_function('libredb_ping', function() return 'pong' end)";

const REDIS_STEP: ObjectEditStep = {
  text: REDIS_TEXT,
  language: "lua",
  segments: [{ from: "user", start: 0, end: REDIS_TEXT.length }],
};

describe("providerRanges", () => {
  test("names the ranges of the SENT text the provider wrote, for the preview's decoration", () => {
    expect(providerRanges(PG_STEP)).toEqual([{ start: 0, end: PG_PREFIX.length }]);
    expect(providerRanges(TRINO_STEP)).toEqual([{ start: 6, end: 17 }]);
    expect(providerRanges(REDIS_STEP)).toEqual([]);
  });
});
