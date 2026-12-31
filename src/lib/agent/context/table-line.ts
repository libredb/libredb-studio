/**
 * One table as one line for the model: `issues(id int8 pk, project_id int8 > projects.id, title text)` (#3885).
 * A column whose values were read ends with them: `state text in ('closed', 'opened')`.
 *
 * Every line is on one line whatever a name holds, and carries no fence marker (`nameForPrompt`, `oneLineForPrompt`).
 * Weights are those of `tokenWeight`, so a caller fills a share without measuring a text twice.
 */
import type { AgentColumnValues } from "@libredb/provider-sdk/agent";
import type { ColumnSchema } from "@/lib/types";
import { nameForPrompt, oneLineForPrompt } from "@/lib/ai/untrusted-content";
import type { AgentInventory, AgentInventoryObject } from "../types";
import { tokenWeight } from "./estimate";
import { splitWords } from "./rank";
import type { TableNames } from "./tables";

/** What a line says beside the names of its columns. */
export interface LineForm {
  readonly types: boolean;
  readonly indexes: boolean;
}

export interface FilledLines {
  readonly lines: readonly string[];
  readonly described: readonly AgentInventoryObject[];
  /** What the lines weigh, the line end of each included. */
  readonly weight: number;
  /** Whether a line shows the values of a column. */
  readonly valued: boolean;
}

export const LINE_END_WEIGHT = tokenWeight("\n");

/** The part of the space for lines that one line may take: a table of 1,000 columns must not be the only one shown. */
const LARGEST_LINE_DIVISOR = 4;
/** A type longer than this, such as an enumeration of many values or a nested record, is cut in a line without indexes. */
const TYPE_MAX_CHARACTERS = 80;

/** The values of a column that take more than this together are left out. */
const VALUES_MAX_CHARACTERS = 240;

/** Said before lines that show values, and only then. */
export const VALUES_NOTE =
  "The values after a column's in come from the engine's statistics, so a new or a rare one can be missing.";

/** What a reading gives for the column where `REFERENCES parent` names none, which means the parent's primary key. */
const IMPLICIT_PRIMARY_KEY = "(primary key)";

/** Long type names of the SQL standard and the short form of each. Any other type keeps its own spelling. */
const SHORT_TYPES: readonly (readonly [string, string])[] = [
  ["character varying", "varchar"],
  ["character", "char"],
  ["timestamp with time zone", "timestamptz"],
  ["timestamp without time zone", "timestamp"],
  ["time with time zone", "timetz"],
  ["time without time zone", "time"],
  ["double precision", "float8"],
  ["bigint", "int8"],
  ["smallint", "int2"],
  ["integer", "int"],
  ["boolean", "bool"],
];

/**
 * A type in its short form, without a length or a precision: `character varying(255)[]` is `varchar[]`. A quoted text in
 * it, such as a label of an enumeration, stays as it is.
 */
