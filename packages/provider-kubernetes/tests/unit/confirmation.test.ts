/**
 * kubectl's confirmation reader, the package's own (`reader: "package-function"`): Studio calls it on its server with
 * the statement alone, and its answer is the gate's whole answer.
 *
 * It is the legacy gate's reading, Kubernetes' row of Studio's confirmation vocabulary (`refuse` and `read`, over the
 * parser the console runs): a statement the parser accepts names no operation that asks, since every statement reads,
 * and one it refuses is refused before anything is sent with the parser's sentence.
 * tests/fixtures/legacy-confirmation.json holds the legacy gate's reading of every corpus line and of the gate's extra
 * lines: accepted, or the first 16 hex digits of the SHA-256 of the sentence `refuse` answered, each sentence once by
 * its digest.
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
import { KUBECTL_MAX_TEXT_BYTES } from "../../src/commands";
import { kubectlConfirmation } from "../../src/confirmation";
import record from "../../src/index";
import gate from "../fixtures/legacy-confirmation.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { CONFIRMATION_EXTRA, READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const SLOT = "/statementLanguageData/confirmation/function";

/** The lines the fixture was written over, in its order. */
const lines = [...requestReaderCorpus(READER_CORPUS), ...CONFIRMATION_EXTRA];

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

describe("the confirmation reader", () => {
  test("is the package's own function at the confirmation slot, with legacy's facts, and no operation asks", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "package-function",
      function: "kubectlConfirmation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: KUBECTL_MAX_TEXT_BYTES,
    });
    expect(legacy.confirmation).toEqual({
      operations: [],
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: KUBECTL_MAX_TEXT_BYTES,
    });
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: SLOT,
      name: "kubectlConfirmation",
    });
    expect(record.functions?.kubernetes?.kubectlConfirmation).toBe(kubectlConfirmation);
  });

  test("answers the legacy gate's reading over every line: a statement it reads names no operation, one it refuses gets its sentence", () => {
    expect(sha256(JSON.stringify(lines))).toBe(gate.linesSha256);
    expect(gate.readings).toHaveLength(lines.length);
    const differing = lines.flatMap((text, index) => {
      const reading = gate.readings[index] as readonly unknown[];
      const ours = kubectlConfirmation(text);
      const same =
        ours.kind === "operations"
          ? reading[0] === 1 && ours.operations.length === 0
          : ours.kind === "refusal" &&
            reading[0] === 0 &&
            reading[1] === sha256(ours.sentence).slice(0, 16) &&
            (gate.sentences as Record<string, string>)[reading[1] as string] === ours.sentence;
      return same ? [] : [{ text, reading, ours }];
    });
    expect(differing).toEqual([]);
    expect(gate.readings.filter((reading) => reading[0] === 1).length).toBeGreaterThan(500);
    expect(gate.readings.filter((reading) => reading[0] === 0).length).toBeGreaterThan(1_000);
  });

  test("reads the statement alone: a read names no operation, a write and a paging line are refused", () => {
    expect(kubectlConfirmation("get pods -n shop")).toEqual({ kind: "operations", operations: [] });
    expect(kubectlConfirmation("kubectl delete pod web-1 -n shop")).toEqual({
      kind: "refusal",
      sentence: expect.stringContaining("it is not read-only, and this console only reads the cluster"),
    });
    expect(kubectlConfirmation("describe pod web -n shop\n# libredb:page offset=0 limit=5")).toMatchObject({
      kind: "refusal",
    });
    expect(kubectlConfirmation("")).toMatchObject({ kind: "refusal" });
  });

  test("every answer passes the SDK's check at the confirmation slot", () => {
    const refused = lines.flatMap((text) => {
      const reading: ConfirmationReading = kubectlConfirmation(text);
      const held = checkFunctionAnswer(SLOT, reading, [text]);
      return held.kind === "read" ? [] : [{ text, refusal: held.refusal }];
    });
    expect(refused).toEqual([]);
  });
});
