/**
 * rediscli's confirmation reader, the package's own (`reader: "package-function"`): Studio calls it on its server with
 * the statement alone. It does not decide alone, so Studio's SQL keyword reading stays in front of it.
 *
 * It is the legacy gate's reading, Redis's row of Studio's confirmation vocabulary served as a package's reader (the
 * rule of Studio's `fromLegacyRow`, tests/helpers/planted-confirmation-readers.ts): the row's refusal first, then
 * `unreadable` where the row's reader answers none, else the names it answers that the language declares, in its
 * order, once each. tests/fixtures/confirmation/legacy-verdicts.json holds the legacy row's reading of the corpus of
 * Studio's tests/unit/db/redis/package-confirmation-parity.test.ts at ee6a8a52f (one command of each of Redis's
 * operations, the Redis rows of the shared gate tests and the inputs of Redis's redaction vectors, a vector's input
 * named by the vector in tests/fixtures/redaction-vectors.json), written once by a tool from Studio's row: its
 * declared operations, its `decidesAlone`, and per text its refusal and its named operations, or `unreadable`.
 *
 * The first describe is the Redis row of the case table of Studio's tests/api/db/statement-analyze.test.ts at the same
 * commit, moved into Studio's tests/unit/db/redis/confirmation.test.ts before the move; the range the analysis answers
 * is Studio's to read, so this file holds the sentence.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type ConfirmationReading } from "@libredb/provider-sdk/calls";
import { redisRefusal } from "../../src/command-text";
import { REDIS_CONFIRMATION, redisConfirmation } from "../../src/confirmation";
import verdicts from "../fixtures/confirmation/legacy-verdicts.json" with { type: "json" };
import redaction from "../fixtures/redaction-vectors.json" with { type: "json" };

const SLOT = "/statementLanguageData/confirmation/function";

const REDIS_SECOND_COMMAND =
  'Line 2 holds a second command, which begins with "DEL": each line is one Redis command, and Studio runs one command per run. Select the line to run it, and the editor sends the selection. A command continues onto the next line only inside a quoted argument or an unfinished JSON command.';

/** Each reading of the fixture with the text it was read from, a vector's input read from the vectors. */
const READINGS = verdicts.readings.map((reading) => {
  if ("text" in reading && typeof reading.text === "string") return { ...reading, text: reading.text };
  const vector = redaction.vectors.find(({ name }) => "vector" in reading && name === reading.vector);
  if (vector === undefined) throw new Error(`The fixture names a vector the vectors lack: ${JSON.stringify(reading)}`);
  return { ...reading, text: vector.input };
});

/**
 * Second commands whose first word holds a character no confirmation sentence may show, each with the column the word
 * starts at: a format character (a bidi override, a zero width space, a soft hyphen), a C1 control, DEL and a C0
 * control, which the legacy sentence shows as a JSON escape. Each character is written as an escape.
 */
const UNSHOWABLE_WORDS: readonly (readonly [string, number])[] = [
  ["GET a\nDE\u202eL b", 1],
  ["GET a\n  DE\u200bL b", 3],
  ["GET a\nFLUSH\u00adALL", 1],
  ["GET a\n\tDEL\u0085 b", 2],
  ["GET a\nDEL\u009f b", 1],
  ["GET a\nDEL\u007f b", 1],
  ["GET a\nD\u0001EL b", 1],
];

/** The console's refusal of `text`, which the case reads as refused. */
function refusalOf(text: string): string {
  const refusal = redisRefusal(text);
  if (refusal === undefined) throw new Error(`${JSON.stringify(text)} is not refused`);
  return refusal;
}

describe("POST /api/db/statement/analyze under governance, on the connections granted to the caller", () => {
  test("C3: a second Redis command is refused by Redis's confirmation reader in its own sentence, with the whole text as its range", () => {
    expect(redisConfirmation("GET a\nDEL b")).toEqual({ kind: "refusal", sentence: REDIS_SECOND_COMMAND });
  });
});

