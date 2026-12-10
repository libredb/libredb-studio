/**
 * libSQL's Hrana transport accepts back exactly the 64-bit integers its reads hand out.
 *
 * The rule is `isSQLiteInt64Digits` in the package's own copy (src/int64.ts), the copy of the rule Studio's SQLite
 * driver states (decision D4 of the move). Ported by title from Studio's legacy suite (tests/unit/db/libsql/int64-bind.test.ts
 * at the parent of the move), whose two shape tables are kept verbatim: the transport's surface is a request on the
 * wire, which carries `{ type: "integer" }` because Hrana has no integers of its own, and the rule's own table is run
 * against the copy too, so the copy and the wire answer the same 28 inputs as Studio's rule does.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { LibSQLHranaTransport } from "../../src/hrana-transport";
import { isSQLiteInt64Digits } from "../../src/int64";
import { type HranaServer, result, startHranaServer } from "../helpers/hrana-server";

/** A value the read can print as digits, so the bind must send it back as an integer. */
const CONVERTED: [label: string, digits: string][] = [
  ["2^53 exactly, the first value the read prints as digits", "9007199254740992"],
  ["the classic past-2^53 key", "9007199254740993"],
  ["its negative", "-9007199254740993"],
  ["2^53 negated", "-9007199254740992"],
  ["a wide but ordinary 19-digit key", "1234567890123456789"],
  ["INT64's maximum", "9223372036854775807"],
  ["INT64's minimum", "-9223372036854775808"],
];

/**
 * A value that must stay TEXT. Each is either a shape the read cannot print, or one
 * it prints as a NUMBER rather than digits - in both cases the string reaching the
 * bind is the caller's own text and converting it would break a textual key.
 */
const STAYS_TEXT: [label: string, value: string][] = [
  ["inside the safe range, where the read prints a number", "9007199254740991"],
  ["the safe range's negative edge", "-9007199254740991"],
  ["a small integer's digits", "7"],
  ["zero", "0"],
  ["a single leading zero", "007"],
  ["many leading zeros", "0009007199254740993"],
  ["a leading plus", "+9007199254740993"],
  ["a signed value with leading zeros", "-0009007199254740993"],
  ["leading whitespace", " 9007199254740993"],
  ["trailing whitespace", "9007199254740993 "],
  ["the empty string", ""],
  ["a lone minus", "-"],
  ["a trailing .0", "9007199254740993.0"],
  ["exponent form", "9e15"],
  ["exponent form spelled out in full", "9.007199254740993e15"],
  ["hexadecimal", "0x1fffffffffffff1"],
  ["digits with a tail", "9007199254740993x"],
  ["one past INT64's maximum", "9223372036854775808"],
  ["one past INT64's minimum", "-9223372036854775809"],
  ["twenty digits", "12345678901234567890"],
  ["far wider than 64 bits", "99999999999999999999"],
];

let server: HranaServer;
let transport: LibSQLHranaTransport;

beforeAll(async () => {
  server = await startHranaServer(() => result([], [], { affected_row_count: 1 }));
  transport = new LibSQLHranaTransport({
    host: "127.0.0.1",
    port: server.port,
    secure: false,
    identity: "127.0.0.1",
    lookup: () => dnsLookup as unknown as LookupFunction,
  });
});

afterAll(async () => {
  transport.close();
  await server.close();
});

/** One parameter bound through the real transport, and the wire value it produced. */
async function boundThroughHrana(value: string): Promise<Record<string, unknown> | undefined> {
  await transport.execute("UPDATE t SET a = 1 WHERE id = ?", { params: [value], signal: AbortSignal.timeout(10_000) });
  const body = JSON.parse(server.received.at(-1)?.body ?? "{}") as {
    requests?: { stmt?: { args?: Record<string, unknown>[] } }[];
  };
  return body.requests?.[0]?.stmt?.args?.[0];
}

describe("the transport binds back exactly the digits a read hands out", () => {
  test.each(CONVERTED)("%s (%s) binds as an integer", async (_label, digits) => {
    expect(isSQLiteInt64Digits(digits)).toBe(true);
    expect(await boundThroughHrana(digits)).toEqual({ type: "integer", value: digits });
  });

  test.each(STAYS_TEXT)("%s (%j) stays text", async (_label, value) => {
    expect(isSQLiteInt64Digits(value)).toBe(false);
    expect(await boundThroughHrana(value)).toEqual({ type: "text", value });
  });
});

test("hrana-transport.ts reads the rule from the package's copy", () => {
  const source = readFileSync(`${import.meta.dir}/../../src/hrana-transport.ts`, "utf8");
  expect(source).toContain('import { isSQLiteInt64Digits } from "./int64";');
  expect(source).toContain("isSQLiteInt64Digits(param)");
});
