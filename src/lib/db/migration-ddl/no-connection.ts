/**
 * The migration DDL with no connection open: the shared standard statements of `shared.ts`, under a header that names
 * no engine (`-- Dialect: none (no connection open)`, written by `generateMigrationSQL`). Written from `shared.ts`
 * alone rather than from any engine's row, so changing an engine never moves this answer.
 */
import {
  BEGIN_COMMIT,
  standardAddColumn,
  standardAddForeignKey,
  standardColumnDef,
  standardCreateIndex,
  standardCreateTableForeignKey,
  standardDropColumn,
  standardDropForeignKey,
  standardDropIndex,
  standardDropTable,
  standardModifyColumn,
  standardPrimaryKey,
} from "./shared";
import type { MigrationDdlSpec } from "./types";

export const NO_CONNECTION_MIGRATION_DDL: MigrationDdlSpec = {
  tableDdl: "written",
  transactionWrapper: BEGIN_COMMIT,
  createTable: { kind: "written", primaryKey: standardPrimaryKey, foreignKey: standardCreateTableForeignKey },
  columnDef: standardColumnDef,
  createIndex: standardCreateIndex,
  dropIndex: standardDropIndex,
  addForeignKey: standardAddForeignKey,
  dropForeignKey: standardDropForeignKey,
  addColumn: standardAddColumn,
  dropColumn: standardDropColumn,
  dropConstrainedColumn: null,
  modifyColumn: standardModifyColumn,
  dropTable: standardDropTable,
};
