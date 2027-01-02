/**
 * The sentences a connection's `type` is refused with (FND-1), stated once for the server, the browser and the VS Code
 * extension's host.
 *
 * ./type-id re-exports the absent, malformed, unknown and untyped capabilities sentences and refuses with them; the
 * server's engine catalog (./server-catalog) refuses an engine only refused packages name
 * with `unavailableTypeSentence`, and one that is on the server and not in use with `notInUseTypeSentence`; the
 * browser's engine catalog store (src/lib/catalog/client-catalog.ts) refuses
 * with the same six against the catalog the server serves; and the VS Code extension's host refuses a profile whose
 * type is absent or not text with the first two, and draws one its backend's engines/list does not list unavailable
 * with `unknownTypeSentence`. This module imports only the one-line quoting, so a module the browser or the extension's
 * host loads states the sentences without loading the closed union or any generated table.
 */
import { quoteOneLine } from "@/lib/one-line-quote";

/** The refusal of a connection whose `type` is missing, `null` or empty. */
export const ABSENT_TYPE_SENTENCE = "This connection names no type, so no provider in this LibreDB Studio can open it.";

/**
 * The refusal of a connection whose `type` is present and not a string: a number, a boolean, an array or an object.
 * It quotes nothing, so a value that is not text is never repeated in a sentence or a log line.
 */
export const MALFORMED_TYPE_SENTENCE =
  "This connection's type is not text, so it is not a type id, and no provider in this LibreDB Studio can open it.";

/**
 * The refusal of a published component handed a connection's capabilities without the connection's type. An SQL
 * engine's own identifier quoting and forms, and a document language's insert, are read by the type, so the
 * declaration alone cannot say how to write for its engine.
 */
export const UNTYPED_CAPABILITIES_SENTENCE =
  "This connection's capabilities were handed over without its type, and the call needs the connection's type (databaseType) to write for its engine.";

/**
 * A type value quoted for a sentence or a log line by `quoteOneLine` (src/lib/one-line-quote.ts): one line, in reading
 * order, not truncated.
 */
export function quoteTypeId(typeId: string): string {
  return quoteOneLine(typeId);
}

/**
 * The refusal of a connection whose `type` names no provider, with the value quoted by `quoteTypeId`. The error that
 * carries it keeps the value as given in `typeId`.
 */
export function unknownTypeSentence(typeId: string): string {
  return `No provider for the connection type ${quoteTypeId(typeId)} is installed in this LibreDB Studio.`;
}

/**
 * The refusal of a connection whose `type` names an engine only refused packages name, with the codes they were refused
 * with, in the order given. It names no package: the server's log does.
 */
export function unavailableTypeSentence(typeId: string, codes: readonly string[]): string {
  return `The connection type ${quoteTypeId(typeId)} is served by a provider package this LibreDB Studio refused when it started (${codes.join(", ")}), so no provider can open it; the server's log names the package and why.`;
}

/** That the engine named `name` is here and not offered, without who can change that. */
export function notInUseFact(name: string): string {
  return `${name} is on this server and not in use.`;
}

/**
 * The refusal of a connection whose `type` names an engine that is on the server and not in use, by the display name
 * `name` its manifest declares. One sentence for every surface.
 */
export function notInUseTypeSentence(name: string): string {
  return `${notInUseFact(name)} An administrator can add it.`;
}
