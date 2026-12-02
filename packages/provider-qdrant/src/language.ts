/**
 * The reader of qdrantapi's text request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent and MCP
 * request the form admits (no longer than its bound, not blank), before anything is sent.
 *
 * It is the record's own agent reader (`readQdrantAgentStatement` in `metadata-request.ts`), so the agent's tool path
 * and the record, which reads the same text with the same reader before it sends anything, admit and refuse the same
 * requests.
 *
 * An admitted request answers its identity: the route's operation, its path parameters, its query keys as written,
 * sorted by name, and its body with the defaults written in, as the tagged JSON text the grammar read, all as JSON, so
 * one request written with a comment above it, with other white space or with a default written out is one read, and
 * two reads are two. Studio's repair fingerprint is the SHA-256 of `qdrantapi:` and that identity, which is byte for
 * byte the legacy fingerprint's text. A refused request answers the code of the rule it broke, each a refusal the
 * language data declares with its sentence (`readerRefusals.answered` in the manifest); a sentence there quotes no part
 * of the request. A throw other than a rule's own refusal stays a throw: it is a defect, which Studio answers with the
 * declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { toJsonText } from "@libredb/provider-sdk/console";
import { readQdrantAgentStatement } from "./metadata-request";

/** One request read to its identity, or to the code of the rule that refuses it. */
export function readQdrantAgentRequest(text: string): RequestReading {
  const reading = readQdrantAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.code };
  const { plan } = reading;
  return {
    admitted: true,
    identity: JSON.stringify([
      plan.route.op,
      plan.request.params,
      Object.entries(plan.request.query).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
      plan.body === null ? null : toJsonText(plan.body),
    ]),
  };
}
