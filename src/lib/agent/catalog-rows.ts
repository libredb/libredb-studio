/**
 * Reading a catalog statement's rows back into tables (#1821): the cell readers that tolerate
 * what each driver returns, and the mutable table index an engine's row builder fills.
 *
 * A leaf on purpose, importing only the SDK, so an engine module that turns its own catalog rows
 * into an inventory takes these without importing `context-snapshot.ts`. The whole module is the SDK's own
 * (`@libredb/provider-sdk/agent`), re-exported, so a provider package's capture builder reads its rows and fills its
 * tables with the same functions and types as Studio's own engine overlays.
 */

export {
  attach,
  type CapturedTable,
  type CatalogRows,
  type ComposedKindResolver,
  emptyTable,
  markPrimary,
  numeric,
  qualified,
  type TableIndex,
  text,
  truthy,
} from "@libredb/provider-sdk/agent";

/**
 * How one dialect's inventory is read: which catalog kinds to ask for, and how to
 * turn their rows into tables.
 *
 * A dialect whose `catalogCapture` is `"unsupported"` gets no composed snapshot: its
 * inventory is the provider's own (`captureFromProvider` in `context-snapshot.ts`).
 * `catalogRead` holds the same served-dialect decision for the tool the model
 * drives; the duplication is deliberate rather than shared, because the two answer
 * different questions — one is "can a statement be composed", the other is "can its
 * rows be read back into an inventory" — and a dialect can honestly gain the first
 * before the second. A dialect that composes but declares no capture yields no
 * composed snapshot, which is the safe direction.
 *
 * `kindWords`:
 * The engine's own word for what a relation IS, mapped onto the kind id the PROVIDER
 * declares (#789 fix round 3).
 *
 * The composed path does not ask a provider to describe itself: it writes the catalog
 * statement for the dialect and drives it through `queryReadOnly` inside the run's
 * read-only envelope, which is why `catalogCapture` exists at all. The kind is carried the
 * same way as every other fact that path carries - selected by the statement and folded
 * out of the rows - rather than by reaching for the curated object surface, whose four
 * methods send their statements through `provider.query` and would leave the envelope
 * (fix round 2, and the tests that pin it stay exactly as they are).
 *
 * TWO VOCABULARIES MEET HERE and only one of them may reach a run. The catalog answers
 * the ENGINE's word - a `pg_class.relkind` character, a `sqlite_schema.type` string - and
 * what the tree, the object routes and `addressableObjects` all speak is the PROVIDER's
 * declared kind id. So the map's right-hand side is copied from the provider's own
 * mapping and pinned to it by a source test, the same way `POSTGRES_SYSTEM_SCHEMAS` is:
 *
 *  - PostgreSQL: `postgres.ts`'s `COUNTS_RELATION_ARM` is the CASE its own counts and
 *    listings are taken from, so a relation this path calls a `view` is the one its
 *    object browser draws under Views.
 *  - SQLite: `sqlite_schema.type` carries exactly the four words SQLite's provider package declares as
 *    ids, so the map is the identity. The composed catalog read selects `table` and
 *    `view` only; the other two are here because the map is the engine's vocabulary and
 *    not this reading's sample of it (ruling 5a).
 *
 * An engine word with no entry - a PostgreSQL foreign table, `relkind = 'f'`, which
 * `information_schema.columns` really does answer for - and an id this CONNECTION does
 * not declare both resolve to NO KIND. The object still reaches the model, named and with
 * its columns, under no word at all: a missing fact filled in with the commonest value is
 * exactly how a view came to be handed over as a table, and a kind the provider never
 * declared is one the tree draws no folder for, so a run and the tree would disagree
 * about what a thing is.
 */
export type { AgentCatalogCapture } from "@libredb/provider-sdk/agent";
