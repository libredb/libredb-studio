/**
 * libredbkv's agent request reader, for the function table's slot `/statementLanguageData/agent/request/reader`: Studio
 * calls it on its server for every agent command the language's text form admits (a command of at most 4,096
 * characters that is not blank), before the provider reads the same command with the same reader and opens anything.
 *
 * It is the command reader's agent form (`readLibreDBReadCommand` in command.ts), answered in the SDK's form: an
 * admitted read's identity is the parsed command as JSON, so `GET users:1` and `get "users:1"` are one read in Studio's
 * repair ledger and `get users:1` and `get users:2` are two, as the legacy fingerprint made them; a refused command
 * answers the code of the rule it broke, which is the code the manifest's `readerRefusals` states with its sentence.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readLibreDBReadCommand } from "./command";

/** One agent command, read as the provider reads it: its parsed command as its identity, or the rule it broke. */
export function readLibreDBAgentRequest(command: string): RequestReading {
  const reading = readLibreDBReadCommand(command);
  if (reading.ok) return { admitted: true, identity: JSON.stringify(reading.command) };
  return { admitted: false, refusal: reading.code };
}
