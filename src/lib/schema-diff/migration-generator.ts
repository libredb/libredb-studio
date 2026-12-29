/**
 * Migration SQL from a schema diff. Each engine's statements, and the comment that names a limitation where the
 * engine has no statement to write (#284), are what its catalog entry's migration DDL states: Studio's shared
 * functions by name, declined changes and column statements as data, composed by `migrationDdlOf` in
 * `src/lib/db/migration-ddl/`
 * (spec 5.3); this file only orders them and quotes every identifier with the
 * engine's declared identifier quoting. It reads the served engine and never a type id.
 *
 * A diff is not a complete migration plan: source constraint names are not
 * recorded here. New tables are created in the order their foreign keys need,
 * the table a key references first, and a key into a table on its own cycle of
 * foreign keys that is created later is added after all of them exist; a dropped table is dropped before
 * any other change, whatever still references it. A foreign key's referenced
 * table is named by its path where the target reading holds it or its package
 * gave one, and otherwise as the reading spelled it. Tables are named by
 * their full path when the diff carries one, and an object that is not a table
 * (a view, a materialized view) is named in a comment rather than altered.
 * Review the generated SQL before executing it against the target database.
 */
import { MIGRATION_DDL_NOT_STATED_REFUSAL, type MigrationDdlEngine, migrationDdlOf } from "@/lib/db/migration-ddl";
import { NO_CONNECTION_MIGRATION_DDL } from "@/lib/db/migration-ddl/no-connection";
import { commentName } from "@/lib/db/migration-ddl/shared";
import type {
  ForeignKeyDdl,
  IndexDdl,
  InsideOrAfter,
  MigrationDdlSpec,
  TableDdlWritten,
} from "@/lib/db/migration-ddl/types";
import { type SqlWritingEngine, sqlWritingOf } from "@/lib/db/sql-writing";
import type { SchemaDiff, TableDiff, ForeignKeyDiff, IndexDiff } from "./types";

/**
 * The engine a migration is written for, as the browser's catalog serves it (a `ClientEngine` is one): its id, which
 * the header names, and its entry's migration DDL and SQL writing.
 */
export type MigrationEngine = MigrationDdlEngine & SqlWritingEngine;

/** A name quoted as the engine's declared identifier quoting quotes it. */
type Quote = (name: string) => string;

/**
 * The identifier quoting a written migration of `engine` quotes every name with: its SQL writing's `quoteIdentifier`,
 * which also escapes an embedded closing quote character, and Studio's no-connection quoting for no connection.
 *
 * @throws {Error} Naming the engine, where its entry states a written migration DDL and no SQL writing: the manifest
 * validator refuses that declaration, so this is a host defect, and no default quoting is written.
 */
function quoteOf(engine: MigrationEngine | undefined): Quote {
  const writing = sqlWritingOf(engine);
  if (writing === null) {
    throw new Error(
      `${engine?.id} states a written migration DDL and no SQL writing, so Studio has no identifier quoting to write its migration with.`,
    );
  }
  return (name) => writing.quoteIdentifier(name);
}

/**
 * The table as the statement names it: every segment of its path quoted on its own, container first, so
 * `b2a.t1` is `"b2a"."t1"` and never the `"t1"` that a search path resolves to another schema's table (SF-047,
 * backlog D150). A diff with no paths, a snapshot taken before the object model, names it by `tableName` as before.
 */
function tableId(table: TableDiff, quote: Quote): string {
  if (table.path === undefined || table.path.length < 2) return quote(table.tableName);
  return table.path.map((segment) => quote(segment)).join(".");
}

/**
 * An index named in a `DROP INDEX` with no `ON <table>`: in the table's container, which is where the engine created
 * it, rather than wherever the session's search path points.
 */
function indexId(table: TableDiff, indexName: string, quote: Quote): string {
  if (table.path === undefined || table.path.length < 2) return quote(indexName);
  return [...table.path.slice(0, -1), indexName].map((segment) => quote(segment)).join(".");
}

/** What a comment calls the object: its label in the diff, else its name. */
function tableLabel(table: TableDiff): string {
  return commentName(table.label ?? table.tableName);
}

