/**
 * InfluxQL's confirmation reader, the package's own (`reader: "package-function"`): Studio calls it on its server with
 * the statement alone, for a text within the language's `maxTextBytes`, and its answer is the gate's whole answer
 * (`decidesAlone`).
 *
 * It is the legacy gate's reading, InfluxDB's row of Studio's confirmation vocabulary (`read` and `refuse` over the
 * read policy the record runs, `evaluateInfluxql`): an allowed statement only reads, so it names no operation and
 * nothing asks; a refused one is refused before anything is sent with the policy's sentence. tests/fixtures/
 * legacy-confirmation.json holds the legacy row's reading of every text of the confirmation corpus the SDK's generator
 * builds from tests/helpers/reader-corpus.ts under the row's byte bound, then of the request corpus, plus the captures'
 * statements past the request form's bound: 1 where `read` named no operation, else the first 16 hex characters of the
 * SHA-256 of the sentence `refuse` answered.
 *
 * A3, a stage 3 parity row: the browser asked the legacy row and refused locally; Studio now asks this reader on its
 * server, and a refusal is answered by the server's run gate with the same sentence.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkFunctionAnswer, type ConfirmationReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import {
  composeStatementLanguageData,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { confirmationReaderCorpus, requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { influxqlConfirmation } from "../../src/language";
import { evaluateInfluxql, INFLUXQL_MAX_TEXT_BYTES, INFLUXQL_POLICY_SENTENCES } from "../../src/policy";
import gate from "../fixtures/legacy-confirmation.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { loadInfluxCapture } from "../helpers/fixtures";
import { CONFIRMATION_CORPUS, READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const engine = manifest.engines.find((declared) => declared.id === "influxdb");
if (engine === undefined) throw new Error("The manifest declares no influxdb engine.");
const data = engine.statementLanguageData as NonNullable<StatementLanguageData>;
const SLOT = "/statementLanguageData/confirmation/function";

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * The fixture's reading of the legacy Flux refusal, whose sentence ended by pointing at a section of a Studio document
 * that was retired. The package's sentence ends at "Write it in InfluxQL.", so a Flux refusal is held to this digest.
 */
const LEGACY_FLUX_READING = "f62e49832dfa1d8d";

/** The fixture's reading of a refusal sentence the reader answers now. */
const legacyReadingOf = (sentence: string): string =>
  sentence === INFLUXQL_POLICY_SENTENCES.flux ? LEGACY_FLUX_READING : digest(sentence);

/** The capture statements past the request form's bound and within the row's byte bound, as the fixture holds them. */
const LONG_CAPTURES = ["form-64k-multibyte", "form-64k-quotes"].map(
  (name) => loadInfluxCapture("1.13.1", name).request.form?.q as string,
);

/** The corpus the fixture was written over, in its order. */
const corpus = [
  ...confirmationReaderCorpus(CONFIRMATION_CORPUS),
  ...requestReaderCorpus(READER_CORPUS),
  ...LONG_CAPTURES,
];

/** A corpus title reads over 15,000 texts, some of 64 KiB, twice: its own bound, past bun's default. */
const CORPUS_MS = 60_000;

