/**
 * The SQL Studio's server writes for an engine whose provider package names a function of its own at an SQL writing or
 * migration DDL slot (the SDK's `PACKAGE_SQL_WRITING_SLOTS`: the result export's typed literal, type read from a
 * sample and CREATE TABLE key clause, and the inline edit's bound edit; and `PACKAGE_MIGRATION_DDL_SLOTS`: the migration's column definition, index
 * and foreign key drops and added, dropped and changed column). The browser never runs a package's code, so its own SQL
 * writing row binds a refusal at those slots (`SqlWrittenOnServerError`, src/lib/db/sql-writing/index.ts) and it asks
 * here: the standalone shell through `POST /api/db/sql-writing`, the embedded workspace through its host, whose server
 * answers with the published library's `writeEngineSql` (./library-admission). Which forms an engine's server writes is
 * read from its catalog entry (`sqlWrittenOnServer`, `migrationWrittenOnServer`), never from a type.
 *
 * Each form is written by Studio's own writer, the one the browser runs for every other engine, over a row composed
 * here with the package's functions bound in the slots it names them at: `buildSqlExport` (src/lib/export/result-export.ts)
 * over the SQL writing row `composeSqlWriting` composes, `generateMigrationWith` (src/lib/schema-diff/migration-generator.ts)
 * over the migration DDL row `composeMigrationDdl` composes, and the inline edit's bound values over the row's bound
 * edit. Each package function is called through Studio's one entry into the package's function table
 * (`callPackageFunction`, ./package-functions), synchronously, handed frozen copies, its answer held to its slot's form
 * and bound by the SDK's `checkFunctionAnswer`: a failure is a `PackageFunctionError` in Studio's words, logged once by
 * engine, slot and kind, nothing the function wrote or was handed among them, so no cell of an exported row reaches a
 * log line. A typed literal's `{ unwritable }` answer is Studio's `UnwritableValue`, so the row is skipped and named in
 * the file as a bundled writer's refusal is.
 *
 * The rows an export is written from are the ones the caller sends, as its person sees them: the standalone shell masks
 * them before it sends them, so the server writes exactly the masked text it was sent, and reads no row itself.
 *
 * The input is held to `SqlWritingInput` here (`sqlWritingInput`) before anything is called, for the route and the
 * library alike, since both read a value a browser sent.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import { ANSWER_LIST_MAX } from "@libredb/provider-sdk/calls";
import {
  type MigrationColumn,
  type MigrationIndex,
  PACKAGE_MIGRATION_DDL_SLOTS,
  PACKAGE_SQL_WRITING_SLOTS,
  SHARED_MIGRATION_DDL_FUNCTIONS,
  SHARED_SQL_WRITING_FUNCTIONS,
} from "@libredb/provider-sdk/sql";
import {
  composeMigrationDdl,
  migrationWrittenOnServer,
  type PackageMigrationDdlFunctions,
} from "@/lib/db/migration-ddl";
import type { ColumnDiff, IndexDdl, MigrationDdlSpec, TableDdlWritten } from "@/lib/db/migration-ddl/types";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { servesSqlText } from "@/lib/catalog/client-catalog-of";
import type { SqlTextEngine } from "@/lib/db/sql-grammar";
import {
  composeSqlWriting,
  type PackageSqlWritingFunctions,
  type SqlWritingEngine,
  sqlWrittenOnServer,
} from "@/lib/db/sql-writing";
import { UnwritableValue } from "@/lib/db/sql-writing/export-shared";
import type { ExportSpec, InlineEditSpec, SqlWritingSpec } from "@/lib/db/sql-writing/types";
import type { SqlWritingAnswer, SqlWritingInput } from "@/lib/db/types";
import { buildSqlExport } from "@/lib/export/result-export";
import { generateMigrationWith } from "@/lib/schema-diff/migration-generator";
import type { ColumnDiff as SchemaColumnDiff, SchemaDiff } from "@/lib/schema-diff/types";
import type { IndexSchema } from "@/lib/types";
import { callPackageFunction } from "./package-functions";

/** The most bytes a body of `POST /api/db/sql-writing` may hold, named once where the browser's chunker reads it. */
export { SQL_WRITING_BODY_MAX_BYTES } from "@/lib/export/sql-export-chunks";

/**
 * The sentence a form is refused with where the engine's provider package names no function of its own for it, before
 * any call: Studio writes that SQL in the browser. The route and the library's writer both refuse with it.
 */
