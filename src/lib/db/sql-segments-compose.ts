/**
 * The one composer of an engine's three SQL segments: its SQL text (`sqlText`), its SQL writing (`sqlWriting`) and its
 * migration DDL (`migrationDdl`), each composed at its none where the admitted declaration leaves it out, so a reader
 * takes the composed segments and never reads one of the three off a declaration itself. Its readers are the server
 * catalog's composer and the SQL text request (./server-catalog-compose), the client facts projection
 * (./engine-catalog/projection) and the host's name checks (src/lib/provider-host/held-names.ts and
 * src/lib/provider-host/sql-writing-names.ts).
 *
 * Each default is read from the SDK's table of absent readings (`absentReading`), never written here. Leaf module: it
 * imports the SDK's leaf table of absent readings alone, so the browser and the VS Code extension's backend may take
 * it.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";

/**
 * The three SQL segments of an admitted declaration, each as the declaration states it or left out. Each segment's
 * type is its reader's: the SDK's authored segment, or a projection's entry of it.
 */
export interface SqlSegmentsSource<Text, Writing, Ddl> {
  readonly sqlText?: Text;
  readonly sqlWriting?: Writing;
  readonly migrationDdl?: Ddl;
}

/** An engine's three SQL segments as their readers take them, each required: null where the engine has none. */
export interface ComposedSqlSegments<Text, Writing, Ddl> {
  readonly sqlText: Text | null;
  readonly sqlWriting: Writing | null;
  readonly migrationDdl: Ddl | null;
}

/**
 * `engine`'s three SQL segments composed: each stated segment by reference, and each left out at its absent reading.
 */
export function composeSqlSegments<Text, Writing, Ddl>(
  engine: SqlSegmentsSource<Text, Writing, Ddl>,
): ComposedSqlSegments<Text, Writing, Ddl> {
  return {
    sqlText: engine.sqlText ?? absentReading("engines[].sqlText"),
    sqlWriting: engine.sqlWriting ?? absentReading("engines[].sqlWriting"),
    migrationDdl: engine.migrationDdl ?? absentReading("engines[].migrationDdl"),
  };
}
