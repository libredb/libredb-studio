/**
 * The readers of InfluxQL's language data (the influxdb engine's `statementLanguageData` in the manifest), each at a
 * slot of the function table (`functions.ts`). Studio calls each on its server, synchronously, with the text alone;
 * neither knows a connection.
 *
 * The confirmation reader (`/statementLanguageData/confirmation/function`) is the read policy the record runs on every
 * text it sends (`evaluateInfluxql`), as the legacy confirmation row read it: an allowed statement only reads, so it
 * names no operation and nothing asks; a refused one is refused before anything is sent with the policy's sentence,
 * which names at most one folded keyword or a line and column, never the statement's text. Its answer is the gate's
 * whole answer (`decidesAlone`), for a text within the language's `maxTextBytes`, the policy's own byte bound.
 *
 * The request reader (`/statementLanguageData/agent/request/reader`) is the record's own agent reader
 * (`readInfluxqlAgentStatement`), for every request the form admits (no longer than 4,096 code units, not blank), so
 * the agent's tool path and the record, which reads the same text with the same reader before it sends anything,
 * admit and refuse the same statements. A refused statement answers the code of the rule it broke, each a refusal the
 * language data declares with a fixed sentence (`readerRefusals.answered` in the manifest): the agent reader's own
 * rules by their codes, and a read policy refusal by the policy's reason, which the policy answers again for the same
 * text. An admitted statement answers its identity: the JSON of its tokens less its whitespace, each as its kind and
 * its value (a keyword folded, a name unquoted) or its text, so a read written with other spacing or keyword case is
 * one read and two names are two. Studio's repair fingerprint is the SHA-256 of `influxql:` and that identity, byte for
 * byte the legacy fingerprint's text. Where that JSON is longer than the SDK's identity bound
 * (`REQUEST_IDENTITY_MAX_CHARACTERS`), which a statement of over 2,000 tokens reaches, the identity is the statement's
 * own text after `text:`, a mark no JSON identity starts with: the statement is admitted as legacy admitted it, one
 * text is one read, and only its fingerprint is not the legacy one. A throw stays a throw: it is a defect, which
 * Studio answers with the declared `failed` refusal and logs.
 */
import {
  type ConfirmationReading,
  REQUEST_IDENTITY_MAX_CHARACTERS,
  type RequestReading,
} from "@libredb/provider-sdk/calls";
import { readInfluxqlAgentStatement } from "./agent-statement";
import { lexInfluxql } from "./lexer";
import { evaluateInfluxql } from "./policy";

/** The confirmation gate's reading of one statement: no operation, or the read policy's refusal. */
export function influxqlConfirmation(text: string): ConfirmationReading {
  const verdict = evaluateInfluxql(text);
  return verdict.allowed ? { kind: "operations", operations: [] } : { kind: "refusal", sentence: verdict.message };
}

/** An admitted statement's identity: its tokens less whitespace as JSON, or its text where that JSON is too long. */
function identityOf(text: string): string {
  const tokens = lexInfluxql(text)
    .filter((token) => token.kind !== "whitespace")
    .map((token) => [token.kind, token.value ?? text.slice(token.start, token.end)]);
  const json = JSON.stringify(tokens);
  return json.length <= REQUEST_IDENTITY_MAX_CHARACTERS ? json : `text:${text}`;
}

/** One agent statement read to its identity, or to the code of the rule that refuses it. */
export function readInfluxqlAgentRequest(text: string): RequestReading {
  const reading = readInfluxqlAgentStatement(text);
  if (reading.ok) return { admitted: true, identity: identityOf(text) };
  if (reading.code !== "policy") return { admitted: false, refusal: reading.code };
  const verdict = evaluateInfluxql(text);
  if (verdict.allowed) throw new Error("The agent reader refused by the read policy a text the policy allows.");
  return { admitted: false, refusal: verdict.reason };
}
