/**
 * The answers of `search_schema` and `describe_tables` (#3885).
 *
 * Both read the inventory the run captured, so they send no statement. An answer is at most one result's share of the
 * window with its fence, and it is never empty: a search that finds nothing says so and names what is nearest.
 */
import type { AgentColumnValues } from "@libredb/provider-sdk/agent";
import { fenceUntrustedContent, oneLineForPrompt } from "@/lib/ai/untrusted-content";
import { addressSegments } from "../inventory-address";
import type { AgentInventoryNoun } from "../inventory-noun";
import { holdsAllItCovers, holdsEveryName } from "../inventory-objects";
import type { AgentContextSnapshot, AgentInventoryObject } from "../types";
import { tokenWeight, weightWithin } from "./estimate";
import { questionWords, rankTables, splitWords } from "./rank";
import { countOf, tableFamilies } from "./schema-block";
import { LINE_END_WEIGHT, tableLines, VALUES_NOTE } from "./table-line";
import { byName, tableNames, type TableNames } from "./tables";

/** The most tables one search lists, and the most names one call describes. */
export const SCHEMA_TOOL_MAX_TABLES = 20;
/** The most words of one search: the longest question of the two schemas this was measured on has 29. */
export const SCHEMA_SEARCH_MAX_WORDS = 30;
/** How many near names an unknown one gets. */
const NEAR_NAMES = 3;
/** How many near names and how many families a search without a match names. */
const NEAR_NAMES_OF_SEARCH = 10;
const LARGEST_FAMILIES = 10;
/** The names the model asked for are repeated in an answer, so an absurdly long one is cut. */
const REPEATED_NAME_MAX_CHARACTERS = 80;

export interface SchemaToolOptions {
  /** The most tokens the answer may take: one result's share, `ContextBudget.result`. */
  readonly share: number;
  /** The provider that relayed the inventory, for the fence. */
  readonly relayedBy: string;
  readonly noun: AgentInventoryNoun;
  /** The values of columns this drive read. Only `describe_tables` shows them, beside the types. */
  readonly values?: AgentColumnValues;
  /** The sentence for a name that stands in a part of the database the question does not cover, where it is one. */
  readonly uncovered?: (name: string) => string | undefined;
}

export interface SchemaToolAnswer {
  readonly text: string;
  /** The names of the tables the answer has a line for, in its order and spelled as the inventory has them. */
  readonly tables: readonly string[];
  /** How many tables were found, one without room for its line included. A name that was not looked at counts as none. */
  readonly found: number;
}

/** One fenced answer: what is composed of its lines, and what its lines may weigh together. */
function answerOf(
  tool: "search_schema" | "describe_tables",
  snapshot: AgentContextSnapshot,
  options: SchemaToolOptions,
): { readonly compose: (lines: readonly string[]) => string; readonly weight: number } {
  const compose = (lines: readonly string[]): string =>
    fenceUntrustedContent(lines.join("\n"), {
      label: "schema inventory",
      operationId: tool,
      reference: snapshot.fingerprint,
      relayedBy: options.relayedBy,
    });
  return { compose, weight: weightWithin(options.share) - tokenWeight(compose([])) };
}

const repeated = (name: string): string => {
  const characters = [...name];
  const cut = characters.length > REPEATED_NAME_MAX_CHARACTERS;
  return oneLineForPrompt(
    JSON.stringify(cut ? `${characters.slice(0, REPEATED_NAME_MAX_CHARACTERS).join("")}...` : name),
  );
};

/** The words of a name as one: `merge_requests`, `mergeRequest` and "merge request" are the same. */
const joined = (text: string): string => splitWords(text).join("");

const ownName = (table: AgentInventoryObject): string => addressSegments(table).at(-1)!;

function pairsOf(text: string): ReadonlySet<string> {
  const characters = [...text];
  return new Set(characters.slice(1).map((character, at) => characters[at] + character));
}

/**
 * Finds the tables whose names share the most pairs of letters with a name, the nearest first. None where none shares
 * one. The names of the inventory are taken apart once, because one call can ask for many unknown names.
 */
