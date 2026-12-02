/**
 * The imports between two provider units that the tree holds today, by imported module, each module named relative
 * to `src/lib/db/providers/` and each unit as `crossUnitImports` of `./scan.ts` names it.
 *
 * The guard in `tests/unit/lib/db/provider-imports.test.ts` holds the tree to exactly these pairs: an import of one
 * unit's module by another unit that this list does not name fails as new, and a listed pair the tree no longer holds
 * fails as stale, so the list only shrinks. Every module listed is a shared SQL module, a unit of its own that no
 * engine's name prefixes; no engine's unit imports another engine's.
 */
export interface CrossUnitAllowlistEntry {
  readonly module: string;
  readonly units: readonly string[];
}

export const CROSS_UNIT_IMPORTS: readonly CrossUnitAllowlistEntry[] = [
  {
    // The column type collector is the SDK's /sql, which the file re-exports; each driver reader moves into its
    // engine's package with it.
    module: "sql/column-types.ts",
    units: ["sql/db2", "sql/mssql", "sql/mysql", "sql/oracle", "sql/postgres"],
  },
  {
    // The wire-level cancel of one engine's protocol; it moves into that engine's package with it.
    module: "sql/pg-wire-cancel.ts",
    units: ["sql/postgres"],
  },
  {
    // The legacy SQL base class, retired with the legacy bridge as each engine moves into its package.
    module: "sql/sql-base.ts",
    units: [
      "sql/bigquery",
      "sql/cassandra",
      "sql/databend",
      "sql/db2",
      "sql/druid",
      "sql/duckdb",
      "sql/mssql",
      "sql/mysql",
      "sql/oracle",
      "sql/postgres",
      "sql/search",
      "sql/snowflake",
      "sql/spark",
      "sql/trino",
      "timeseries/influxdb",
    ],
  },
];
