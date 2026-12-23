/**
 * What the browser is sent of a capture (#3878), for a ledger of every release: the count of its objects, never the list.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import { streamedLedgerEntry } from "@/lib/agent/streamed-entry";

/** A capture a release before the object model wrote: its inventory lists `tables` and holds no `objects`. */
const EARLIER = resolve(import.meta.dir, "../../../fixtures/agent/pre-workflow-type-ledger.ndjson");

describe("a capture as the browser is sent it", () => {
  test("one an earlier release recorded is sent as its count, without an inventory this release cannot read", () => {
    const capture = readFileSync(EARLIER, "utf8")
      .split("\n")
      .find((line) => line.includes('"context-captured"'));
    const { event, ...entry } = JSON.parse(capture ?? "{}") as Extract<AgentLedgerEntry, { kind: "event" }>;
    expect(event).toHaveProperty("snapshot.tables");
    expect(event).not.toHaveProperty("snapshot.objects");

    const sent = streamedLedgerEntry({ ...entry, event });
    expect(sent).toMatchObject({ kind: "event", event: { kind: "context-captured", tableCount: 8 } });
    expect(sent).not.toHaveProperty("event.snapshot");
  });
});
