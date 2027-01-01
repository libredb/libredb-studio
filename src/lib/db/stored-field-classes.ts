import type { GrantedFieldClass } from "./claim-grants";
import { serverEngine, unloadedFieldClasses } from "./server-catalog";

/** How a connection engine's own fields are stored, and whether the engine is served or its package was not loaded. */
export interface StoredFieldClasses {
  readonly classes: readonly GrantedFieldClass[];
  readonly served: boolean;
}

/**
 * The storage classes of the connection fields a stored connection's engine declares for itself, read from the server
 * catalog's record of the engine: the one engine-neutral reader the store, the managed route and the provider text
 * scrub resolve a record's classes through (src/lib/storage/secret-fields.ts reads them).
 *
 * The classes of a served engine are the record's `grants.connectionFieldClasses`, each declared field with the class
 * Studio grants it, in declaration order: empty for an engine that declares none, every engine Studio ships among them.
 * Where no record is served they are what the catalog read of a package that is on the server and was not loaded
 * (`unloadedFieldClasses`), with `served` false: how that version of the package stores the fields, which the store
 * holds against what it has before it uses them (`recordClasses` in ../storage/connection-secrets.ts). The answer is null
 * where the catalog knows neither: a package engine before boot admission installs the catalog, the engine of a package
 * that is missing or whose manifest boot could not read, a type that names no engine, and a value that is not text. The
 * store reads null as "this record's fields cannot be classified" and keeps such a record as it is stored.
 */
export function storedFieldClasses(type: unknown): StoredFieldClasses | null {
  const answer = serverEngine(type);
  if (answer.kind === "served") return { classes: answer.engine.grants.connectionFieldClasses, served: true };
  const classes = typeof type === "string" ? unloadedFieldClasses(type) : undefined;
  return classes === undefined ? null : { classes, served: false };
}