/**
 * Whether the migration may write table DDL for this object. Only a table: a view, a materialized view or a stream
 * that differs is named in a comment, because `ALTER TABLE` on a view alters nothing it should (measured: the
 * migration wrote `ALTER TABLE \`v1\` MODIFY COLUMN ...` for a view). An object whose reading declared no kind, a
 * snapshot from before the object model, is treated as a table, as it always was.
 */
function isTableDdlTarget(table: TableDiff): boolean {
  return table.kind === undefined || table.kind === "table";
}

/**
 * The comment that stands where a non-table object's DDL would be. It also says that a view left in place can stop an
 * ALTER or DROP below: an engine may refuse to change the type of a column a view reads, so the script rolls back
 * until that view is dropped first and recreated after.
 */
function skippedObject(table: TableDiff): string {
  return `-- Skipped ${tableLabel(table)} (${commentName(table.kind ?? "")}): only tables are created, altered or dropped here; change it by hand. If it reads a table changed below, drop it before this script and recreate it after.`;
}

/** The quoted parts of one index, as every module's index statements take them. */
function indexDdl(table: TableDiff, idx: IndexDiff, quote: Quote): IndexDdl {
  return {
    name: quote(idx.indexName),
    qualifiedName: indexId(table, idx.indexName, quote),
    unique: idx.targetUnique === true,
    columns: (idx.targetColumns || []).map((c) => quote(c)),
  };
}

/** What a comment calls each kind of constraint that owns an index. */
const CONSTRAINT_WORDS: Readonly<Record<NonNullable<IndexDiff["targetConstraint"]>, string>> = {
  "primary-key": "primary key",
  unique: "unique constraint",
  "foreign-key": "foreign key",
  exclusion: "exclusion constraint",
};

/**
 * The lines that take one index of `table` away or add it, `change` saying which. An index a constraint owns has no
 * index statement the engine would run, so a comment names the constraint in its place; a foreign key's gets no line,
 * since the key itself is compared and written.
 */
function indexLines(
  table: TableDiff,
  idx: IndexDiff,
  change: "drop" | "create",
  spec: TableDdlWritten,
  quote: Quote,
): string[] {
  const [constraint, columns, not, by] =
    change === "drop"
      ? ([idx.sourceConstraint, idx.sourceColumns, "removed", "Remove"] as const)
      : ([idx.targetConstraint, idx.targetColumns, "written", "Add"] as const);
  if (constraint === undefined) {
    const ddl = indexDdl(table, idx, quote);
    const id = tableId(table, quote);
    return [change === "drop" ? spec.dropIndex(ddl, id) : spec.createIndex(ddl, id)];
  }
  if (constraint === "foreign-key") return [];
  return [
    `-- The ${CONSTRAINT_WORDS[constraint]} on (${commentName((columns ?? []).join(", "))}) of ${tableLabel(table)} is not ${not}: the engine keeps its index "${commentName(idx.indexName)}" itself, with no index statement for it. ${by} the constraint by hand.`,
  ];
}

/**
 * The referenced table as the statement names it: each segment of its path quoted on its own where the diff placed
 * it, so `app.customers` is `"app"."customers"` and not the one name `"app.customers"` that is no table. A reference
 * the diff could not place, from a reading whose package gave no path, is the reading's spelling quoted whole, as it
 * always was: a spelling joined with dots is never split, since a quoted name may hold a dot.
 *
 * The containers it shares with the referencing table are left out, down to the innermost one, which is always kept:
 * an engine whose tables are addressed by three segments takes `schema.table` in its REFERENCES, and no engine's
 * foreign key leaves the referencing table's outermost container. A table with no container is its name alone.
 */
function referencedTableId(table: TableDiff, fk: ForeignKeyDiff, quote: Quote): string {
  const path = fk.targetReferencedPath;
  if (path === undefined) return quote(fk.targetReferencedTable || "");
  const own = (table.path ?? []).slice(0, -1);
  let shared = 0;
  while (shared < own.length && shared < path.length - 2 && own[shared] === path[shared]) shared++;
  return path
    .slice(shared)
    .map((segment) => quote(segment))
    .join(".");
}