export const SQL_WRITTEN_IN_BROWSER_SENTENCE =
  "Studio writes this SQL in the browser: the engine's provider package names no function of its own for it.";

/**
 * A form of an engine's SQL asked of Studio's server where its provider package names no function of its own for it,
 * refused with `SQL_WRITTEN_IN_BROWSER_SENTENCE` before any call.
 */
export class SqlWrittenInBrowserError extends Error {
  constructor() {
    super(SQL_WRITTEN_IN_BROWSER_SENTENCE);
    this.name = "SqlWrittenInBrowserError";
  }
}

/** An input that is not a `SqlWritingInput`, named by the member it holds wrong; refused before anything is called. */
export class SqlWritingInputError extends TypeError {
  constructor(sentence: string) {
    super(sentence);
    this.name = "SqlWritingInputError";
  }
}

/** The forms of `SqlWritingInput`. */
const FORMS: readonly SqlWritingInput["form"][] = Object.freeze(["export", "migration", "bound-edit"]);

/** The members each form's record holds, the only ones read, so any other is refused by name. */
const MEMBERS: Readonly<Record<SqlWritingInput["form"], readonly string[]>> = Object.freeze({
  export: Object.freeze(["form", "format", "fields", "rows", "firstRow", "tabName", "query", "columnTypes"]),
  migration: Object.freeze(["form", "diff"]),
  "bound-edit": Object.freeze(["form", "edits"]),
});

/** Whether `value` is a plain record: an object whose prototype is `Object.prototype` or none. */
function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether `value` is a list whose every item `item` admits, a hole refused. */
function isListOf(value: unknown, item: (entry: unknown) => boolean): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !item(value[index])) return false;
  }
  return true;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isOptionalText = (value: unknown): boolean => value === undefined || typeof value === "string";
const isOptionalBoolean = (value: unknown): boolean => value === undefined || typeof value === "boolean";

/** Refuses `record` where it holds a member `allowed` does not name. */
function holdsOnly(record: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string" || !allowed.includes(key)) {
      throw new SqlWritingInputError(
        `The ${what} holds ${JSON.stringify(String(key))}, a member Studio does not read.`,
      );
    }
  }
}

/** One column of a diff as `ColumnDiff` states it, every member of its form. */
function isColumnDiff(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    ["added", "removed", "modified"].includes(value.action as string) &&
    isText(value.columnName) &&
    ["sourceType", "targetType", "sourceDefault", "targetDefault", "targetDefaultSql"].every((key) =>
      isOptionalText(value[key]),
    ) &&
    ["sourceNullable", "targetNullable", "sourceIsPrimary", "targetIsPrimary"].every((key) =>
      isOptionalBoolean(value[key]),
    ) &&
    isListOf(value.changes, isText)
  );
}

/** The kinds of constraint that own an index, as `IndexSchema` names them. */
const INDEX_CONSTRAINTS: Readonly<Record<NonNullable<IndexSchema["constraint"]>, true>> = Object.freeze({
  "primary-key": true,
  unique: true,
  "foreign-key": true,
  exclusion: true,
});

const isOptionalConstraint = (value: unknown): boolean =>
  value === undefined || (typeof value === "string" && Object.hasOwn(INDEX_CONSTRAINTS, value));

/** One index of a diff as `IndexDiff` states it. */
function isIndexDiff(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    ["added", "removed", "modified"].includes(value.action as string) &&
    isText(value.indexName) &&
    (value.sourceColumns === undefined || isListOf(value.sourceColumns, isText)) &&
    (value.targetColumns === undefined || isListOf(value.targetColumns, isText)) &&
    isOptionalBoolean(value.sourceUnique) &&
    isOptionalBoolean(value.targetUnique) &&
    isOptionalConstraint(value.sourceConstraint) &&
    isOptionalConstraint(value.targetConstraint) &&
    isListOf(value.changes, isText)
  );
}

/**
 * The most names an object's path holds on any engine: two container levels and the object, the ceiling the object
 * model states (`containerDepth` in `@/lib/db/object-kinds`).
 */
const DEEPEST_OBJECT_PATH = 3;

/**
 * Whether `value` is a path an engine's object can have: one to `DEEPEST_OBJECT_PATH` names, none of them empty. The
 * migration quotes a path segment by segment, so an empty one wrote a statement naming no table (`REFERENCES
 * ("id")`), and an empty name a quoted nothing.
 */
