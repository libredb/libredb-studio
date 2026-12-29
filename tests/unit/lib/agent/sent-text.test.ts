/** Whether an error of the model's server repeats what a request held (#3891), which is how rows would reach a ledger. */
import { describe, expect, test } from "bun:test";
import type { ModelMessage } from "ai";
import { repeatsSentText } from "@/lib/agent/sent-text";

const QUESTION = "Which customers of the northern region spent the most?";
const SENT: ModelMessage[] = [
  { role: "system", content: "You are the LibreDB Studio database investigator." },
  { role: "user", content: QUESTION },
  { role: "user", content: [{ type: "text", text: "Attached: refunds that Ada noted\nby hand in\u00a0March, 2026" }] },
  {
    role: "assistant",
    content: [
      { type: "text", text: "I read the orders of that region first." },
      {
        type: "tool-call",
        toolCallId: "call_1",
        toolName: "run_read_query",
        input: { sql: "SELECT name, total FROM customers" },
      },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "call_1",
        toolName: "run_read_query",
        output: {
          type: "json",
          value: {
            rows: [
              ["Emma", 912, "Åre"],
              ["Liam", 40, "Oslo"],
            ],
          },
        },
      },
      {
        type: "tool-result",
        toolCallId: "call_2",
        toolName: "read_result",
        output: { type: "text", value: "r1 | Emma Larsen | 912 kroner" },
      },
      {
        type: "tool-result",
        toolCallId: "call_3",
        toolName: "read_result",
        output: { type: "execution-denied" },
      },
    ],
  },
];

describe("a text that repeats what was sent", () => {
  test.each([
    ["the question", `1 validation error: 'input': '${QUESTION}'`],
    ["exactly 24 characters of it", `bad input ${QUESTION.slice(6, 30)}`],
    ["an attachment, escaped as JSON", 'input: "Ada noted\\nby hand in\\u00a0March, 2026"'],
    ["a query the model wrote", "cannot parse SELECT name, total FROM customers"],
    ["rows, as they were sent", 'Input should be a list: {"rows":[["Emma",912,"Åre"],["Liam",40,"Oslo"]]}'],
    ["rows, escaped twice", '"[[\\\\\\"Emma\\\\\\",912,\\\\\\"\\u00c5re\\\\\\"],[\\\\\\"Liam\\\\\\",40,"'],
    ["rows given as a text", "unexpected 'r1 | Emma Larsen | 912 kroner'"],
  ])("%s", (_, said) => {
    expect(repeatsSentText(said, SENT)).toBe(true);
  });

  test.each([
    ["words of its own", "This model's maximum context length is 32768 tokens."],
    ["23 characters of the question", `bad input: #${QUESTION.slice(6, 29)}#`],
    ["the instructions, which hold no word of a person", "You are the LibreDB Studio database investigator."],
    ["nothing", ""],
  ])("not %s", (_, said) => {
    expect(repeatsSentText(said, SENT)).toBe(false);
  });
});
