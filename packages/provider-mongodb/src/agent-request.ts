/**
 * The agent's admission of one MongoDB command, ported from Studio's src/lib/db/operations/mongo-admission.ts at
 * 99045ca7a, which sat next to the descriptor that read it (`mongo.query.read`); the zod input of that descriptor stays
 * Studio's, since a package reads no tool input.
 *
 * It is the command reader (`readMongoCommand` in `envelope.ts`), so the agent's tool path
 * and the provider, which reads the same text with the same reader, refuse the same commands with the same sentence,
 * plus one refusal of the agent's own: 4,096 characters, a deliberately narrow contract for the reason the kubectl
 * fence's is, because a model has no reason to send a longer read and a shorter contract is one it can be told. It
 * binds the text a model writes; a statement Studio composes is read by the same reader under its own contract.
 *
 * Not the boundary. The boundary is the connection's user, whose privileges the provider reads and whose server must
 * refuse a write at open (`agent-boundary.ts`); this is what lets the model read the reason it was refused, before
 * anything is sent.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { type MongoCommandRefusalCode, readMongoCommand } from "./envelope";

export const MONGO_AGENT_MAX_STATEMENT_CHARS = 4096;

export type MongoAdmissionCode = MongoCommandRefusalCode | "agent-too-large";

export interface MongoAdmissionRefusal {
  readonly code: MongoAdmissionCode;
  readonly message: string;
}

const TOO_LARGE_SENTENCE = `The statement is longer than ${MONGO_AGENT_MAX_STATEMENT_CHARS} characters, the most an agent read takes: narrow the filter or the pipeline. Nothing was sent.`;

/**
 * The refusal an agent's MongoDB statement meets before anything is sent, or null when it is admitted.
 *
 * Every message names what to change, because a refusal that carries nothing is a loop the ledger has already
 * recorded (Studio's agent tools): the sentence is the half a model can act on.
 */
export function admitMongoStatement(text: string): MongoAdmissionRefusal | null {
  if (text.length > MONGO_AGENT_MAX_STATEMENT_CHARS) return { code: "agent-too-large", message: TOO_LARGE_SENTENCE };
  const reading = readMongoCommand(text);
  return reading.ok ? null : { code: reading.code, message: reading.message };
}

/**
 * mongo's agent request reader, for the function table's slot `/statementLanguageData/agent/request/reader`: Studio
 * calls it on its server for every agent command the language's text form admits (a command of at most
 * `MONGO_AGENT_MAX_STATEMENT_CHARS` characters that is not blank), before the provider reads the same command with the
 * same reader and sends anything.
 *
 * It is the command reader (`readMongoCommand`), answered in the SDK's form: a refused command answers the reader's
 * code, which the manifest's `readerRefusals` states with its sentence; an admitted one's identity is the command
 * re-serialised in the order it was written, the text Studio's legacy fingerprint (`fingerprintMongo` in Studio's
 * src/lib/agent/languages/mongo/adapter.ts at 99045ca7a) hashed after `mongo:`, so whitespace is not part of a read's
 * identity in the repair ledger and key order is: `{"b": 1, "a": 1}` and `{"a": 1, "b": 1}` are two sorts and two
 * exact embedded-document matches.
 */
export function readMongoAgentRequest(command: string): RequestReading {
  const reading = readMongoCommand(command);
  if (!reading.ok) return { admitted: false, refusal: reading.code };
  return { admitted: true, identity: JSON.stringify(JSON.parse(command.trim())) };
}
