import type { ColumnSchema, IndexSchema, ForeignKeySchema } from "@/lib/types";
import { displayedColumnType, type StoredObject } from "@/lib/db/detailed-object";
import { resolveObjectAddress } from "@/lib/db/object-address";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import { normalizedType } from "./normalized-type";
import type { SchemaDiff, TableDiff, ColumnDiff, IndexDiff, ForeignKeyDiff } from "./types";

/**
 * The types of a column both readings hold, as the diff carries them: `changed` says whether the type changed, and
 * `source` and `target` are the two types a migration compares and writes.
 *
 * A provider that records the base name and the declaration apart answers `type: "character varying"` beside
 * `declaredType: "character varying(50)"`, and a migration written from the base name alone drops every length and
 * precision. So where both readings carry a declaration, the declarations are the types, and `character varying(30)`
 * to `character varying(50)` is a change.
 *
 * A snapshot taken before the provider read declarations holds the base name alone and cannot say its modifier:
 * compared with today's declaration it would report every column with a modifier as changed. Such a pair is compared
 * by base name, as it always was. Where the base names are spelled alike the pair carries one type on both sides, the
 * target's as it is shown, so a column modified for another reason gets no type statement; where they differ, each
 * side carries its own, the target's with its modifier.
 */
function comparedTypes(
  source: ColumnSchema,
  target: ColumnSchema,
): { changed: boolean; source: string; target: string } {
  const written = displayedColumnType(target);
  if (source.declaredType !== undefined && target.declaredType !== undefined) {
    const changed = normalizedType(source.declaredType) !== normalizedType(target.declaredType);
    return { changed, source: source.declaredType, target: written };
  }
  const changed = normalizedType(source.type) !== normalizedType(target.type);
  return { changed, source: source.type === target.type ? written : displayedColumnType(source), target: written };
}

function diffColumns(sourceCols: readonly ColumnSchema[], targetCols: readonly ColumnSchema[]): ColumnDiff[] {
  const diffs: ColumnDiff[] = [];
  const sourceMap = new Map(sourceCols.map((c) => [c.name, c]));
  const targetMap = new Map(targetCols.map((c) => [c.name, c]));

  // Added columns (in target but not in source)
  for (const [name, col] of targetMap) {
    if (!sourceMap.has(name)) {
      diffs.push({
        action: "added",
        columnName: name,
        targetType: displayedColumnType(col),
        targetNullable: col.nullable,
        targetDefault: col.defaultValue,
        targetDefaultSql: col.defaultExpression,
        targetIsPrimary: col.isPrimary,
        changes: [`Added column "${name}" (${displayedColumnType(col)})`],
      });
    }
  }

  // Removed columns (in source but not in target)
  for (const [name, col] of sourceMap) {
    if (!targetMap.has(name)) {
      diffs.push({
        action: "removed",
        columnName: name,
        sourceType: displayedColumnType(col),
        sourceNullable: col.nullable,
        sourceDefault: col.defaultValue,
        sourceIsPrimary: col.isPrimary,
        changes: [`Removed column "${name}" (${displayedColumnType(col)})`],
      });
    }
  }

  // Modified columns (in both, check for differences)
  for (const [name, sourceCol] of sourceMap) {
    const targetCol = targetMap.get(name);
    if (!targetCol) continue;

    const changes: string[] = [];

    const types = comparedTypes(sourceCol, targetCol);
    if (types.changed) {
      changes.push(`Type changed: ${types.source} → ${types.target}`);
    }
    if (sourceCol.nullable !== targetCol.nullable) {
      changes.push(`Nullable changed: ${sourceCol.nullable} → ${targetCol.nullable}`);
    }
    // Compare the SQL TEXT where the provider gave one, which is the quantity the migration
    // generator emits, and fall back to the value where it did not. Presence, not truthiness:
    // a decoding provider reports `DEFAULT ''` as the value "" with the expression "''", and a column
    // with no default at all as neither field, so a `||` fallback collapses the two onto the
    // same string and reports no change for a real difference, in both directions. Reading
    // the text first also makes a snapshot taken before the decoding, which stored the
    // catalog text in `defaultValue`, compare EQUAL to the same unchanged table read today.
    // One stale case it does NOT settle, measured and accepted rather than repaired: a
    // pre-decoding snapshot of such an engine stored the four-character keyword `NULL` for a column
    // with NO default, and today that column carries neither field, so such a snapshot
    // reports one "Default changed: NULL -> none" per no-default column and one MODIFY that
    // changes nothing. Reading the keyword as absence here would put back the very ambiguity
    // #795 removed, since `NULL` is also a value a column can really default to.
    // A second one, same verdict (#1031): a snapshot of another engine taken before SchemaDiff read the
    // DDL holds only the catalog's value, and today's reading carries the SQL text too, so it
    // reports "Default changed: abc -> 'abc'" for every default the server spells with quotes
    // or as an expression (string, date, enum, binary, expression). A bare number is the same
    // text on both sides. The old value cannot be told from SQL, which is the defect #1031
    // fixed, so nothing here can reconcile the two; a new snapshot clears it.
    const sourceDefault = sourceCol.defaultExpression ?? sourceCol.defaultValue;
    const targetDefault = targetCol.defaultExpression ?? targetCol.defaultValue;
    if (sourceDefault !== targetDefault) {
      changes.push(`Default changed: ${sourceDefault ?? "none"} → ${targetDefault ?? "none"}`);
    }
    if (sourceCol.isPrimary !== targetCol.isPrimary) {
      changes.push(`Primary key changed: ${sourceCol.isPrimary} → ${targetCol.isPrimary}`);
    }

    if (changes.length > 0) {
      diffs.push({
        action: "modified",
        columnName: name,
        sourceType: types.source,
        targetType: types.target,
        sourceNullable: sourceCol.nullable,
        targetNullable: targetCol.nullable,
        sourceDefault: sourceCol.defaultValue,
        targetDefault: targetCol.defaultValue,
        targetDefaultSql: targetCol.defaultExpression,
        sourceIsPrimary: sourceCol.isPrimary,
        targetIsPrimary: targetCol.isPrimary,
        changes,
      });
    }
  }

  return diffs;
}

