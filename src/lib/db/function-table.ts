/**
 * The one lookup that binds a function name an engine declaration gives to the function Studio's own source holds for
 * that engine at that slot. A declaration names a function and never carries one, so each engine-keyed table that binds
 * such names, the connection form's (src/lib/db/connection-form.ts, `CONNECTION_FORM_FUNCTIONS`), the connection
 * string's (src/lib/db/connection-string/index.ts, `CONNECTION_STRING_FUNCTIONS`) and the SQL grammar's
 * (src/lib/db/sql-grammar/index.ts, `SQL_GRAMMAR_FUNCTIONS`), looks every name up here: an own property of the table
 * for the engine, and an own property of that engine's slots for the name, so a name `Object.prototype` holds, such as
 * `toString`, binds nothing. A name the table holds no function for is refused by name, with no default. The SQL
 * writing and migration DDL functions are Studio's shared ones alone, bound by vocabulary name for every engine
 * (src/lib/db/sql-writing/index.ts, src/lib/db/migration-ddl/index.ts), so they read no table here.
 *
 * UI-free and import-free apart from the type-id union, so the dialog, the parser, the seed loader and the generators
 * all load it.
 */
import type { DatabaseType } from "@/lib/types";

/** One slot kind of a function table: per engine, each name its declaration may give mapped to the function. */
export type FunctionTable<Bound> = Readonly<Partial<Record<DatabaseType, Readonly<Record<string, Bound>>>>>;

/**
 * The slots `table` holds for engine `id`, read as an own key. `id` is any engine's id: a provider package's is never a
 * key of Studio's tables, so it reads none.
 */
function slotsOf<Bound>(table: FunctionTable<Bound>, id: string): Readonly<Record<string, Bound>> | undefined {
  return Object.hasOwn(table, id)
    ? (table as Readonly<Record<string, Readonly<Record<string, Bound>>>>)[id]
    : undefined;
}

/**
 * The function `table` holds for engine `id` under `name`.
 *
 * @throws {Error} Naming the engine and the name, where the table holds no function for that engine under that name,
 * including a name it holds only under another slot kind: there is no default and no slot is skipped.
 */
export function boundFunction<Bound>(id: string, table: FunctionTable<Bound>, name: string): Bound {
  const slots = slotsOf(table, id);
  if (slots === undefined || !Object.hasOwn(slots, name)) {
    throw new Error(`${id} names the function ${JSON.stringify(name)}, which Studio holds no function for.`);
  }
  return slots[name] as Bound;
}

/**
 * The function `table` holds for engine `id` under `name` where the table holds a row for the engine, or undefined where
 * it holds none. A held row that lacks the name is refused by name (`boundFunction`): the row is Studio's own, so a name
 * it lacks is a defect, never a reason to bind nothing. The one by-row rule of a composition from a catalog entry
 * (docs/providers/CONTRACT.md, clause M-32): the connection form's `catalogBinding` (src/lib/db/connection-form.ts) and
 * the served paste's `composeServedPaste` (src/lib/db/connection-string/index.ts) both bind through it, so a provider
 * package's engine, which no table holds a row for, binds no function.
 */
export function heldRowFunction<Bound>(id: string, table: FunctionTable<Bound>, name: string): Bound | undefined {
  return Object.hasOwn(table, id) ? boundFunction(id, table, name) : undefined;
}