function nearestTables(snapshot: AgentContextSnapshot): (name: string, count: number) => AgentInventoryObject[] {
  let held: readonly { readonly table: AgentInventoryObject; readonly own: ReadonlySet<string> }[] | undefined;
  return (name, count) => {
    held ??= snapshot.objects.map((table) => ({ table, own: pairsOf(joined(ownName(table))) }));
    const wanted = pairsOf(joined(name.split(".").at(-1)!));
    return held
      .map(({ table, own }) => {
        const [few, many] = own.size < wanted.size ? [own, wanted] : [wanted, own];
        let shared = 0;
        for (const pair of few) if (many.has(pair)) shared += 1;
        return { table, likeness: (2 * shared) / (wanted.size + own.size) };
      })
      .filter(({ likeness }) => likeness > 0)
      .toSorted((left, right) => right.likeness - left.likeness || byName(left.table, right.table))
      .slice(0, count)
      .map(({ table }) => table);
  };
}

/** Tables whose whole name is one of the words, or all of them together, however its parts are separated. */
function tablesCalled(snapshot: AgentContextSnapshot, words: readonly string[]): readonly AgentInventoryObject[] {
  const wanted = new Set([...words, words.join(" ")].map(joined).filter((word) => word !== ""));
  return snapshot.objects.filter((table) => wanted.has(joined(ownName(table))));
}

/** As many of `items` as fit `weight` in one sentence, with the number of those left out. */
function listWithin(start: string, items: readonly string[], weight: number): string {
  const separator = tokenWeight(", ");
  const costs = items.map((item) => tokenWeight(item) + separator);
  const sentence = tokenWeight(`${start}.`) - separator;
  if (sentence + costs.reduce((sum, cost) => sum + cost, 0) <= weight) return `${start}${items.join(", ")}.`;
  // The widest count is kept free, so the one written at the end never passes the weight.
  let left = weight - sentence - tokenWeight(` and ${items.length} more`);
  let shown = 0;
  while (shown < items.length && costs[shown] <= left) {
    left -= costs[shown];
    shown += 1;
  }
  return shown === 0
    ? `${start}${items.length} names.`
    : `${start}${items.slice(0, shown).join(", ")} and ${items.length - shown} more.`;
}

function nothingFound(
  snapshot: AgentContextSnapshot,
  names: TableNames,
  words: readonly string[],
  noun: AgentInventoryNoun,
  weight: number,
): readonly string[] {
  const near = nearestTables(snapshot)(words.join(" "), NEAR_NAMES_OF_SEARCH);
  const all = rankTables(snapshot, { text: "" });
  const tables = near.length > 0 ? near : all.tables.slice(0, NEAR_NAMES_OF_SEARCH);
  const families = tableFamilies(snapshot, names, noun)
    .flatMap((kind) => kind.families)
    .filter((family) => family.tables.length > 1)
    .toSorted((left, right) => right.tables.length - left.tables.length || (left.text < right.text ? -1 : 1))
    .slice(0, LARGEST_FAMILIES);
  const held = countOf(snapshot, snapshot.objects, noun);
  const unread = snapshot.objects.filter((table) => table.columnsUnread === true).length;
  const start = `No ${noun.singular} name and no column name matches these words. ${heldSentence(snapshot, held, noun)}${
    unread === 0
      ? ""
      : ` The columns of ${unread.toLocaleString("en-US")} of them were not read, so a word of those finds nothing.`
  }`;
  const end = "Search again with the words the schema uses.";
  // Half of the room for each list, so long names in one of them never push the other out.
  const room = (weight - tokenWeight(start) - tokenWeight(end) - 4 * LINE_END_WEIGHT) / 2;
  return [
    start,
    listWithin(
      near.length > 0
        ? "The nearest names: "
        : all.anyReference
          ? "Most others refer to: "
          : "The first names in order: ",
      tables.map(names.shown),
      room,
    ),
    ...(families.length === 0
      ? []
      : [
          listWithin(
            "The largest families of names: ",
            families.map((family) => family.text),
            room,
          ),
        ]),
    end,
  ];
}

/** What an inventory holds, for a search that found nothing in it, and where else a table may be. */
function heldSentence(snapshot: AgentContextSnapshot, held: string, noun: AgentInventoryNoun): string {
  if (holdsEveryName(snapshot)) return `This database holds ${held}.`;
  const isLimited = snapshot.onlyIn !== undefined;
  const others = "The other parts were not searched.";
  if (isLimited && holdsAllItCovers(snapshot)) {
    return `The part of the database that this question covers holds ${held}. ${others}`;
  }
  const of = isLimited ? " of the part of the database that this question covers" : "";
  const incomplete = `This inventory holds ${held}${of}. It is not complete, so a ${noun.singular} that is not in it may still exist.`;
  return isLimited ? `${incomplete} ${others}` : incomplete;
}