/** The quoted parts of one foreign key; the `fk_<table>_<column>` name is this generator's own. */
function foreignKeyDdl(table: TableDiff, fk: ForeignKeyDiff, quote: Quote): ForeignKeyDdl {
  return {
    constraint: quote(`fk_${table.tableName}_${fk.columnName}`),
    column: quote(fk.columnName),
    references: `${referencedTableId(table, fk, quote)}(${quote(fk.targetReferencedColumn || "")})`,
  };
}

/** One table's identity, as its own path or, in a diff without paths, its name. */
function tableKey(path: readonly string[] | undefined, name: string): string {
  return JSON.stringify(path ?? [name]);
}

/** The table a foreign key references, keyed the way `tableKey` keys the table itself. */
function referenceKey(fk: ForeignKeyDiff): string {
  return tableKey(fk.targetReferencedPath, fk.targetReferencedTable ?? "");
}

/**
 * New tables in the order their foreign keys need: a table is written once every other new table it references has
 * been. In the reading's order a table and its key came before the table the key references existed, and the script
 * stopped there.
 *
 * The unit ordered is a strongly connected component of the new tables' references, a set of tables each of which
 * reaches every other through foreign keys: a single table, or the tables on one cycle of references or on cycles that
 * share a table. Components are written in dependency order, each once every component it references has been, so a
 * key from one component to another always finds its table created. Stable, so a component nothing orders keeps its
 * place, by its first table in the reading's order. The tables of a component of more than one are written in the
 * reading's order, and a key among them into a table not yet created is the one that waits (`deferred` in
 * `generateCreateTable`); a key of a table to itself orders nothing.
 */
function inDependencyOrder(tables: readonly TableDiff[]): TableDiff[] {
  const indexOf = new Map(tables.map((t, index) => [tableKey(t.path, t.tableName), index]));
  const needs = tables.map((t, index) => [
    ...new Set(
      t.foreignKeys
        .filter((fk) => fk.action === "added")
        .map((fk) => indexOf.get(referenceKey(fk)))
        .filter((needed): needed is number => needed !== undefined && needed !== index),
    ),
  ]);
  const componentOf = stronglyConnectedComponents(needs);
  // Each component's tables in the reading's order, and the components in the order of their first table.
  const members = new Map<number, number[]>();
  componentOf.forEach((component, index) => {
    const list = members.get(component);
    if (list === undefined) members.set(component, [index]);
    else list.push(index);
  });
  const components = [...members.values()];
  const rank = new Map([...members.keys()].map((component, position) => [component, position]));
  // The components each one waits for, and the ones waiting for it, by their rank.
  const waitsFor = components.map(() => 0);
  const waiting: number[][] = components.map(() => []);
  components.forEach((tablesOf, position) => {
    const needed = new Set(
      tablesOf.flatMap((index) => needs[index].map((other) => rank.get(componentOf[other]) ?? -1)),
    );
    needed.delete(position);
    waitsFor[position] = needed.size;
    needed.forEach((other) => waiting[other].push(position));
  });
  // The components' references form no cycle, so while any is left one is ready; the first ready one in the reading's
  // order is written next, the smallest rank in the heap.
  const ready = new MinHeap();
  waitsFor.forEach((count, position) => {
    if (count === 0) ready.push(position);
  });
  const ordered: TableDiff[] = [];
  for (let next = ready.pop(); next !== undefined; next = ready.pop()) {
    components[next].forEach((index) => ordered.push(tables[index]));
    for (const other of waiting[next]) {
      waitsFor[other] -= 1;
      if (waitsFor[other] === 0) ready.push(other);
    }
  }
  return ordered;
}

/** The smallest of a set of numbers, taken one at a time. */
class MinHeap {
  private readonly items: number[] = [];

  push(item: number): void {
    const items = this.items;
    items.push(item);
    let at = items.length - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (items[parent] <= item) break;
      items[at] = items[parent];
      at = parent;
    }
    items[at] = item;
  }

  pop(): number | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length === 0 || last === undefined) return top;
    let at = 0;
    for (;;) {
      const left = 2 * at + 1;
      if (left >= items.length) break;
      const child = left + 1 < items.length && items[left + 1] < items[left] ? left + 1 : left;
      if (items[child] >= last) break;
      items[at] = items[child];
      at = child;
    }
    items[at] = last;
    return top;
  }
}

