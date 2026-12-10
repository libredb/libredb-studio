/**
 * The reader of promql's text request form, at the function table's slot `/statementLanguageData/agent/request/reader`:
 * Studio calls it on its server, synchronously, for every agent request the form admits (no longer than its bound, not
 * blank), before anything is sent.
 *
 * It is the record's own reader (`readPrometheusAgentStatement` in `agent-statement.ts`), so the agent's tool path and
 * the record, which reads the same text with the same reader before it sends anything, admit and refuse the same reads.
 *
 * An admitted read answers its identity: the expression the reader admits with its outer whitespace dropped, so ` up `
 * and `up` are one read and `up` and `up[5m]` are two. Studio's repair fingerprint is the SHA-256 of `promql:` and that
 * identity, which is byte for byte the legacy fingerprint's text. A refused read answers the rule it broke, each a
 * refusal the language data declares with its sentence (`readerRefusals.answered` in the manifest); a sentence there
 * quotes no part of the request. A throw other than the reader's own refusal stays a throw: it is a defect, which
 * Studio answers with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readPrometheusAgentStatement } from "./agent-statement";

/** One PromQL read read to its identity, or to the rule that refuses it. */
export function readPrometheusAgentRequest(text: string): RequestReading {
  const reading = readPrometheusAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.rule };
  return { admitted: true, identity: reading.expression.trim() };
}
