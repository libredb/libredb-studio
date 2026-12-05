/**
 * Wire-compatibility registry (issue #424, Phase 0).
 *
 * Some engines speak the wire protocol of a driver we already ship, so they work
 * through an existing provider with no code of their own. This module is the one
 * place that records which ones, and it deliberately records only what a live
 * probe measured:
 *
 * - `probedVersion` is the version string the engine itself reported during a
 *   gate-4 probe. It is not a supported range and not a guess. An entry without
 *   one fails the unit tests, which is how #424's claim discipline ("connects is
 *   not supported") is enforced rather than merely written down.
 * - `tier` exists because the probes refuted the assumption behind a boolean.
 *   Citus answers all fifteen introspection surfaces; Materialize answers none of
 *   them while still running SQL fine. Both "work", and publishing them under one
 *   word would be the overclaim the issue warns about.
 * - `caveats` are what the probe found broken or misleading, in the user's terms.
 *
 * Two consumers read this: the connection dialog (so a Citus user knows to pick
 * PostgreSQL) and the compatibility table in `docs/providers/README.md`. Neither may
 * hold its own copy of the data. These rows are a bundled engine's relatives only: a
 * provider package's engine's relatives are the ones its manifest's `compatibility`
 * declares, which the dialog and the login line read from its record
 * (`EngineRecord.relatives` in ./server-catalog), never from here.
 */
import type { DatabaseType } from "@/lib/types";
import { BUNDLED_CATALOG, type BundledEngineId } from "./engine-catalog/catalog.generated";
import {
  BUNDLED_CONNECTION_STRING_ACCEPTED,
  BUNDLED_DIALOG_OFFERS_URI,
  BUNDLED_READS_TRUST_MATERIAL,
} from "./engine-catalog/connection-flags.generated";

/**
 * The drivers we ship, i.e. the engines that have a provider, a doc page and an integration test of their own: the
 * engine catalog's ids, in its order, ascending by id (docs/providers/CONTRACT.md, clause M-70). Kept here beside the
 * registry because the published count is "shipped drivers + verified relatives" and both halves must come from the
 * same module or they drift.
 *
 * The catalog is projected from the engine declarations (`./engine-catalog/catalog.generated.ts`, written by
 * scripts/generate-engine-catalog.ts), each engine's `id` authored in its declaration, so the count follows the
 * declarations: an engine is counted exactly when it is bundled, and a hand-written array had no guard at all. Its ids
 * are `BundledEngineId`, the generated record's keys, which the cast below states.
 */
export const SHIPPED_DATABASE_TYPES: readonly BundledEngineId[] = Object.freeze(
  Object.keys(BUNDLED_CATALOG) as BundledEngineId[],
);

/**
 * The shipped ids that are databases a user already runs, in the catalog's order: every engine whose declaration
 * authors `location` as `external`.
 *
 * `libredb` is the embedded store this app carries with it, the one engine whose declaration says `embedded`; every
 * other id is an external engine you point the product at. SQLite and DuckDB are files rather than servers and are
 * still external: each is the user's file, opened from a path they give us. Everything published as a database count
 * means the external set - README.md's "<N> drivers reach <M> named engines", the login hero's engine claim - so the
 * split needs a definition somewhere, and it belongs beside `SHIPPED_DATABASE_TYPES` rather than in the UI that prints
 * it. Filtering `libredb` out by name at each call site is how the two halves of a published count drift apart.
 */
export const EXTERNAL_DATABASE_TYPES: readonly BundledEngineId[] = Object.freeze(
  SHIPPED_DATABASE_TYPES.filter((type) => BUNDLED_CATALOG[type].location === "external"),
);

/** Whether `type` is one of the catalog's own keys, an engine this build bundles. */
function isBundledInCatalog(type: string): type is BundledEngineId {
  return Object.hasOwn(BUNDLED_CATALOG, type);
}

/** True for every shipped id except the embedded store, and false for a value the catalog does not hold. */
export function isExternalDatabaseType(type: DatabaseType): boolean {
  return isBundledInCatalog(type) && BUNDLED_CATALOG[type].location === "external";
}