/** Up to 20 tables that match the words by name or by column, best first, each with the names of its columns. */
export function searchSchema(
  snapshot: AgentContextSnapshot,
  request: { readonly words: readonly string[]; readonly limit?: number },
  options: SchemaToolOptions,
): SchemaToolAnswer {
  const { noun } = options;
  const names = tableNames(snapshot);
  const answer = answerOf("search_schema", snapshot, options);
  const question = { text: request.words.join(" "), search: true } as const;
  const called = tablesCalled(snapshot, request.words);
  const ranked = rankTables(
    snapshot,
    question,
    called.map((table) => table.name),
  );
  const found = ranked.tables.filter((table) => ranked.matched.has(table) || called.includes(table));
  if (found.length === 0) {
    const text = answer.compose(nothingFound(snapshot, names, request.words, noun, answer.weight));
    return { text, tables: [], found: 0 };
  }
  const limit = Math.min(request.limit ?? SCHEMA_TOOL_MAX_TABLES, SCHEMA_TOOL_MAX_TABLES);
  const heading = (shown: number): string =>
    `${countOf(snapshot, found, noun)} matched, ${shown} shown, the best match first, with the names of the columns:`;
  const filled = tableLines(snapshot, names).fill(
    found.slice(0, limit),
    { types: false, indexes: false },
    new Set(questionWords(question).keys()),
    answer.weight - tokenWeight(heading(limit)) - LINE_END_WEIGHT,
  );
  return {
    text: answer.compose([heading(filled.lines.length), ...filled.lines]),
    tables: filled.described.map((table) => table.name),
    found: found.length,
  };
}

/** Behind the count of the columns a line leaves out. With the name of its table a search lists that table first. */
const FOUND_BY_SEARCH = ", which search_schema finds by the name of the table and words of the column";

/**
 * The whole lines of up to 20 tables, with their indexes. Every name asked for is answered or named as left out. The
 * values of columns take only the room that is left then, so they cost no table its line and no line a column.
 */
