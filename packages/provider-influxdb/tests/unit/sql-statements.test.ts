/**
 * The statements Studio writes for `influxdb3` from the SQL statement facts the manifest states (InfluxDB spec 6.6,
 * R41): the windowed preview of a tree click, Generate Query's text and the Count, each composed by the forms the
 * SDK documents for the stated facts (tests/helpers/sql-statements.ts), equal to the text the legacy provider's
 * capabilities wrote and passed by the package's read policy, so a text Studio writes is never refused before it is
 * sent.
 *
 * The legacy texts are the expectations of the legacy InfluxDB 3 provider's tests at the parent of the move
 * (tests/unit/db/influxdb/sql-provider.test.ts at 177f9e83a, "spec 6.6" and "R41"), written here as they were. That
 * Studio's generators write these forms from a package engine's stated facts is Studio's own test
 * (tests/unit/lib/query-generators-from-entry.test.ts).
 */
import { describe, expect, test } from "bun:test";
import { evaluateInfluxSql } from "../../src/sql-policy";
import { loadInfluxCapture } from "../helpers/fixtures";
import { quotedName, windowedGenerateQuery, windowedPreview } from "../helpers/sql-statements";

/** The legacy provider's preview of `home`. */
const LEGACY_PREVIEW =
  "-- Newest rows of the last hour. No row means no row is newer: widen INTERVAL '1 hour' below.\n" +
  'SELECT * FROM "home" WHERE "time" >= now() - INTERVAL \'1 hour\' ORDER BY "time" DESC';

describe("the statements Studio writes from InfluxDB 3's SQL statement facts", () => {
  test("spec 6.6: the stated window writes the legacy preview and Generate Query text exactly, with no LIMIT", () => {
    expect(windowedPreview("home")).toBe(LEGACY_PREVIEW);
    // The legacy test's columns were time, room (a tag) and temp (a float): the value column is temp.
    expect(windowedGenerateQuery("home", "temp")).toBe(
      `${LEGACY_PREVIEW}\n` +
        "-- A wider window: WHERE \"time\" >= now() - INTERVAL '1 day'\n" +
        '-- One row per minute: SELECT date_bin(INTERVAL \'1 minute\', "time") AS minute, avg("temp") FROM "home" WHERE "time" >= now() - INTERVAL \'1 hour\' GROUP BY 1 ORDER BY 1\n' +
        "-- Timestamps are UTC with no zone suffix; time AT TIME ZONE 'UTC' shows a Z.",
    );
    expect(windowedPreview("home")).not.toMatch(/\bLIMIT\b/);
    expect(windowedPreview("home")).not.toEndWith(";");
    // The text the sql-preview-home capture ran is this preview with Studio's LIMIT 50 appended.
    const ran = (loadInfluxCapture("3.12.0-core", "sql-preview-home").request.body as { q: string }).q;
    expect(ran).toBe(`${LEGACY_PREVIEW} LIMIT 50`);
    expect(evaluateInfluxSql(windowedPreview("home")).allowed).toBe(true);
    expect(evaluateInfluxSql(windowedGenerateQuery("home", "temp")).allowed).toBe(true);
  });

  test("R41: double-always quotes every name, so the Count of a$b and the preview of a hostile name pass the policy", () => {
    expect(quotedName("time")).toBe('"time"');
    expect(quotedName("home")).toBe('"home"');
    expect(quotedName('we"ird name;x')).toBe('"we""ird name;x"');
    // The legacy Count of a$b: Studio's Count form over the quoted name, with no terminator.
    const count = `SELECT COUNT(*) AS row_count\nFROM ${quotedName("a$b")}`;
    expect(count).toBe('SELECT COUNT(*) AS row_count\nFROM "a$b"');
    expect(evaluateInfluxSql(count).allowed).toBe(true);
    // A bare a$b is refused, which is why every name is quoted.
    expect(evaluateInfluxSql("SELECT COUNT(*) AS row_count\nFROM a$b").allowed).toBe(false);
    for (const table of ['we"ird name;x', "a$b", "CPU", "edge cases,m"]) {
      expect(evaluateInfluxSql(windowedPreview(table)).allowed).toBe(true);
      expect(evaluateInfluxSql(windowedGenerateQuery(table, "v")).allowed).toBe(true);
    }
  });
});