/**
 * Which shipped engines are handed core's trust material, the CA certificates of the file `NODE_EXTRA_CA_CERTS` names
 * (`TrustMaterial` in `./types`, read once per process by `./trust-material`): true for an engine whose provider's TLS
 * library does not read Node.js's trust store, so the variable never reaches it on its own.
 *
 * `createDatabaseProvider` reads this row, through `typeIdRow`, to set `ProviderBuildContext.trust`: core's material
 * where it is true, `undefined` everywhere else. Node.js adds the variable's certificates to every TLS connection it
 * opens without a `ca` of its own, so a provider on `node:tls`, `node:https`, `fetch` or a driver built on them needs
 * nothing, and is handed nothing.
 *
 * Measured on 2026-11-22 for every type-id whose provider opens TLS, in Verify (system trust) against a server whose
 * certificate only a private CA in `NODE_EXTRA_CA_CERTS` signs: every one reached it but Db2, whose driver, db2-node,
 * verifies with rustls against the operating system's store and never reads the variable. The engines with a
 * configurable host were built through the provider factory on Node.js 26.13.1 in the runner image, Node.js 24.22.1
 * and Bun 1.4.4; RabbitMQ's AMQPS leg was dialled through its `dialAmqp`, not built by the factory, on Node.js 26.13.1
 * in the runner image and Bun 1.4.4;
 * Snowflake, BigQuery and Firestore, whose hosts are fixed on port 443, only on Node.js 26.13.1 in the runner image.
 * Oracle's provider package connects in node-oracledb's Thin mode only, so the Oracle Client's own TLS is never
 * reached. A new provider sets its declaration's
 * `connection.readsTrustMaterial` to true only when its TLS library is not Node's, such as a native addon with a TLS
 * stack of its own, and then hands `requireTrustMaterial(context.trust)` from `./utils/require-trust-material` to its
 * TLS wherever a connection verifies against the system trust store.
 *
 * Each row is the engine's `connection.readsTrustMaterial`, authored in its declaration and projected into
 * `./engine-catalog/connection-flags.generated.ts` (docs/providers/CONTRACT.md, clause M-71): an exhaustive frozen
 * Record over the bundled ids, so a declaration cannot be bundled without answering, and
 * `tests/security/provider-trust-material.test.ts` holds every entry against the material that engine's provider
 * holds when the factory builds it.
 */
export const READS_TRUST_MATERIAL: Readonly<Record<BundledEngineId, boolean>> = BUNDLED_READS_TRUST_MATERIAL;

/**
 * The refusal of an agent-mode Start whose workflow sends statements, on a connection of an engine granted
 * `policy.readRootsRequired` that declares no read roots, and of a provider package's read-only statement session on
 * such a connection (`handedReadRoots` in ./read-roots). Worded without naming an engine, since the runs route and the
 * open answer it for every engine so granted.
 */
export const READ_ROOTS_REQUIRED_SENTENCE =
  "This connection declares no read roots: agent mode reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.";

/**
 * Which shipped engines' connection form offers a URI mode (Spec A section 7): the answer
 * `DB_UI_CONFIG[type].showConnectionStringToggle` gives in `src/lib/db-ui-config.ts`. Kept here because the seed
 * layer must not load `db-ui-config.ts`: it value-imports the React icon components, the reason
 * `src/lib/db/credential-warnings.ts` exists. No seed module reads it yet; the environment-URL source of PR A2
 * will, to keep a pasted URI verbatim only where this answers true, as the form's paste keeps it.
 *
 * Each row is the engine's `connection.connectionString.dialogOffersUri`, authored in its declaration and projected
 * into `./engine-catalog/connection-flags.generated.ts` (docs/providers/CONTRACT.md, clause M-71): an exhaustive
 * frozen Record over the bundled ids, so a declaration cannot be bundled without answering, held equal to the form's own
 * answer for every type by `tests/unit/db/connection-string-records.test.ts`.
 */
export const CONNECTION_FORM_URI_MODE: Readonly<Record<BundledEngineId, boolean>> = BUNDLED_DIALOG_OFFERS_URI;

/**
 * The types whose provider reads `connectionString` (Spec A section 7):
 * getCapabilities().supportsConnectionString. Static because the seed schema
 * decides at load, before any provider exists, and refuses a
 * `connectionString` where this answers false, naming the connection and the type, because a provider that
 * ignores the string would list a connection that opens somewhere else than the file says.
 *
 * Each row is the engine's `connection.connectionString.accepted`, authored in its declaration and projected into
 * `./engine-catalog/connection-flags.generated.ts` (docs/providers/CONTRACT.md, clause M-71): an exhaustive frozen
 * Record over the bundled ids, held equal to every other shipped provider's declaration by the census in
 * `tests/unit/db/connection-string-records.test.ts`.
 */
