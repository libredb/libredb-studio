/**
 * The read roots core hands a provider package's open (src/lib/db/read-roots.ts): the form rule of a read roots list,
 * and the one rule that decides, from the engine's grant, the session's policy and the connection's own member,
 * whether an open is handed the roots, handed none, or refused.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { READ_ROOT_MAX_CHARACTERS, READ_ROOTS_MAX } from "@libredb/provider-sdk/calls";
import { READ_ROOTS_REQUIRED_SENTENCE } from "@/lib/db/compatibility";
import { DatabaseConfigError, StudioProfileRefusal } from "@/lib/db/errors";
import { handedReadRoots, readRootsShapeRefusal } from "@/lib/db/read-roots";

const UNDER_GRANT = { grants: { readRootsRequired: true } } as const;
const NO_GRANT = { grants: { readRootsRequired: false } } as const;
const STATEMENTS = { readOnly: true, sendsStatements: true } as const;
const METADATA = { readOnly: true } as const;

/** Every value a read roots member may hold that is not a well-formed list, each holding a generated marker. */
function malformed(marker: string): readonly (readonly [string, unknown])[] {
  return [
    ["null", null],
    ["a text", marker],
    ["a number", 1],
    ["an object", { root: marker }],
    ["an empty list", []],
    ["a list holding a non-text", [marker, 1]],
    ["a list holding an empty text", [marker, ""]],
    ["a list holding only white space", [marker, " \t\n"]],
    ["a list over the bound", Array.from({ length: READ_ROOTS_MAX + 1 }, (_, index) => `${marker}${index}`)],
    ["a root over the bound", [marker.padEnd(READ_ROOT_MAX_CHARACTERS + 1, "x")]],
  ];
}

/** A connection whose read roots member throws when read, so a case shows the rule never read it. */
function unreadRoots(): { readonly agentReadRoots?: unknown } {
  return Object.defineProperty({}, "agentReadRoots", {
    enumerable: true,
    get() {
      throw new Error("the read roots were read");
    },
  });
}

/** The error `run` throws, or a failure where it throws none. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal, and nothing was thrown");
}

describe("control 3.39: the read roots core hands a package's open", () => {
  test("a read roots list is a list of 1 to the bound of texts that are not blank, each within the bound, and every other value is refused by the field's name, never by a value", () => {
    const marker = randomUUID();
    const most = Array.from({ length: READ_ROOTS_MAX }, (_, index) =>
      `${index}${marker}`.padEnd(READ_ROOT_MAX_CHARACTERS, "x"),
    );

    expect(readRootsShapeRefusal([marker])).toBeNull();
    expect(readRootsShapeRefusal(most)).toBeNull();
    expect(handedReadRoots(UNDER_GRANT, { agentReadRoots: most }, STATEMENTS)).toEqual(most);
    for (const [label, value] of malformed(marker)) {
      const sentence = readRootsShapeRefusal(value);
      expect({ label, sentence }).toEqual({ label, sentence: expect.stringContaining("agentReadRoots") });
      expect(sentence).not.toContain(marker);
      for (const execution of [STATEMENTS, METADATA]) {
        const error = thrown(() => handedReadRoots(UNDER_GRANT, { agentReadRoots: value }, execution));
        expect(error).toBeInstanceOf(DatabaseConfigError);
        expect({ label, outcome: (error as DatabaseConfigError).outcome }).toEqual({ label, outcome: "not-sent" });
        expect((error as Error).message).toContain(sentence as string);
        expect((error as Error).message).not.toContain(marker);
      }
    }
  });

  test("an engine whose grant reads no read roots, and a session that is not read-only, are handed none and the record's value is never read", () => {
    for (const execution of [{}, { readOnly: false }, { sendsStatements: true }, METADATA, STATEMENTS]) {
      expect(handedReadRoots(NO_GRANT, unreadRoots(), execution)).toBeUndefined();
    }
    for (const execution of [{}, { readOnly: false }, { readOnly: false, sendsStatements: true }]) {
      expect(handedReadRoots(UNDER_GRANT, unreadRoots(), execution)).toBeUndefined();
    }
  });

  test("a read-only session that is sent statements is refused without read roots, and a read-only session that is sent none is handed none", () => {
    const error = thrown(() => handedReadRoots(UNDER_GRANT, {}, STATEMENTS));

    expect(error).toBeInstanceOf(StudioProfileRefusal);
    expect((error as StudioProfileRefusal).reasonCode).toBe("READ_ROOTS_REQUIRED");
    expect((error as StudioProfileRefusal).message).toBe(READ_ROOTS_REQUIRED_SENTENCE);
    expect((error as StudioProfileRefusal).outcome).toBe("not-sent");
    expect(handedReadRoots(UNDER_GRANT, {}, METADATA)).toBeUndefined();
    expect(
      handedReadRoots(UNDER_GRANT, { agentReadRoots: undefined }, { readOnly: true, sendsStatements: false }),
    ).toBe(undefined);
  });

  test("the list handed is a frozen copy of the record's", () => {
    const roots = [randomUUID(), randomUUID()];

    for (const execution of [STATEMENTS, METADATA]) {
      const handed = handedReadRoots(UNDER_GRANT, { agentReadRoots: roots }, execution);
      expect(handed).toEqual(roots);
      expect(handed).not.toBe(roots);
      expect(Object.isFrozen(handed)).toBe(true);
    }
    expect(Object.isFrozen(roots)).toBe(false);
  });
});