/**
 * The strongly connected component of each node of a graph given as each node's successors, as a number per node
 * (Tarjan's algorithm): two nodes share a number exactly when each reaches the other. Walked with a stack of its own
 * rather than by recursion, so a chain of references as long as a schema holds cannot overflow the call stack.
 */
function stronglyConnectedComponents(successors: readonly (readonly number[])[]): number[] {
  const component: number[] = new Array(successors.length).fill(-1);
  const order: number[] = new Array(successors.length).fill(-1);
  const low: number[] = new Array(successors.length).fill(0);
  const onStack: boolean[] = new Array(successors.length).fill(false);
  const stack: number[] = [];
  let visited = 0;
  let found = 0;
  const open = (node: number, walk: { node: number; next: number }[]): void => {
    order[node] = low[node] = visited++;
    stack.push(node);
    onStack[node] = true;
    walk.push({ node, next: 0 });
  };
  for (let root = 0; root < successors.length; root++) {
    if (order[root] !== -1) continue;
    // Each frame is a node and the index of the next of its successors to look at.
    const walk: { node: number; next: number }[] = [];
    open(root, walk);
    while (walk.length > 0) {
      const frame = walk[walk.length - 1];
      const node = frame.node;
      if (frame.next < successors[node].length) {
        const next = successors[node][frame.next++];
        if (order[next] === -1) open(next, walk);
        else if (onStack[next]) low[node] = Math.min(low[node], order[next]);
        continue;
      }
      walk.pop();
      if (walk.length > 0) {
        const parent = walk[walk.length - 1].node;
        low[parent] = Math.min(low[parent], low[node]);
      }
      if (low[node] !== order[node]) continue;
      for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
        onStack[member] = false;
        component[member] = found;
        if (member === node) break;
      }
      found++;
    }
  }
  return component;
}

function generateCreateTable(
  table: TableDiff,
  spec: TableDdlWritten,
  quote: Quote,
  /** Whether a key's referenced table is a new one this script has not created yet: its statement waits. */
  notYetCreated: (fk: ForeignKeyDiff) => boolean,
  deferred: string[],
): string {
  const lines: string[] = [];
  const id = tableId(table, quote);

  if (spec.createTable.kind === "refused") return spec.createTable.createTableRefusal(id);
  const create = spec.createTable;

  const colDefs = table.columns
    .filter((c) => c.action === "added")
    .map((c) => `  ${spec.columnDef(c, quote(c.columnName))}`);

  // Add primary key constraint
  const pkCols = table.columns.filter((c) => c.targetIsPrimary).map((c) => quote(c.columnName));
  // An engine with no primary-key constraint answers `after`, a comment that declines the key.
  const key: InsideOrAfter | undefined = pkCols.length > 0 ? create.primaryKey(pkCols) : undefined;
  const keyWritten = key !== undefined && "inside" in key;

  // A key the target can only declare here has to be emitted here, so the closing paren is not
  // written until the constraint list is complete.
  const added = table.foreignKeys.filter((fk) => fk.action === "added");
  const foreignKeys = added.map((fk) => create.foreignKey(foreignKeyDdl(table, fk, quote), id));

  // A key written inside the statement cannot wait for a later one. Where it references a new table this script has
  // not created yet, a table on a cycle of foreign keys with this one, the script says so: an engine that resolves a
  // reference when a row is written takes it, and one that resolves it when the table is created refuses the CREATE
  // TABLE.
  foreignKeys.forEach((fk, index) => {
    if ("inside" in fk && notYetCreated(added[index])) {
      const reference = added[index].targetReferencedPath?.at(-1) ?? added[index].targetReferencedTable ?? "";
      lines.push(
        `-- The foreign key on "${commentName(added[index].columnName)}" references "${commentName(reference)}", which this script creates after "${commentName(table.tableName)}": the tables are on one cycle of foreign keys and this engine declares a foreign key only inside CREATE TABLE. An engine that resolves a reference when its table is created refuses the next statement.`,
      );
    }
  });

  lines.push(`CREATE TABLE ${id} (`);
  lines.push(colDefs.join(",\n"));
  if (key !== undefined && "inside" in key) {
    lines.push(key.inside);
  }
  foreignKeys.forEach((fk) => {
    if ("inside" in fk) lines.push(fk.inside);
  });
  lines.push(");");
  if (key !== undefined && "after" in key) {
    lines.push(key.after);
  }

  // Indexes, less the one the PRIMARY KEY line above already builds. An engine that reports
  // its key's index in the index list (such as `<table>_pkey` or `PRIMARY`) creates
  // that index with the constraint, so emitting it again aborts the migration: measured on
  // two shipped engines, one refused the second index as already existing (#1395), and the other refuses an index
  // named `PRIMARY`. The index is recognised by what it is, a unique index over exactly the key's
  // columns, because its name is the engine's own choice. The columns are compared as a set,
  // since the PRIMARY KEY line is written in table order and `IndexDiff` carries no primary
  // flag; so a second unique index over the same columns, in any order, is skipped with it.
  const keyColumns = new Set(table.columns.filter((c) => c.targetIsPrimary).map((c) => c.columnName));
  const backsTheKey = (idx: IndexDiff): boolean => {
    const columns = idx.targetColumns ?? [];
    return (
      keyWritten &&
      idx.targetUnique === true &&
      columns.length === keyColumns.size &&
      columns.every((column) => keyColumns.has(column))
    );
  };
  table.indexes
    .filter((i) => i.action === "added" && i.targetConstraint !== "primary-key" && !backsTheKey(i))
    .forEach((idx) => lines.push(...indexLines(table, idx, "create", spec, quote)));

  // Foreign keys. Already emitted above for the engines that can only declare one inside the
  // statement; for everyone else this separate statement is the shape that has always been emitted here. One into a
  // new table not created yet, a key among tables on one cycle, waits until every new table exists.
  foreignKeys.forEach((fk, index) => {
    if ("after" in fk) (notYetCreated(added[index]) ? deferred : lines).push(fk.after);
  });

  return lines.join("\n");
}

