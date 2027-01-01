import type { GrantedFieldClass } from "./claim-grants";
import { serverEngine, unloadedFieldClasses } from "./server-catalog";

/**
 * The storage classes of the connection fields a stored connection's engine declares for itself, read from the server
 * catalog's record of the engine: the one engine-neutral reader the store, the managed route and the provider text
 * scrub resolve a record's classes through (src/lib/storage/secret-fields.ts reads them).
 *
 * The answer is the record's `grants.connectionFieldClasses`, each declared field with the class Studio grants it, in
 * declaration order: empty for an engine that declares none, every engine Studio ships among them. Where no record is
 * served it is what the catalog read of a package that is on the server and was not loaded (`unloadedFieldClasses`): the
 * same classes, so its connections are stored and read as those of a served engine. It is null where the catalog knows
 * neither: a package engine before boot admission installs the catalog, the engine of a package that is missing or whose
 * manifest boot could not read, a type that names no engine, and a value that is not text. The store reads null as "this
 * record's fields cannot be classified" and keeps such a record as it is stored (./../storage/connection-secrets.ts).
 */
export function storedFieldClasses(type: unknown): readonly GrantedFieldClass[] | null {
  const answer = serverEngine(type);
  if (answer.kind === "served") return answer.engine.grants.connectionFieldClasses;
  return typeof type === "string" ? (unloadedFieldClasses(type) ?? null) : null;
}