export const CONNECTION_STRING_ACCEPTED: Readonly<Record<BundledEngineId, boolean>> =
  BUNDLED_CONNECTION_STRING_ACCEPTED;

/**
 * How much of the product works against a wire-compatible engine.
 *
 * - `full` - every introspection surface answered. Caveats may still record data
 *   that is present but inaccurate, which is why a `full` engine can have them.
 * - `partial` - some surfaces answered, some did not. The editor works; parts of
 *   the browser or the monitoring dashboard are blank.
 * - `query-only` - the SQL editor works and nothing else does. Usable, but not as
 *   a managed database.
 */
export type CompatibilityTier = "full" | "partial" | "query-only";

export interface WireCompatibleEngine {
  /** The engine's name as a user would say it, e.g. "Citus". */
  name: string;
  /** The shipped type-id whose driver serves it unchanged. */
  via: DatabaseType;
  /** How much of the product worked during the probe. */
  tier: CompatibilityTier;
  /** The exact server version a live gate-4 probe reported. Never a range. */
  probedVersion: string;
  /** One-line, user-facing notes on what does not work or misleads. */
  caveats: readonly string[];
}

/**
 * Verified relatives, each measured by a live gate-4 probe on 2026-08-18, with
 * TimescaleDB, YugabyteDB, TiDB and StarRocks added from a second probe run on
 * 2026-08-20, Apache Cloudberry and Vitess from a third run the same day,
 * AlloyDB Omni from a fourth run the same day, OceanBase Community Edition
 * and SingleStore from a fifth run the same day, ScyllaDB from a sixth run on
 * 2026-08-21/22, Apache Doris, Garnet and both Percona distributions from a seventh run
 * on 2026-08-26, ParadeDB and OrioleDB from an eighth on 2026-08-27, and
 * VictoriaMetrics, the first relative of the `prometheus` driver, from a ninth on 2026-09-23.
 * Databend, probed in the eighth run, is no longer a relative: it ships as the `databend`
 * type-id over its own HTTP query API, and one product is never counted twice.
 * The MySQL-wire relatives among them (MariaDB, both Percona Server for MySQL, TiDB, StarRocks, Apache Doris, Vitess,
 * OceanBase and SingleStore) are no rows here either: MySQL is served from its provider package, whose manifest's
 * `compatibility` states them (packages/provider-mysql/libredb-provider.json).
 * Names still awaiting an instance are tracked in issue #424, never here: there
 * is no "pending" state on purpose, because a reader cannot tell a pending entry
 * from a probed one. A name that WAS probed and did not earn an entry has no
 * representation here either - Cloud Spanner's PostgreSQL dialect answered 1 of 15
 * surfaces, and QuestDB 10.0.1 failed the one surface a query-only row exists to claim -
 * so those results are recorded in `docs/providers/README.md` beside this table, with the
 * number that refused each of them.
 *
 * QuestDB is the entry NOT to add back without re-reading that section. It looks like a
 * query-only relative from the provider's side and is not one from the product's: the
 * editor always attaches a `queryId`, the provider then issues `SELECT pg_backend_pid()`
 * first, and QuestDB has no such function - so `provider.query(sql)` answers three rows
 * while pressing Run answers a 500. Same shape as Cloud Spanner, found the same way,
 * and only in a browser.
 */
