/**
 * What the model is shown of a schema (#3885).
 *
 * Every table with its columns where all of them fit the schema's share of the window. Otherwise the names of all
 * tables, then the tables that match the question best with their columns, and a sentence that says how to find the
 * rest. No table is left out without being counted: a list that is cut in silence is read as the whole schema.
 *
 * The names are sorted and do not depend on the question, and they stand before everything that does, so a local model
 * server can reuse what it computed for them. The described tables are a part of their own, because the earlier
 * questions of a conversation stand between the two in a request (#3887).
 *
 * The values of columns, where a question has them, never cost a table its name or a line its columns.
 *
 * Names are written by whoever can write to the database, so everything read from it stands inside the untrusted
 * content fence, and the fence is counted inside the share.
 */
import type { AgentColumnValues } from "@libredb/provider-sdk/agent";
import { fenceUntrustedContent, neutraliseUntrustedMarkers, oneLineForPrompt } from "@/lib/ai/untrusted-content";
import type { AgentInventoryNoun } from "../inventory-noun";
import { addressSegments } from "../inventory-address";
import type { AgentContextSnapshot, AgentInventory, AgentInventoryObject } from "../types";
import type { ContextBudget } from "./budget";
import { tokenWeight, weightWithin } from "./estimate";
import { questionWords, rankTables, type RankedQuestion } from "./rank";
import { LINE_END_WEIGHT, tableLines, VALUES_NOTE } from "./table-line";
import { byName, tableNames, type TableNames } from "./tables";

/** A family is folded to its count only when it is larger than this: a smaller one saves next to nothing. */
const SMALLEST_FAMILY_KEPT = 3;

/** Notes about a reading that failed in many places must leave room for what it did read. */
const NOTES_DIVISOR = 3;

/** A note about a reading, or its forms from the longest to the shortest, of which the first that fits is written. */
export type SchemaBlockNote = string | readonly string[];

export interface SchemaBlockOptions {
  readonly budget: Pick<ContextBudget, "schema" | "names">;
  /** The provider that relayed the inventory, for the fence. */
  readonly relayedBy: string;
  readonly noun: AgentInventoryNoun;
  /** Whether the run holds `search_schema` and `describe_tables`. A run without tools is not told to call one. */
  readonly tools: boolean;
  /** Studio's own sentence before the fence, such as how to cite the inventory. */
  readonly preface?: string;
  /** What the reading could not read and what its rows mean, one line each, before the first name. */
  readonly notes?: readonly SchemaBlockNote[];
  /**
   * What the run's language says about the tables that are not described, after the closing sentence. It names a tool of
   * the language, so a run without tools is not told.
   */
  readonly advice?: string;
  /** The values of columns this drive read (`column-values.ts`). */
  readonly values?: AgentColumnValues;
  /** Tables that earlier statements of the conversation used. */
  readonly forced?: readonly string[];
  /** What was written about the schema beside this block, in tokens: it is paid from the same share, before the columns. */
  readonly taken?: number;
}

export interface SchemaBlock {
  /** What the reading says about itself and the names of all tables, or every table with its columns where they fit. */
  readonly names: string;
  /** The tables chosen for the question. Null where `names` describes every table already. */
  readonly tables: string | null;
  /** The tables shown with their columns. */
  readonly described: readonly AgentInventoryObject[];
}

/**
 * `schemaBlock` with a memory of its last answer. A drive builds every request again from the same inventory, and the
 * block of a large one takes tenths of a second (#3887). The memory is the caller's, so the function above stays pure.
 */
export function rememberedSchemaBlock(): typeof schemaBlock {
  let last: { readonly from: readonly unknown[]; readonly block: SchemaBlock } | null = null;
  return (snapshot, question, options) => {
    const { budget, ...others } = options;
    const from = [snapshot, question, budget.schema, budget.names, ...Object.entries(others).flat()];
    if (
      last === null ||
      last.from.length !== from.length ||
      !from.every((part, at) => Object.is(part, last!.from[at]))
    ) {
      last = { from, block: schemaBlock(snapshot, question, options) };
    }
    return last.block;
  };
}

const formatCount = (count: number): string => count.toLocaleString("en-US");

/**
 * Objects by their declared kind, in the order the engine declares them, and those of no stated kind last. Where none
 * has a stated kind they go by the engine's own noun.
 */
