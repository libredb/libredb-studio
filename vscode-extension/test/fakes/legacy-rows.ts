/**
 * A legacy registry of Studio's keyed by the bundled type ids, read as one keyed by any id, with the registry's own row
 * type: the extension tests' copy of Studio's tests/helpers/legacy-rows.ts, since the extension's tests import nothing
 * from Studio's tests. `BundledEngineId` is empty since LibreDB, the last bundled engine, moved into its provider package
 * (#3182), so a read `REGISTRY[id]` has the type `never`; a test that walks such a registry, whose walk reads no row now,
 * reads it through `legacyRows` until Studio's M18a deletes the registries. It changes no value.
 */

/** The row type of a registry typed `Readonly<Record<Key, Row>>`. */
export type LegacyRowOf<Registry> =
  Registry extends Readonly<Record<infer _Key extends PropertyKey, infer Row>> ? Row : never;

/** `registry` itself, typed as a record of its row type keyed by any id. */
export function legacyRows<Registry extends object>(
  registry: Registry,
): Readonly<Record<string, LegacyRowOf<Registry>>> {
  return registry as unknown as Readonly<Record<string, LegacyRowOf<Registry>>>;
}
