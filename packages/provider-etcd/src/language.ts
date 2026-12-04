/**
 * The reader of etcdctl's text request form, at the function table's slot `/statementLanguageData/agent/request/reader`:
 * Studio calls it on its server, synchronously, for every agent request the form admits (no longer than its bound, not
 * blank), before anything is sent.
 *
 * It is the record's own agent reader (`readEtcdAgentStatement` in `agent-statement.ts`), which reads with no
 * connection, so the agent's tool path and the record, which reads the same text with the same reader before it sends
 * anything, admit and refuse the same commands.
 *
 * An admitted command answers its identity: the reader's plan as JSON, each key written as the base64 of its bytes, so
 * `get /a` and `get "/a"` are one read and two keys are two. Studio's repair fingerprint is the SHA-256 of `etcdctl:`
 * and that identity, which is byte for byte the legacy fingerprint's text. A refused command answers the code of the
 * rule it broke, each a refusal the language data declares with its sentence (`readerRefusals.answered` in the
 * manifest); a sentence there quotes no part of the command. A throw stays a throw: it is a defect, which Studio answers
 * with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readEtcdAgentStatement } from "./agent-statement";

/** A key's bytes as base64 in the identity, as the legacy fingerprint wrote them; every other value as it is. */
const keyAsBase64 = (_name: string, value: unknown): unknown =>
  value instanceof Uint8Array ? Buffer.from(value).toString("base64") : value;

/** One command read to its identity, or to the code of the rule that refuses it. */
export function readEtcdAgentRequest(text: string): RequestReading {
  const reading = readEtcdAgentStatement(text);
  return reading.ok
    ? { admitted: true, identity: JSON.stringify(reading.plan, keyAsBase64) }
    : { admitted: false, refusal: reading.code };
}