function isObjectPath(value: unknown): boolean {
  return (
    isListOf(value, isText) &&
    value.length >= 1 &&
    value.length <= DEEPEST_OBJECT_PATH &&
    value.every((segment) => segment !== "")
  );
}

/** One foreign key of a diff as `ForeignKeyDiff` states it. */
function isForeignKeyDiff(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    ["added", "removed", "modified"].includes(value.action as string) &&
    isText(value.columnName) &&
    ["sourceReferencedTable", "targetReferencedTable", "sourceReferencedColumn", "targetReferencedColumn"].every(
      (key) => isOptionalText(value[key]),
    ) &&
    (value.targetReferencedPath === undefined || isObjectPath(value.targetReferencedPath)) &&
    isListOf(value.changes, isText)
  );
}

/** One table of a diff as `TableDiff` states it. */
function isTableDiff(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    ["added", "removed", "modified"].includes(value.action as string) &&
    isText(value.tableName) &&
    isOptionalText(value.key) &&
    isOptionalText(value.label) &&
    isOptionalText(value.kind) &&
    (value.path === undefined || isObjectPath(value.path)) &&
    isListOf(value.columns, isColumnDiff) &&
    isListOf(value.indexes, isIndexDiff) &&
    isListOf(value.foreignKeys, isForeignKeyDiff)
  );
}

/** A schema diff as `SchemaDiff` states it: its tables, its summary's three counts and whether it has changes. */
function isSchemaDiff(value: unknown): value is SchemaDiff {
  if (!isRecord(value) || !isRecord(value.summary)) return false;
  const { summary } = value;
  return (
    isListOf(value.tables, isTableDiff) &&
    ["added", "removed", "modified"].every((key) => Number.isSafeInteger(summary[key])) &&
    typeof value.hasChanges === "boolean"
  );
}

/** The export form's record held to its members (`SqlWritingInput`'s `export`). */
function exportInput(record: Record<string, unknown>): SqlWritingInput {
  if (record.format !== "sql-insert" && record.format !== "sql-ddl") {
    throw new SqlWritingInputError('The SQL writing input\'s "format" must be "sql-insert" or "sql-ddl".');
  }
  if (!isListOf(record.fields, isText)) {
    throw new SqlWritingInputError('The SQL writing input\'s "fields" must be a list of column names.');
  }
  if (!isListOf(record.rows, isRecord)) {
    throw new SqlWritingInputError('The SQL writing input\'s "rows" must be a list of records, one per row.');
  }
  if (!Number.isSafeInteger(record.firstRow) || (record.firstRow as number) < 0) {
    throw new SqlWritingInputError(
      'The SQL writing input\'s "firstRow" must be the index of its first row, 0 or more.',
    );
  }
  if (!isText(record.tabName) || !isOptionalText(record.query)) {
    throw new SqlWritingInputError('The SQL writing input\'s "tabName" and "query" must be texts.');
  }
  const { columnTypes } = record;
  if (columnTypes !== undefined && !(isRecord(columnTypes) && Object.values(columnTypes).every(isText))) {
    throw new SqlWritingInputError('The SQL writing input\'s "columnTypes" must be a record of a type per column.');
  }
  return {
    form: "export",
    format: record.format,
    fields: record.fields as string[],
    rows: record.rows as Record<string, unknown>[],
    firstRow: record.firstRow as number,
    tabName: record.tabName,
    ...(record.query === undefined ? {} : { query: record.query as string }),
    ...(columnTypes === undefined ? {} : { columnTypes: columnTypes as Record<string, string> }),
  };
}

/** Whether `value` is one bound edit: a record of exactly a text `text` and a `declaredType` text or null. */
function isBoundEdit(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === 2 &&
    isText(value.text) &&
    (value.declaredType === null || isText(value.declaredType)) &&
    keys.includes("declaredType")
  );
}

/**
 * `value` held to `SqlWritingInput` as a caller's value, not trusted by its type, since a browser sent it: a plain
 * record of a form and the members of that form alone, each of its form. The rows' cells are any value JSON carries,
 * written as the browser's writer writes them; a diff is held to `SchemaDiff`'s members and types; the bound edits to at
 * most `ANSWER_LIST_MAX.columns` (a row has at most that many columns).
 *
 * @throws {SqlWritingInputError} Naming the member it holds wrong, before anything is called.
 */
