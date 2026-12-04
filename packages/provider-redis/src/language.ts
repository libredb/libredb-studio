/**
 * rediscli's agent request reader, for the function table's slot `/statementLanguageData/agent/request/reader`: Studio
 * calls it on its server for every agent command the language's text form admits (a command of at most 4,096
 * characters that is not blank), before the provider reads the same command with the same reader and sends anything.
 *
 * It is the agent's reader (`readRedisAgentStatement` in agent-statement.ts, which the provider runs before every agent
 * command), answered in the SDK's form: an admitted command's identity is the argv the provider sends, as JSON, so
 * `type   k`, `TYPE k` and `TYPE "k"` are one read in Studio's repair ledger, as the legacy fingerprint made them; a
 * refused one answers the rule it broke (the reading's `rule`), which is the code the manifest's `readerRefusals`
 * states with the reader's sentence. The legacy reader answered `request` for a blank command, a control character
 * and broken quoting, and `arguments` for every row of the table, each with its own sentence; the language states one
 * sentence per code, so each rule is a code of its own here.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readRedisAgentStatement } from "./agent-statement";

/** One agent command, read as the provider reads it: its argv as its identity, or the rule it broke. */
export function readRedisAgentRequest(command: string): RequestReading {
  const reading = readRedisAgentStatement(command);
  if (reading.ok) return { admitted: true, identity: JSON.stringify(reading.plan.argv) };
  return { admitted: false, refusal: reading.rule };
}
