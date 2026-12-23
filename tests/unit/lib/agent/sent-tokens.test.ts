import { describe, expect, test } from "bun:test";
import { type ModelMessage, tool } from "ai";
import { z } from "zod";
import { estimateTokens } from "@/lib/agent/context/estimate";
import { estimateSentTokens } from "@/lib/agent/sent-tokens";

/** What a turn sends, in estimated tokens: the instructions, the tool definitions and all messages (#3884). */

const NOTHING = { instructions: "", tools: undefined, messages: [] };

describe("estimateSentTokens", () => {
  test("counts the instructions and the text of each message", async () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "How many orders?" },
      { role: "assistant", content: [{ type: "text", text: "I will count them." }] },
    ];

    expect(await estimateSentTokens({ ...NOTHING, instructions: "Answer.", messages })).toBe(
      estimateTokens("Answer.") + estimateTokens("How many orders?") + estimateTokens("I will count them."),
    );
  });

  test("counts a tool call by its name and arguments, and a tool result by its text", async () => {
    const messages: ModelMessage[] = [
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "call_1", toolName: "run_read_query", input: { sql: "select 1" } }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_1",
            toolName: "run_read_query",
            output: { type: "text", value: "1 row" },
          },
        ],
      },
    ];

    expect(await estimateSentTokens({ ...NOTHING, messages })).toBe(
      estimateTokens('run_read_query{"sql":"select 1"}') + estimateTokens("1 row"),
    );
  });

  test("leaves out reasoning, which a server that cuts silently is not sent", async () => {
    const messages: ModelMessage[] = [
      { role: "assistant", content: [{ type: "reasoning", text: "a long thought ".repeat(100) }] },
    ];

    expect(await estimateSentTokens({ ...NOTHING, messages })).toBe(0);
  });

  test("counts a tool by its name, its description and the schema of its input", async () => {
    const tools = {
      inspect_schema: tool({ description: "Reads the schema.", inputSchema: z.object({ table: z.string() }) }),
    };

    const definition = {
      name: "inspect_schema",
      description: "Reads the schema.",
      parameters: {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        properties: { table: { type: "string" } },
        required: ["table"],
        additionalProperties: false,
      },
    };
    expect(await estimateSentTokens({ ...NOTHING, tools })).toBe(estimateTokens(JSON.stringify(definition)));
  });
});