function generateAlterTable(table: TableDiff, spec: TableDdlWritten, quote: Quote): string {
  const lines: string[] = [];
  const id = tableId(table, quote);

  lines.push(`-- Alter table: ${tableLabel(table)}`);

  // Drop recorded dependencies before altering their columns or reusing their names.
  // Removed foreign keys
  table.foreignKeys
    .filter((fk) => fk.action === "removed")
    .forEach((fk) => {
      lines.push(spec.dropForeignKey(quote(`fk_${table.tableName}_${fk.columnName}`), id));
    });

  // Changed indexes need replacement too. Drop the old definition before column
  // changes, then recreate it with the target columns and uniqueness below.
  table.indexes
    .filter((i) => i.action === "removed" || i.action === "modified")
    .forEach((idx) => lines.push(...indexLines(table, idx, "drop", spec, quote)));

  // Added columns
  table.columns
    .filter((c) => c.action === "added")
    .forEach((col) => {
      lines.push(spec.addColumn(spec.columnDef(col, quote(col.columnName)), id));
    });

  // Removed columns
  table.columns
    .filter((c) => c.action === "removed")
    .forEach((col) => lines.push(spec.dropColumn(col, quote(col.columnName), id)));

  // Modified columns
  table.columns
    .filter((c) => c.action === "modified")
    .forEach((col) => lines.push(...spec.modifyColumn(col, quote(col.columnName), id)));

  // Added and replaced indexes
  table.indexes
    .filter((i) => i.action === "added" || i.action === "modified")
    .forEach((idx) => lines.push(...indexLines(table, idx, "create", spec, quote)));

  // Added foreign keys
  table.foreignKeys
    .filter((fk) => fk.action === "added")
    .forEach((fk) => lines.push(spec.addForeignKey(foreignKeyDdl(table, fk, quote), id)));

  return lines.join("\n");
}