export function sqlWritingInput(value: unknown): SqlWritingInput {
  if (!isRecord(value) || !FORMS.includes(value.form as SqlWritingInput["form"])) {
    throw new SqlWritingInputError(
      'The SQL writing input must be a record whose "form" is "export", "migration" or "bound-edit".',
    );
  }
  const form = value.form as SqlWritingInput["form"];
  holdsOnly(value, MEMBERS[form], "SQL writing input");
  if (form === "export") return exportInput(value);
  if (form === "migration") {
    if (!isSchemaDiff(value.diff)) {
      throw new SqlWritingInputError(
        'The SQL writing input\'s "diff" must be a schema diff of its tables and summary.',
      );
    }
    return { form, diff: value.diff };
  }
  if (!isListOf(value.edits, isBoundEdit) || value.edits.length > ANSWER_LIST_MAX.columns) {
    throw new SqlWritingInputError(
      `The SQL writing input's "edits" must be a list of at most ${ANSWER_LIST_MAX.columns} edits, each a text and its declared type or null.`,
    );
  }
  return { form, edits: value.edits as { text: string; declaredType: string | null }[] };
}

/** An engine's SQL writing entry that names its writers, neither none nor Studio's standard SQL writing by name. */
type NamedSqlWritingEntry = Exclude<EngineRecord["client"]["sqlWriting"], null | "standard">;

/**
 * `engine`'s SQL writing entry where Studio's server writes `form` of its SQL, its package naming a function of its own
 * for that form (`sqlWrittenOnServer`), or null where it does not.
 */
function writtenOnServer(engine: EngineRecord, form: "export" | "bound-edit"): NamedSqlWritingEntry | null {
  const entry = engine.client.sqlWriting;
  if (entry === null || entry === "standard") return null;
  const written = sqlWrittenOnServer(engine);
  return (form === "export" ? written.export : written.boundEdit) ? entry : null;
}

/** `name` as a package's own function at an SQL writing slot, or undefined where it is a shared name or none. */
function ownSqlWritingName(slot: (typeof PACKAGE_SQL_WRITING_SLOTS)[number], name: string | null): string | undefined {
  const shared: readonly string[] = SHARED_SQL_WRITING_FUNCTIONS[slot];
  return name === null || shared.includes(name) ? undefined : name;
}

/** The slots of the SDK's function table each SQL writing slot a package names its own function at is called through. */
const TYPED_LITERAL_SLOT = "/sqlWriting/export/typedLiteral";
const DECLARE_FROM_SAMPLE_SLOT = "/sqlWriting/export/declareFromSample";
const BOUND_EDIT_SLOT = "/sqlWriting/inlineEdit/boundEdit";
const CREATE_TABLE_KEY_CLAUSE_SLOT = "/sqlWriting/export/createTableKey/clause";

/**
 * The typed literal of `engine`'s package as the export calls Studio's own: the package's literal, undefined where it
 * answered null for the generic writer, and `UnwritableValue` with its sentence where it cannot write the cell.
 */
function packageTypedLiteral(engine: EngineRecord): NonNullable<ExportSpec["typedLiteral"]> {
  return (value, declared, scalar) => {
    const answer = callPackageFunction(engine, TYPED_LITERAL_SLOT, [value, declared ?? null, scalar]);
    if (answer === null) return undefined;
    if (typeof answer === "string") return answer;
    throw new UnwritableValue(answer.unwritable);
  };
}

/** The type read from a sample of `engine`'s package, undefined where it answered null to leave the declared type. */
function packageDeclareFromSample(engine: EngineRecord): NonNullable<ExportSpec["declareFromSample"]> {
  return (declared, sample) => callPackageFunction(engine, DECLARE_FROM_SAMPLE_SLOT, [declared, sample]) ?? undefined;
}

/** The CREATE TABLE key clause of `engine`'s package, handed the quoted column names (a frozen copy, as every list). */
function packageCreateTableKeyClause(engine: EngineRecord): NonNullable<ExportSpec["createTableKey"]>["clause"] {
  return (quotedColumns) => callPackageFunction(engine, CREATE_TABLE_KEY_CLAUSE_SLOT, [quotedColumns]);
}

/**
 * The bound edit of `engine`'s package, undefined where it answered null to bind the text unchanged. It hands the
 * package a binder of its own over Studio's: it binds a text only, and only while the call runs, so a package keeps no
 * binder past its return and binds no value of another type.
 */
