/**
 * A legacy registry keyed by the bundled type ids, read as one keyed by any id, with the registry's own row type.
 *
 * The legacy registries (the generated records of src/lib/db/engine-catalog and the registries composed from them) are
 * keyed by `BundledEngineId`, which is empty since LibreDB, the last bundled engine, moved into its provider package
 * (#3182): a read `REGISTRY[id]` then has the type `never`, though the registry still states its row type. A test that
 * walks such a registry, whose walk now reads no row, reads it through `legacyRows` so its code keeps its row type until
 * M18a deletes the registries with their tests (backlog PP398). It changes no value: the registry is answered as it is.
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

/**
 * `registry` itself, typed as a record of `Row` keyed by any id: for a generated registry declared with `satisfies`,
 * whose own type names no row.
 */
export function legacyRowsAs<Row>(registry: object): Readonly<Record<string, Row>> {
  return registry as Readonly<Record<string, Row>>;
}
