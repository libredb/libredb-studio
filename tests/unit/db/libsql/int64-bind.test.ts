/**
 * libSQL's Hrana transport accepts back exactly the 64-bit integers its reads hand out (#42, #44).
 *
 * The rule is `isSQLiteInt64Digits` in `src/lib/db/providers/sql/sqlite-int64.ts`, which the SQLite driver reads too;
 * the rule's own table, the SQLite driver's leg and the tree-wide guard that keeps the rule spelled once are
 * tests/unit/db/sqlite-int64.test.ts. Here the transport's surface is a request on the wire, which carries
 * `{ type: "integer" }` because Hrana has no integers of its own, so the same two shape tables are run through it, and
 * the transport is held to reading the rule from the module rather than from a copy a behaviour table cannot see.
 *
 * Only `globalThis.fetch` is replaced per test and restored afterwards, never `mock.module()`, which is process-wide in
 * bun.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { LibSQLHranaTransport } from "@/lib/db/providers/sql/libsql/hrana-transport";
import type { DatabaseConnection } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";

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

const originalFetch = globalThis.fetch;
let sent: string[] = [];

/** The `args` of the statement in the nth request, as Hrana encoded them. */
function sentArgs(index = 0): Record<string, unknown>[] {
  const body = JSON.parse(sent[index] ?? "{}") as {
    requests?: { stmt?: { args?: Record<string, unknown>[] } }[];
  };
  return body.requests?.[0]?.stmt?.args ?? [];
}

/** One parameter bound through the real transport, and the wire value it produced. */
async function boundThroughHrana(value: string): Promise<Record<string, unknown> | undefined> {
  const connection: DatabaseConnection = {
    id: "libsql-int64",
    name: "libSQL invariant probe",
    type: "libsql",
    host: "127.0.0.1",
    port: 18081,
    createdAt: new Date("2026-09-19T00:00:00.000Z"),
  };
  await new LibSQLHranaTransport(connection, ALLOWS_PRIVATE_HOSTS).execute("UPDATE t SET a = 1 WHERE id = ?", {
    params: [value],
  });
  return sentArgs(sent.length - 1)[0];
}

beforeEach(() => {
  sent = [];
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(String(init?.body));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          baton: null,
          base_url: null,
          results: [
            {
              type: "ok",
              response: {
                type: "execute",
                result: {
                  cols: [],
                  rows: [],
                  affected_row_count: 1,
                  last_insert_rowid: null,
                  rows_read: 0,
                  rows_written: 1,
                  query_duration_ms: 0.01,
                },
              },
            },
            { type: "ok", response: { type: "close" } },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("the transport binds back exactly the digits a read hands out", () => {
  test.each(CONVERTED)("%s (%s) binds as an integer", async (_label, digits) => {
    expect(await boundThroughHrana(digits)).toEqual({ type: "integer", value: digits });
  });

  test.each(STAYS_TEXT)("%s (%j) stays text", async (_label, value) => {
    expect(await boundThroughHrana(value)).toEqual({ type: "text", value });
  });
});

/**
 * The local name a source gives `isSQLiteInt64Digits` imported from the shared module, and whether it calls it, or
 * null when it does not import it.
 */
function importsThePredicate(source: string): { local: string; called: boolean } | null {
  const sourceFile = ts.createSourceFile("provider.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let local: string | null = null;
  const called = new Set<string>();

  const readImport = (node: ts.ImportDeclaration): void => {
    const bindings = node.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) return;
    if (!ts.isStringLiteral(node.moduleSpecifier) || !node.moduleSpecifier.text.endsWith("/sqlite-int64")) return;

    for (const element of bindings.elements) {
      if ((element.propertyName ?? element.name).text === "isSQLiteInt64Digits") local = element.name.text;
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) readImport(node);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) called.add(node.expression.text);
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return local === null ? null : { local, called: called.has(local) };
}

// A copy spelled some way the tree-wide guard cannot read would pass the tables above, so the transport has to read
// the rule from the module: replacing the call with anything at all is red.
test("hrana-transport.ts reads the rule from the module", () => {
  const source = readFileSync(
    `${import.meta.dir}/../../../../src/lib/db/providers/sql/libsql/hrana-transport.ts`,
    "utf8",
  );
  expect(importsThePredicate(source)).toEqual({ local: "isSQLiteInt64Digits", called: true });
});