function packageBoundEdit(engine: EngineRecord): NonNullable<InlineEditSpec["boundEdit"]> {
  return (text, declared, bind) => {
    let open = true;
    const handed = (value: string): string => {
      if (!open || typeof value !== "string") {
        throw new TypeError("A bound edit binds a text, and only while Studio's call of it runs.");
      }
      return bind(value);
    };
    try {
      return callPackageFunction(engine, BOUND_EDIT_SLOT, [text, declared ?? null, handed]) ?? undefined;
    } finally {
      open = false;
    }
  };
}

/**
 * `engine`'s SQL writing row, from `entry`, the entry it names its writers in (`writtenOnServer`), with its package's
 * own functions bound in the slots it names them at: composed by `composeSqlWriting`, handed the package's function at
 * each slot whose name the entry gives is no shared one.
 */
function serverSqlWriting(engine: EngineRecord, entry: NamedSqlWritingEntry): SqlWritingSpec {
  const { typedLiteral } = entry.export;
  const declareFromSample =
    entry.export.declareFromSample ?? absentReading("engines[].sqlWriting.export.declareFromSample");
  const createTableKey = entry.export.createTableKey ?? absentReading("engines[].sqlWriting.export.createTableKey");
  const own: PackageSqlWritingFunctions = Object.freeze({
    ...(ownSqlWritingName("typedLiteral", typedLiteral) === undefined
      ? {}
      : { typedLiteral: packageTypedLiteral(engine) }),
    ...(ownSqlWritingName("declareFromSample", declareFromSample) === undefined
      ? {}
      : { declareFromSample: packageDeclareFromSample(engine) }),
    ...(ownSqlWritingName("boundEdit", entry.inlineEdit.boundEdit) === undefined
      ? {}
      : { boundEdit: packageBoundEdit(engine) }),
    ...(ownSqlWritingName("createTableKeyClause", createTableKey === null ? null : createTableKey.clause) === undefined
      ? {}
      : { createTableKeyClause: packageCreateTableKeyClause(engine) }),
  });
  return composeSqlWriting(engine.id, entry, own);
}

/** A frozen copy of `column`, the members `MigrationColumn` states alone, as a package's migration function is handed it. */
function migrationColumn(column: SchemaColumnDiff): MigrationColumn {
  const copy: Record<string, unknown> = { action: column.action, columnName: column.columnName };
  for (const key of [
    "sourceType",
    "targetType",
    "sourceNullable",
    "targetNullable",
    "sourceDefault",
    "targetDefault",
    "targetDefaultSql",
    "sourceIsPrimary",
    "targetIsPrimary",
  ] as const) {
    if (column[key] !== undefined) copy[key] = column[key];
  }
  copy.changes = Object.freeze([...column.changes]);
  return Object.freeze(copy) as unknown as MigrationColumn;
}

/** A frozen copy of `index`, its columns a frozen list, as a package's migration function is handed it. */
function migrationIndex(index: IndexDdl): MigrationIndex {
  return Object.freeze({
    name: index.name,
    qualifiedName: index.qualifiedName,
    unique: index.unique,
    columns: Object.freeze([...index.columns]),
  });
}

/** The writer of each migration slot a package names its own function at, calling it through its table's slot. */
function packageMigrationWriters(engine: EngineRecord) {
  return {
    columnDef: ((col: ColumnDiff, column: string) =>
      callPackageFunction(engine, "/migrationDdl/columnDef", [
        migrationColumn(col),
        column,
      ])) satisfies TableDdlWritten["columnDef"],
    dropIndex: ((index: IndexDdl, table: string) =>
      callPackageFunction(engine, "/migrationDdl/dropIndex", [
        migrationIndex(index),
        table,
      ])) satisfies TableDdlWritten["dropIndex"],
    dropForeignKey: ((constraint: string, table: string) =>
      callPackageFunction(engine, "/migrationDdl/dropForeignKey", [
        constraint,
        table,
      ])) satisfies TableDdlWritten["dropForeignKey"],
    addColumn: ((definition: string, table: string) =>
      callPackageFunction(engine, "/migrationDdl/addColumn", [
        definition,
        table,
      ])) satisfies TableDdlWritten["addColumn"],
    dropColumn: ((col: ColumnDiff, column: string, table: string) =>
      callPackageFunction(engine, "/migrationDdl/dropColumn", [
        migrationColumn(col),
        column,
        table,
      ])) satisfies TableDdlWritten["dropColumn"],
    modifyColumn: ((col: ColumnDiff, column: string, table: string) =>
      callPackageFunction(engine, "/migrationDdl/modifyColumn", [
        migrationColumn(col),
        column,
        table,
      ])) satisfies TableDdlWritten["modifyColumn"],
  };
}

