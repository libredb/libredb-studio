/**
 * The reader of opcuaread's text request form, at the function table's slot `/statementLanguageData/agent/request/reader`:
 * Studio calls it on its server, synchronously, for every agent and MCP request the form admits (no longer than its
 * bound, not blank), before anything is sent.
 *
 * It is the record's own reader (`readOpcuaAgentStatement` in `agent-statement.ts`), so the agent's tool path and the
 * record, which reads the same text with the same reader before it sends anything, admit and refuse the same requests.
 *
 * An admitted request answers its identity: the read the reader sends, as JSON, so one request written with its keys in
 * another order, other spacing or another spelling of a namespace 0 node id is one read, and two reads are two.
 * Studio's repair fingerprint is the SHA-256 of `opcuaread:` and that identity, which is byte for byte the legacy
 * fingerprint's text. A refused request answers the rule it broke, each a refusal the language data declares with its
 * sentence (`readerRefusals.answered` in the manifest, `OPCUA_AGENT_REFUSALS`); a sentence there quotes no part of the
 * request. A throw other than the grammar's own refusal stays a throw: it is a defect, which Studio answers with the
 * declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readOpcuaAgentStatement } from "./agent-statement";

/** One request read to its identity, or to the rule that refuses it. */
export function readOpcuaAgentRequest(text: string): RequestReading {
  const reading = readOpcuaAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.code };
  return { admitted: true, identity: JSON.stringify(reading.plan) };
}
