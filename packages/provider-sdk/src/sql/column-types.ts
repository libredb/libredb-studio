/**
 * The type each column of a result was DECLARED with, in the spelling the engine's own catalog uses, keyed by column
 * name. A provider package answers one column's declared type as `Column.type` of `@libredb/provider-sdk/calls`;
 * `DeclaredColumnTypes` is the same types for a whole result.
 *
 * Reading a driver's answer into a declared type is the provider's own: a type OID or a protocol type code is one
 * engine's wire, so its table stays with that engine. This module holds only the engine-neutral collector the readers
 * share. No value is touched here: a `numeric` stays the string the driver returned, and this only adds the
 * declaration.
 */

/**
 * A result's declared column types, keyed by column name, in the spelling the engine's own
 * catalog uses. `columnTypes` is absent, never empty, when no column declared a type.
 */
export interface DeclaredColumnTypes {
  columnTypes?: Record<string, string>;
}

/**
 * Collects the declared types of one result, dropping the columns that declared none.
 *
 * Returns a spreadable object rather than a map, because the convention is to omit
 * `columnTypes` ENTIRELY when it would be empty, so a consumer can decide from the
 * field's presence alone. A provider maps its driver's answer to pairs of a column name
 * and its declared type, and spreads what this returns into its result.
 *
 * `Object.fromEntries` rather than assignment into a literal: a column name is
 * arbitrary SQL output, and `columnTypes["__proto__"] = t` on an object literal
 * REPLACES the prototype instead of adding a property (measured in bun 1.3.14), which
 * would leave the key absent for every consumer that asks with `Object.hasOwn`.
 */
export function declaredColumnTypes(pairs: Iterable<readonly [string, string | undefined]>): DeclaredColumnTypes {
  const declared = new Map<string, string>();
  for (const [name, type] of pairs) {
    // The names arrive unique: the result's own field names, made unique by the caller or by
    // the driver itself. A repeated name here would mean a caller passed the declared names
    // instead; the last one's type is then the one kept.
    if (type !== undefined) declared.set(name, type);
  }
  return declared.size > 0 ? { columnTypes: Object.fromEntries(declared) } : {};
}