/**
 * `engine`'s migration DDL row with its package's own functions bound in the slots it names them at: composed by
 * `composeMigrationDdl`, handed the package's writer at each slot whose name the entry gives is no shared one; null
 * where the engine states no migration DDL.
 */
function serverMigrationDdl(engine: EngineRecord): MigrationDdlSpec | null {
  const entry = engine.client.migrationDdl;
  if (entry === null) return null;
  if (entry.tableDdl === "refused") return composeMigrationDdl(engine.id, entry, {});
  const writers = packageMigrationWriters(engine);
  const own: Record<string, unknown> = {};
  for (const slot of PACKAGE_MIGRATION_DDL_SLOTS) {
    const value: unknown = entry[slot];
    const shared: readonly string[] = SHARED_MIGRATION_DDL_FUNCTIONS[slot];
    if (typeof value === "string" && !shared.includes(value)) own[slot] = writers[slot];
  }
  return composeMigrationDdl(engine.id, entry, Object.freeze(own) as PackageMigrationDdlFunctions);
}

/**
 * The bound values of `edits` under `writing`, one row's edits that are not NULL in their order: each edit's SET
 * right-hand side, the bound edit's answer or else its text bound unchanged, and the values bound, each placeholder
 * numbered from one in the order of the binds (`writing.placeholder`), or the value quoted where the engine has no
 * placeholder (`writing.escapeLiteral`), as the inline edit binds in the browser.
 */
function boundEdits(writing: SqlWritingSpec, edits: Extract<SqlWritingInput, { form: "bound-edit" }>["edits"]) {
  const binds: string[] = [];
  const bind = (value: string): string => {
    const placeholder = writing.placeholder?.(binds.length + 1) ?? null;
    if (placeholder === null) return writing.escapeLiteral(value);
    binds.push(value);
    return placeholder;
  };
  const values = edits.map(
    ({ text, declaredType }) => writing.inlineEdit.boundEdit?.(text, declaredType ?? undefined, bind) ?? bind(text),
  );
  return Object.freeze({ values: Object.freeze(values), binds: Object.freeze(binds) });
}

/**
 * `engine` as the export reads it, as the browser's catalog serves it: its id, its client facts' SQL writing, and its
 * declared SQL text only where the browser is served it (`servesSqlText`), so the producing statement names the table
 * under the grammar a register row reviewed, or, where none did, the tab's title does, as in the browser.
 */
function exportEngine(engine: EngineRecord): SqlWritingEngine & SqlTextEngine {
  const served = servesSqlText(engine) && engine.sqlText !== null;
  return Object.freeze({
    id: engine.id,
    client: engine.client,
    sqlText: served ? Object.freeze({ declared: engine.sqlText as NonNullable<EngineRecord["sqlText"]> }) : null,
  });
}

/**
 * The SQL Studio's server writes of `engine` for `input`: the export's file text, the migration's text, or the bound
 * edits' values and binds (`SqlWritingAnswer`), each written by Studio's own writer over the row composed with the
 * engine's package functions bound (`serverSqlWriting`, `serverMigrationDdl`).
 *
 * @throws {SqlWrittenInBrowserError} Where the engine's package names no function of its own for the form
 * (`writtenOnServer`), before any call.
 * @throws {PackageFunctionError} Where a package function threw or its answer was refused, logged once by
 * `callPackageFunction`, its text quoting nothing the function wrote or was handed.
 */
export function writeEngineSql(engine: EngineRecord, input: SqlWritingInput): SqlWritingAnswer {
  if (input.form === "migration") {
    if (!migrationWrittenOnServer(engine)) throw new SqlWrittenInBrowserError();
    return Object.freeze({ text: generateMigrationWith(input.diff, engine, serverMigrationDdl(engine)) });
  }
  const entry = writtenOnServer(engine, input.form);
  if (entry === null) throw new SqlWrittenInBrowserError();
  const writing = serverSqlWriting(engine, entry);
  if (input.form === "bound-edit") return boundEdits(writing, input.edits);
  const file = buildSqlExport(
    input.format,
    {
      rows: input.rows,
      fields: input.fields,
      tabName: input.tabName,
      ...(input.query === undefined ? {} : { query: input.query }),
      engine: exportEngine(engine),
      ...(input.columnTypes === undefined ? {} : { columnTypes: input.columnTypes as Record<string, string> }),
    },
    writing,
    input.firstRow,
  );
  return Object.freeze({ text: file.content });
}
