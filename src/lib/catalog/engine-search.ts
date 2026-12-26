/**
 * The search of the connection dialog's engine picker: which of its entries a typed text finds, by the engine's name,
 * its id, or a compatible product its package declares. It imports nothing, so any bundle may load it.
 */

/** What the search reads of a picker entry: the engine's id, its name and the compatible products it serves. */
export interface SearchableEngine {
  readonly value: string;
  readonly label: string;
  readonly products: readonly string[];
}

/** An engine the search found, with the compatible product that found it where neither its name nor its id did. */
export interface EngineMatch<E> {
  readonly engine: E;
  readonly product?: string;
}

/**
 * `text` as the search compares it: its letters and digits in lower case, so a space or a hyphen decides nothing.
 * Accents and other marks are dropped too, so the dotted capital I of a Turkish keyboard is a plain "i".
 */
function folded(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();
}

/**
 * The engines `query` finds, in the order of `engines`: each whose name or id holds it, and otherwise each with a
 * declared product that holds it, the first such product named. A query with no letter or digit finds every engine.
 * Pure.
 */
export function searchEngines<E extends SearchableEngine>(engines: readonly E[], query: string): EngineMatch<E>[] {
  const wanted = folded(query);
  const holds = (text: string) => folded(text).includes(wanted);
  return engines.flatMap((engine): EngineMatch<E>[] => {
    if (holds(engine.label) || holds(engine.value)) return [{ engine }];
    const product = engine.products.find(holds);
    return product === undefined ? [] : [{ engine, product }];
  });
}
