/**
 * oxiacli's confirmation reader, the package's own (`reader: "package-function"`): Studio calls it on its server with
 * the statement alone, and its answer is the gate's whole answer.
 *
 * It is the legacy gate's reading, Oxia's row of Studio's confirmation vocabulary (`refuse` and `read`, over the parser
 * the console runs with the gate's empty context): a command the parser accepts names no operation that asks, since
 * every command reads, and one it refuses is refused before anything is sent with the parser's sentence.
 * tests/fixtures/legacy-admission.json holds the legacy gate's reading of every corpus command (`gate`): the operations
 * `read` named, or the first 16 hex characters of the SHA-256 of the sentence `refuse` answered.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkFunctionAnswer, type ConfirmationReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import {
  composeStatementLanguageData,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { parseOxiaCommand } from "../../src/cli/commands";
import { OXIA_MAX_TEXT_BYTES } from "../../src/cli/constants";
import { oxiaConfirmation } from "../../src/confirmation";
import record from "../../src/index";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const SLOT = "/statementLanguageData/confirmation/function";

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

describe("the confirmation reader", () => {
  test("is the package's own function at the confirmation slot, and no operation asks", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "package-function",
      function: "oxiaConfirmation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: OXIA_MAX_TEXT_BYTES,
    });
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: SLOT,
      name: "oxiaConfirmation",
    });
    expect(record.functions?.oxia?.oxiaConfirmation).toBe(oxiaConfirmation);
  });

  test("answers the legacy gate's reading over the corpus: a command it reads names no operation, one it refuses gets its sentence", () => {
    expect(admission.gate).toHaveLength(corpus.length);
    const differing = corpus.flatMap((text, index) => {
      const legacy = admission.gate[index] as readonly unknown[];
      const reading = oxiaConfirmation(text);
      // The legacy gate's operations are the verbs `read` named, none of which its empty operation set asks about.
      const same =
        reading.kind === "operations"
          ? legacy[0] === 1 && reading.operations.length === 0
          : reading.kind === "refusal" && legacy[0] === 0 && legacy[1] === digest(reading.sentence);
      return same ? [] : [{ text, legacy, reading }];
    });
    // The texts whose refused word holds a character no sentence may show answer the same refusal with the word named
    // by its place, so the sentence differs from the legacy one there and nowhere else: nine texts of the corpus, each a
    // NUL the parser echoed in its unknown-command sentence.
    const placed = differing.filter(({ text, legacy, reading }) => {
      const parsed = parseOxiaCommand(text, {});
      return (
        legacy[0] === 0 &&
        reading.kind === "refusal" &&
        !parsed.ok &&
        reading.sentence !== parsed.refusal.message &&
        checkFunctionAnswer(SLOT, { kind: "refusal", sentence: parsed.refusal.message }, [text]).kind === "refused"
      );
    });
    expect(placed).toEqual(differing);
    expect(
      differing.map(({ text }) => parseOxiaCommand(text, {})).map((parsed) => !parsed.ok && parsed.refusal.code),
    ).toEqual(Array(9).fill("unknown-command"));
    expect(admission.gate.filter((row) => row[0] === 1).length).toBeGreaterThan(100);
    expect(admission.gate.filter((row) => row[0] === 0).length).toBeGreaterThan(100);
  });

  test("reads the command alone, with the gate's empty context: another address or namespace is the run's to refuse", () => {
    expect(oxiaConfirmation("get /a")).toEqual({ kind: "operations", operations: [] });
    expect(oxiaConfirmation("-n other get /a")).toEqual({ kind: "operations", operations: [] });
    expect(oxiaConfirmation("-a elsewhere:6648 list")).toEqual({ kind: "operations", operations: [] });
    expect(oxiaConfirmation("put /a b")).toMatchObject({ kind: "refusal" });
    expect(oxiaConfirmation("get __oxia/term")).toEqual({
      kind: "refusal",
      sentence: expect.stringContaining("Keys under __oxia/ are Oxia's own bookkeeping"),
    });
    expect(oxiaConfirmation("")).toMatchObject({ kind: "refusal" });
  });

  test("every answer passes the SDK's check at the confirmation slot", () => {
    const refused = corpus.flatMap((text) => {
      const reading: ConfirmationReading = oxiaConfirmation(text);
      const held = checkFunctionAnswer(SLOT, reading, [text]);
      return held.kind === "read" ? [] : [{ text, refusal: held.refusal }];
    });
    expect(refused).toEqual([]);
  });

  test("a refused word holding a character no sentence may show is named by its place, and the command is still refused", () => {
    // Each text reaches one of the two sites where the parser echoes the word it refuses; the sentence names the word by
    // its line and column instead, as the parser's own NUL sentence does, and the console's run keeps the parser's
    // sentence. A command the parser reads is still read, whatever its key holds.
    const placedCommand = (column: number): string =>
      `The word at line 1, column ${column} is not a command Studio runs on Oxia: it runs get, list (ls) and range-scan (scan).`;
    const cases: readonly (readonly [string, string])[] = [
      ["get\u0001x /a", placedCommand(1)],
      ["\u0001", placedCommand(1)],
      ["\u0085get", placedCommand(1)],
      ["get\u001fx /a", placedCommand(1)],
      ["get\u009fx /a", placedCommand(1)],
      ["ge\u200bt /a", placedCommand(1)],
      ["pu\u202et /a", placedCommand(1)],
      ["get\u2028x /a", placedCommand(1)],
      ["get\u2029 /a", placedCommand(1)],
      ["\u00adget", placedCommand(1)],
      ["oxia ad\u200bmin", placedCommand(6)],
      ["list --pre\u200bfix /a", "list takes no flag at line 1, column 6: it takes "],
      ["list -\u0001 /a", "list takes no flag at line 1, column 6: it takes "],
    ];
    for (const [text, sentence] of cases) {
      const reading = oxiaConfirmation(text);
      expect({ text, kind: reading.kind }).toEqual({ text, kind: "refusal" });
      if (reading.kind !== "refusal") continue;
      expect(reading.sentence.startsWith(sentence)).toBe(true);
      expect(checkFunctionAnswer(SLOT, reading, [text])).toEqual({ kind: "read", answer: reading });
      const parsed = parseOxiaCommand(text, {});
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.refusal.message).not.toBe(reading.sentence);
    }
    // A printable refused word keeps the parser's sentence byte for byte.
    expect(oxiaConfirmation("gte /a")).toEqual({
      kind: "refusal",
      sentence: "gte is not a command Studio runs on Oxia: it runs get, list (ls) and range-scan (scan).",
    });
    expect(oxiaConfirmation("get /a\u200b")).toEqual({ kind: "operations", operations: [] });
    expect(oxiaConfirmation("get /a\u007f")).toEqual({ kind: "operations", operations: [] });
  });
});
