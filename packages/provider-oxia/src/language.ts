/**
 * The reader of oxiacli's text request form, at the function table's slot `/statementLanguageData/agent/request/reader`:
 * Studio calls it on its server, synchronously, for every agent request the form admits (no longer than its bound, not
 * blank), before anything is sent.
 *
 * It is the record's own agent reader (`readOxiaAgentStatement` in `cli/agent-statement.ts`), which reads with no
 * connection, so the agent's tool path and the record, which reads the same text with the same reader before it sends
 * anything, admit and refuse the same commands.
 *
 * An admitted command answers its identity: the reader's plan as JSON, so one read written with a lead, in quotes or
 * with an escaped space is one read, and two keys are two. Studio's repair fingerprint is the SHA-256 of `oxiacli:` and
 * that identity, which is byte for byte the legacy fingerprint's text. A refused command answers the code of the rule
 * it broke, each a refusal the language data declares with its sentence (`readerRefusals.answered` in the manifest); a
 * sentence there quotes no part of the command. A throw stays a throw: it is a defect, which Studio answers with the
 * declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readOxiaAgentStatement } from "./cli/agent-statement";

/** One command read to its identity, or to the code of the rule that refuses it. */
export function readOxiaAgentRequest(text: string): RequestReading {
  const reading = readOxiaAgentStatement(text);
  return reading.ok
    ? { admitted: true, identity: JSON.stringify(reading.plan) }
    : { admitted: false, refusal: reading.code };
}