function byKind(
  inventory: AgentInventory,
  objects: readonly AgentInventoryObject[],
  noun: AgentInventoryNoun,
): readonly { readonly one: string; readonly many: string; readonly objects: readonly AgentInventoryObject[] }[] {
  const declared = inventory.kinds ?? [];
  const groups = declared.map((kind) => ({
    one: kind.label.toLowerCase(),
    many: kind.labelPlural.toLowerCase(),
    objects: objects.filter((object) => object.kind === kind.id),
  }));
  const ids = new Set(declared.map((kind) => kind.id));
  const other = objects.filter((object) => object.kind === undefined || !ids.has(object.kind));
  const unstated =
    other.length === objects.length
      ? { one: noun.singular, many: noun.plural }
      : { one: "object of no stated kind", many: "objects of no stated kind" };
  return [...groups, { ...unstated, objects: other }].filter((group) => group.objects.length > 0);
}

/** "1,173 tables", or "1,100 tables, 60 views and 1 function". */
export function countOf(
  inventory: AgentInventory,
  objects: readonly AgentInventoryObject[],
  noun: AgentInventoryNoun,
): string {
  const counts = byKind(inventory, objects, noun).map(
    (group) => `${formatCount(group.objects.length)} ${group.objects.length === 1 ? group.one : group.many}`,
  );
  const last = counts.pop()!;
  return counts.length === 0 ? last : `${counts.join(", ")} and ${last}`;
}

/** Up to the end of the first word and the separators after it: `ci_` of `ci_builds`, `Order` of `OrderItem`. */
const FIRST_WORD = /^[^\p{L}\p{N}]*\p{Lu}*[^\p{Lu}\p{P}\p{S}\p{Z}]*[^\p{L}\p{N}]*/u;

export interface TableFamily {
  /** How the family is written: `ci_* (63 tables)`. */
  readonly text: string;
  readonly tables: readonly AgentInventoryObject[];
}

/** The tables of each kind and container by the first word of their name, each group and its names sorted. */
export function tableFamilies(
  inventory: AgentInventory,
  names: TableNames,
  noun: AgentInventoryNoun,
): readonly { readonly many: string; readonly families: readonly TableFamily[] }[] {
  return byKind(inventory, inventory.objects, noun).map(({ many, objects }) => {
    const families = new Map<string, AgentInventoryObject[]>();
    const sorted = objects
      .map((table) => ({ table, shown: names.shown(table) }))
      .toSorted((left, right) =>
        left.shown === right.shown ? byName(left.table, right.table) : left.shown < right.shown ? -1 : 1,
      );
    for (const { table } of sorted) {
      const container = names.prefix(table);
      const word = FIRST_WORD.exec(addressSegments(table).at(-1)!)![0];
      const family = `${container === "" ? "" : `${container}.`}${oneLineForPrompt(word)}*`;
      const held = families.get(family);
      if (held === undefined) families.set(family, [table]);
      else held.push(table);
    }
    return {
      many,
      families: [...families].map(([family, tables]) => ({
        text: `${family} (${formatCount(tables.length)} ${many})`,
        tables,
      })),
    };
  });
}

/** How many tables each container holds, the largest first, and one count for the containers that do not fit. */
function containerCounts(
  inventory: AgentInventory,
  names: TableNames,
  noun: AgentInventoryNoun,
  weight: number,
): string {
  const containers = new Map<string, AgentInventoryObject[]>();
  for (const table of inventory.objects) {
    const container = names.prefix(table) || (names.home ?? "");
    const held = containers.get(container);
    if (held === undefined) containers.set(container, [table]);
    else held.push(table);
  }
  const counts = [...containers].toSorted(
    ([left, leftTables], [right, rightTables]) => rightTables.length - leftTables.length || (left < right ? -1 : 1),
  );
  const line = ([container, tables]: (typeof counts)[number]): string =>
    `${container === "" ? "" : `${container}: `}${countOf(inventory, tables, noun)}`;
  const rest = (from: number): string =>
    `${countOf(
      inventory,
      counts.slice(from).flatMap(([, tables]) => tables),
      noun,
    )} in ${formatCount(counts.length - from)} more containers`;
  const lines: string[] = [];
  let left = weight - tokenWeight(rest(0));
  while (lines.length < counts.length) {
    const next = line(counts[lines.length]);
    left -= tokenWeight(next) + LINE_END_WEIGHT;
    if (left < 0) return [...lines, rest(lines.length)].join("\n");
    lines.push(next);
  }
  return lines.join("\n");
}