/** Whether both indexes are of one constraint: its kind and its columns, since the engine chooses the index's name. */
function ofOneConstraint(a: IndexSchema, b: IndexSchema): boolean {
  return (
    a.constraint !== undefined &&
    a.constraint === b.constraint &&
    JSON.stringify(a.columns) === JSON.stringify(b.columns)
  );
}

/**
 * `indexes` less those that are no difference from `others`, the other reading's: one constraint's index on both
 * sides, and a primary key's index alone on its side where `sameKey` says both tables have the key's columns. An
 * engine can keep a key with no index of its own, so a missing index is no missing key; two indexes tell its order.
 *
 * One stale case is measured and accepted: a reading that left out the index of a unique constraint, as SQLite's and
 * libSQL's packages did before 0.2.0, cannot be told from a table without the constraint, so a snapshot of that time
 * reports each unique constraint as added or removed. A new snapshot clears it.
 */
function differingIndexes(
  indexes: readonly IndexSchema[],
  others: readonly IndexSchema[],
  sameKey: boolean,
): IndexSchema[] {
  const keyAlone = sameKey && !others.some((other) => other.constraint === "primary-key");
  // The other reading can list the same index and not say what owns it: then both are compared by name, below.
  const isKeyAlone = (idx: IndexSchema) =>
    keyAlone && idx.constraint === "primary-key" && !others.some((other) => other.name === idx.name);
  return indexes.filter((idx) => !isKeyAlone(idx) && !others.some((other) => ofOneConstraint(idx, other)));
}

/** The names of the columns of `table`'s primary key, sorted, as one text. */
const keyColumnsOf = (table: StoredObject): string =>
  JSON.stringify(
    table.columns
      .filter((column) => column.isPrimary)
      .map((column) => column.name)
      .sort(),
  );

