/**
 * The Test Connection cautions an editor open of Sparkplug B names (docs/providers/CONTRACT.md, clauses M-93 and
 * C-120), each declared as a sentence in the manifest (`cautions` of the engine).
 *
 * `quiet-plant`: the broker answered and the window passed in silence, no birth certificate and no data message on the
 * subscribed filters. NOT AN ERROR, and that is the measured part: the CONNACK came, so the address and the port are
 * right and a retry changes nothing. What `Connection successful` alone does not say is that the window passed in
 * silence, and the two reasons for that silence, an idle plant or a group no edge node publishes under, are both the
 * reader's to resolve rather than this provider's. Its one count, `seconds`, is the window's elapsed time rounded to
 * whole seconds, zero where the read measured none, as the legacy provider's `connectWarnings()` gave it.
 */
import type { OpenCaution } from "@libredb/provider-sdk/calls";
import type { SparkplugReadOutcome } from "./read";

/** The cautions an editor open's read `outcome` answers: the quiet-plant caution where it saw no message, else none. */
export function quietPlantCautions(outcome: Pick<SparkplugReadOutcome, "messagesSeen" | "elapsedMs">): OpenCaution[] {
  if (outcome.messagesSeen > 0) return [];
  return [{ id: "quiet-plant", values: { seconds: Math.round((outcome.elapsedMs ?? 0) / 1000) } }];
}
