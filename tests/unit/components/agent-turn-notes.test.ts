/** The notes a run writes beside its ledger, put among its entries by their time (#3891). */
import { describe, expect, test } from "bun:test";
import { inTheirPlace, servedEntries, type TurnEntry } from "@/components/agent/turn-notes";
import type { AgentConversationTurn } from "@/lib/agent/conversations";
import type { AgentRunEvent, AgentRunNote } from "@/lib/agent/types";

const paused = (atMs: number): AgentRunEvent => ({ kind: "run-paused", atMs });
const at = (atMs: number): TurnEntry => ({ kind: "event", event: paused(atMs) });
const note = (atMs: number, text = "note"): AgentRunNote => ({ kind: "text-before-call", atMs, text });
const text = (words: string): TurnEntry => ({ kind: "answer-text", turn: 1, text: words });

describe("the place of a note", () => {
  test("a note that arrives late stands before the first entry of a later time", () => {
    expect(inTheirPlace([at(1), at(5), at(7), note(4)])).toEqual([at(1), note(4), at(5), at(7)]);
  });

  test("a note that arrives early waits behind the entries of an earlier time", () => {
    expect(inTheirPlace([at(1), note(4), at(3), at(5)])).toEqual([at(1), at(3), note(4), at(5)]);
  });

  test("a note stands before an entry of the same time, whichever came first", () => {
    expect(inTheirPlace([at(4), note(4)])).toEqual([note(4), at(4)]);
    expect(inTheirPlace([note(4), at(4)])).toEqual([note(4), at(4)]);
  });

  test.each(["tool-completed", "tool-refused"])("a note stands after a step that ended at its time: %s", (kind) => {
    const ended = { kind: "event", event: { kind, atMs: 4 } } as unknown as TurnEntry;
    const placed = [at(4), ended, note(4), at(5)];
    expect(inTheirPlace([at(4), ended, at(5), note(4)])).toEqual(placed);
    expect(inTheirPlace([at(4), note(4), ended, at(5)])).toEqual(placed);
    expect(inTheirPlace([note(4), at(4), ended, at(5)])).toEqual(placed);
    expect(inTheirPlace([ended, at(4), note(4)])).toEqual([ended, note(4), at(4)]);
  });

  test("two notes of the same time keep the order they came in", () => {
    const [first, second] = [note(4, "first"), note(4, "second")];
    expect(inTheirPlace([at(5), first, second])).toEqual([first, second, at(5)]);
    expect(inTheirPlace([first, second, at(3)])).toEqual([at(3), first, second]);
  });

  test("the text of the answer keeps its place, and a note after the last entry stays where it came", () => {
    expect(inTheirPlace([at(1), note(4), text("Emma")])).toEqual([at(1), note(4), text("Emma")]);
    expect(inTheirPlace([at(1), text("Emma"), note(4)])).toEqual([at(1), text("Emma"), note(4)]);
  });

  test("entries never change places among themselves, also where a clock went back", () => {
    expect(inTheirPlace([at(9), note(4), at(3), at(8)])).toEqual([note(4), at(9), at(3), at(8)]);
  });

  test("entries without a note stay as they are", () => {
    expect(inTheirPlace([at(2), text("a"), at(1)])).toEqual([at(2), text("a"), at(1)]);
  });
});

describe("a turn read again", () => {
  const served = (over: object) => ({ events: [paused(1), paused(5)], ...over }) as unknown as AgentConversationTurn;

  test("has its notes among its entries", () => {
    expect(servedEntries(served({ notes: [note(4)] }))).toEqual([at(1), note(4), at(5)]);
  });

  test("has its entries alone where it has no notes", () => {
    expect(servedEntries(served({ notes: [] }))).toEqual([at(1), at(5)]);
  });
});
