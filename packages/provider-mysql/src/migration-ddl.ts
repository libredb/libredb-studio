/**
 * MySQL's own migration DDL functions, which its manifest names at `migrationDdl.dropIndex` and
 * `migrationDdl.dropForeignKey` and the record's function table serves: MySQL drops an index with `ON <table>` and a
 * foreign key with `DROP FOREIGN KEY`, where the shared forms write `DROP INDEX IF EXISTS` and `DROP CONSTRAINT IF
 * EXISTS`, which MySQL 8 refuses. Studio calls each on its server only, handed names its engine's
 * `sqlWriting.quoteIdentifier` already quoted. Ported from Studio's legacy writers (`MYSQL_DROP_INDEX` and
 * `MYSQL_DROP_FOREIGN_KEY` in src/lib/db/providers/sql/mysql-migration-ddl.ts at a3e79b594) with their statements
 * unchanged.
 */
import type { MigrationIndex } from "@libredb/provider-sdk/sql";

/** The index's drop statement: `DROP INDEX <index> ON <table>;`. */
export const mysqlDropIndex = (index: MigrationIndex, table: string): string => `DROP INDEX ${index.name} ON ${table};`;

/** The foreign key's drop statement: `ALTER TABLE <table> DROP FOREIGN KEY <constraint>;`. */
export const mysqlDropForeignKey = (constraint: string, table: string): string =>
  `ALTER TABLE ${table} DROP FOREIGN KEY ${constraint};`;
