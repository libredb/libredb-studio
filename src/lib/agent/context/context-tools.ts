/**
 * The answers of `search_schema` and `describe_tables` (#3885).
 *
 * Both read the inventory the run captured, so they send no statement. An answer is at most one result's share of the
 * window with its fence, and it is never empty: a search that finds nothing says so and names what is nearest.
 */
import { fenceUntrustedContent, oneLineForPrompt } from "@/lib/ai/untrusted-content";
import { addressSegments } from "../inventory-address";
import type { AgentInventoryNoun } from "../inventory-noun";
import type { AgentContextSnapshot, AgentInventoryObject } from "../types";
import { tokenWeight, weightWithin } from "./estimate";
import { questionWords, rankTables, splitWords } from "./rank";
import { countOf, tableFamilies } from "./schema-block";
import { LINE_END_WEIGHT, tableLines } from "./table-line";
import { tableNames, type TableNames } from "./tables";

/** The most tables one search lists, and the most one call describes. */
export const SCHEMA_TOOL_MAX_TABLES = 20;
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

/** The tables whose names share the most pairs of letters with `name`, the nearest first. Empty where none shares one. */
function nearestTables(snapshot: AgentContextSnapshot, name: string, count: number): readonly AgentInventoryObject[] {
  const wanted = pairsOf(joined(name.split(".").at(-1)!));
  return snapshot.objects
    .map((table) => {
      const own = pairsOf(joined(ownName(table)));
      const shared = [...wanted].filter((pair) => own.has(pair)).length;
      return { table, likeness: (2 * shared) / (wanted.size + own.size) };
    })
    .filter(({ likeness }) => likeness > 0)
    .toSorted((left, right) => right.likeness - left.likeness || (left.table.name < right.table.name ? -1 : 1))
    .slice(0, count)
    .map(({ table }) => table);
}

/** Tables whose whole name is one of the words, or all of them together, however its parts are separated. */
function tablesCalled(snapshot: AgentContextSnapshot, words: readonly string[]): readonly AgentInventoryObject[] {
  const wanted = new Set([...words, words.join(" ")].map(joined).filter((word) => word !== ""));
  return snapshot.objects.filter((table) => wanted.has(joined(ownName(table))));
}

/** As many of `items` as fit `weight` in one sentence, with the number of those left out. */
function listWithin(start: string, items: readonly string[], weight: number): string {
  const sentence = (shown: number): string => {
    const left = items.length - shown;
    const more = left === 0 ? "" : shown === 0 ? `${left} names` : ` and ${left} more`;
    return `${start}${items.slice(0, shown).join(", ")}${more}.`;
  };
  let shown = items.length;
  while (shown > 0 && tokenWeight(sentence(shown)) > weight) shown -= 1;
  return sentence(shown);
}

function nothingFound(
  snapshot: AgentContextSnapshot,
  names: TableNames,
  words: readonly string[],
  noun: AgentInventoryNoun,
  weight: number,
): readonly string[] {
  const near = nearestTables(snapshot, words.join(" "), NEAR_NAMES_OF_SEARCH);
  const tables = near.length > 0 ? near : rankTables(snapshot, { text: "" }).tables.slice(0, NEAR_NAMES_OF_SEARCH);
  const families = tableFamilies(snapshot, names, noun)
    .flatMap((kind) => kind.families)
    .filter((family) => family.tables.length > 1)
    .toSorted((left, right) => right.tables.length - left.tables.length || (left.text < right.text ? -1 : 1))
    .slice(0, LARGEST_FAMILIES);
  const start = `No ${noun.singular} name and no column name matches these words. This database holds ${countOf(snapshot, snapshot.objects, noun)}.`;
  const end = "Search again with the words the schema uses.";
  // Half of the room for each list, so long names in one of them never push the other out.
  const room = (weight - tokenWeight(start) - tokenWeight(end) - 4 * LINE_END_WEIGHT) / 2;
  return [
    start,
    listWithin(near.length > 0 ? "The nearest names: " : "Most others refer to: ", tables.map(names.shown), room),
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

/** Up to 20 tables that match the words by name or by column, best first, each with the names of its columns. */
export function searchSchema(
  snapshot: AgentContextSnapshot,
  request: { readonly words: readonly string[]; readonly limit?: number },
  options: SchemaToolOptions,
): string {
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
    return answer.compose(nothingFound(snapshot, names, request.words, noun, answer.weight));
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
  return answer.compose([heading(filled.lines.length), ...filled.lines]);
}

/** The whole lines of up to 20 tables, with their indexes. Every name asked for is answered or named as left out. */
export function describeTables(
  snapshot: AgentContextSnapshot,
  request: { readonly tables: readonly string[] },
  options: SchemaToolOptions,
): string {
  const names = tableNames(snapshot);
  const lines = tableLines(snapshot, names);
  const answer = answerOf("describe_tables", snapshot, options);
  const form = { types: true, indexes: true };
  const requested = [...new Set(request.tables)];
  const leftOutStart = `Not answered here, because one answer holds at most ${SCHEMA_TOOL_MAX_TABLES} ${options.noun.plural} and ${options.share.toLocaleString("en-US")} tokens. Ask again for: `;
  // Kept free for the names that are left out, but never more than a quarter, so the descriptions keep the rest.
  const reserved = Math.min(tokenWeight(`${leftOutStart}${requested.map(repeated).join(", ")}.`), answer.weight / 4);
  const space = answer.weight - reserved - LINE_END_WEIGHT;
  const shown: string[] = [];
  const leftOut: string[] = [];
  let left = space;

  for (const [at, name] of requested.entries()) {
    const found = names.resolve(name);
    let line: string;
    if (found.kind === "resolved") {
      line = lines.whole(found.object, form);
      // A table that no answer could hold whole is described in part, or it could never be described at all.
      if (tokenWeight(line) + LINE_END_WEIGHT > space) {
        line = lines.shortened(found.object, form, new Set(), Math.max(left, space / 4) - LINE_END_WEIGHT);
      }
    } else if (found.kind === "ambiguous") {
      line = `${repeated(name)} is the name of ${found.candidates.length} ${options.noun.plural}: ${found.candidates.slice(0, SCHEMA_TOOL_MAX_TABLES).map(names.shown).join(", ")}.`;
    } else {
      const near = nearestTables(snapshot, name, NEAR_NAMES).map(names.shown);
      line = `There is no ${options.noun.singular} called ${repeated(name)}. ${
        near.length === 0
          ? "No name is like it. Find one with search_schema."
          : `The nearest names: ${near.join(", ")}.`
      }`;
    }
    const cost = tokenWeight(line) + LINE_END_WEIGHT;
    if (at >= SCHEMA_TOOL_MAX_TABLES || cost > left) {
      leftOut.push(repeated(name));
      continue;
    }
    left -= cost;
    shown.push(line);
  }
  if (leftOut.length > 0) shown.push(listWithin(leftOutStart, leftOut, reserved + left));
  return answer.compose(shown);
}
