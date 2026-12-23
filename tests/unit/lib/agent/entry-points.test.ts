import { describe, expect, test } from "bun:test";
import { type AgentEntry, type AgentEntryState, entryDecision } from "@/lib/agent/entry-points";

const READY: AgentEntryState = {
  enabled: true,
  target: { refusals: [] },
  draft: { text: "", attachments: [] },
  answering: false,
  canSend: true,
};
const ENTRIES: readonly AgentEntry[] = ["ask", "fix-error", "make-faster"];

describe("what an entry point of the agent does", () => {
  test("a label that is a whole request sends it, and one that begins with Ask attaches", () => {
    expect(ENTRIES.map((entry) => entryDecision(entry, READY))).toEqual([
      "attach",
      { send: "Fix this error." },
      { send: "Make this query faster." },
    ]);
  });

  test.each<[string, Partial<AgentEntryState>]>([
    ["text is in the box", { draft: { text: "only this year", attachments: [] } }],
    ["the person has attached something already", { draft: { text: "", attachments: [{}] } }],
    ["an answer is being written", { answering: true }],
    ["nothing can be sent now", { canSend: false }],
  ])("every entry attaches only while %s", (_name, state) => {
    for (const entry of ENTRIES) expect(entryDecision(entry, { ...READY, ...state })).toBe("attach");
  });

  test("blanks in the box are no text", () => {
    expect(entryDecision("fix-error", { ...READY, draft: { text: " \n", attachments: [] } })).toEqual({
      send: "Fix this error.",
    });
  });

  test.each<[string, Partial<AgentEntryState>]>([
    ["this server has no agent", { enabled: false }],
    ["no connection is open", { target: null }],
    ["the agent cannot open the connection", { target: { refusals: ["The server does not have it."] } }],
  ])("no entry is offered where %s", (_name, state) => {
    for (const entry of ENTRIES) expect(entryDecision(entry, { ...READY, ...state })).toBeNull();
  });
});
