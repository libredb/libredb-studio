/**
 * The reader of modbusread's text request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent request
 * the form admits (no longer than its bound, not blank), before anything is sent.
 *
 * It is the record's own agent reader (`readModbusAgentStatement` in `agent-statement.ts`) with no map in hand, the
 * console's own parser, so the agent's tool path and the record, which reads the same text with the same parser against
 * the connection's map before it sends anything, admit and refuse the same requests. The form is text rather than a
 * JSON object form because the parser reads a repeated key as its last value, as `JSON.parse` does, which a JSON
 * object form would refuse.
 *
 * An admitted request answers its identity: the read the parser planned, as JSON, so one request written with its keys
 * in another order or with other white space is one read, and two blocks are two. Studio's repair fingerprint is the
 * SHA-256 of `modbusread:` and that identity, which is byte for byte the legacy fingerprint's text. A refused request
 * answers the rule it broke (`ModbusRequestRule`), each a refusal the language data declares with its sentence
 * (`readerRefusals.answered` in the manifest); a sentence there quotes no part of the request. A throw other than the
 * parser's own refusal stays a throw: it is a defect, which Studio answers with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readModbusAgentStatement } from "./agent-statement";

/** One request read to its identity, or to the code of the rule that refuses it. */
export function readModbusAgentRequest(text: string): RequestReading {
  const reading = readModbusAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.rule };
  return { admitted: true, identity: JSON.stringify(reading.plan) };
}
