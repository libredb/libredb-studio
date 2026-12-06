/**
 * The reader of snmpget's text request form, at the function table's slot `/statementLanguageData/agent/request/reader`:
 * Studio calls it on its server, synchronously, for every agent and MCP request the form admits (no longer than its
 * bound, not blank), before anything is sent.
 *
 * It is the record's own reader (`readSnmpAgentStatement` in `agent-statement.ts`), so the agent's tool path and the
 * record, which reads the same text with the same reader before it sends anything, admit and refuse the same commands.
 *
 * An admitted command answers its identity: the read the agent sends, every name resolved to its identifier, as JSON,
 * so `get sysDescr.0` and `get .1.3.6.1.2.1.1.1.0` are one read, and two identifiers are two. Studio's repair
 * fingerprint is the SHA-256 of `snmpget:` and that identity, which is byte for byte the legacy fingerprint's text. A
 * refused command answers the rule it broke, each a refusal the language data declares with its sentence
 * (`readerRefusals.answered` in the manifest); a sentence there quotes no part of the command. A throw other than the
 * parser's or the resolver's own refusal stays a throw: it is a defect, which Studio answers with the declared `failed`
 * refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readSnmpAgentStatement } from "./agent-statement";

/** One command read to its identity, or to the rule that refuses it. */
export function readSnmpAgentRequest(text: string): RequestReading {
  const reading = readSnmpAgentStatement(text);
  return reading.ok
    ? { admitted: true, identity: JSON.stringify(reading.plan) }
    : { admitted: false, refusal: reading.rule };
}
