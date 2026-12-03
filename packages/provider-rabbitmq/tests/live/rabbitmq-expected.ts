/**
 * What the live checks expect where the seed alone does not say it: the size a broker delivers a seeded message back
 * at, and the answer an MCP read past its max_rows gets. Pure, so tests/unit/live-expected.test.ts holds each rule.
 */
import { resultText, type ToolResult } from "./live-support";
import type { SeedMessage } from "./rabbitmq-seed";

/**
 * The body size a read of a seeded 0-9-1 message answers, its published body's, or null where the seed cannot say it:
 * an AMQP 1.0 message, and a 0-9-1 message published with the `type` property `amqp-1.0`, whose body RabbitMQ 4.x reads
 * as AMQP 1.0 sections and delivers re-encoded in their smallest form. st-spoof's first message is published as 20
 * bytes (a ulong descriptor and a str32) and delivered as the 10 bytes of the same value on 4.3.6
 * (tests/fixtures/4.3.6/amqp/read-st-spoof.json).
 */
export function deliveredBodyBytes(message: SeedMessage): number | null {
  if (message.via !== "amqp091" || message.properties?.type === "amqp-1.0") return null;
  const { body } = message;
  if (body.kind === "text") return new TextEncoder().encode(body.text).length;
  if (body.kind === "hex") return body.hex.length / 2;
  return body.size;
}

/**
 * Why an MCP read whose limit passes its `max_rows` was not answered as Studio's MCP tool answers it, or null when it
 * was: the first `max_rows` rows, `truncated` true and `truncated_by` "max_rows" (the read-past hint names how to read
 * on). Such a read is cut, not refused: the row budget the reader refuses by is the language's, not the tool call's.
 */
export function maxRowsCutFault(result: ToolResult, maxRows: number): string | null {
  if (result.isError === true) return `the read was refused: ${resultText(result).slice(0, 300)}`;
  const content = (result.structuredContent ?? {}) as { rows?: unknown[]; truncated?: unknown; truncated_by?: unknown };
  const count = content.rows?.length ?? 0;
  if (count === maxRows && content.truncated === true && content.truncated_by === "max_rows") return null;
  return `${count} rows, truncated ${JSON.stringify(content.truncated)}, truncated_by ${JSON.stringify(content.truncated_by)}`;
}