const foldedHeading = (example: TableFamily): string =>
  `All names. An entry such as "${example.text}" counts the names that begin so and does not list them:`;

/**
 * The names of every table in at most `weight`, a heading included.
 *
 * All of them where they fit. Otherwise the families that cost the most are written as their count, the largest first,
 * until the rest fits, and where that is not enough, the containers with their counts stand in place of the names.
 */
function namesList(inventory: AgentInventory, names: TableNames, noun: AgentInventoryNoun, weight: number): string {
  const kinds = tableFamilies(inventory, names, noun);
  const full = (family: TableFamily): string =>
    family.tables
      .map((table) => `${names.shown(table)}${table.partlyReadable === true ? " (partly readable)" : ""}`)
      .join(", ");
  const compose = (folded: ReadonlySet<TableFamily>): string => {
    const example = kinds.flatMap((kind) => kind.families).find((family) => folded.has(family));
    return [
      example === undefined ? "All names:" : foldedHeading(example),
      ...kinds.flatMap(({ many, families }) => [
        ...(kinds.length === 1 ? [] : [`${many}:`]),
        ...families.map((family) => (folded.has(family) ? family.text : full(family))),
      ]),
    ].join("\n");
  };

  const everyName = compose(new Set());
  let left = weight - tokenWeight(everyName);
  if (left >= 0) return everyName;
  const large = kinds
    .flatMap((kind) => kind.families)
    .filter((family) => family.tables.length > SMALLEST_FAMILY_KEPT)
    .map((family) => ({ family, cost: tokenWeight(full(family)) }))
    .toSorted((one, other) => other.cost - one.cost || (one.family.text < other.family.text ? -1 : 1));
  left -= Math.max(0, ...large.map(({ family }) => tokenWeight(foldedHeading(family))));
  const folded = new Set<TableFamily>();
  for (const { family, cost } of large) {
    folded.add(family);
    left += cost - tokenWeight(family.text);
    if (left >= 0) return compose(folded);
  }
  const heading = "The names do not fit here. How many there are:";
  const counts = containerCounts(inventory, names, noun, weight - tokenWeight(heading) - LINE_END_WEIGHT);
  return `${heading}\n${counts}`;
}

/**
 * The notes that fit `weight`, and how many do not. A note is kept or left out whole, because half of a sentence about
 * what was not read can say the opposite. None takes a longer form at the cost of a later one.
 */
function notesWithin(notes: readonly SchemaBlockNote[], weight: number): readonly string[] {
  const costOf = (note: string): number => tokenWeight(neutraliseUntrustedMarkers(note)) + LINE_END_WEIGHT;
  const written = notes.map((note) => {
    const forms = typeof note === "string" ? [note] : note;
    const shortest = forms[forms.length - 1];
    return { forms, shortest, least: costOf(shortest) };
  });
  // What the shortest forms of the notes not written yet take.
  let later = written.reduce((sum, { least }) => sum + least, 0);
  if (later <= weight) {
    let left = weight;
    return written.map(({ forms, shortest, least }) => {
      later -= least;
      const form = forms.find((text) => costOf(text) <= left - later) ?? shortest;
      left -= costOf(form);
      return form;
    });
  }
  const leftOut = (count: number): string =>
    `${formatCount(count)} more ${count === 1 ? "note" : "notes"} about this reading ${count === 1 ? "is" : "are"} left out here, so do not read an absence below as an absence in the database.`;
  let left = weight - costOf(leftOut(notes.length));
  const kept = written.flatMap(({ shortest, least }) => {
    if (least > left) return [];
    left -= least;
    return [shortest];
  });
  return [...kept, leftOut(notes.length - kept.length)];
}

