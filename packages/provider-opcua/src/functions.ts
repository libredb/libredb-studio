/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. OPC UA's one
 * engine exports its seed check, named at `/connection/connectionString/seedCheck`, and the reader of opcuaread's text
 * requests (`language.ts`), named at `/statementLanguageData/agent/request/reader`. Studio's host calls a function of
 * the table on its server, never through the record.
 */
import type { SeedCheckEntry, SeedRefusal } from "@libredb/provider-sdk/calls";
import { readRootRefusals, readRootSentence } from "./agent-roots";
import { readOpcuaAgentRequest } from "./language";

/**
 * The seed load's check of an OPC UA seed entry: its read roots, where the entry declares them, held to the grammar
 * `readRootRefusals` decides, one refusal per fragment at the field, with the element's index inside the sentence and
 * no root's text. Studio hands the roots only where its grant reads them and the list passed its own form rule; whether
 * a root is on the server is the server's to say, so it is decided on every read's own session, never from the file.
 */
export function opcuaSeedCheck(entry: SeedCheckEntry): readonly SeedRefusal[] {
  const roots = entry.fields.agentReadRoots;
  if (roots === undefined) return [];
  return readRootRefusals(roots).map((refusal) => ({ field: "agentReadRoots", sentence: readRootSentence(refusal) }));
}

export const OPCUA_FUNCTIONS = Object.freeze({
  opcua: Object.freeze({ seedCheck: opcuaSeedCheck, opcuaAgentRequest: readOpcuaAgentRequest }),
});