describe("the confirmation reader", () => {
  test("the confirmation part is the legacy row's: Redis's operations, not deciding alone and bounding no text", () => {
    expect({ ...REDIS_CONFIRMATION }).toEqual({
      operations: verdicts.operations,
      decidesAlone: verdicts.decidesAlone as false,
      safetyAnalysis: true,
      maxTextBytes: null,
    });
    expect(REDIS_CONFIRMATION.decidesAlone).toBe(false);
    expect(REDIS_CONFIRMATION.operations.length).toBeGreaterThanOrEqual(75);
  });

  test("every corpus text gets the legacy row's refusal, or its named operations among the declared ones", () => {
    expect(READINGS).toHaveLength(104);
    for (const reading of READINGS) {
      const expected: ConfirmationReading =
        reading.refusal !== null
          ? { kind: "refusal", sentence: reading.refusal }
          : reading.named === "unreadable"
            ? { kind: "unreadable" }
            : { kind: "operations", operations: reading.named as string[] };
      expect({ text: reading.text, reading: redisConfirmation(reading.text) }).toEqual({
        text: reading.text,
        reading: expected,
      });
    }
    // Vacuity: some texts are refused, some unreadable, and every declared operation is named by its own command.
    expect(READINGS.filter(({ refusal }) => refusal !== null).length).toBeGreaterThan(0);
    expect(READINGS.filter(({ named }) => named === "unreadable").length).toBeGreaterThan(0);
    for (const operation of REDIS_CONFIRMATION.operations) {
      expect(redisConfirmation(`${operation} k`)).toEqual({ kind: "operations", operations: [operation] });
    }
    expect(redisConfirmation("GET a\nDEL b")).toMatchObject({ kind: "refusal" });
    expect((redisConfirmation("GET a\nDEL b") as { sentence: string }).sentence).toStartWith(
      "Line 2 holds a second command",
    );
  });

  test("a refusal quoting a word with a format, separator or control character names the word by its place, and passes the SDK's answer check", () => {
    for (const [text, column] of UNSHOWABLE_WORDS) {
      const reading = redisConfirmation(text);
      expect({ text, reading }).toEqual({
        text,
        reading: {
          kind: "refusal",
          sentence: `Line 2 holds a second command, which begins with the word at column ${column}: each line is one Redis command, and Studio runs one command per run. Select the line to run it, and the editor sends the selection. A command continues onto the next line only inside a quoted argument or an unfinished JSON command.`,
        },
      });
      expect(checkFunctionAnswer(SLOT, reading, [text])).toEqual({ kind: "read", answer: reading });
      // The console's own refusal keeps the word as the legacy reading quoted it.
      expect(redisRefusal(text)).not.toBe((reading as { sentence: string }).sentence);
    }
    // The legacy sentence of a format character, a C1 control or DEL is one the SDK refuses, which would ask instead.
    for (const [text] of UNSHOWABLE_WORDS.slice(0, 6)) {
      expect(checkFunctionAnswer(SLOT, { kind: "refusal", sentence: refusalOf(text) }, [text]).kind).toBe("refused");
    }
    // A printable word keeps the legacy sentence byte for byte, and a refused quote quotes no word of the text.
    expect(redisConfirmation("GET a\nDEL b")).toEqual({ kind: "refusal", sentence: refusalOf("GET a\nDEL b") });
    const quote = "SET k \u202e'x";
    expect(redisConfirmation(quote)).toEqual({ kind: "refusal", sentence: refusalOf(quote) });
  });

  test("every answer passes the SDK's answer check at the confirmation slot", () => {
    const texts = [...READINGS.map(({ text }) => text), ...UNSHOWABLE_WORDS.map(([text]) => text)];
    const refused = texts.flatMap((text) => {
      const held = checkFunctionAnswer(SLOT, redisConfirmation(text), [text]);
      return held.kind === "read" ? [] : [{ text, refusal: held.refusal }];
    });
    expect(refused).toEqual([]);
  });
});
