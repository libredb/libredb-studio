/**
 * The reader of weaviateapi's text request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent and MCP
 * request the form admits (no longer than its bound, not blank), before anything is sent.
 *
 * It is the record's own agent reader (`readWeaviateAgentStatement` in `metadata-request.ts`), so the agent's tool
 * path and the record, which reads the same text with the same reader before it sends anything, admit and refuse the
 * same requests.
 *
 * An admitted request answers its identity: the route's operation, its path parameters, its query keys sorted by name
 * with the defaults written in, and its body as the tagged JSON text the grammar read, as JSON, so one request written
 * with a comment above it or with other white space is one read, and two reads are two. Studio's repair fingerprint is
 * the SHA-256 of `weaviateapi:` and that identity, which is byte for byte the legacy fingerprint's text. A refused
 * request answers the code of the rule it broke, each a refusal the language data declares with its sentence
 * (`readerRefusals.answered` in the manifest); a sentence there quotes no part of the request. A throw other than the
 * grammar's own refusal stays a throw: it is a defect, which Studio answers with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { toJsonText } from "@libredb/provider-sdk/console";
import { readWeaviateAgentStatement } from "./metadata-request";

/** One request read to its identity, or to the code of the rule that refuses it. */
export function readWeaviateAgentRequest(text: string): RequestReading {
  const reading = readWeaviateAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.code };
  const { plan } = reading;
  return {
    admitted: true,
    identity: JSON.stringify([
      plan.route.op,
      plan.request.params,
      Object.entries(plan.query).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
      plan.body === null ? null : toJsonText(plan.body),
    ]),
  };
}
