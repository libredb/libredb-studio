/**
 * The reader of mtconnectread's text request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent and MCP
 * request the form admits (no longer than its bound, not blank), before anything is sent.
 *
 * It is the record's own reader (`readMtconnectAgentStatement` in `agent-statement.ts`) with the admission's options,
 * the console's row cap and no model in hand, so the agent's tool path and the record, which reads the same text with
 * the same reader before it sends anything, admit and refuse the same requests.
 *
 * An admitted request answers its identity: the route the guard matched, its path parameters and its query sorted by
 * key, as JSON, so one request written with or without its GET, with a comment above it or with its keys in another
 * order is one read, and two reads are two. Studio's repair fingerprint is the SHA-256 of `mtconnectread:` and that
 * identity, which is byte for byte the legacy fingerprint's text. A refused request answers the rule it broke, each a
 * refusal the language data declares with its sentence (`readerRefusals.answered` in the manifest); a sentence there
 * quotes no part of the request. A throw other than the guard's own refusal stays a throw: it is a defect, which Studio
 * answers with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readMtconnectAgentStatement } from "./agent-statement";

/** One request line read to its identity, or to the rule that refuses it. */
export function readMtconnectAgentRequest(text: string): RequestReading {
  const reading = readMtconnectAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.rule };
  const { request } = reading;
  return {
    admitted: true,
    identity: JSON.stringify({
      route: request.route.template,
      params: request.params,
      query: Object.fromEntries(Object.entries(request.query).sort(([a], [b]) => (a < b ? -1 : 1))),
    }),
  };
}
