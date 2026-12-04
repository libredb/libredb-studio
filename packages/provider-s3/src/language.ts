/**
 * The readers of the s3api language's data (the s3 engine's `statementLanguageData` in the manifest), each at a slot of
 * the function table (`functions.ts`). Studio calls each on its server, synchronously, with the text alone; neither
 * knows a connection.
 *
 * The confirmation reader (`/statementLanguageData/confirmation/function`) is the console parser the record runs
 * (`parseS3Command`), read with the browser's empty context, as the legacy confirmation row read it: v1 only reads, so
 * an accepted command names no operation and nothing asks; a refused one is refused before anything is sent with the
 * parser's sentence. The browser knows no connection, so an --endpoint-url, a --region or a bucket that names another
 * connection's is accepted here and refused by the record, which parses with the connection's own context. Its answer
 * is the gate's whole answer (`decidesAlone`), for a text within the language's `maxTextBytes`, the console's own
 * byte bound. A parser's sentence can echo a word the command typed, and Studio refuses a sentence holding a control,
 * format or separator character, which it shows as one line; so the reader writes each such character of the sentence
 * as the \u escape of each of its UTF-16 code units (`shownSentence`, the one rule the record's console refusal is
 * written by too), and the verdict stays the parser's.
 *
 * The request reader (`/statementLanguageData/agent/request/reader`) is the record's own agent reader
 * (`readS3AgentStatement`) with no pinned bucket, as the legacy admission read it, for every request the form admits
 * (no longer than 4,096 code units, not blank); the record reads the same text again with the connection's pinned
 * bucket before it sends anything. A refused command answers the agent reader's code as it is, one code per sentence
 * (`S3AgentRefusalCode`), each a refusal the language data declares with one fixed sentence (`readerRefusals.answered`
 * in the manifest): the agent reader's own sentence, but for `request`, where the agent reader forwards the console
 * parser's sentence and the data names the rule instead, since a forwarded sentence can name what the command typed.
 * An admitted command answers its identity, the JSON of the plan the agent's client sends, so a read written with or
 * without aws, with `--bucket=sales` or `--bucket sales`, is one read and two keys are two. Studio's repair fingerprint
 * is the SHA-256 of `s3api:` and that identity, byte for byte the legacy fingerprint's text. A command is at most 4,096
 * code units, so its plan's JSON is far inside the SDK's identity bound. A throw stays a throw: it is a defect, which
 * Studio answers with the declared `failed` refusal and logs.
 */
import type { ConfirmationReading, RequestReading } from "@libredb/provider-sdk/calls";
import { readS3AgentStatement } from "./agent-statement";
import { parseS3Command } from "./console/commands";
import { shownSentence } from "./shown";

/** The confirmation gate's reading of one command: no operation, or the parser's refusal, as Studio shows it. */
export function s3Confirmation(text: string): ConfirmationReading {
  const parsed = parseS3Command(text, {});
  return parsed.ok
    ? { kind: "operations", operations: [] }
    : { kind: "refusal", sentence: shownSentence(parsed.refusal.message) };
}

/** One agent command read to its identity, or to the code of the rule that refuses it. */
export function readS3apiAgentRequest(text: string): RequestReading {
  const reading = readS3AgentStatement(text);
  return reading.ok
    ? { admitted: true, identity: JSON.stringify(reading.plan) }
    : { admitted: false, refusal: reading.code };
}
