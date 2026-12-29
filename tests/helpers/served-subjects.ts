/**
 * The subjects a test loops over, read so that an empty list fails the test instead of passing it with no case run.
 *
 * Every engine is served by a provider package, so a list of bundled engines is empty, and a loop over it runs no
 * assertion and passes. A test that loops over engines reads its list through {@link nonEmptySubjects}, and the list it
 * loops over is the published server catalog's engines ({@link publishedEngineIds}) or a planted package's.
 */
import { publishedServerCatalog } from "./planted-client-catalog";

/**
 * `list` as it is, so a test can loop over it.
 *
 * @throws {Error} Naming `name`, when `list` is empty, since a test over it would test nothing.
 */
export function nonEmptySubjects<T>(name: string, list: readonly T[]): readonly T[] {
  if (list.length === 0) throw new Error(`${name} is empty, so a test over it tests nothing`);
  return list;
}

/** The engine ids of the published server catalog (`publishedServerCatalog`), in its order. */
export function publishedEngineIds(): readonly string[] {
  return nonEmptySubjects("the published server catalog's engines", [...publishedServerCatalog().engines.keys()]);
}