export function describeTables(
  snapshot: AgentContextSnapshot,
  request: { readonly tables: readonly string[] },
  options: SchemaToolOptions,
): SchemaToolAnswer {
  const { noun } = options;
  const names = tableNames(snapshot);
  const lines = tableLines(snapshot, names, options.values);
  const nearest = nearestTables(snapshot);
  const complete = holdsEveryName(snapshot);
  const answer = answerOf("describe_tables", snapshot, options);
  const form = { types: true, indexes: true };
  const costOf = (line: string): number => tokenWeight(line) + LINE_END_WEIGHT;
  const requested = [...new Set(request.tables)];
  const leftOutStart = `Not answered here, because one answer holds at most ${SCHEMA_TOOL_MAX_TABLES} ${noun.plural} and ${options.share.toLocaleString("en-US")} tokens. Ask again for: `;
  // Kept free for the names that are left out, but never more than a quarter, so the descriptions keep the rest.
  const reserved = Math.min(tokenWeight(`${leftOutStart}${requested.map(repeated).join(", ")}.`), answer.weight / 4);
  // Names no tool: a run that may send no query gets this answer too.
  const unreadNote = `The columns of a ${noun.singular} marked so were not read. A query for one row of it shows them.`;
  const anyUnread = snapshot.objects.some((table) => table.columnsUnread === true);
  const space = answer.weight - reserved - LINE_END_WEIGHT - (anyUnread ? costOf(unreadNote) : 0);
  const shown: Line[] = [];
  const leftOut: string[] = [];
  const described = new Set<string>();
  let unreadShown = false;
  const found = new Set<AgentInventoryObject>();
  let left = space;
  let places = SCHEMA_TOOL_MAX_TABLES;

  interface Line {
    readonly text: string;
    /** The table whose whole line this is. */
    readonly whole?: AgentInventoryObject;
  }
  interface Answered {
    readonly lines: readonly Line[];
    readonly places: number;
    /** The tables the name leads to, and how many of them, from the first, have a line here. */
    readonly tables: readonly AgentInventoryObject[];
    readonly described: number;
  }

  /** The whole line where it weighs at most `whole`, and otherwise as much of it as weighs `part`. */
  const lineOf = (table: AgentInventoryObject, whole: number, part: number): Line => {
    const text = lines.whole(table, form);
    return costOf(text) <= whole
      ? { text, whole: table }
      : { text: lines.shortened(table, form, new Set(), part - LINE_END_WEIGHT, FOUND_BY_SEARCH) };
  };
  /** Every table of a name that several have, because no spelling need tell them apart: a table and a function can. */
  const linesOfAll = (name: string, tables: readonly AgentInventoryObject[]): Answered => {
    const heading = `${repeated(name)} is the name of ${countOf(snapshot, tables, noun)}:`;
    const rest = (count: number): string =>
      `${count} more have this name. Ask for one with the container before its name.`;
    let room = space - costOf(heading) - costOf(rest(tables.length));
    const share = room / Math.min(tables.length, SCHEMA_TOOL_MAX_TABLES);
    const own: Line[] = [];
    for (const table of tables.slice(0, SCHEMA_TOOL_MAX_TABLES)) {
      const line = lineOf(table, share, share);
      room -= costOf(line.text);
      if (room < 0) break;
      own.push(line);
    }
    const more = tables.length - own.length;
    return {
      lines: [{ text: heading }, ...own, ...(more === 0 ? [] : [{ text: rest(more) }])],
      places: own.length,
      tables,
      described: own.length,
    };
  };
  const answerFor = (name: string): Answered => {
    const resolved = names.resolve(name);
    // A table that no answer could hold whole is described in part, or it could never be described at all.
    if (resolved.kind === "resolved") {
      const line = lineOf(resolved.object, space, Math.max(left, space / 4));
      return { lines: [line], places: 1, tables: [resolved.object], described: 1 };
    }
    if (resolved.kind === "ambiguous") return linesOfAll(name, resolved.candidates);
    const uncovered = options.uncovered?.(name);
    if (uncovered !== undefined) return { lines: [{ text: uncovered }], places: 1, tables: [], described: 0 };
    const near = nearest(name, NEAR_NAMES).map(names.shown);
    const absence = complete
      ? `There is no ${noun.singular} called ${repeated(name)}.`
      : holdsAllItCovers(snapshot)
        ? `No ${noun.singular} called ${repeated(name)} is among those that this question covers. The other parts were not read, so it may still exist.`
        : `No ${noun.singular} called ${repeated(name)} is in this inventory, which is not complete, so it may still exist.`;
    const next =
      near.length === 0 ? "No name is like it. Find one with search_schema." : `The nearest names: ${near.join(", ")}.`;
    return { lines: [{ text: `${absence} ${next}` }], places: 1, tables: [], described: 0 };
  };

  for (const name of requested) {
    // Before any work, so a long list costs no more than the names that are answered.
    const answered = places === 0 ? undefined : answerFor(name);
    for (const table of answered?.tables ?? []) found.add(table);
    const cost = (answered?.lines ?? []).reduce((sum, line) => sum + costOf(line.text), 0);
    if (answered === undefined || answered.places > places || cost > left) {
      leftOut.push(repeated(name));
      continue;
    }
    left -= cost;
    places -= answered.places;
    shown.push(...answered.lines);
    for (const table of answered.tables.slice(0, answered.described)) {
      described.add(table.name);
      unreadShown ||= table.columnsUnread === true;
    }
  }
  if (unreadShown) shown.push({ text: unreadNote });
  if (leftOut.length > 0) shown.push({ text: listWithin(leftOutStart, leftOut, reserved + left) });
  let room = answer.weight - shown.reduce((sum, line) => sum + costOf(line.text), 0) - costOf(VALUES_NOTE);
  const texts = shown.map(({ text, whole }) => {
    if (whole === undefined) return text;
    const valued = lines.whole(whole, form, tokenWeight(text) + room);
    room -= tokenWeight(valued) - tokenWeight(text);
    return valued;
  });
  const isValued = texts.some((text, at) => text !== shown[at].text);
  return {
    text: answer.compose(isValued ? [VALUES_NOTE, ...texts] : texts),
    tables: [...described],
    found: found.size,
  };
}