describe("the confirmation reader", () => {
  test("is the package's own function at the confirmation slot, deciding alone, and no operation asks", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "package-function",
      function: "influxqlConfirmation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: INFLUXQL_MAX_TEXT_BYTES,
    });
    // Each member is the legacy row's: no operation, deciding alone, no statement posted for the AI analysis, since a
    // statement carries tag values and filters (R21), and the policy's byte bound.
    expect(legacy.confirmation).toEqual({
      operations: [],
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: 65_536,
    });
    expect(readFunctionSlots(engine).names).toContainEqual({ slot: SLOT, name: "influxqlConfirmation" });
    expect(record.functions?.influxdb?.influxqlConfirmation).toBe(influxqlConfirmation);
  });

  test(
    "answers the legacy row's reading over the corpus: an allowed statement names no operation, a refused one gets its sentence",
    () => {
      expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(gate.corpusSha256);
      expect(gate.longCaptures).toBe(LONG_CAPTURES.length);
      expect(gate.gate).toHaveLength(corpus.length);
      const differing = corpus.flatMap((text, index) => {
        const legacyReading = gate.gate[index];
        const reading = influxqlConfirmation(text);
        const same =
          reading.kind === "operations"
            ? legacyReading === 1 && reading.operations.length === 0
            : reading.kind === "refusal" && legacyReading === legacyReadingOf(reading.sentence);
        return same ? [] : [{ text: text.slice(0, 200), legacyReading, reading }];
      });
      expect(differing).toEqual([]);
      // Non-vacuous: the corpus holds allowed and refused statements, and statements past the request form's bound.
      expect(gate.gate.filter((row) => row === 1).length).toBeGreaterThan(1000);
      expect(gate.gate.filter((row) => row !== 1).length).toBeGreaterThan(10_000);
      expect(corpus.some((text) => text.length > 4096 && evaluateInfluxql(text).allowed)).toBe(true);
      expect(data.confirmation.maxTextBytes).toBe(CONFIRMATION_CORPUS.maxTextBytes);
    },
    CORPUS_MS,
  );

  test("is the read policy the record runs: allowed where it allows, refused with its sentence where it refuses", () => {
    expect(influxqlConfirmation('SELECT * FROM "home" WHERE time > now() - 1h')).toEqual({
      kind: "operations",
      operations: [],
    });
    expect(influxqlConfirmation("SHOW DATABASES")).toEqual({ kind: "operations", operations: [] });
    expect(influxqlConfirmation("DROP DATABASE home")).toEqual({
      kind: "refusal",
      sentence: INFLUXQL_POLICY_SENTENCES.notARead("DROP"),
    });
    expect(influxqlConfirmation('SELECT * INTO "copy" FROM "home"')).toEqual({
      kind: "refusal",
      sentence: INFLUXQL_POLICY_SENTENCES.into,
    });
    expect(influxqlConfirmation("SHOW DATABASES; DROP DATABASE home")).toEqual({
      kind: "refusal",
      sentence: INFLUXQL_POLICY_SENTENCES.multipleStatements(1, 15),
    });
    // An agent-only rule is not the gate's: a comment and SHOW QUERIES are the editor's to run.
    expect(influxqlConfirmation("SHOW QUERIES -- why")).toEqual({ kind: "operations", operations: [] });
  });

  test("the confirmation reader sends a read, and refuses with the policy's sentence", () => {
    // Re-homed from the legacy row's `refuse` (influxqlRefusal), which the gate no longer reads.
    expect(influxqlConfirmation("SELECT * FROM x")).toEqual({ kind: "operations", operations: [] });
    expect(influxqlConfirmation("DROP DATABASE x")).toEqual({
      kind: "refusal",
      sentence: INFLUXQL_POLICY_SENTENCES.notARead("DROP"),
    });
    expect(influxqlConfirmation("")).toEqual({ kind: "refusal", sentence: INFLUXQL_POLICY_SENTENCES.empty });
  });

  test("the confirmation reader names no operation for a read, and no operation list for a refusal", () => {
    // Re-homed from the legacy row's `read` (readInfluxqlOperations): a read names none, a refusal is a refusal.
    expect(influxqlConfirmation("SHOW DATABASES")).toEqual({ kind: "operations", operations: [] });
    expect(influxqlConfirmation("DROP DATABASE x").kind).toBe("refusal");
  });

  test("no allowed statement writes, so no operation is destructive", () => {
    // The language data declares no operation, and an allowed statement of the corpus names none.
    expect(data.confirmation.operations).toEqual([]);
    const named = corpus.slice(0, 2000).flatMap((text) => {
      const reading = influxqlConfirmation(text);
      return reading.kind === "operations" && reading.operations.length > 0 ? [reading.operations] : [];
    });
    expect(named).toEqual([]);
  });

  test(
    "every answer passes the SDK's check at the confirmation slot",
    () => {
      const refused = corpus.flatMap((text) => {
        const reading: ConfirmationReading = influxqlConfirmation(text);
        const held = checkFunctionAnswer(SLOT, reading, [text]);
        return held.kind === "read" ? [] : [{ text: text.slice(0, 200), refusal: held.refusal }];
      });
      expect(refused).toEqual([]);
    },
    CORPUS_MS,
  );
});
