/**
 * The reader of Cypher's text request form, at the function table's slot `/statementLanguageData/agent/request/reader`:
 * Studio calls it on its server, synchronously, for every agent request the form admits (no longer than its bound, not
 * blank), before anything is sent.
 *
 * It is the record's own reader (`readNeo4jAgentStatement` in `agent-statement.ts`): the editor's read policy, then no
 * carriage return and no comment, so the agent's tool path and the record, which reads the same text with the same
 * reader before it sends anything, admit and refuse the same statements.
 *
 * An admitted read answers its identity: its significant tokens, whitespace dropped and keywords folded, each as
 * `[kind, value]`, a word that is no keyword as written, so `MATCH (n) RETURN n` and `match (n)  return n` are one read,
 * and `RETURN 1` and `RETURN 2` are two, as are `(n:Person)` and `(n:person)`, since a label is case-sensitive.
 * Studio's repair fingerprint is the SHA-256 of `cypher:` and that identity, which is byte for byte the legacy
 * fingerprint's text. A refused read answers the rule it broke, each a refusal the language data declares with its
 * sentence (`readerRefusals.answered` in the manifest); a sentence there quotes no part of the request. A throw other
 * than the reader's own refusal stays a throw: it is a defect, which Studio answers with the declared `failed` refusal
 * and logs.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readNeo4jAgentStatement } from "./agent-statement";
import { CYPHER_KEYWORDS, type CypherToken } from "./lexer";

/** A token as the identity reads it: a keyword folded, every other word as written, anything else by its value. */
function identityOf(token: CypherToken): readonly [string, string] {
  if (token.kind !== "word") return [token.kind, token.value];
  return [token.kind, CYPHER_KEYWORDS.has(token.value) ? token.value : token.text];
}

/** One Cypher read read to its identity, or to the rule that refuses it. */
export function readCypherAgentRequest(text: string): RequestReading {
  const reading = readNeo4jAgentStatement(text);
  if (!reading.ok) return { admitted: false, refusal: reading.code };
  return { admitted: true, identity: JSON.stringify(reading.verdict.statement.tokens.map(identityOf)) };
}