export const WIRE_COMPATIBLE_ENGINES: readonly WireCompatibleEngine[] = [
  {
    name: "Citus",
    via: "postgres",
    tier: "full",
    probedVersion: "citus 14.1-1 on PostgreSQL 18.4",
    caveats: [
      "Row counts and sizes for a distributed table are wrong rather than missing: PostgreSQL statistics describe only the empty coordinator parent, not the shards.",
      "The citus_tables and citus_schemas views appear in the object browser alongside your own tables.",
    ],
  },
  {
    name: "CockroachDB",
    via: "postgres",
    tier: "partial",
    probedVersion: "CockroachDB CCL v26.2.6",
    caveats: [
      "The object browser now lists real tables (previously empty, #38680): the schema query recovers from the missing pg_total_relation_size() builtin by falling back to an unmeasured (0-byte) size instead of failing outright. Foreign keys and indexes are unaffected by this and continue to work.",
      "The overview panel loads with connections/size/uptime marked unavailable rather than failing outright: pg_postmaster_start_time(), pg_size_pretty() and pg_tablespace_location() do not exist there.",
      "Its table and index counts are the user's own. CockroachDB documents exactly four system schemas, and crdb_internal objects reach pg_tables even though information_schema's BASE TABLE filter never shows them - so before those two schemas were excluded, the overview counted 98 tables (93 crdb_internal, 3 pg_extension) for the 2 the object browser listed, and the two panels disagreed inside one app.",
      "Performance metrics, slow queries and active sessions do work: the pg_stat_* views CockroachDB provides are enough for them.",
      'The Explain panel works, and shows what the query really did. CockroachDB refuses PostgreSQL\'s parenthesised options (`at or near "analyze": syntax error`, and `JSON` is legal there only beside DISTSQL, where it answers a processor diagram rather than a plan), so the grammar is measured at connect and this server gets its own unparenthesised EXPLAIN ANALYZE. Until it was measured the panel showed its "no execution plan" empty state, so a failed plan request read as a query with no plan.',
      "Maintenance offers Analyze on one table and nothing else. CockroachDB has no VACUUM, no REINDEX and no whole-database ANALYZE (each a 42601 syntax error), so the provider asks the server at connect which of PostgreSQL's six maintenance statements its grammar has and draws no control for the rest; measured on v26.3.2 on 2026-10-04 (#1387). Until then all three were offered and each click answered HTTP 500 with the parser's error.",
      "Monitoring > Tables and Storage, and the Admin > Operations table list, work. Two things were in the way. The size builtins took a concatenated name, which CockroachDB refused with `pg_size_pretty(): unknown signature: pg_table_size(string)` and which failed the whole read; they take pg_stat_user_tables.relid now (#1436). The rows were then still missing, because pg_stat_user_tables and pg_stat_all_tables both carry zero rows here while pg_class holds the user's tables, so the read falls back to pg_class when the view answers none (#1540). Measured on v26.3.2 on 2026-10-05: three user tables, listed with their names and no figures at all - reltuples, pg_table_size(), pg_indexes_size() and pg_total_relation_size() each answer NULL for a table it has, so every number is absent rather than zero, and the per-table maintenance actions are reachable again.",
      "The Source tab shows a function's or procedure's definition with no Edit control. An edit is applied between two DO blocks that check the routine was not changed meanwhile, and CockroachDB runs an empty DO block but refuses PERFORM inside one (0A000, `unimplemented: this syntax`) and has no pg_proc.xmin (42703), so the provider asks the server at connect whether it runs that guard and offers no edit where it does not; measured on v26.3.2 on 2026-10-08 (#1437). Until then Edit was offered and every apply was refused after the reader had typed it.",
    ],
  },
  {
    name: "Materialize",
    via: "postgres",
    tier: "partial",
    probedVersion: "Materialize 26.40.0 (advertises PostgreSQL 9.5)",
    caveats: [
      'The object browser lists tables and columns (previously nothing worked at all, #38680). The object reads carry none of the constructs Materialize refuses or lacks - no MATERIALIZED CTE hint, no pg_total_relation_size(), and jsonb_agg()/jsonb_build_object() rather than the json_agg()/json_build_object() it does not have (#1075) - and they read keys from pg_constraint rather than information_schema.constraint_column_usage, which Materialize does not implement, so they answer on the first attempt, measured on v26.44.1 on 2026-10-24. Foreign keys and primary keys are empty for a reason that is not ours: Materialize has neither. CREATE TABLE refuses both, "a primary key or unique constraint is not supported" and "column constraint: REFERENCES ... not yet supported", and its pg_constraint holds no row for a user table because there is nothing to put in it. An index made with CREATE INDEX is read with its columns, measured 2026-09-24.',
      "The monitoring dashboard loads with every statistic marked unavailable rather than erroring the whole page: Materialize has no pg statistics catalog and no size functions. All seven tabs render. Three panels - the Tables tab's breakdown and the Storage tab's tablespaces and largest-tables list - are absent rather than empty, each showing Materialize's own sentence under the heading \"This engine does not publish this\" rather than an error, because the message names a pg_ object that is simply not there.",
      "Materialized views are listed beside tables in the object browser, with their columns. Materialize reports them through information_schema.tables as table_type = 'MATERIALIZED VIEW' and they are what its users actually work with, so a browser that listed only BASE TABLE hid the product: revenue_by_region was invisible while the three plain tables showed.",
      "The Explain panel works. Materialize has no rule for EXPLAIN's parenthesised options at all - `(FORMAT JSON)` is refused the same way `(ANALYZE, BUFFERS, FORMAT JSON)` is, and the error names only the first token inside them - and no EXPLAIN ANALYZE either, so the grammar is measured at connect and this server gets the plain EXPLAIN, whose physical plan names the relations it reads, the join strategy and the filters it pushed down. The JSON form its docs publish is not used: it carries no relation names, only internal ids.",
      "Row counts are blank rather than zero. Materialize answers -1 from pg_class.reltuples - PostgreSQL's never-counted sentinel - for tables, views and materialized views alike, so there is no estimate to show and the browser draws no badge. It used to show 0, which read as a measurement nobody made; a table holding three rows said it held none.",
      "In the object tree, the Functions and Procedures folders show Materialize's own sentence, column \"p.prokind\" does not exist, and do not open; every other folder in the tree counts and lists. Materialize's pg_proc has no prokind column, so it cannot say which routine is a function and which a procedure. It reports that as SQLSTATE XX000 rather than PostgreSQL's 42703, and while the object browser keyed its fallback on 42703 every folder in every schema showed that sentence and nothing could be opened. The fallback now keys on the column the refusal names, under any SQLSTATE, measured on Materialize v26.44.1 on 2026-10-04. Object search, the object inventory and the agent's inventory grounding still list the routine kinds and fail there (D226 in the backlog). A source created from a load generator is listed under Tables, because Materialize's pg_class reports it as an ordinary table.",
    ],
  },
  {
    name: "RisingWave",
    via: "postgres",
    tier: "partial",
    probedVersion: "RisingWave 3.0.4 (advertises PostgreSQL 13.14.0)",
    caveats: [
      'The object browser lists tables and materialized views. It was unavailable until the listing learned to drop pg_class.reltuples, which RisingWave has no column for. The earlier reading of this blamed the schema query\'s LEFT JOIN pg_class ON (...)::regclass, which measurement refuted: that join binds, and RisingWave simply reports an unbindable column as "missing FROM-clause entry for table c", so a column defect reads as a join defect.',
      "Row counts and sizes are blank rather than zero: neither pg_class.reltuples nor pg_total_relation_size() exists to answer, and an unmeasured number is shown as absent rather than as 0.",
      "The monitoring dashboard loads rather than erroring the whole page, with most statistics marked unavailable. Slow-query and active-session panels stay empty (not merely unavailable) because RisingWave also rejects a parameterised LIMIT. This caveat used to say RisingWave has no pg statistics catalog at all, which measurement refuted: pg_stat_user_tables exists and carries a row per table, relid included, while pg_stat_all_tables does not exist, so the absence is per view and not wholesale.",
      "Monitoring > Tables lists the user's tables with their real table and index sizes, where the whole read used to fail. RisingWave binds neither pg_size_pretty() nor pg_total_relation_size(), but answers pg_table_size(relid) and pg_indexes_size(relid), so the byte counts are formatted in-process and only the total is left unmeasured. Measured on 3.1.0 on 2026-10-04 (#1436): a seeded table reads 44 B of table and 0 B of indexes with the total shown as N/A, where before the panel carried `Failed to bind expression: pg_size_pretty(pg_table_size(quote_ident(schemaname) ...))`.",
      "Expanding a table, a view or a materialized view shows its columns, with their types and in the table's own order, through describeObject() and describeObjects() alike, measured 2026-09-24 (#1075). This caveat used to call the gap the engine's, and it was ours: RisingWave has no json type and refused the json_agg(), json_build_object() and '[]'::json the reads were built with, while it answers every jsonb form, which is what the reads use now. It also refuses a subquery inside an aggregate call, which is how an index's column list was built; that is a LATERAL join now.",
      "Nullability and defaults are read from the engine's catalog, which states neither: pg_attribute answers attnotnull false for every column, so a NOT NULL column and a primary key both read nullable, and pg_attrdef is empty, so no column shows a default, one declared with DEFAULT included. The nullability half is filed as D119.",
      "Foreign keys are empty because RisingWave has none: CREATE TABLE refuses REFERENCES in both its column and its table form. The primary key is listed as an index named after its table, and an index lists every column pg_index.indkey names, which on RisingWave is the key columns followed by every column the index carries, the primary key always among them: an index on (amount, customer_id) of a four-column table reads as amount, customer_id, order_id, note.",
      "No maintenance operation is offered. RisingWave has none of VACUUM, ANALYZE and REINDEX in PostgreSQL's form, and because its BEGIN opens no transaction the connect-time probe cannot ask about them without running them, so it asks nothing and offers none; measured on 3.1.0 on 2026-10-04 (#1387).",
    ],
  },
  {
    name: "OrioleDB",
    via: "postgres",
    tier: "full",
    probedVersion: "OrioleDB beta 16 on PostgreSQL 18.4 (nightly of 2026-08-24)",
    caveats: [
      "All fifteen surfaces answer, the object browser is clean (2 objects for 2 user tables) and row counts are exact - 2000 read as 2000 - with a foreign key and its indexes read back.",
      "Every index reads 0 bytes in the object browser and the table statistics: an OrioleDB table keeps its indexes in its own storage and pg_indexes_size() returns 0 for it, the same shape as YugabyteDB's DocDB.",
      "The cache hit ratio is absent rather than wrong: OrioleDB has its own buffer manager, so pg_statio_user_tables stays at 0 hits and 0 reads and the panel reads N/A.",
      "version() DOES name OrioleDB, and the string carries the build hash and date, because the project publishes nightly images only - there is no released tag to pin.",
    ],
  },
  {
    name: "TimescaleDB",
    via: "postgres",
    tier: "full",
    probedVersion: "TimescaleDB 2.29.2 on PostgreSQL 17.11",
    caveats: [
      "Row counts and sizes for a hypertable are wrong rather than missing: PostgreSQL statistics describe the empty parent table, not the chunks the rows live in. Measured on a 31-chunk hypertable, pg_total_relation_size() answered 24576 bytes where the extension's own hypertable_size() answered 2498560 - about a hundredfold understatement. Excluding the chunk schemas from the browser does not change this, because the parent is what the size is read from either way.",
      "The object browser now lists only user tables. TimescaleDB's own seven schemas are excluded, so a database whose sole hypertable had 31 chunks went from 61 objects to the 2 the user created: 34 came from _timescaledb_internal, 22 from _timescaledb_catalog and 3 from _timescaledb_cache.",
      "The overview shows the PostgreSQL version, not the TimescaleDB extension version.",
      "The agent grounds a stock install: the column capture is one row per table rather than one row per column, so the extension's own catalogs no longer overflow the 200-row budget. On a database with real hypertable data every chunk still appears as its own table in the inventory.",
    ],
  },
  {
    name: "YugabyteDB",
    via: "postgres",
    tier: "full",
    probedVersion: "YugabyteDB 2.25.2.0-b0 (advertises PostgreSQL 15.12)",
    caveats: [
      "Row counts and sizes read 0 until someone runs ANALYZE on the table, so a full database can look empty in the object browser.",
      "Index sizes always read 0 bytes, before and after ANALYZE: index storage lives in DocDB, where pg_relation_size() cannot see it.",
      "The overview's database size reads 0 bytes even with populated tables.",
      "Index types read lsm rather than btree - that is YugabyteDB's real storage, not a misreading.",
      "Reindex is not offered: YugabyteDB refuses REINDEX in both forms (0A000 REINDEX not supported yet), and the provider asks at connect. Vacuum is offered, and its result quotes the server's NOTICE that VACUUM is a no-op there rather than claiming it completed; measured on 2026.1.2.0 on 2026-10-04 (#1387).",
    ],
  },
  {
    name: "Apache Cloudberry (incubating)",
    via: "postgres",
    tier: "partial",
    probedVersion: "PostgreSQL 14.4 (Apache Cloudberry 2.1.0-incubating)",
    caveats: [
      "Table statistics and index statistics are unavailable: both fail with the same engine error, \"query plan with multiple segworker groups is not supported\", which is Cloudberry's MPP planner restriction rather than a missing catalog. The monitoring dashboard itself answers - its overview and performance tabs read connections, database size, table count, deadlocks and checkpoint stats normally - and it is specifically the Tables tab's per-table breakdown and the Storage tab's largest-tables list that fail. Each failing panel says \"This database could not answer this panel\" and prints the engine's error under it, so the planner restriction is not presented as a connection fault.",
      "Row counts and sizes read after ANALYZE are correct - 2000 rows for 2000 rows and 576 KB for 589824 bytes - so the object browser here is not the kind that misleads; what they read before ANALYZE was not probed.",
      "The object browser now lists only user tables: pg_ext_aux, which holds the PAX auxiliary tables pg_pax_fastsequence and pg_pax_tables, is excluded along with gp_toolkit, pg_aoseg and pg_bitmapindex, so the count went from 4 objects to the 2 the user created. Cloudberry's schema documentation lists the latter three but not pg_ext_aux, which is here on measurement rather than on the doc's authority.",
      'Its two failing panels keep the heading "This database could not answer this panel" and print the planner\'s own sentence, which is the right reading: pg_stat_user_tables exists here and is readable, so a differently shaped statement could still succeed - unlike an engine that simply has no such function. A foreign key is read back as if it were enforced but is not: Cloudberry accepts ALTER TABLE ... ADD CONSTRAINT with a warning that referential integrity constraints are not supported, and an orphan insert then succeeds.',
      "The overview's database size reads 62 MB against roughly 900 KB of user tables, which is catalog and segment overhead rather than your data.",
      "The agent needs a least-privilege agent role to ground a run: connecting as the cluster's own gpadmin is refused because the execution profile reads that role as too broad. With that role the capture succeeds.",
      "Apache publishes build images only, so the probe ran on a third-party image (woblerr/cloudberry:2.1.0-incubating); no image from the project itself was measured.",
    ],
  },
  {
    name: "AlloyDB Omni",
    via: "postgres",
    tier: "full",
    probedVersion: "PostgreSQL 17.9 (AlloyDB Omni 17.9.0)",
    caveats: [
      'The version panel cannot be told apart from a stock PostgreSQL 17: version() reports only "PostgreSQL 17.9 on x86_64-pc-linux-gnu" and names AlloyDB nowhere, so the product identity is visible only in the alloydb.* settings and in the image tag.',
      "Row counts and sizes are exact, checked against the engine: 2000 rows read as 2000, and 270336 total bytes as 270336 (180224 table plus 90112 index). Foreign keys are both read back and enforced.",
      "The object browser now lists only user tables, and by ownership rather than by name: pg_depend is asked which schemas an extension created, which answers google_ml AND ai where a hardcoded name list had caught only the first. The count went from 10 objects to the 2 the user created. Google's documentation names the google_ml_integration extension but never its schema. Excluding by name would have hidden a schema from any user who happened to call one google_ml; a user's own schema is never extension-owned.",
      "The browser understates what the image installed: outside the system schemas there are 70 objects for 2 user tables, because 49 extension VIEWS are installed into public itself (g_columnar_* x27, google_db_advisor_* x18, g_agg_stat_statements, g_lap_timer, hypopg_list_indexes and a columnar vectorized-join view), plus 4 views in ai and 11 more in google_ml. They are hidden only because the schema query filters table_type = 'BASE TABLE'.",
      "Those eight google_ml tables are readable by a role with no grants at all: a LOGIN role given only CONNECT, with ALL revoked on schema public, still lists them and answered SELECT count(*) FROM google_ml.supported_vertex_models with 15 rows.",
      'The slow-query panel is always empty and health says why: pg_stat_statements ships with the image but is not installed in it, reported as "pg_stat_statements extension not enabled".',
      "The columnar engine is off by default and turning it on needs ALTER SYSTEM plus a restart, not a reload. With it on, the on-disk sizes stay exact but do not count the columnar copy.",
      "The agent needs a least-privilege agent role to ground a run: the image's own postgres superuser is refused because the execution profile reads that role as too broad. With that role the capture succeeds, over an inventory of 69 objects of which 2 are the user's.",
      "Probed on the 17.9.0 image only; the 15.x and 16.x lines were not probed.",
    ],
  },
  {
    // Read this entry beside OrioleDB below: both are `full`, and what each costs the user
    // is the opposite of the other. ParadeDB's cost is WIDTH - nine extensions in the
    // object browser - and OrioleDB's is DEPTH, its own storage being invisible to
    // PostgreSQL's size functions. Neither caveat belongs on the other row.
    name: "ParadeDB",
    via: "postgres",
    tier: "full",
    probedVersion: "ParadeDB 0.25.4 on PostgreSQL 18.6",
    caveats: [
      "All fifteen surfaces answer and the numbers are correct, but the object browser lists 41 objects for 2 user tables and 74 indexes: ParadeDB ships nine extensions, and PostGIS, its tiger geocoder, pg_ivm and paradedb's own tables are all in there.",
      "Agent plan mode WORKS here, and the reason is worth knowing because the opposite was expected: the grounding capture reads what the ROLE can see, and an unprivileged role sees 168 columns where a superuser sees 539 - the tiger geocoder's 425 are not readable - so the capture stays under its 200-row ceiling and a plan run grounded on 21 tables. Connect as a least-privilege role, not as a superuser: the execution profile refuses a superuser outright, on any PostgreSQL.",
      "version() names PostgreSQL only, so the version panel cannot tell a ParadeDB apart from a stock PostgreSQL 18.6. The release is in the image tag, nowhere the provider reads.",
    ],
  },
  {
    // The drop-in pair, and they are two entries rather than one because they are served by
    // two different drivers - the invariant here is one row per (engine, driver) claim.
    // Read them together anyway: the measurements are identical except for which of the two
    // publishes its own name where the provider looks.
    name: "Percona Distribution for PostgreSQL",
    via: "postgres",
    tier: "full",
    probedVersion: "Percona Server for PostgreSQL 18.6.1 on PostgreSQL 18.6",
    caveats: [
      "Behaves as PostgreSQL throughout: all fifteen surfaces answer, row counts and sizes are correct (2000 rows read as 2000, 131072 bytes as 131072), and a foreign key is read back with its indexes.",
      "The version panel names Percona, unlike the MySQL distribution below: version() answers PostgreSQL 18.6 - Percona Server for PostgreSQL 18.6.1, so there is nothing to mistake for stock PostgreSQL.",
      "Slow queries are empty until pg_stat_statements is enabled, which is stock PostgreSQL behaviour and not a Percona property.",
    ],
  },
];

