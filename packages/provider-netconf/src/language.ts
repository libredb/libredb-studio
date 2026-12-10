/**
 * The reader of netconfrpc's JSON object request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent request
 * the form admits, before anything is sent. The form has already refused a request past its bound, a blank one, one
 * that is no JSON object, writes a key twice or a key outside datastore, path, limit and schema; every rule of a key is
 * the reader's, since the two shapes share keys in a way no flat rule of the form states.
 *
 * It is the record's own reader (`readNetconfAgentStatement` in `agent-statement.ts`), so the agent's tool path and
 * the record, which reads the same text with the same reader before it sends anything, admit and refuse the same
 * requests.
 *
 * An admitted request answers its identity: the read the agent sends, its path read to nodes and every key decoded, as
 * JSON, so one request written with its keys in another order, another spacing or another spelling of an escape is one
 * read, and two reads are two. Studio's repair fingerprint is the SHA-256 of `netconfrpc:` and that identity, which is
 * byte for byte the legacy fingerprint's text. A refused request answers the rule it broke (`request-rules.ts`), each a
 * refusal the language data declares with its sentence (`readerRefusals.answered` in the manifest); a sentence there
 * quotes no part of the request. A throw other than the parser's own refusal stays a throw: it is a defect, which
 * Studio answers with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readNetconfAgentStatement } from "./agent-statement";

/** One request read to its identity, or to the rule that refuses it. */
export function readNetconfAgentRequest(text: string): RequestReading {
  const reading = readNetconfAgentStatement(text);
  return reading.ok
    ? { admitted: true, identity: JSON.stringify(reading.plan) }
    : { admitted: false, refusal: reading.rule };
}
