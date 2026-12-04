/**
 * InfluxDB's and InfluxDB 3's literal quoting: describe "quoteLiteral" > "escapes with a backslash for InfluxQL and
 * doubles the quote for InfluxDB 3's SQL", moved out of the shared test tests/unit/sql/values.test.ts with its title,
 * describe path, inputs, assertions and comments kept. The rules over every engine's literal stay in that file on its
 * other engines' titles. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import { quoteLiteral } from "@/lib/sql/values";

describe("quoteLiteral", () => {
  test("escapes with a backslash for InfluxQL and doubles the quote for InfluxDB 3's SQL", () => {
    // Measured on InfluxDB 1.13.1: `... WHERE room = 'it\'s'` parses and `'it''s'` does not, so the
    // quote and the backslash are both spelled with a backslash.
    expect(quoteLiteral("it's", "influxdb")).toBe("'it\\'s'");
    expect(quoteLiteral("a\\b", "influxdb")).toBe("'a\\\\b'");
    // Measured on InfluxDB 3.12.0: `SELECT 'a\b'` answers the three characters `a\b`, so a backslash is data.
    expect(quoteLiteral("a\\b", "influxdb3")).toBe("'a\\b'");
    expect(quoteLiteral("it's", "influxdb3")).toBe("'it''s'");
  });
});
