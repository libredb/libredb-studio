/**
 * Apache Cassandra's own migration DDL functions, which its manifest names at `migrationDdl.columnDef`,
 * `migrationDdl.addColumn` and `migrationDdl.dropColumn` and the record's function table serves: a CQL column is a name
 * and a type, and CQL adds and drops one with no COLUMN keyword. Studio calls each on its server only, handed names its
 * engine's `sqlWriting.quoteIdentifier` already quoted. Ported from Studio's legacy writers (`CASSANDRA_COLUMN_DEF`,
 * `CASSANDRA_ADD_COLUMN` and `CASSANDRA_DROP_COLUMN` in src/lib/db/providers/sql/cassandra/migration-ddl.ts at
 * a3e79b594) with their statements unchanged; each was measured against a live server.
 */
import type { MigrationColumn } from "@libredb/provider-sdk/sql";

/**
 * A column's definition, `<name> <type>`. Measured on 5.0.9: `name TEXT NOT NULL`, `name TEXT UNIQUE` and `name TEXT
 * DEFAULT 'x'` are each "no viable alternative at input": nullability is not a column property in CQL (only a
 * primary-key component cannot be null) and there are no defaults at all.
 */
export const cassandraColumnDef = (column: MigrationColumn, quoted: string): string =>
  `${quoted} ${column.targetType || column.sourceType || "TEXT"}`;

/**
 * The statement adding the column `definition`: `ALTER TABLE <table> ADD <definition>;`. Measured on 5.0.9: `ADD COLUMN
 * extra TEXT` is "mismatched input 'TEXT' expecting EOF" while `ADD extra text` succeeds.
 */
export const cassandraAddColumn = (definition: string, table: string): string =>
  `ALTER TABLE ${table} ADD ${definition};`;

/**
 * The statement dropping `column`, named `quoted`: `ALTER TABLE <table> DROP <column>;`. Measured on 5.0.9: `DROP COLUMN
 * extra` is "mismatched input 'extra' expecting EOF" while `DROP extra` succeeds.
 */
export const cassandraDropColumn = (_column: MigrationColumn, quoted: string, table: string): string =>
  `ALTER TABLE ${table} DROP ${quoted};`;