function diffIndexes(
  source: readonly IndexSchema[],
  target: readonly IndexSchema[],
  /** Whether both tables have the same primary key columns. */
  sameKey: boolean,
): IndexDiff[] {
  const diffs: IndexDiff[] = [];
  const sourceIndexes = differingIndexes(source, target, sameKey);
  const targetIndexes = differingIndexes(target, source, sameKey);

  // Build a stable map key from the column set. Copy before sorting so the
  // original column order is preserved for the diff messages below. Use the
  // default (code-point) sort, NOT localeCompare: this is an internal canonical
  // key for set matching, so it must be deterministic and locale-independent.
  // localeCompare would tie the key to the host locale. S2871 is suppressed for
  // this file in sonar-project.properties for exactly this reason.
  const columnKey = (idx: IndexSchema) => idx.name || [...idx.columns].sort().join(",");

  const sourceMap = new Map<string, IndexSchema>();
  sourceIndexes.forEach((idx) => {
    sourceMap.set(columnKey(idx), idx);
  });

  const targetMap = new Map<string, IndexSchema>();
  targetIndexes.forEach((idx) => {
    targetMap.set(columnKey(idx), idx);
  });

  for (const [key, idx] of targetMap) {
    if (!sourceMap.has(key)) {
      diffs.push({
        action: "added",
        indexName: idx.name || key,
        targetColumns: idx.columns,
        targetUnique: idx.unique,
        targetConstraint: idx.constraint,
        changes: [`Added index "${idx.name || key}" on (${idx.columns.join(", ")})`],
      });
    }
  }

  for (const [key, idx] of sourceMap) {
    if (!targetMap.has(key)) {
      diffs.push({
        action: "removed",
        indexName: idx.name || key,
        sourceColumns: idx.columns,
        sourceUnique: idx.unique,
        sourceConstraint: idx.constraint,
        changes: [`Removed index "${idx.name || key}"`],
      });
    }
  }

  for (const [key, sourceIdx] of sourceMap) {
    const targetIdx = targetMap.get(key);
    if (!targetIdx) continue;

    const changes: string[] = [];
    // Index columns are ordered: (a, b) and (b, a) have different leading keys.
    // Serialize the array instead of joining, so commas inside identifiers cannot
    // make distinct column lists compare equal. Neither input is mutated.
    if (JSON.stringify(sourceIdx.columns) !== JSON.stringify(targetIdx.columns)) {
      changes.push(`Columns changed: (${sourceIdx.columns.join(", ")}) → (${targetIdx.columns.join(", ")})`);
    }
    if (sourceIdx.unique !== targetIdx.unique) {
      changes.push(`Unique changed: ${sourceIdx.unique} → ${targetIdx.unique}`);
    }

    if (changes.length > 0) {
      diffs.push({
        action: "modified",
        indexName: sourceIdx.name || key,
        sourceColumns: sourceIdx.columns,
        targetColumns: targetIdx.columns,
        sourceUnique: sourceIdx.unique,
        targetUnique: targetIdx.unique,
        sourceConstraint: sourceIdx.constraint,
        targetConstraint: targetIdx.constraint,
        changes,
      });
    }
  }

  return diffs;
}

/**
 * Where a foreign key's referenced table is placed; `undefined` where it cannot be said. Built once per referencing
 * object by `diffSchemas`, which holds the target reading the reference is found in.
 */
type ReferencePlacer = (fk: ForeignKeySchema) => readonly string[] | undefined;

/**
 * What a foreign key's referenced table is, for comparing one reading's key with the other's: two spellings of one
 * table are one table. Built once per referencing object by `diffSchemas`, over that object's own reading.
 */
type ReferenceIdentity = (fk: ForeignKeySchema) => Reference;

/**
 * A foreign key's referenced table as `ReferenceIdentity` says it: `id` compares it, and `unheld` says its reading
 * holds no such table, so `id` is a path or a spelling rather than an object of the diff.
 */
interface Reference {
  readonly id: string;
  readonly unheld: boolean;
}

/** A foreign key the target has and the source lacks, its referenced table placed where `place` can place it. */
function addedForeignKey(fk: ForeignKeySchema, place: ReferencePlacer): ForeignKeyDiff {
  const path = place(fk);
  return {
    action: "added",
    columnName: fk.columnName,
    targetReferencedTable: fk.referencedTable,
    ...(path === undefined ? {} : { targetReferencedPath: path }),
    targetReferencedColumn: fk.referencedColumn,
    changes: [`Added FK: ${fk.columnName} → ${fk.referencedTable}(${fk.referencedColumn})`],
  };
}

