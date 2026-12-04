/**
 * Redis's command redaction reader, the `redactionReader` the package's function table exports at
 * `/sqlText/redaction/reader`: what the query event log keeps of a statement under `redacted`, the name of the one
 * command a run sends and a `?` for each of its arguments.
 *
 * tests/fixtures/redaction-vectors.json is Studio's tests/fixtures/redis/redaction-vectors.json at ee6a8a52f, Redis's
 * 13 vectors, but its description's last sentence, which named Studio's copy leaving at the switch. The describe
 * "redactStatement" holds the titles of Studio's tests/unit/db/redis/redact.test.ts at that commit that read the
 * reader. Studio's `redactRecordStatement` calls the reader and then masks the userinfo of a URI in each word of what
 * it kept, so the one vector of the `uri` form, a URI pasted as the command, reads the reader's answer here, the URI
 * upper-cased as the command's name, which Studio masks; that file's describe "maskCredentials" is Studio's masking,
 * which reads no reader.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import { redactRedisCommand } from "../../src/redaction";
import redaction from "../fixtures/redaction-vectors.json" with { type: "json" };

const SLOT = "/sqlText/redaction/reader";

interface RedactionVector {
  readonly name: string;
  readonly engine: string;
  readonly form: string;
  readonly input: string;
  readonly statement: string;
  readonly statement_fingerprint: string;
}

const VECTORS: readonly RedactionVector[] = redaction.vectors;

/** The vectors whose statement is the reader's answer as it is, every vector but the URI Studio masks. */
const READ_VECTORS = VECTORS.filter(({ form }) => form !== "uri");

/** The SHA-256 of `statement`'s UTF-8 bytes in lowercase hex, the fingerprint Studio keeps beside it. */
function fingerprint(statement: string): string {
  return createHash("sha256").update(statement, "utf8").digest("hex");
}

describe("redactStatement", () => {
  test("every redaction vector produces its redacted text and fingerprint", () => {
    const produced = READ_VECTORS.map((vector) => {
      const statement = redactRedisCommand(vector.input);
      return { name: vector.name, statement, statement_fingerprint: fingerprint(statement) };
    });
    const pinned = READ_VECTORS.map((vector) => ({
      name: vector.name,
      statement: vector.statement,
      statement_fingerprint: vector.statement_fingerprint,
    }));
    expect(produced).toEqual(pinned);
    // The URI pasted as the command is one word, the command's name, upper-cased; Studio masks its userinfo after.
    const [uri] = VECTORS.filter(({ form }) => form === "uri");
    if (uri === undefined) throw new Error("The vectors hold no URI");
    expect(redactRedisCommand(uri.input)).toBe(uri.input.toUpperCase());
    expect(uri.statement).toBe("REDIS://[REDACTED]@CACHE:6379");
  });

  test("each pinned fingerprint is the lowercase hex SHA-256 of its statement", () => {
    for (const vector of VECTORS) {
      expect(vector.statement_fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(vector.statement_fingerprint).toBe(fingerprint(vector.statement));
    }
  });

  test("Redis's vectors hold its commands", () => {
    expect(VECTORS).toHaveLength(13);
    expect(VECTORS.filter((vector) => vector.engine !== "redis")).toEqual([]);
  });
});

describe("Redis's command redaction reader", () => {
  test("Redis's reader keeps every vector's statement and fingerprint", () => {
    // Read as Studio's host reads the function at its slot: each answer held to the kept statement's form, and kept.
    for (const vector of READ_VECTORS) {
      const held = checkFunctionAnswer(SLOT, redactRedisCommand(vector.input), [vector.input]);
      expect({ name: vector.name, held }).toEqual({
        name: vector.name,
        held: { kind: "read", answer: vector.statement },
      });
      expect(fingerprint(vector.statement)).toBe(vector.statement_fingerprint);
    }
    // Vacuity: most vectors keep a command, and the others keep nothing.
    expect(READ_VECTORS.filter(({ statement }) => statement !== "?").length).toBe(5);
    expect(READ_VECTORS.filter(({ statement }) => statement === "?").length).toBe(7);
  });

  test("a failed or refused text keeps nothing of the statement", () => {
    // A text that sends nothing, a second command, an unclosed quote and a JSON command the console would refuse each
    // keep `?`, whatever they hold.
    for (const text of [
      "",
      "   ",
      "# only a comment",
      "GET a\nGET b",
      'SET k "open',
      "{",
      '{"command": "", "args": []}',
      '{"command": "GET", "args": {"a": 1}}',
      '{"command": ["GET"]}',
    ]) {
      expect({ text, kept: redactRedisCommand(text) }).toEqual({ text, kept: "?" });
    }
    // A command keeps its name and no argument, in the case the console sends it.
    expect(redactRedisCommand("hget user:1 email")).toBe("HGET ? ?");
    expect(redactRedisCommand('{"command": "get", "args": ["k"]}')).toBe("GET ?");
  });
});
