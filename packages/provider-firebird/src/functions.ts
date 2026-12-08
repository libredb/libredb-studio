/**
 * The record's function table: the functions Firebird's manifest names, under the engine's type id, each served to
 * Studio's server by the name the manifest states (./sql-writing, ./migration-ddl).
 */
import { firebirdAddColumn, firebirdColumnDef, firebirdDropColumn } from "./migration-ddl";
import { firebirdBoundEdit } from "./sql-writing";

export const FIREBIRD_FUNCTIONS = {
  firebird: {
    firebirdBoundEdit,
    firebirdColumnDef,
    firebirdAddColumn,
    firebirdDropColumn,
  },
};
