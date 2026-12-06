/**
 * The one check of a connection's `type` against the type ids of the engines this build bundles, `BundledEngineId`
 * (FND-1).
 *
 * A record read from storage or from a request may carry any value in `type`: a connection saved by a newer Studio that
 * shares the same server storage, a hand-edited record, one with no type at all, or one whose type is not text. A value
 * that is not exactly a type id is refused by name, never normalised (no trimming, no lowercasing).
 *
 * The provider factory, `resolveServedConnection`, the `db-ui-config` lookups and the Studio connection lists ask this
 * module first (the connection hook, the all-connections hook, the pickers' availability functions, the connection form
 * hook's edit gate, the embedded workspace's connection adapter, the published `QueryEditor` and `TestDataGenerator`,
 * the safety dialog and the confirmation gate's readers decide with the browser's engine catalog store instead,
 * `engineRefusal`, `connectionEngineRefusal` and `servedEngine` in src/lib/catalog/client-catalog.ts, and the query
 * generators and the schema diff's migration read an engine's catalog entry, never a type); so do the four contract
 * registry lookups (through `typeIdRow`), and the published `ResultsGrid`, the component that reads a
 * per-engine fact with a type a host hands it. The capability tables are read through `typeIdRow` as well:
 * `CONNECTION_FORM` by `offersSslPanel`, and the destructive vocabulary by `codeStatementLanguageRow`, which the legacy
 * records compose with. The read-only marker, the connection form hook and the connection dialog read Studio's grants
 * of the write reach and the tunnel from the engine's entry in the browser's engine catalog store instead
 * (`servedEngine` in src/lib/catalog/client-catalog.ts). The open check (./open-check), core's tunnel decision
 * (./tunnel-decision), the provider factory's other reads of a grant, the provider cache key, `clientCapabilities`,
 * `catalogChoice`, the provider's fields, the file and host path admissions, the session capacity class and the seed
 * schema's grant refusals read none of these tables: they read the grants of the engine's record (`EngineRecord` in
 * ./server-catalog), which they look up through `legacyProviderEngine` or `servedEngineRecord`, and which refuse a
 * value naming no engine with this module's sentence, and `run_read_query`'s words read the read query forms of that
 * record (`readQueryFormsOf` in src/lib/sql/read-query-forms.ts) the same way. `providerAuthor` reads its table through
 * `typeIdRow` too. Other reads are by a value the compiler holds to
 * `BundledEngineId`, or by bare index of other per-engine tables, so a new per-engine lookup is not covered by this
 * module unless it calls it.
 *
 * The refusal sentences live in ./type-id-sentences, which this module re-exports, so the browser's engine catalog
 * store (src/lib/catalog/client-catalog.ts) states the same sentences against the catalog the server serves without
 * loading this module's closed set.
 *
 * `compatibility.ts` never imports this module: the set below is built from `SHIPPED_DATABASE_TYPES` as this module
 * loads, so a value import back would throw a `ReferenceError` whenever `compatibility.ts` loads first. So no checked
 * accessor can live there: its tables are checked where they are read, through `typeIdRow`.
 *
 * The set is `SHIPPED_DATABASE_TYPES`, the engine catalog's ids, whose type is `BundledEngineId`, the keys of the
 * catalog's generated record, so this module has no list of its own and a value it admits indexes every table keyed by
 * the bundled ids. Membership is a
 * `Set` lookup, so a prototype key such as `"constructor"` is unknown rather than answered by `Object.prototype`.
 */
import { SHIPPED_DATABASE_TYPES } from "./compatibility";
import type { BundledEngineId } from "./engine-catalog/catalog.generated";
import { type TypeIdRefusal, UnknownProviderError } from "./errors";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "./type-id-sentences";

export type { TypeIdRefusal } from "./errors";
export {
  ABSENT_TYPE_SENTENCE,
  MALFORMED_TYPE_SENTENCE,
  quoteTypeId,
  UNTYPED_CAPABILITIES_SENTENCE,
  unknownTypeSentence,
} from "./type-id-sentences";

const TYPE_IDS: ReadonlySet<string> = new Set(SHIPPED_DATABASE_TYPES);

/** Whether `value` is exactly one of the type ids of an engine this build bundles. */
export function isDatabaseType(value: unknown): value is BundledEngineId {
  return typeof value === "string" && TYPE_IDS.has(value);
}

/** `null` for a type id, otherwise why the value is refused and the sentence that says so. */
export function typeIdRefusal(value: unknown): TypeIdRefusal | null {
  if (isDatabaseType(value)) return null;
  if (value === undefined || value === null || value === "")
    return { reason: "absent", sentence: ABSENT_TYPE_SENTENCE };
  if (typeof value !== "string") return { reason: "malformed", sentence: MALFORMED_TYPE_SENTENCE };
  return { reason: "unknown", typeId: value, sentence: unknownTypeSentence(value) };
}

/**
 * Refuses a value that is not a type id with `UnknownProviderError`.
 *
 * @throws {UnknownProviderError} When `value` is absent, not text, or names no provider.
 */
export function assertDatabaseType(value: unknown): asserts value is BundledEngineId {
  const refusal = typeIdRefusal(value);
  if (refusal !== null) throw new UnknownProviderError(refusal);
}

/**
 * Reads `table`'s row for `value` after `assertDatabaseType`, so a value that is not a type id is refused by name
 * before the table is read, and a prototype key such as `"constructor"` never reaches an `Object.prototype` member. It
 * reads only a table's own rows: a total table answers its row, and a partial table answers `undefined` for a type id
 * it holds no row of its own for. The table is an argument, so any module holding a per-engine table reads it through
 * this one function.
 *
 * @throws {UnknownProviderError} When `value` is absent, not text, or names no provider.
 */
export function typeIdRow<T extends Readonly<Partial<Record<BundledEngineId, unknown>>>>(
  table: T,
  value: unknown,
): T[BundledEngineId] {
  assertDatabaseType(value);
  // A partial table's missing row is `undefined`, which `T[BundledEngineId]` holds for a partial table; the type is
  // stated because it is `never` while Studio bundles no engine of its own.
  return (Object.hasOwn(table, value) ? table[value] : undefined) as T[BundledEngineId];
}
