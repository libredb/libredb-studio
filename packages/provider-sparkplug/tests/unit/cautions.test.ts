/**
 * Sparkplug B's quiet-plant caution as manifest data (docs/providers/CONTRACT.md, clauses M-93 and C-120): the package
 * declares the legacy provider's sentence with a `seconds` count and its one-count sentence, and its open names the
 * caution exactly where the legacy provider's `connectWarnings()` gave it, from the same window measurement. Each
 * window is rendered as Studio renders it (`checkOpenCautions` against the manifest's declaration, then `cautionText`)
 * and compared whole with the legacy template, copied here as it stood in
 * src/lib/db/providers/industrial/sparkplug/index.ts at b588b3b17.
 */
import { describe, expect, test } from "bun:test";
import { cautionText, checkOpenCautions, type OpenPolicy } from "@libredb/provider-sdk/calls";
import type { Caution } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { quietPlantCautions } from "../../src/cautions";
import type { SparkplugReadOutcome, SparkplugReader } from "../../src/read";
import { ReadState } from "../../src/state";
import { openContext, served } from "../helpers/served";

/** The legacy provider's caution for a window of `seconds`, its template as it stood. */
function legacySentence(seconds: number): string {
  return (
    `The broker accepted the connection and sent nothing for ${seconds} ${seconds === 1 ? "second" : "seconds"}: ` +
    "no birth certificate and no data message arrived on the subscribed filters. An edge node republishes its " +
    "birth on every reconnect and on every rebirth request, so a window this quiet is either an idle plant or " +
    "a group that no edge node publishes under."
  );
}

const DECLARED = (manifest.engines[0] as { cautions?: readonly Caution[] }).cautions;

/** What Studio shows for the cautions `answered` names, read against the manifest's declaration. */
function shown(answered: unknown): string[] {
  const check = checkOpenCautions(DECLARED, answered);
  if (check.kind !== "named") throw new Error(`the cautions were refused: ${JSON.stringify(check.refusals)}`);
  return check.named.map(cautionText);
}

/** A read that saw `messagesSeen` messages in a window of `elapsedMs`. */
function outcomeOf(messagesSeen: number, elapsedMs?: number): SparkplugReadOutcome {
  return {
    state: new ReadState(),
    endReason: "time-budget",
    messagesSeen,
    bytesSeen: messagesSeen * 10,
    ...(elapsedMs === undefined ? {} : { elapsedMs }),
  };
}

describe("Sparkplug B's quiet-plant caution", () => {
  test("a window that saw no message answers the quiet-plant caution with its seconds, in the legacy words", () => {
    for (const [elapsedMs, seconds] of [
      [0, 0],
      [499, 0],
      [500, 1],
      [1000, 1],
      [1499, 1],
      [1500, 2],
      [2000, 2],
      [3000, 3],
    ] as const) {
      const cautions = quietPlantCautions(outcomeOf(0, elapsedMs));
      expect(cautions).toEqual([{ id: "quiet-plant", values: { seconds } }]);
      expect(shown(cautions)).toEqual([legacySentence(seconds)]);
    }
    // A read that measured no window reads as the legacy provider read it: zero seconds.
    expect(shown(quietPlantCautions(outcomeOf(0)))).toEqual([legacySentence(0)]);
    // A window that saw any message answers none.
    expect(quietPlantCautions(outcomeOf(1, 3000))).toEqual([]);
    expect(quietPlantCautions(outcomeOf(12, 0))).toEqual([]);
  });

  test("an editor open names the caution exactly where its read saw no message, and an agent-mode open never does", async () => {
    const readerOf =
      (outcome: SparkplugReadOutcome): SparkplugReader =>
      async () =>
        outcome;
    const quiet = await served(readerOf(outcomeOf(0, 3000))).open(openContext());
    expect(quiet.cautions).toEqual([{ id: "quiet-plant", values: { seconds: 3 } }]);
    expect(shown(quiet.cautions)).toEqual([legacySentence(3)]);

    const busy = await served(readerOf(outcomeOf(4, 3000))).open(openContext());
    expect("cautions" in busy).toBe(false);

    const agent: OpenPolicy = {
      readOnly: true,
      sendsStatements: false,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    };
    const agentOpen = await served(readerOf(outcomeOf(0, 3000))).open(openContext({ policy: agent }));
    expect("cautions" in agentOpen).toBe(false);
  });
});
