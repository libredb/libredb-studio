/**
 * The reader of rabbitread's JSON object request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent and MCP
 * request the form admits, before anything is sent. The form has already refused a request past its bound, a blank
 * one, one that is no JSON object, writes a key twice or a key it does not read, names no virtual host or stream of
 * 1 to 255 characters (or `.` or `..`), or writes a limit outside 1 to 500; what is left to the reader is `from`, and a
 * name's 255 UTF-8 bytes, which no rule of the form counts.
 *
 * It is the record's own reader (`readRabbitMQAgentStatement` in `agent-statement.ts`), so the agent's tool path and
 * the record, which reads the same text with the same reader before it sends anything, admit and refuse the same
 * requests.
 *
 * An admitted request answers its identity: the virtual host, the stream, the start as the reader writes it back and
 * the limit, as JSON, so one request written with its keys in another order or another spacing, with an offset as a
 * number or as a digit string, with no `from` or with `"last"`, or with the default limit written out or left out, is
 * one read, and two reads are two. Studio's repair fingerprint is the SHA-256 of `rabbitread:` and that identity, which
 * is byte for byte the legacy fingerprint's text. A refused request answers the rule it broke, each a refusal the
 * language data declares with its sentence (`readerRefusals.answered` in the manifest); a sentence there quotes no part
 * of the request. A throw other than the parser's own refusal stays a throw: it is a defect, which Studio answers with
 * the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readRabbitMQAgentStatement } from "./agent-statement";

/** One read request read to its identity, or to the rule that refuses it. */
export function readRabbitMQAgentRequest(text: string): RequestReading {
  const reading = readRabbitMQAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.rule };
  const { plan } = reading;
  return {
    admitted: true,
    identity: JSON.stringify({ vhost: plan.vhost, stream: plan.stream, from: plan.startText, limit: plan.limit }),
  };
}
