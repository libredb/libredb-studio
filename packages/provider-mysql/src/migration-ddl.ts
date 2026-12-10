/**
 * MySQL's own migration DDL functions, which its manifest names at `migrationDdl.dropIndex` and
 * `migrationDdl.dropForeignKey` and the record's function table serves: MySQL drops an index with `ON <table>` and a
 * foreign key with `DROP FOREIGN KEY`, where the shared forms write `DROP INDEX IF EXISTS` and `DROP CONSTRAINT IF
 * EXISTS`, which MySQL 8 refuses. Studio calls each on its server only, handed names its engine's
 * `sqlWriting.quoteIdentifier` already quoted. Ported from Studio's legacy writers (`MYSQL_DROP_INDEX` and
 * `MYSQL_DROP_FOREIGN_KEY` in src/lib/db/providers/sql/mysql-migration-ddl.ts at a3e79b594) with their statements
 * unchanged.
 *
 * Readings Studio's schema diff was shaped by, moved here from its comments: MariaDB reports `DEFAULT ''` as the value
 * "" with the expression "''", and a snapshot taken before Studio decoded defaults stored the keyword `NULL` for a
 * column with none; `ALTER TABLE` on a view alters nothing it should; the server refuses an index named `PRIMARY`, so a
 * primary key's index is recognised by what it is; and on MariaDB 12.3.2 `CREATE TABLE t (note varchar(20) DEFAULT
 * abc)` is ERROR 1054 while `DEFAULT 'abc'` is accepted.
 */
import type { MigrationIndex } from "@libredb/provider-sdk/sql";

/** The index's drop statement: `DROP INDEX <index> ON <table>;`. */
export const mysqlDropIndex = (index: MigrationIndex, table: string): string => `DROP INDEX ${index.name} ON ${table};`;

/** The foreign key's drop statement: `ALTER TABLE <table> DROP FOREIGN KEY <constraint>;`. */
export const mysqlDropForeignKey = (constraint: string, table: string): string =>
  `ALTER TABLE ${table} DROP FOREIGN KEY ${constraint};`;
