/**
 * The reader of milvusrpc's text request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent and MCP
 * request the form admits (no longer than its bound, not blank), before anything is sent.
 *
 * It is the record's own agent reader (`readMilvusAgentStatement` in `metadata-request.ts`), read without the
 * connection as the legacy admission read it: a `dbName` is left to the record, which reads the same text with the same
 * reader in the connection's database before it sends anything, so the agent's tool path and the record admit and
 * refuse the same requests.
 *
 * An admitted request answers its identity: the reader's plan, the route's operation and every value it names with the
 * console's defaults written in (the database, `default` where the body names none), as its entries sorted by name, all
 * as JSON, so one request written with a comment above it, in the short route form or with the default database written
 * out is one read, and two reads are two. Studio's repair fingerprint is the SHA-256 of `milvusrpc:` and that identity,
 * which is byte for byte the legacy fingerprint's text. A refused request answers the code of the rule it broke, each a
 * refusal the language data declares with its sentence (`readerRefusals.answered` in the manifest); a sentence there
 * quotes no part of the request. A throw other than a rule's own refusal stays a throw: it is a defect, which Studio
 * answers with the declared `failed` refusal and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readMilvusAgentStatement } from "./metadata-request";

/** One request read to its identity, or to the code of the rule that refuses it. */
export function readMilvusAgentRequest(text: string): RequestReading {
  const reading = readMilvusAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.code };
  return {
    admitted: true,
    identity: JSON.stringify(
      Object.entries(reading.plan).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    ),
  };
}
