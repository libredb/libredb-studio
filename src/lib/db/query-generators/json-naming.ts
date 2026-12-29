/**
 * The JSON language's naming, the `json` row of `LANGUAGE_GENERATORS` in `src/lib/db/query-generators/index.ts`. Every
 * engine that writes JSON requests names an object as it is, never SQL-quoted, and a whole address as its segments
 * joined by a dot, so the row's `quote` and `quotePath` are read for every JSON-language declaration, a dialect's
 * included, ahead of any SQL rule.
 *
 * The row writes no document: a JSON engine's tree click and Generate Query come from its own dialect row (its request
 * templates, or its package's request functions), and a JSON declaration that states no dialect is refused them with
 * the language's sentence. Pure and browser-safe, and it imports only the row's type.
 */
import type { LanguageGenerators } from "@/lib/db/query-generators/types";

export const JSON_NAMING: LanguageGenerators = Object.freeze<LanguageGenerators>({
  quote: (name) => name,
  quotePath: (path) => path.join("."),
});
