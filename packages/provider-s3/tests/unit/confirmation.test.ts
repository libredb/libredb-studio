/**
 * The s3api language's confirmation reader, the package's own (`reader: "package-function"`): Studio calls it on its
 * server with the statement alone, for a text within the language's `maxTextBytes`, and its answer is the gate's whole
 * answer (`decidesAlone`).
 *
 * It is the legacy gate's reading, S3's row of Studio's confirmation vocabulary (`read` and `refuse` over the console
 * parser the record runs, with the browser's empty context): v1 only reads, so an accepted command names no operation
 * and nothing asks; a refused one is refused before anything is sent with the parser's sentence. The browser knows no
 * connection, so an --endpoint-url, a --region or a bucket that names another connection's is accepted here and refused
 * by the record, which parses with the connection's own context. tests/fixtures/legacy-confirmation.json holds the
 * legacy row's reading of every text of the confirmation corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts under the row's byte bound, then of the request corpus: 1 where `read` named the
 * command's kind and `refuse` nothing, else the first 16 hex characters of the SHA-256 of the sentence `refuse`
 * answered.
 *
 * A1, a stage 3 parity row: the browser asked the legacy row and refused locally; Studio now asks this reader on its
 * server, and a refusal is answered by the server's run gate with the same sentence. A1b: where the parser's sentence
 * echoes a word holding a control, format or separator character, which Studio refuses in a sentence it shows as one
 * line, the reader writes each such character as its \u escape; the legacy row showed it as typed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkFunctionAnswer, type ConfirmationReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  composeStatementLanguageData,
  type EngineGrant,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { confirmationReaderCorpus, requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { parseS3Command } from "../../src/console/commands";
import { S3_MAX_TEXT_BYTES } from "../../src/console/constants";
import { S3_STATEMENT_EXAMPLES } from "../../src/console/statement-language";
import record from "../../src/index";
import { s3Confirmation } from "../../src/language";
import gate from "../fixtures/legacy-confirmation.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { CONFIRMATION_CORPUS, READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
if (engine === undefined) throw new Error("The manifest declares no engine.");
const data = engine.statementLanguageData as NonNullable<StatementLanguageData>;
const SLOT = "/statementLanguageData/confirmation/function";

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The corpus the fixture was written over, in its order. */
const corpus = [...confirmationReaderCorpus(CONFIRMATION_CORPUS), ...requestReaderCorpus(READER_CORPUS)];

/** A corpus title reads over 15,000 texts, some of 64 KiB: its own bound, past bun's default. */
const CORPUS_MS = 60_000;

/** A character Studio refuses in a sentence it shows as one line: a control, a format or a separator character. */
const UNSHOWN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/** `sentence` with each character `UNSHOWN` matches written as the \u escape of each of its UTF-16 code units. */
const escaped = (sentence: string): string =>
  sentence.replace(new RegExp(UNSHOWN.source, "gu"), (character) =>
    [...character]
      .flatMap((point) => Array.from({ length: point.length }, (_, at) => point.charCodeAt(at)))
      .map((unit) => `\\u${unit.toString(16).padStart(4, "0")}`)
      .join(""),
  );

/** The parser's sentence for `text` with the browser's empty context, or undefined where it accepts the text. */
function parserRefusal(text: string): string | undefined {
  const parsed = parseS3Command(text, {});
  return parsed.ok ? undefined : parsed.refusal.message;
}

