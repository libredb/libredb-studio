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
import type { ProviderManifest, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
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

/** The characters of `sentence` outside printable ASCII that `text` does not hold. */
function ownCharacters(sentence: string, text: string): string[] {
  return [...sentence].filter((char) => !/^[\x20-\x7e]$/.test(char) && !text.includes(char));
}

describe("the confirmation reader", () => {
  test("is the package's own function at the confirmation slot, and no operation asks", () => {
    expect(data.confirmation).toEqual({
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
    expect(differing).toEqual([]);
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

  test("every answer passes the SDK's check at the confirmation slot but a refusal that echoes a character no sentence shows", () => {
    // The parser echoes up to 40 characters of a word it refuses; where that word holds a control or format character,
    // the SDK refuses the sentence, and Studio answers the failed call by asking for a confirmation (answer change).
    const refused: string[] = [];
    for (const text of corpus) {
      const reading: ConfirmationReading = oxiaConfirmation(text);
      const held = checkFunctionAnswer(SLOT, reading, [text]);
      if (held.kind === "read") {
        expect(held.answer).toEqual(reading);
        continue;
      }
      expect(reading.kind).toBe("refusal");
      if (reading.kind !== "refusal") continue;
      // The character the check refused is one the command held: the parser's own words are printable ASCII.
      expect({ text, own: ownCharacters(reading.sentence, text) }).toEqual({ text, own: [] });
      expect(["control-character", "format-character"]).toContain(held.refusal);
      refused.push(text);
    }
    expect(refused.length).toBeLessThan(corpus.length / 10);
  });
});