/**
 * The foreign keys the two readings of one object differ by, each key compared by its column, the table it references
 * as `sourceReference` and `targetReference` identify it, and its referenced column. Compared by spelling, a snapshot
 * that spelled a table bare and a reading that spells it qualified reported a key removed and added, and the
 * migration's drop, by a constraint name of its own making, left the table with two foreign keys.
 *
 * A key into a table its reading does not hold has no object to be compared by, only a path or a spelling. Two such
 * keys are one by their paths where both carry one, and by their spellings where neither does. A key with a path and
 * one without are one where the pathless key is spelled as the path's last segment, on the same column and
 * referenced column: a snapshot stored before keys carried paths spelled a reference into the default container bare
 * whatever the referencing container. Such a pair is taken only where exactly one key on each side answers to the
 * other, and nothing is guessed where more than one does.
 */
function diffForeignKeys(
  sourceFKs: readonly ForeignKeySchema[],
  targetFKs: readonly ForeignKeySchema[],
  sourceReference: ReferenceIdentity,
  targetReference: ReferenceIdentity,
  place: ReferencePlacer,
): ForeignKeyDiff[] {
  const diffs: ForeignKeyDiff[] = [];

  const read = (reference: ReferenceIdentity) => (fk: ForeignKeySchema) => {
    const { id, unheld } = reference(fk);
    return { key: JSON.stringify([fk.columnName, id, fk.referencedColumn]), unheld, fk };
  };
  const sourceMap = new Map(sourceFKs.map(read(sourceReference)).map((entry) => [entry.key, entry]));
  const targetMap = new Map(targetFKs.map(read(targetReference)).map((entry) => [entry.key, entry]));

  const sourceLeft = [...sourceMap.values()].filter((entry) => !targetMap.has(entry.key));
  const targetLeft = [...targetMap.values()].filter((entry) => !sourceMap.has(entry.key));
  type Entry = (typeof sourceLeft)[number];
  // One key with a path and one without, on the same columns, the pathless one spelled as the path's name.
  const namedBy = (spelled: ForeignKeySchema, path: readonly string[] | undefined) =>
    spelled.referencedPath === undefined && path !== undefined && spelled.referencedTable === path.at(-1);
  const pairs = (one: Entry, other: Entry) =>
    one.unheld &&
    other.unheld &&
    one.fk.columnName === other.fk.columnName &&
    one.fk.referencedColumn === other.fk.referencedColumn &&
    (namedBy(one.fk, other.fk.referencedPath) || namedBy(other.fk, one.fk.referencedPath));
  const paired = new Set<Entry>();
  for (const entry of sourceLeft) {
    const answers = targetLeft.filter((other) => pairs(entry, other));
    if (answers.length !== 1 || sourceLeft.filter((other) => pairs(other, answers[0])).length !== 1) continue;
    paired.add(entry);
    paired.add(answers[0]);
  }

  for (const entry of targetLeft) {
    if (!paired.has(entry)) diffs.push(addedForeignKey(entry.fk, place));
  }

  for (const { fk } of sourceLeft.filter((entry) => !paired.has(entry))) {
    diffs.push({
      action: "removed",
      columnName: fk.columnName,
      sourceReferencedTable: fk.referencedTable,
      sourceReferencedColumn: fk.referencedColumn,
      changes: [`Removed FK: ${fk.columnName} → ${fk.referencedTable}(${fk.referencedColumn})`],
    });
  }

  return diffs;
}

/** One object of one reading, with the identity it is compared by and where a migration would find it. */
interface Keyed {
  readonly key: string;
  readonly label: string;
  readonly object: StoredObject;
  /** The path below the compared roots, when the reading carries paths. */
  readonly relative?: readonly string[];
}

/** How many segments a reading's paths have, and how many leading container segments every object of it shares. */
interface ReadingDepth {
  readonly path: number;
  readonly shared: number;
}