describe("the confirmation reader", () => {
  test("is the package's own function at the confirmation slot, deciding alone, and no operation asks", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "package-function",
      function: "s3Confirmation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: S3_MAX_TEXT_BYTES,
    });
    // Each member is the legacy row's: no operation, deciding alone, no command posted for the AI analysis, since a
    // command names buckets and keys, and the console's byte bound.
    expect(legacy.confirmation).toEqual({
      operations: [],
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: 65_536,
    });
    expect(readFunctionSlots(engine).names).toContainEqual({ slot: SLOT, name: "s3Confirmation" });
    expect(record.functions?.s3?.s3Confirmation).toBe(s3Confirmation);
    expect(composeEngineGrant(engine.grants as EngineGrant).grants.decidesAlone).toBe(
      composeStatementLanguageData(data).confirmation.decidesAlone,
    );
  });

  test(
    "answers the legacy row's reading over the corpus: an accepted command names no operation, a refused one gets its sentence",
    () => {
      expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(gate.corpusSha256);
      expect(gate.gate).toHaveLength(corpus.length);
      let echoes = 0;
      const differing = corpus.flatMap((text, index): { text: string; legacyReading: unknown; reading: unknown }[] => {
        const legacyReading = gate.gate[index];
        const reading = s3Confirmation(text);
        if (reading.kind === "operations") {
          return legacyReading === 1 && reading.operations.length === 0 ? [] : [{ text, legacyReading, reading }];
        }
        if (reading.kind === "refusal" && legacyReading === digest(reading.sentence)) return [];
        // A1b: the legacy sentence echoed an unshown character, which the reader writes as its escape.
        const legacySentence = parserRefusal(text);
        if (
          reading.kind === "refusal" &&
          legacySentence !== undefined &&
          legacyReading === digest(legacySentence) &&
          UNSHOWN.test(legacySentence) &&
          reading.sentence === escaped(legacySentence)
        ) {
          echoes += 1;
          return [];
        }
        return [{ text: text.slice(0, 200), legacyReading, reading }];
      });
      expect(differing).toEqual([]);
      expect(echoes).toBeGreaterThan(0);
      // Non-vacuous: the corpus holds accepted and refused commands, and commands past the request form's bound.
      expect(gate.gate.filter((row) => row === 1).length).toBeGreaterThan(500);
      expect(gate.gate.filter((row) => row !== 1).length).toBeGreaterThan(10_000);
      expect(corpus.some((text) => text.length > 4096)).toBe(true);
      expect(data.confirmation.maxTextBytes).toBe(CONFIRMATION_CORPUS.maxTextBytes);
    },
    CORPUS_MS,
  );

  test(
    "no operation is destructive, so the gate never asks",
    () => {
      // The language data declares no operation, and an accepted command of the corpus names none.
      expect(data.confirmation.operations).toEqual([]);
      const named = corpus.slice(0, 2000).flatMap((text) => {
        const reading = s3Confirmation(text);
        return reading.kind === "operations" && reading.operations.length > 0 ? [reading.operations] : [];
      });
      expect(named).toEqual([]);
    },
    CORPUS_MS,
  );

  test("the reader answers the parser's sentence for a refused text and no operation for an accepted one", () => {
    for (const text of ["aws s3 rm s3://b/k", "aws s3api get-object-attributes --bucket b --key k", "aws ec2 x", ""]) {
      const refusal = parserRefusal(text);
      expect(refusal).toBeString();
      expect(s3Confirmation(text)).toEqual({ kind: "refusal", sentence: refusal as string });
    }
    expect(s3Confirmation("aws s3 ls s3://sales/2026/")).toEqual({ kind: "operations", operations: [] });
  });

  test("a refusal that echoes a control, format or separator character writes it as its escape, so Studio shows the sentence", () => {
    for (const [text, character] of [
      ["aws s\u202e3 ls", "\u202e"],
      ["aws s3 l\u0007s", "\u0007"],
      ["aws s3api head-bucket --bucket b --x\u2028y", "\u2028"],
      ["aws s3 \u200bls", "\u200b"],
    ] as const) {
      const legacySentence = parserRefusal(text);
      expect([text, legacySentence?.includes(character)]).toEqual([text, true]);
      const reading = s3Confirmation(text);
      expect(reading).toEqual({ kind: "refusal", sentence: escaped(legacySentence as string) });
      if (reading.kind !== "refusal") throw new Error("not a refusal");
      expect(reading.sentence).not.toMatch(UNSHOWN);
      expect(reading.sentence).toContain(`\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
      expect(checkFunctionAnswer(SLOT, reading, [text]).kind).toBe("read");
    }
  });

  test.each([
    "aws s3 ls",
    "aws s3 ls s3://sales/",
    "aws s3api list-buckets",
    "aws s3api list-objects-v2 --bucket b",
    "aws s3api list-object-versions --bucket b",
    "aws s3api head-bucket --bucket b",
    "aws s3api head-object --bucket b --key k",
    "aws s3api get-object-tagging --bucket b --key k",
    "aws s3api get-bucket-location --bucket b",
    "aws s3api get-bucket-versioning --bucket b",
    "preview s3://b/k",
  ])("every read the console runs names no operation: %j", (text) => {
    expect(s3Confirmation(text)).toEqual({ kind: "operations", operations: [] });
  });

  test("the statement language's two examples are reads the gate never asks about", () => {
    for (const example of S3_STATEMENT_EXAMPLES) {
      expect([example, s3Confirmation(example)]).toEqual([example, { kind: "operations", operations: [] }]);
    }
  });

  test("the reader reads with the browser's empty context: a --region only the server can check is accepted, and the record's parse refuses it", () => {
    expect(s3Confirmation("aws s3 ls --region eu-west-1")).toEqual({ kind: "operations", operations: [] });
    expect(parseS3Command("aws s3 ls --region eu-west-1", { region: "us-east-1" }).ok).toBe(false);
    expect(s3Confirmation("aws s3 ls --endpoint-url http://127.0.0.1:9001")).toEqual({
      kind: "operations",
      operations: [],
    });
    expect(s3Confirmation("aws s3 ls s3://other/")).toEqual({ kind: "operations", operations: [] });
    expect(parseS3Command("aws s3 ls s3://other/", { pinnedBucket: "sales" }).ok).toBe(false);
  });

  test("a text past 65,536 bytes never reaches the reader: the declared bound is the legacy row's, so Studio's size sentence answers it", () => {
    // Studio hands the reader a text only within the declared maxTextBytes and answers a longer one with its own
    // sentence, as it did for the legacy row's bound; the reader, handed one anyway, refuses it with the parser's.
    expect(data.confirmation.maxTextBytes).toBe(legacy.confirmation.maxTextBytes);
    const atBound = `aws s3 ls s3://sales/${"k".repeat(S3_MAX_TEXT_BYTES - "aws s3 ls s3://sales/".length)}`;
    expect(new TextEncoder().encode(atBound).length).toBe(S3_MAX_TEXT_BYTES);
    expect(s3Confirmation(atBound).kind).not.toBe("unreadable");
    const past = `${atBound}k`;
    expect(s3Confirmation(past)).toEqual({ kind: "refusal", sentence: parserRefusal(past) as string });
    expect(parserRefusal(past)).toContain("65,536 bytes");
  });

  test(
    "every answer passes the SDK's check at the confirmation slot",
    () => {
      const refused = corpus.flatMap((text) => {
        const reading: ConfirmationReading = s3Confirmation(text);
        const held = checkFunctionAnswer(SLOT, reading, [text]);
        return held.kind === "read" ? [] : [{ text: text.slice(0, 200), refusal: held.refusal }];
      });
      expect(refused).toEqual([]);
    },
    CORPUS_MS,
  );
});
