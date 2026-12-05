/**
 * The readers of fsquery's language data (the manifest's `statementLanguageData`), each at a slot of the function table
 * (`functions.ts`). Studio calls each on its server, synchronously, with the text alone; neither knows a connection.
 *
 * The confirmation reader (`/statementLanguageData/confirmation/function`) is the legacy row of the confirmation
 * vocabulary, on the S3 and Kubernetes model: the console's own guard (`console/guard.ts`) reads the text with the
 * lexer, parser and compiler the record runs, so what is refused and what runs are one parse. A statement only reads,
 * so it names no operation and nothing asks; what the guard refuses (a write method, a second statement, the modular
 * API, a `${` in a template string) is refused before anything is sent with the guard's sentence. Its answer is the
 * gate's whole answer (`decidesAlone`), for a text within the language's `maxTextBytes`, the console's 64 KiB bound. A
 * statement names collections, ids and values, so none is posted for an AI analysis (`safetyAnalysis` false).
 *
 * The request reader (`/statementLanguageData/agent/request/reader`) is the record's own agent reader
 * (`readFirestoreAgentStatement` in `agent-statement.ts`), for every request the form admits (no longer than 4,096
 * code units, not blank), so the agent's tool path and the record, which reads the same text with the same reader
 * before it sends anything, admit and refuse the same statements. An admitted statement answers its identity: the JSON
 * of the read it sends, so a statement written with `await` or without it, with `.get()` or without it, or through
 * `db.collection("users").doc("alice")` or `db.doc("users/alice")` is one read, and two paths are two. Studio's repair
 * fingerprint is the SHA-256 of `fsquery:` and that identity, byte for byte the legacy fingerprint's text. A refused
 * statement answers the code of the rule it broke, each a refusal the language data declares with the reader's fixed
 * sentence (`readerRefusals.answered` in the manifest): every rule of the reader by the sentence it refuses with, and
 * a statement the console's parser cannot read by `statement`, whose declared sentence quotes no part of the request,
 * where the reader's own names the parser's line, column and excerpt. A throw stays a throw: it is a defect, which
 * Studio answers with the declared `failed` refusal and logs.
 */
import {
  CONFIRMATION_REFUSAL_MAX_CHARACTERS,
  type ConfirmationReading,
  type RequestReading,
} from "@libredb/provider-sdk/calls";
import { FIRESTORE_AGENT_SENTENCES, readFirestoreAgentStatement } from "./agent-statement";
import { firestoreRefusalThrown } from "./console/guard";
import { lineAndColumn } from "./console/lexer";
import { QueryError } from "./kinds";

/** A character the SDK refuses in a confirmation sentence: C0 and C1 controls, DEL, format characters, U+2028, U+2029. */
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/**
 * The confirmation gate's reading of one statement: no operation, or the guard's refusal.
 *
 * The guard's sentence quotes what the statement wrote (an excerpt at the refused position, a key, an operator). Where
 * that makes it one no confirmation sentence may be, longer than `CONFIRMATION_REFUSAL_MAX_CHARACTERS` or holding a
 * character the SDK refuses in one (the SDK's two sentence rules in `checkFunctionAnswer`, which it does not export: a
 * control character, a format character, or a line or paragraph separator), the reader answers the same refusal placed
 * by its line and column instead, as the etcd and Oxia readers do, so the statement stays refused rather than failing
 * the SDK's answer check. Only the console's own refusal, a QueryError, carries a position; anything else the guard
 * caught is a defect and is thrown.
 */
export function fsqueryConfirmation(text: string): ConfirmationReading {
  const refusal = firestoreRefusalThrown(text);
  if (refusal === null) return { kind: "operations", operations: [] };
  const { thrown } = refusal;
  if (!(thrown instanceof QueryError)) throw thrown;
  const sentence = thrown.message;
  if (sentence.length <= CONFIRMATION_REFUSAL_MAX_CHARACTERS && !UNSHOWABLE.test(sentence)) {
    return { kind: "refusal", sentence };
  }
  const { line, column } = lineAndColumn(text, thrown.position ?? 0);
  return {
    kind: "refusal",
    sentence: `Studio refuses this statement at line ${line}, column ${column}; the reason quotes what the statement wrote there, which holds a character a refusal cannot show or is longer than one can show. Nothing was sent.`,
  };
}

/** The code each fixed sentence of the agent's reader is declared under. */
const CODE_OF_SENTENCE: ReadonlyMap<string, string> = new Map([
  [FIRESTORE_AGENT_SENTENCES.empty, "empty"],
  [FIRESTORE_AGENT_SENTENCES.narrowed, "narrowed"],
  [FIRESTORE_AGENT_SENTENCES.oneCount, "one-count"],
  [FIRESTORE_AGENT_SENTENCES.valueOracle, "value-oracle"],
  [FIRESTORE_AGENT_SENTENCES.documents, "documents"],
  [FIRESTORE_AGENT_SENTENCES.documentIds, "document-ids"],
  [FIRESTORE_AGENT_SENTENCES.explain, "explain"],
  [FIRESTORE_AGENT_SENTENCES.colon, "colon"],
  [FIRESTORE_AGENT_SENTENCES.control, "control"],
]);

/** One agent statement read to its identity, or to the code of the rule that refuses it. */
export function readFsqueryAgentRequest(text: string): RequestReading {
  const reading = readFirestoreAgentStatement(text);
  if (reading.ok) return { admitted: true, identity: JSON.stringify(reading.plan) };
  const code = CODE_OF_SENTENCE.get(reading.message);
  if (code !== undefined) return { admitted: false, refusal: code };
  // Every other refusal of the reader is the console parser's sentence followed by the agent's reads.
  if (reading.code !== "request" || !reading.message.endsWith(FIRESTORE_AGENT_SENTENCES.request(""))) {
    throw new Error("The agent reader refused with a sentence the language data declares under no code.");
  }
  return { admitted: false, refusal: "statement" };
}
