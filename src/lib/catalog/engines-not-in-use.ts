/**
 * What the connection dialog says when a search or a pasted address finds an engine that is on the server and not in
 * use: one sentence that names it and who can add it, in place of "nothing matches". Pure, and it reads only what
 * `GET /api/engines` answers of such an engine (`EngineNotInUse` in ./client-catalog). Somebody who can add one reads
 * below the sentence what the server says of the engine by now, so theirs (`canAdd`) does not say whether it is in use.
 */
import type { EngineNotInUse } from "@/lib/catalog/client-catalog";
import { searchEngines } from "@/lib/catalog/engine-search";
import { pasteText } from "@/lib/connection-string-parser";

/** The most names a sentence lists; past it, the sentence counts the rest. */
const NAMED = 3;

/** The engines not in use `query` finds, each with the compatible product that found it, if one did. */
export const searchUnused = (unused: readonly EngineNotInUse[], query: string) =>
  searchEngines(
    unused.map(({ id, name, products }) => ({ value: id, label: name, products })),
    query,
  );

/** The sentence of a search that finds only engines not in use, or null when it finds none. */
export function unusedSearchSentence(unused: readonly EngineNotInUse[], query: string, canAdd = false): string | null {
  const found = searchUnused(unused, query);
  if (found.length === 0) return null;
  const state = canAdd ? "" : " and not in use";
  if (found.length === 1) {
    const [{ engine, product }] = found;
    const named = product === undefined ? engine.label : `${product} is opened with ${engine.label}, which`;
    return `${named} is on this server${state}.${canAdd ? "" : " An administrator can add it."}`;
  }
  const names = found.slice(0, NAMED).map(({ engine }) => engine.label);
  const more = found.length > NAMED ? ` and ${found.length - NAMED} more` : "";
  return `On this server${state}: ${names.join(", ")}${more}.${canAdd ? "" : " An administrator can add them."}`;
}

/**
 * The sentence that names the engine not in use whose address `text` is, or null: the one with the longest of the
 * prefixes `text` starts with. No engine's prefixes hold `http://` or `https://` (`UnusedEngine` in
 * src/lib/db/server-catalog.ts), which say too little to name one.
 */
export function unusedPaste(
  unused: readonly EngineNotInUse[],
  text: string,
  canAdd = false,
): { readonly engine: string; readonly sentence: string } | null {
  const start = pasteText(text).toLowerCase();
  const [match] = unused
    .flatMap(({ id, name, pastePrefixes }) => pastePrefixes.map((prefix) => ({ id, name, prefix })))
    .filter(({ prefix }) => start.startsWith(prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  if (match === undefined) return null;
  const state = canAdd ? "." : " and not in use. An administrator can add it.";
  return { engine: match.id, sentence: `This address is for ${match.name}, which is on this server${state}` };
}
