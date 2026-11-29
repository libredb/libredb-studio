import type { DialectRequests } from "@libredb/provider-sdk/manifest";
import { BUNDLED_QUERY_DIALECTS } from "@/lib/db/engine-catalog/query-editor.generated";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { QueryTab } from "@/lib/types";

/**
 * The dialect registry: what each query dialect a provider may declare means for the editor's readers.
 *
 * A dialect is JSON or a command line that is not MongoDB's JSON (Redis, LibreDB, Kafka, etcd, Milvus, Qdrant, Weaviate, Oxia), so every reader
 * keyed on the language alone would treat its text as a MongoDB document, which is the #427 class. Before this
 * module each reader carried an arm per dialect, about twenty of them, and a missed arm made a tree click
 * auto-run a MongoDB `find`. Each dialect is now one record here and one in `DIALECT_EDITORS`
 * (`src/lib/editor/dialect-editors.ts`), both projected from the `editor.dialect` and `editor.language` the engine
 * declarations state (docs/providers/CONTRACT.md, clause M-77), and one in the query generators' `DIALECT_GENERATORS`,
 * composed from the row's request templates where it states them (clause M-50) and from Studio's own generator
 * functions otherwise, and each is a `Record` over the dialects or tab types the bundled declarations state, the keys of
 * the generated records. The first two are the generated records themselves, so a bundled dialect has both by
 * construction; a bundled dialect whose row states no request templates does not compile until Studio holds its
 * generator functions, by the `satisfies` on `DIALECT_GENERATOR_FUNCTIONS`. The generated records carry no annotation
 * and keep each value's literal type, so the type of `QUERY_DIALECTS` and `DIALECT_EDITORS` holds them.
 * `tests/unit/lib/dialect-reader-allowlist.test.ts` holds every other reader of the two fields to a closed list with
 * its owner.
 *
 * Pure and browser-safe: the editor and the server routes read it; the row menus, the result export and the query
 * generators read a dialect's row from the engine's catalog entry instead (`DialectOffers` in src/lib/db/types.ts,
 * `dialectGeneratorsOf` in src/lib/db/query-generators/index.ts). Not published: `src/exports/` does not name it.
 */
export type QueryDialect = NonNullable<ProviderCapabilities["queryDialect"]>;

/** A dialect the bundled engine declarations state: a key of the generated query editor module's dialect record. */
export type BundledQueryDialect = keyof typeof BUNDLED_QUERY_DIALECTS;

/** One dialect's answers to the readers that used to branch on it. */
export interface DialectSpec {
  /** The tab type a connection declaring this dialect opens its tabs as (`resolveTabType`). */
  readonly tabType: QueryTab["type"];
  /**
   * Whether Profile is offered, read only where the language is JSON (`offersColumnProfiling`, over the engine's catalog
   * entry's row).
   */
  readonly offersColumnProfiling: boolean;
  /** Whether the code generator is offered (`offersCodeGeneration`, over the engine's catalog entry's row). */
  readonly offersCodeGeneration: boolean;
  /** Whether Generate Count Query is offered, read for every language (`offersCountQuery`, over the entry's row). */
  readonly offersCountQuery: boolean;
  /**
   * Whether the result export menu offers SQL `INSERT` and `CREATE TABLE` DDL (`offersSqlExport` in
   * `src/lib/db/types.ts`, over the engine's catalog entry's row).
   */
  readonly offersSqlExport: boolean;
  /**
   * The flags whose values query history must never keep (`maskStatementForHistory` in `src/lib/history-mask.ts`).
   * Null means history keeps the statement as typed.
   */
  readonly historyMask: { readonly credentialFlags: readonly string[] } | null;
  /**
   * The requests a tree click and Generate Query write, as templates `DIALECT_GENERATORS` writes them from
   * (docs/providers/CONTRACT.md, clause M-50). Null where the row states none, and the dialect's generators are Studio's
   * own functions.
   */
  readonly generators: DialectRequests;
}

/**
 * Each dialect's answers, the row every engine declaration that names the dialect states in its `editor.dialect`,
 * projected from the admitted declarations into the generated query editor module (docs/providers/CONTRACT.md, clause
 * M-77), which holds every declaration of one dialect to one row. Each engine's reasons for its row are in its provider
 * document (`docs/providers/<type-id>.md`).
 */
export const QUERY_DIALECTS: Readonly<Record<BundledQueryDialect, DialectSpec>> = BUNDLED_QUERY_DIALECTS;

/**
 * The dialect a declaration names, when this registry has a record for it.
 *
 * Undefined both when no dialect is declared and when the declared one has no record. A host's own declaration
 * to `StudioWorkspace` can carry the second, and so can a provider package engine's capabilities, since a package
 * names its own dialect (docs/providers/CONTRACT.md, clause M-50) and provider-meta answers it as that text; it is
 * looked up as an own key, so a name such as `constructor` finds nothing either.
 * A value that is not a string finds nothing too: nothing checks a host's declaration against the union at run
 * time, and an own-key lookup would coerce `["a-dialect"]` to `a-dialect` and throw on an object whose `toString` is not
 * callable, where every per-dialect comparison before the registry simply missed.
 */
export function registeredDialect(
  capabilities: Pick<ProviderCapabilities, "queryDialect"> | undefined,
): BundledQueryDialect | undefined {
  const dialect: unknown = capabilities?.queryDialect;
  return typeof dialect === "string" && Object.hasOwn(QUERY_DIALECTS, dialect)
    ? (dialect as BundledQueryDialect)
    : undefined;
}

/** The registry record of the dialect a declaration names, or undefined as `registeredDialect` is. */
export function dialectSpec(
  capabilities: Pick<ProviderCapabilities, "queryDialect"> | undefined,
): DialectSpec | undefined {
  const dialect = registeredDialect(capabilities);
  return dialect === undefined ? undefined : QUERY_DIALECTS[dialect];
}