/** The schema as the model reads it, for one question. The same input gives the same text. */
export function schemaBlock(
  snapshot: AgentContextSnapshot,
  question: RankedQuestion,
  options: SchemaBlockOptions,
): SchemaBlock {
  const { noun, tools } = options;
  const names = tableNames(snapshot);
  const lines = tableLines(snapshot, names, options.values);
  const form = { types: true, indexes: false };
  const share = weightWithin(Math.max(0, options.budget.schema - (options.taken ?? 0)));
  const compose = (preface: string | undefined, body: readonly string[], closing: string): string =>
    [
      ...(preface === undefined ? [] : [preface]),
      fenceUntrustedContent(body.join("\n"), {
        label: "schema inventory",
        operationId: "agent/context-snapshot",
        reference: snapshot.fingerprint,
        relayedBy: options.relayedBy,
      }),
      ...(closing === "" ? [] : [closing]),
    ].join("\n");

  const lead = [
    // Without the time of the reading: this text opens every request, and a model server reads again everything from
    // the first character that differs, so a time would make each question pay for the whole schema once more.
    `Schema of this database, fingerprint ${snapshot.fingerprint}.`,
    ...notesWithin(options.notes ?? [], share / NOTES_DIVISOR),
    ...(names.home === undefined ? [] : [`A name written without a prefix is in ${oneLineForPrompt(names.home)}.`]),
  ];
  if (snapshot.objects.length === 0) {
    return { names: compose(options.preface, lead, ""), tables: null, described: [] };
  }

  const count = countOf(snapshot, snapshot.objects, noun);
  const only = snapshot.objects.length === 1;
  /** The line of every table, or nothing once they weigh more than the share: weights add up, so the rest is not written. */
  const everyLine = (valuesWithin?: number): readonly string[] | undefined => {
    const written: string[] = [];
    let left = share + LINE_END_WEIGHT;
    for (const table of snapshot.objects) {
      const line = lines.whole(table, form, valuesWithin);
      left -= tokenWeight(line) + LINE_END_WEIGHT;
      if (left < 0) return undefined;
      written.push(line);
    }
    return written;
  };
  const plain = everyLine();
  if (plain !== undefined) {
    const valued = everyLine(share);
    // With the values where every line fits with them, and otherwise without any.
    for (const described of [
      ...(valued !== undefined && valued.some((line, at) => line !== plain[at]) ? [[VALUES_NOTE, ...valued]] : []),
      plain,
    ]) {
      // "Described" would be false of a line that says its columns were not read.
      const told = snapshot.objects.some((table) => table.columnsUnread === true) ? "listed" : "described";
      const all = compose(
        options.preface,
        [...lead, ...described],
        `${count}. ${only ? "It is" : "All of them are"} ${told} above.`,
      );
      if (tokenWeight(all) <= share) return { names: all, tables: null, described: snapshot.objects };
    }
  }

  const ranked = rankTables(snapshot, question, options.forced);
  const closing = (described: number): string =>
    `${count}. ${formatCount(described)} ${described === 1 ? "is" : "are"} described above. ${
      tools ? "For the others use search_schema or describe_tables." : "The others are listed by name only."
    }${tools && options.advice !== undefined ? ` ${options.advice}` : ""}`;
  // With tables of earlier statements first, the ones below are not only the most referred to.
  const unmatched =
    ranked.matched.size > 0 || (options.forced ?? []).length > 0
      ? []
      : [
          `No ${noun.singular} name matches the words of the question. The ${noun.plural} below are ${
            ranked.anyReference ? `the ones most other ${noun.plural} refer to` : "in the order of their names"
          }.${tools ? " Search with the words the schema uses." : ""}`,
        ];
  const headingOf = (withValues: boolean): readonly string[] => [
    ...unmatched,
    ...(withValues ? [VALUES_NOTE] : []),
    unmatched.length > 0 ? "With their columns:" : "With their columns, the closest to the question first:",
  ];
  const named = (list: string): string => compose(options.preface, [...lead, list], "");
  const chosen = (described: readonly string[], count: number, withValues: boolean): string =>
    compose(undefined, [...headingOf(withValues), ...described], closing(count));
  // The frame is measured with the widest count, so the counts written at the end never pass the share.
  const frame =
    tokenWeight(named("")) + tokenWeight(chosen([""], snapshot.objects.length, (options.values?.size ?? 0) > 0));
  const list = namesList(snapshot, names, noun, Math.min(weightWithin(options.budget.names), share - frame));
  const words = new Set(questionWords(question).keys());
  const filled = lines.fill(ranked.tables, form, words, share - frame - tokenWeight(neutraliseUntrustedMarkers(list)));
  return {
    names: named(list),
    tables: chosen(filled.lines, filled.described.length, filled.valued),
    described: filled.described,
  };
}
