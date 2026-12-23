/**
 * The size of one turn's request in estimated tokens: the instructions, the tool definitions and all messages (#3884).
 *
 * It is compared with the size the model server reports, so it counts what the model reads and leaves out the JSON
 * around it.
 */

import { asSchema, type ModelMessage, type ToolSet } from "ai";
import { estimateTokens } from "./context/estimate";

export interface SentRequest {
  readonly instructions: string;
  readonly tools: ToolSet | undefined;
  readonly messages: readonly ModelMessage[];
}

export async function estimateSentTokens({ instructions, tools, messages }: SentRequest): Promise<number> {
  const definitions = await Promise.all(
    Object.entries(tools ?? {}).map(async ([name, { description, inputSchema }]) =>
      JSON.stringify({ name, description, parameters: await asSchema(inputSchema).jsonSchema }),
    ),
  );
  const texts = [instructions, ...definitions, ...messages.map(messageText)];
  return texts.reduce((total, text) => total + estimateTokens(text), 0);
}

function messageText({ content }: ModelMessage): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "tool-call") return `${part.toolName}${JSON.stringify(part.input)}`;
      if (part.type === "tool-result" && part.output.type === "text") return part.output.value;
      // Reasoning, which the servers that cut silently are not sent. The agent's transcript holds no other part.
      return "";
    })
    .join("");
}
