import type { AgentTextStreamLine } from "./answer-text";
import type { AgentLedgerEntry } from "./run-store";

/** One line of a run as a person follows it: what happened, the text of an answer being written, or a note. */
export type AgentFollowedEntry = AgentLedgerEntry | AgentTextStreamLine;

/** What one of the two streams gave next, null where it has ended. */
type Arrival =
  | { readonly from: "ledger"; readonly entry: AgentLedgerEntry | null }
  | { readonly from: "text"; readonly entry: AgentTextStreamLine | null };

/**
 * A run's ledger and the text of its answers as one stream, each in its own order (#3890).
 *
 * The ledger decides when it ends. A run of an earlier release has no text stream and never closes one, so waiting for
 * the text's own end could wait forever. Everything the model wrote is stored before the run's ending is, so at the
 * ending the text that has not come yet is read as it stands and sent first.
 */
export function followRun(streams: {
  readonly ledger: ReadableStream<AgentLedgerEntry>;
  readonly text: ReadableStream<AgentTextStreamLine>;
  /** Every line of the text stream so far. */
  readonly storedText: () => Promise<readonly AgentTextStreamLine[]>;
}): ReadableStream<AgentFollowedEntry> {
  const ledger = streams.ledger.getReader();
  const text = streams.text.getReader();
  // Each read is started by the pull that waits for it, so none can fail with nobody listening.
  let ledgerRead: Promise<Arrival> | undefined;
  let textRead: Promise<Arrival> | undefined;
  const nextOfLedger = async (): Promise<Arrival> => ({ from: "ledger", entry: (await ledger.read()).value ?? null });
  const nextOfText = async (): Promise<Arrival> => ({ from: "text", entry: (await text.read()).value ?? null });
  let textOver = false;
  let textSent = 0;

  return new ReadableStream<AgentFollowedEntry>({
    async pull(controller) {
      for (;;) {
        ledgerRead ??= nextOfLedger();
        const arrival = await (textOver ? ledgerRead : Promise.race([ledgerRead, (textRead ??= nextOfText())]));

        if (arrival.from === "text") {
          textRead = undefined;
          if (arrival.entry === null) {
            textOver = true;
            continue;
          }
          textSent += 1;
          controller.enqueue(arrival.entry);
          return;
        }

        ledgerRead = undefined;
        if (arrival.entry === null) {
          controller.close();
          return;
        }
        const { entry } = arrival;
        if (entry.kind === "event" && entry.event.kind === "run-finished") {
          textOver = true;
          await text.cancel();
          for (const line of (await streams.storedText()).slice(textSent)) controller.enqueue(line);
        }
        controller.enqueue(entry);
        return;
      }
    },
    async cancel(reason) {
      await Promise.all([ledger.cancel(reason), text.cancel(reason)]);
    },
  });
}
