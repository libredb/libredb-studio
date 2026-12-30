/**
 * What the browser is sent of a capture (#3878), for a ledger of every release: the count of its objects, never the list.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { packSnapshot } from "@/lib/agent/packed-snapshot";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import { readerEntry, readerEvent, streamedEvent, streamedLedgerEntry } from "@/lib/agent/streamed-entry";
import type { AgentContextSnapshot } from "@/lib/agent/types";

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

  test("one with its objects packed is sent byte for byte as the one that lists them", async () => {
    const snapshot: AgentContextSnapshot = {
      objects: [
        { name: "public.orders", columns: [], indexes: [] },
        { name: "public.items", columns: [], indexes: [] },
      ],
      kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
      leftOut: { containers: [{ kinds: [{ label: "Table", labelPlural: "Tables", count: 9, held: 2 }] }] },
      unreadParts: [{ read: "count", reason: "permission denied" }],
      connectionId: "conn_1",
      fingerprint: "ctx_1",
      capturedAtMs: 1,
    };
    const entry = (held: object) =>
      ({
        kind: "event",
        event: {
          kind: "context-captured",
          fingerprint: "ctx_1",
          tableCount: 2,
          ...held,
          noun: { singular: "table", plural: "tables" },
          atMs: 2,
        },
      }) as AgentLedgerEntry;

    const sent = JSON.stringify(streamedLedgerEntry(entry({ packedSnapshot: await packSnapshot(snapshot) })));

    expect(sent).toBe(JSON.stringify(streamedLedgerEntry(entry({ snapshot }))));
    expect(sent).toContain('"objects":[]');
    expect(sent).toContain('"objectCount":2');
    expect(sent).toContain('"leftOut":{"containers":[');
  });
});

test("that a schema was too large to read reaches every reader, by the stream and by the record", () => {
  const event = {
    kind: "context-unavailable",
    atMs: 2,
    reasonCode: "CATALOG_READ_REFUSED",
    detail: "refused",
    tooLarge: true,
  } as const;
  for (const role of ["admin", "user"]) {
    expect(readerEntry(streamedLedgerEntry({ kind: "event", event }), role)).toEqual({ kind: "event", event });
    expect(streamedEvent(readerEvent(event, role))).toEqual(event);
  }
});