/** The depth of a reading whose objects all carry a path; `undefined` for an empty reading. */
function readingDepth(objects: readonly StoredObject[]): ReadingDepth | undefined {
  let longest = 0;
  let shared: readonly string[] | undefined;
  for (const object of objects) {
    const path = object.path as readonly string[];
    longest = Math.max(longest, path.length);
    const container = path.slice(0, -1);
    if (shared === undefined) {
      shared = container;
      continue;
    }
    let depth = 0;
    while (depth < shared.length && depth < container.length && shared[depth] === container[depth]) depth++;
    shared = shared.slice(0, depth);
  }
  return shared === undefined ? undefined : { path: longest, shared: shared.length };
}

/**
 * Each reading's objects by the identity the comparison uses (#789, SF-047).
 *
 * BY PATH below the readings' roots when every object on both sides carries a path. The root of a reading is the
 * container prefix all of its objects share, and both sides keep the SAME number of trailing segments, the larger of
 * what the two need, so a connection to `STUDIO_DEMO.PROBE` compares against one to `STUDIO_DEMO2.D_DIFF` table by
 * table, while two readings that span schemas keep the schema in the key and `b2a.t1` and `b2b.t1` stay two objects.
 * Keying by name made those two collide and the diff showed whichever `new Map()` kept last. Counted from the end,
 * because one engine's paths may start at two levels: where one session serves one database, a connection that names
 * none has the one it read in front of every path, and a connection that names it has not.
 *
 * BY NAME when either side has an object with no path. That is a snapshot written before the object model, and keying
 * it by path would report every object as removed and re-added, a diff that invents every change there is. Nothing
 * migrates those records, so they keep the old comparison, collision and all.
 */
function keyedReadings(
  source: readonly StoredObject[],
  target: readonly StoredObject[],
  readIn: readonly string[] | undefined,
): { source: Keyed[]; target: Keyed[]; root?: readonly string[]; targetRoot?: readonly string[] } {
  const hasPath = (object: StoredObject) => Array.isArray(object.path) && object.path.length > 0;
  if (![...source, ...target].every(hasPath)) {
    const byName = (object: StoredObject): Keyed => ({ key: object.name, label: object.name, object });
    return { source: source.map(byName), target: target.map(byName) };
  }
  const sourceDepth = readingDepth(source);
  const targetDepth = readingDepth(target);
  const needed = (depth?: ReadingDepth) => (depth === undefined ? 0 : depth.path - depth.shared);
  const kept = Math.max(needed(sourceDepth), needed(targetDepth));
  // A side whose paths are shorter than what the other needs is of another engine, and keeps its paths whole.
  const dropOf = (depth?: ReadingDepth) => (depth === undefined ? 0 : Math.max(0, depth.path - kept));
  const byPath =
    (drop: number) =>
    (object: StoredObject): Keyed => {
      const relative = (object.path as readonly string[]).slice(drop);
      return { key: pathKey(relative), label: objectPathLabel(relative), object, relative };
    };
  const sourceDrop = dropOf(sourceDepth);
  const targetDrop = dropOf(targetDepth);
  const emptyRoot = readIn?.length === targetDrop ? readIn : undefined;
  const root = source.length > 0 ? (source[0].path as readonly string[]).slice(0, sourceDrop) : emptyRoot;
  const targetRoot = target.length > 0 ? (target[0].path as readonly string[]).slice(0, targetDrop) : undefined;
  return {
    source: source.map(byPath(sourceDrop)),
    target: target.map(byPath(targetDrop)),
    root,
    targetRoot,
  };
}

/** `path` below `root`, where it is under it, as `keyedReadings` takes an object's path below its reading's root. */
function belowRoot(path: readonly string[], root: readonly string[] | undefined): readonly string[] | undefined {
  const prefix = root ?? [];
  const under = path.length > prefix.length && prefix.every((segment, index) => path[index] === segment);
  return under ? path.slice(prefix.length) : undefined;
}

/** The kind a migration judges an object by: for a pair, whichever side is not a table. */
function judgedKind(...objects: (StoredObject | undefined)[]): string | undefined {
  const kinds = objects.map((object) => object?.kind).filter((kind): kind is string => kind !== undefined);
  return kinds.find((kind) => kind !== "table") ?? kinds[0];
}

