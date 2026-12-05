/**
 * MongoDB's command redaction reader, the `redactionReader` the package's function table exports at
 * `/sqlText/redaction/reader`: what the query event log keeps of a statement under `redacted`, the command's keys and
 * its top-level `collection`, `operation` and `database` names, every other value a `?`.
 *
 * tests/fixtures/redaction-vectors.json holds MongoDB's five vectors of Studio's
 * tests/fixtures/governance/redaction-vectors.json at 99045ca7a, which Studio's tests/unit/governance suites ran
 * through `redactStatement()` and so through the legacy reader (`MONGODB_REDACTION_READER`,
 * src/lib/db/providers/document/mongodb/sql-grammar.ts at that commit). The reader is the legacy one, ported verbatim.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import { redactMongoCommand } from "../../src/redaction";
import redaction from "../fixtures/redaction-vectors.json" with { type: "json" };

const SLOT = "/sqlText/redaction/reader";

/** The SHA-256 of `statement`'s UTF-8 bytes in lowercase hex, the fingerprint Studio keeps beside it. */
function fingerprint(statement: string): string {
  return createHash("sha256").update(statement, "utf8").digest("hex");
}

describe("MongoDB's command redaction reader", () => {
  test("every redaction vector produces its redacted text and fingerprint", () => {
    expect(redaction.vectors).toHaveLength(5);
    expect(redaction.vectors.filter((vector) => vector.engine !== "mongodb")).toEqual([]);
    for (const vector of redaction.vectors) {
      // Read as Studio's host reads the function at its slot: the answer held to the kept statement's form, and kept.
      const held = checkFunctionAnswer(SLOT, redactMongoCommand(vector.input), [vector.input]);
      expect({ name: vector.name, held }).toEqual({
        name: vector.name,
        held: { kind: "read", answer: vector.statement },
      });
      expect(fingerprint(vector.statement)).toBe(vector.statement_fingerprint);
    }
  });

  test("a document nested past any recursion depth is read by the reader's own stack", () => {
    // `JSON.parse` reads a document far deeper than a recursive walk could follow, so the walk keeps a stack of its
    // own: each level keeps its key and the innermost value becomes `?`.
    const depth = 20_000;
    const text = `{"collection":"c",${'"a":{'.repeat(depth)}"leaf":1${"}".repeat(depth)}}`;
    expect(redactMongoCommand(text)).toBe(`{"collection":"c",${'"a":{'.repeat(depth)}"leaf":?${"}".repeat(depth)}}`);
  });

  test("a name field keeps its value only as a top-level string", () => {
    expect(redactMongoCommand('{"database":"shop","collection":"orders","operation":"find"}')).toBe(
      '{"database":"shop","collection":"orders","operation":"find"}',
    );
    expect(redactMongoCommand('{"operation":["find"],"filter":{"database":"x"}}')).toBe(
      '{"operation":[?],"filter":{"database":?}}',
    );
    // A JSON value that is no document keeps nothing of its contents but its shape.
    expect(redactMongoCommand('["find", 1]')).toBe("[?,?]");
    expect(redactMongoCommand("  ")).toBe("?");
  });
});