/**
 * The migration of `diff` for `engine`, the served engine of the connection, or for no connection when undefined: a
 * header naming the engine's id, or naming no engine with no connection, then the statements its migration
 * DDL writes, each name quoted by `quoteOf`. An engine whose entry states no migration DDL is written as a refused one,
 * with Studio's own line, `MIGRATION_DDL_NOT_STATED_REFUSAL`. An engine whose migration Studio's server writes
 * (`migrationWrittenOnServer`) is refused by `migrationDdlOf`, naming its package's function: the schema diff asks the
 * server for that migration instead.
 */
export function generateMigrationSQL(diff: SchemaDiff, engine: MigrationEngine | undefined): string {
  if (!diff.hasChanges) {
    return "-- No schema changes detected.";
  }
  return generateMigrationWith(
    diff,
    engine,
    engine === undefined ? NO_CONNECTION_MIGRATION_DDL : migrationDdlOf(engine),
  );
}

/**
 * The migration of `diff` for `engine` as `generateMigrationSQL` writes it, with `spec` as the engine's migration DDL
 * row in place of the one its catalog entry composes: Studio's server hands the row it composes with a provider
 * package's own functions bound (src/lib/provider-host/server-sql-writing.ts).
 */
export function generateMigrationWith(
  diff: SchemaDiff,
  engine: MigrationEngine | undefined,
  spec: MigrationDdlSpec | null,
): string {
  if (!diff.hasChanges) {
    return "-- No schema changes detected.";
  }
  const sections: string[] = [];
  sections.push(`-- Migration generated at ${new Date().toISOString()}`);
  sections.push(`-- Dialect: ${engine === undefined ? "none (no connection open)" : engine.id}`);
  sections.push(
    `-- Changes: ${diff.summary.added} added, ${diff.summary.removed} removed, ${diff.summary.modified} modified`,
  );
  sections.push("");

  if (spec === null || spec.tableDdl === "refused") {
    sections.push(spec === null ? MIGRATION_DDL_NOT_STATED_REFUSAL : spec.refusal);
    return sections.join("\n");
  }
  const quote = quoteOf(engine);

  // ONE definition, read twice: the opening and the closing halves of this wrapper used
  // to be two independent conditions, which is a shape that can diverge into a `BEGIN;`
  // with no `COMMIT;`. Each module's docblock says why its engine has a wrapper or none.
  const wrapper = spec.transactionWrapper;

  if (wrapper !== null) {
    sections.push(wrapper.begin);
    sections.push("");
  }

  // A view, a materialized view or a stream that differs: named, never written as a table (SF-047).
  const skipped = diff.tables.filter((t) => !isTableDdlTarget(t));
  if (skipped.length > 0) {
    sections.push("-- Objects that are not tables");
    skipped.forEach((t) => sections.push(skippedObject(t)));
    sections.push("");
  }

  // Drop tables first (reverse dependency order)
  const droppedTables = diff.tables.filter((t) => t.action === "removed" && isTableDdlTarget(t));
  if (droppedTables.length > 0) {
    sections.push("-- Drop removed tables");
    droppedTables.forEach((t) => sections.push(spec.dropTable(tableId(t, quote))));
    sections.push("");
  }

  // Create new tables
  const addedTables = inDependencyOrder(diff.tables.filter((t) => t.action === "added" && isTableDdlTarget(t)));
  if (addedTables.length > 0) {
    sections.push("-- Create new tables");
    const uncreated = new Set(addedTables.map((t) => tableKey(t.path, t.tableName)));
    const deferred: string[] = [];
    addedTables.forEach((t) => {
      uncreated.delete(tableKey(t.path, t.tableName));
      sections.push(generateCreateTable(t, spec, quote, (fk) => uncreated.has(referenceKey(fk)), deferred));
      sections.push("");
    });
    if (deferred.length > 0) {
      sections.push("-- Foreign keys between new tables that reference each other");
      sections.push(...deferred);
      sections.push("");
    }
  }

  // Alter existing tables
  const modifiedTables = diff.tables.filter((t) => t.action === "modified" && isTableDdlTarget(t));
  if (modifiedTables.length > 0) {
    sections.push("-- Modify existing tables");
    modifiedTables.forEach((t) => {
      sections.push(generateAlterTable(t, spec, quote));
      sections.push("");
    });
  }

  if (wrapper !== null) {
    sections.push(wrapper.commit);
  }

  return sections.join("\n");
}
