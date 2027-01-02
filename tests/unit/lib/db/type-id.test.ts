/**
 * The refusal of a connection's `type` that names no served engine (FND-1). A stored or submitted record may carry any
 * value there, so a type the server's catalog serves no record of is refused by name.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseConfigError, UnknownProviderError } from "@/lib/db/errors";
import { quoteTypeId, typeIdRefusal, unknownTypeSentence } from "@/lib/db/type-id";
import {
  ABSENT_TYPE_SENTENCE,
  MALFORMED_TYPE_SENTENCE,
  notInUseTypeSentence,
  UNTYPED_CAPABILITIES_SENTENCE,
} from "@/lib/db/type-id-sentences";

describe("typeIdRefusal", () => {
  test.each(["acmefoo", "Postgres", " postgres", "postgres "])(
    "a string that is not exactly a type id is unknown: %p",
    (value) => {
      expect(typeIdRefusal(value)).toEqual({
        reason: "unknown",
        typeId: value,
        sentence: unknownTypeSentence(value),
      });
    },
  );

  test.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])(
    "a prototype key is unknown: %p",
    (value) => {
      expect(typeIdRefusal(value)).toEqual({ reason: "unknown", typeId: value, sentence: unknownTypeSentence(value) });
    },
  );

  // Each value in a one-element row: test.each spreads an array row into arguments, which would turn `[]` and
  // `["postgres"]` into something else.
  test.each([[undefined], [null], [""]] as const)("a missing, empty or null type is absent: %p", (value: unknown) => {
    expect(typeIdRefusal(value)).toEqual({ reason: "absent", sentence: ABSENT_TYPE_SENTENCE });
  });

  test.each([[5], [true], [{}], [[]], [["postgres"]], [{ id: "postgres" }]] as const)(
    "a type that is not text is malformed: %p",
    (value: unknown) => {
      expect(typeIdRefusal(value)).toEqual({ reason: "malformed", sentence: MALFORMED_TYPE_SENTENCE });
    },
  );

  test("the malformed sentence repeats no part of the value", () => {
    const refusal = typeIdRefusal({ secret: "CANARY-7f3a" });
    expect(refusal?.reason).toBe("malformed");
    expect(refusal?.sentence).not.toContain("CANARY");
    expect(MALFORMED_TYPE_SENTENCE).toBe(
      "This connection's type is not text, so it is not a type id, and no provider in this LibreDB Studio can open it.",
    );
  });

  test("the sentence of an engine not in use names it and who can add it", () => {
    expect(notInUseTypeSentence("Apache Kafka")).toBe(
      "Apache Kafka is on this server and not in use. An administrator can add it.",
    );
  });

  test("the unknown sentence quotes the type id as given", () => {
    expect(unknownTypeSentence("acmefoo")).toBe(
      'No provider for the connection type "acmefoo" is installed in this LibreDB Studio.',
    );
    expect(ABSENT_TYPE_SENTENCE).toBe(
      "This connection names no type, so no provider in this LibreDB Studio can open it.",
    );
  });

  test("the sentence escapes a control character", () => {
    const refusal = typeIdRefusal("a\nb");
    expect(refusal?.sentence).toContain('"a\\nb"');
    expect(refusal?.sentence).not.toContain("\n");
  });

  // JSON.stringify escapes only U+0000 to U+001F, the quote and the backslash; these code points would otherwise reach
  // the sentence raw: C1 controls, the Unicode line and paragraph separators, and the bidirectional controls, the
  // Arabic letter mark and the left-to-right and right-to-left marks included.
  test.each([
    ["\u0085", "\\u0085"],
    ["\u0080", "\\u0080"],
    ["\u009b", "\\u009b"],
    ["\u009f", "\\u009f"],
    ["\u061c", "\\u061c"],
    ["\u200e", "\\u200e"],
    ["\u200f", "\\u200f"],
    ["\u2028", "\\u2028"],
    ["\u2029", "\\u2029"],
    ["\u202a", "\\u202a"],
    ["\u202e", "\\u202e"],
    ["\u2066", "\\u2066"],
    ["\u2069", "\\u2069"],
  ])("the sentence escapes %j", (codePoint, escaped) => {
    const refusal = typeIdRefusal(`a${codePoint}b`);
    expect(refusal?.sentence).toContain(`"a${escaped}b"`);
    expect(refusal?.sentence).not.toContain(codePoint);
    // The error keeps the value as given.
    expect(refusal?.reason === "unknown" ? refusal.typeId : undefined).toBe(`a${codePoint}b`);
  });

  test("quoteTypeId is the quoted form the sentence carries", () => {
    expect(quoteTypeId("acmefoo")).toBe('"acmefoo"');
    expect(quoteTypeId("a\u202eb\n")).toBe('"a\\u202eb\\n"');
    expect(unknownTypeSentence("a\u2028b")).toContain(quoteTypeId("a\u2028b"));
  });
});

describe("UnknownProviderError of a type id refusal", () => {
  test("carries an unknown refusal", () => {
    const thrown: unknown = new UnknownProviderError(typeIdRefusal("acmefoo"));
    expect(thrown).toBeInstanceOf(UnknownProviderError);
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    const error = thrown as UnknownProviderError;
    expect(error.reason).toBe("unknown");
    expect(error.typeId).toBe("acmefoo");
    expect(error.message).toBe(unknownTypeSentence("acmefoo"));
  });

  test("carries an absent refusal with no type id", () => {
    const error = new UnknownProviderError(typeIdRefusal(undefined));
    expect(error.reason).toBe("absent");
    expect(error.typeId).toBeUndefined();
    expect(error.message).toBe(ABSENT_TYPE_SENTENCE);
  });

  test("carries a malformed refusal", () => {
    const error = new UnknownProviderError(typeIdRefusal(5));
    expect(error.reason).toBe("malformed");
    expect(error.typeId).toBeUndefined();
    expect(error.message).toBe(MALFORMED_TYPE_SENTENCE);
    expect(error.code).toBe("PROVIDER_UNKNOWN");
  });
});

describe("UNTYPED_CAPABILITIES_SENTENCE", () => {
  test("says the call needs the connection's type beside its capabilities", () => {
    expect(UNTYPED_CAPABILITIES_SENTENCE).toBe(
      "This connection's capabilities were handed over without its type, and the call needs the connection's type (databaseType) to write for its engine.",
    );
  });
});