/** The verified relatives served by one shipped driver, in registry order; none for any other engine id. */
export function compatibleEnginesFor(type: string): readonly WireCompatibleEngine[] {
  return WIRE_COMPATIBLE_ENGINES.filter((engine) => engine.via === type);
}

/**
 * What `connectableProductCount` reads of a served engine record (`EngineRecord` in ./server-catalog): its location and
 * its declared relatives. Stated here rather than imported, so this module's type graph stays off the server catalog's,
 * which every module reading the connection form would otherwise typecheck (tests/unit/lib/db/connection-form.test.ts).
 */
interface CountedRecord {
  readonly client: { readonly location: string };
  readonly relatives: readonly unknown[];
}

/**
 * The counting rule for #424's claim discipline: a published count is the external
 * engines plus the relatives an actual probe verified, and nothing else.
 *
 * Renamed from `verifiedEngineCount`, and the rename is the fix rather than a
 * tidy-up. That function counted `SHIPPED_DATABASE_TYPES`, which includes the
 * embedded store, so it answered 33 while README.md published 32 for the same
 * claim. Both numbers were defensible and neither said which set it was counting,
 * which is precisely the failure a single definition exists to prevent: a count is
 * wrong when its denominator is unstated, not when its digit is stale.
 *
 * The name now says the set. A product is countable here when a user can point the
 * app at it, so the embedded store is out of both halves of the sum.
 *
 * It counts the served records `engines` hands it: each one whose location is external,
 * then Studio's bundled relatives (`WIRE_COMPATIBLE_ENGINES`), then every relative a
 * served record's package declares (`EngineRecord.relatives`), so a relative counts
 * exactly once whichever side states it.
 *
 * Still no runtime consumer: README.md and the docs table are markdown and quote the
 * number as prose, and the login hero prints the two halves separately - the external
 * count in the proof row, the relatives count in the relatives line - rather than their
 * sum. This exists
 * so the arithmetic has one definition, and the unit test pins it.
 */
export function connectableProductCount(engines: ReadonlyMap<string, CountedRecord>): number {
  const records = [...engines.values()];
  return (
    records.filter(({ client }) => client.location === "external").length +
    WIRE_COMPATIBLE_ENGINES.length +
    records.reduce((count, { relatives }) => count + relatives.length, 0)
  );
}