/** The identity, label, place and kind a `TableDiff` carries, beside its name. */
function placed(entry: Keyed, path: readonly string[] | undefined, kind: string | undefined) {
  return {
    tableName: entry.object.name,
    key: entry.key,
    label: entry.label,
    ...(path === undefined ? {} : { path }),
    ...(kind === undefined ? {} : { kind }),
  };
}

/**
 * Two readings of a database, compared by the identity `keyedReadings` gives each object (#789, SF-047): the path
 * below the compared roots, or the name for a snapshot taken before the object model.
 *
 * The cost, stated rather than left to be discovered: this cannot say that a table became a view. Both sides carry the
 * kind when both are current readings, and the pair's `kind` is whichever is not a table, so the migration leaves such
 * a pair to a human instead of altering a view as a table.
 *
 * `readIn` is the container the source was read in, where the read was narrowed to one: its root when it holds no
 * object to take one from, so what an empty database lacks is created there and not where the session happens to be.
 */
export function diffSchemas(
  source: readonly StoredObject[],
  target: readonly StoredObject[],
  readIn?: readonly string[],
): SchemaDiff {
  const readings = keyedReadings(source, target, readIn);
  const sourceMap = new Map(readings.source.map((entry) => [entry.key, entry]));
  const targetMap = new Map(readings.target.map((entry) => [entry.key, entry]));
  // Where an added object goes: the target's path below the roots, under the source's root. An empty source has no
  // root, so the path stays below the roots, where the session running the migration resolves it; the target's own
  // path would name the target's database and schema.
  const addedPath = (entry: Keyed) =>
    entry.relative === undefined
      ? undefined
      : readings.root === undefined
        ? entry.relative
        : [...readings.root, ...entry.relative];

  const segments = (entry: Keyed) => entry.object.path as readonly string[];

  // The path the package gave for the table a foreign key of `from` references, at the depth of `from`'s own path. The
  // package names it within its session, and where a connection reads one database of a server after another, that
  // database is put in front of the objects' own paths alone (`inCatalog`, src/lib/api/object-tree.ts).
  const referencedPathOf = (from: Keyed, fk: ForeignKeySchema): readonly string[] | undefined => {
    const path = fk.referencedPath;
    return path && [...segments(from).slice(0, Math.max(0, segments(from).length - path.length)), ...path];
  };

  // The object of `reading` a foreign key of `from`, an object of that reading, references: the one at the key's
  // `referencedPath` where the package gave one, else the one its spelling names, a bare spelling resolved in `from`'s
  // own container first (Studio's rule, `resolveObjectAddress`; an engine may resolve it through a search path). A
  // reading without paths, or a reference that names no single object there, finds nothing.
  const referenced = (reading: readonly Keyed[], from: Keyed, fk: ForeignKeySchema): Keyed | undefined => {
    if (from.relative === undefined) return undefined;
    const path = referencedPathOf(from, fk);
    if (path !== undefined) {
      const key = pathKey(path);
      return reading.find((entry) => pathKey(segments(entry)) === key);
    }
    const resolution = resolveObjectAddress(reading, segments, fk.referencedTable, segments(from).slice(0, -1));
    return resolution.kind === "resolved" ? resolution.object : undefined;
  };

  // Where a referenced table the target reading does not hold is placed, from the path its package gave: under the
  // source's root, as an added table is, when the path is under the target's root, and otherwise where it is, a table
  // outside what was compared (an engine's listing may leave out the tables an extension owns).
  const absentPath = (path: readonly string[]): readonly string[] => {
    const relative = belowRoot(path, readings.targetRoot);
    if (relative === undefined) return path;
    return readings.root === undefined ? relative : [...readings.root, ...relative];
  };

  // Where a foreign key of `from`, a target object, points: the table it references in the target reading, placed
  // where an added table would be, or the path its package gave for a table the reading does not hold.
  const placer =
    (from: Keyed): ReferencePlacer =>
    (fk) => {
      const entry = referenced(readings.target, from, fk);
      if (entry !== undefined) return addedPath(entry);
      const path = from.relative === undefined ? undefined : referencedPathOf(from, fk);
      return path && absentPath(path);
    };

  // A foreign key's referenced table as the comparison identifies it: the object of `from`'s reading it references,
  // by its key in this diff; else the path its package gave, below the reading's root where it is under it, as an
  // object's key is; else its spelling, which is all a reading without paths can say.
  const identity =
    (reading: readonly Keyed[], root: readonly string[] | undefined, from: Keyed): ReferenceIdentity =>
    (fk) => {
      if (from.relative === undefined) return { id: `spelling:${fk.referencedTable}`, unheld: false };
      const entry = referenced(reading, from, fk);
      if (entry !== undefined) return { id: `object:${entry.key}`, unheld: false };
      const path = referencedPathOf(from, fk);
      if (path === undefined) return { id: `spelling:${fk.referencedTable}`, unheld: true };
      const relative = belowRoot(path, root);
      return { id: relative === undefined ? `path:${pathKey(path)}` : `object:${pathKey(relative)}`, unheld: true };
    };

  const tables: TableDiff[] = [];
  let added = 0,
    removed = 0,
    modified = 0;

  // Added tables
  for (const [key, entry] of targetMap) {
    if (!sourceMap.has(key)) {
      const table = entry.object;
      tables.push({
        action: "added",
        ...placed(entry, addedPath(entry), judgedKind(table)),
        columns: table.columns.map((c) => ({
          action: "added" as const,
          columnName: c.name,
          targetType: displayedColumnType(c),
          targetNullable: c.nullable,
          targetDefault: c.defaultValue,
          targetDefaultSql: c.defaultExpression,
          targetIsPrimary: c.isPrimary,
          changes: [`Added column "${c.name}" (${displayedColumnType(c)})`],
        })),
        indexes: (Array.isArray(table.indexes) ? table.indexes : []).map((idx) => ({
          action: "added" as const,
          indexName: idx.name,
          targetColumns: idx.columns,
          targetUnique: idx.unique,
          targetConstraint: idx.constraint,
          changes: [`Added index "${idx.name}"`],
        })),
        foreignKeys: (table.foreignKeys || []).map((fk) => addedForeignKey(fk, placer(entry))),
      });
      added++;
    }
  }

  // Removed tables
  for (const [key, entry] of sourceMap) {
    if (!targetMap.has(key)) {
      const table = entry.object;
      tables.push({
        action: "removed",
        ...placed(entry, entry.relative === undefined ? undefined : entry.object.path, judgedKind(table)),
        columns: table.columns.map((c) => ({
          action: "removed" as const,
          columnName: c.name,
          sourceType: displayedColumnType(c),
          sourceNullable: c.nullable,
          sourceDefault: c.defaultValue,
          sourceIsPrimary: c.isPrimary,
          changes: [`Removed column "${c.name}"`],
        })),
        indexes: [],
        foreignKeys: [],
      });
      removed++;
    }
  }

  // Modified tables
  for (const [key, entry] of sourceMap) {
    const targetEntry = targetMap.get(key);
    if (!targetEntry) continue;
    const sourceTable = entry.object;
    const targetTable = targetEntry.object;

    const columns = diffColumns(sourceTable.columns, targetTable.columns);
    const indexes =
      !Array.isArray(sourceTable.indexes) || !Array.isArray(targetTable.indexes)
        ? []
        : diffIndexes(
            sourceTable.indexes,
            targetTable.indexes,
            keyColumnsOf(sourceTable) === keyColumnsOf(targetTable),
          );
    const foreignKeys = diffForeignKeys(
      sourceTable.foreignKeys || [],
      targetTable.foreignKeys || [],
      identity(readings.source, readings.root, entry),
      identity(readings.target, readings.targetRoot, targetEntry),
      placer(targetEntry),
    );

    if (columns.length > 0 || indexes.length > 0 || foreignKeys.length > 0) {
      tables.push({
        action: "modified",
        ...placed(
          entry,
          entry.relative === undefined ? undefined : entry.object.path,
          judgedKind(sourceTable, targetTable),
        ),
        columns,
        indexes,
        foreignKeys,
      });
      modified++;
    }
  }

  return {
    tables,
    summary: { added, removed, modified },
    hasChanges: tables.length > 0,
  };
}