export function shortType(type: string): string {
  const plain = type.replace(/('[^']*'|"[^"]*")| ?\(\d+(?:, ?\d+)?\)/g, "$1");
  const lower = plain.toLowerCase();
  const known = SHORT_TYPES.find(([long]) => lower.startsWith(long) && !/^\w/.test(lower.slice(long.length)));
  return known === undefined ? plain : `${known[1]}${plain.slice(known[0].length)}`;
}

export interface TableLines {
  /**
   * The whole line of a table. The values of its columns are added, from the first column on, while the line weighs at
   * most `valuesWithin`; without it there are none.
   */
  whole(table: AgentInventoryObject, form: LineForm, valuesWithin?: number): string;
  /**
   * A line of at most `weight`: the keys, then the columns that match most words, then the leading ones, in the order the
   * table has them, and at its end how many columns are left out, with `elsewhere` behind that count.
   */
  shortened(
    table: AgentInventoryObject,
    form: LineForm,
    words: ReadonlySet<string>,
    weight: number,
    elsewhere?: string,
  ): string;
  /**
   * The lines of `tables`, in their order, that fit `weight` together. A line larger than a quarter of it is shortened,
   * and one that does not fit is skipped, so a wide table never ends the list. Values never shorten or skip their line.
   */
  fill(
    tables: readonly AgentInventoryObject[],
    form: LineForm,
    words: ReadonlySet<string>,
    weight: number,
  ): FilledLines;
}

export function tableLines(inventory: AgentInventory, names: TableNames, values?: AgentColumnValues): TableLines {
  // The kind is said where the inventory holds more than one, so a view is never read as a table (#789). An object
  // whose kind the reading did not state gets none.
  const kindLabels = new Map((inventory.kinds ?? []).map((kind) => [kind.id, kind]));
  const severalKinds = new Set(inventory.objects.map((object) => object.kind)).size > 1;

  const head = (table: AgentInventoryObject): string => {
    const label = severalKinds && table.kind !== undefined ? kindLabels.get(table.kind)?.label : undefined;
    return `${label === undefined ? "" : `${oneLineForPrompt(label.toLowerCase())} `}${names.shown(table)}`;
  };

  const columnText = (table: AgentInventoryObject, column: ColumnSchema, form: LineForm): string => {
    const name = nameForPrompt(column.name);
    if (!form.types) return name;
    const short = shortType(column.type);
    const characters = [...short];
    const type =
      form.indexes || characters.length <= TYPE_MAX_CHARACTERS
        ? short
        : `${characters.slice(0, TYPE_MAX_CHARACTERS).join("")}...`;
    const targets = (table.foreignKeys ?? [])
      .filter((key) => key.columnName === column.name)
      .map((key) => {
        const target = names.target(table, key);
        const shown = target === undefined ? nameForPrompt(key.referencedTable) : names.shown(target);
        return ` > ${shown}.${key.referencedColumn === IMPLICIT_PRIMARY_KEY ? key.referencedColumn : nameForPrompt(key.referencedColumn)}`;
      });
    return [name, type === "" ? "" : ` ${oneLineForPrompt(type)}`, column.isPrimary ? " pk" : "", ...targets].join("");
  };

  const valuesText = (table: AgentInventoryObject, column: ColumnSchema): string => {
    const held = values?.get(table.name)?.get(column.name) ?? [];
    const listed = oneLineForPrompt(held.map((value) => `'${value.replaceAll("'", "''")}'`).join(", "));
    return listed === "" || [...listed].length > VALUES_MAX_CHARACTERS ? "" : ` in (${listed})`;
  };

  const indexText = (table: AgentInventoryObject): string => {
    if (!Array.isArray(table.indexes)) return "; indexes: unavailable";
    const shown = table.indexes.map(
      (index) =>
        `${nameForPrompt(index.name)}${index.unique ? " unique" : ""} (${index.columns.map(nameForPrompt).join(", ")})`,
    );
    return shown.length === 0 ? "; no indexes" : `; indexes: ${shown.join(", ")}`;
  };

  const isRelation = (table: AgentInventoryObject): boolean =>
    table.kind === undefined || kindLabels.get(table.kind)?.role === "relation";

  const readMark = (table: AgentInventoryObject): string => (table.partlyReadable === true ? " (partly readable)" : "");

  const whole = (table: AgentInventoryObject, form: LineForm, valuesWithin?: number): string => {
    // Its indexes were not read either.
    if (table.columnsUnread === true) return `${head(table)}${readMark(table)}: columns not read`;
    const indexes = form.indexes && isRelation(table) ? indexText(table) : "";
    if (table.columns.length === 0) {
      const nothing = isRelation(table) ? ": no columns derivable from the stored definition" : "";
      return `${head(table)}${readMark(table)}${nothing}${indexes}`;
    }
    const columns = table.columns.map((column) => columnText(table, column, form));
    const line = (): string => `${head(table)}(${columns.join(", ")})${readMark(table)}${indexes}`;
    if (valuesWithin === undefined || values?.has(table.name) !== true) return line();
    let left = valuesWithin - tokenWeight(line());
    for (const [at, column] of table.columns.entries()) {
      const text = valuesText(table, column);
      const cost = tokenWeight(text);
      if (cost > left) continue;
      left -= cost;
      columns[at] += text;
    }
    return line();
  };

  const shortened = (
    table: AgentInventoryObject,
    form: LineForm,
    words: ReadonlySet<string>,
    weight: number,
    elsewhere = "",
  ): string => {
    if (table.columnsUnread === true) return whole(table, form);
    const total = table.columns.length;
    const close = (left: number): string => {
      const held = Array.isArray(table.indexes) ? table.indexes.length : 0;
      const indexes =
        !form.indexes || !isRelation(table)
          ? ""
          : held === 0
            ? indexText(table)
            : `; ${held} ${held === 1 ? "index" : "indexes"} not shown`;
      const more =
        left === 0 ? "" : `and ${left.toLocaleString("en-US")} more ${left === 1 ? "column" : "columns"}${elsewhere}`;
      return `${more})${readMark(table)}${indexes}`;
    };
    const keyed = new Set((table.foreignKeys ?? []).map((key) => key.columnName));
    const places = new Map(
      table.columns.map((column) => [
        column,
        column.isPrimary || keyed.has(column.name)
          ? Number.NEGATIVE_INFINITY
          : -new Set(splitWords(column.name).filter((word) => words.has(word))).size,
      ]),
    );
    // Two keys have the same infinite place, whose difference is no number.
    const order = (one: ColumnSchema, other: ColumnSchema): number =>
      places.get(one) === places.get(other) ? 0 : places.get(one)! - places.get(other)!;
    const kept = new Map<ColumnSchema, string>();
    let left = weight - tokenWeight(`${head(table)}(${close(total)}`);
    for (const column of table.columns.toSorted(order)) {
      const text = `${columnText(table, column, form)}, `;
      const cost = tokenWeight(text);
      if (cost > left) continue;
      left -= cost;
      kept.set(column, text);
    }
    const columns = table.columns.map((column) => kept.get(column) ?? "").join("");
    // Every column fits where only the indexes made the line too large, and then nothing follows the last one.
    const shown = kept.size === total ? columns.replace(/, $/, "") : columns;
    return `${head(table)}(${shown}${close(total - kept.size)}`;
  };

  const fill: TableLines["fill"] = (tables, form, words, weight) => {
    const largest = Math.floor(weight / LARGEST_LINE_DIVISOR) - LINE_END_WEIGHT;
    const lines: string[] = [];
    const described: AgentInventoryObject[] = [];
    let used = 0;
    let valued = false;
    for (const table of tables) {
      const full = whole(table, form, Math.min(largest, weight - used - LINE_END_WEIGHT));
      const line = tokenWeight(full) > largest ? shortened(table, form, words, largest) : full;
      const cost = tokenWeight(line) + LINE_END_WEIGHT;
      if (used + cost > weight) continue;
      used += cost;
      lines.push(line);
      valued ||= values?.has(table.name) === true && line === full && full !== whole(table, form);
      described.push(table);
    }
    return { lines, described, weight: used, valued };
  };

  return { whole, shortened, fill };
}
