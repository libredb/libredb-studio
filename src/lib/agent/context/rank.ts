/**
 * Which tables of a schema a question is about (#3885).
 *
 * Words of the question are compared with the words of the table and column names (BM25F), then the foreign keys carry
 * a part of a good score to the tables beside it, and a table many others refer to stands a little higher. The names of
 * the containers a table sits in count too, where the question writes one: they tell two tables of one name apart. There
 * is no model and no embedding in it: the model reads the names in its own languages and searches with its own words.
 *
 * The weights were chosen on the 24 questions about GitLab's schema in tests/fixtures/agent/schema-ranking, so the
 * second schema there is only measured. The share of a named container is the exception: it was chosen on that second
 * schema beside a copy of itself, because one schema alone has no container to name.
 */
import type { AgentInventory, AgentInventoryObject } from "../types";
import { addressContainer, addressSegments } from "../inventory-address";
import { byName, tableNames, type TableNames } from "./tables";

const SATURATION = 1.2;
const NAME_WEIGHT = 3;
const NAME_LENGTH_SHARE = 0.75;
const COLUMN_WEIGHT = 0.5;
const COLUMN_LENGTH_SHARE = 0.5;
/** How many of the best tables lend a part of their score to the tables their foreign keys join. */
const LINKING_TABLES = 5;
const LINK_SHARE = 0.35;
/** What a table that joins two of them gets of the best score. */
const JOINING_SHARE = 0.25;
const REFERENCE_WEIGHT = 0.6;
/** A follow-up often leaves out what the question before it named. */
const PREVIOUS_QUESTION_WEIGHT = 0.5;
/**
 * What a table gains, in parts of its whole score, for each level of its container that the question names. The levels
 * multiply, so naming the database too leaves a schema as far before its sibling as naming it alone. Chosen on
 * the questions about OFBiz's schema beside a copy of it: 0.25 and 0.5 found fewer of the tables they need, and the
 * tables of the named container before all others lost some where its name is a common word.
 */
const NAMED_LEVEL_SHARE = 1;

/** Letters that a decomposition leaves whole, as the names of a schema usually write them. */
const LETTERS: Readonly<Record<string, string>> = { ı: "i", ß: "ss", ø: "o", ł: "l", đ: "d" };

const PAIRED = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]`;
/** A run of a script that writes no spaces, an acronym in the plural, an acronym, a cased word, other letters, a number. */
const WORDS = new RegExp(
  String.raw`(${PAIRED}+)|\p{Lu}{2,}s(?!\p{L})|\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|(?:(?!${PAIRED})[\p{Lo}\p{Lm}])+|\p{N}+`,
  "gu",
);

/**
 * An English plural and its singular as one word. Both may lose or change a letter ("releases" and "release" are
 * "releas", "movies" and "movie" are "movy"): the result is compared and never shown.
 */
function fold(word: string): string {
  if (word === "ids") return "id";
  let folded = word;
  if (folded.endsWith("ies") && folded.length > 4) folded = `${folded.slice(0, -3)}y`;
  else if (folded.endsWith("s") && !/(?:ss|us)$/.test(folded) && folded.length > 3) folded = folded.slice(0, -1);
  if (folded.endsWith("ie") && folded.length > 3) return `${folded.slice(0, -2)}y`;
  return /(?:[sxz]|ch|sh)e$/.test(folded) ? folded.slice(0, -1) : folded;
}

/** A text without marks. Recomposed after they are gone, because the decomposition also takes a Hangul syllable apart. */
const withoutMarks = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFC");

const lowered = (word: string): string => word.toLowerCase().replace(/[ıßøłđ]/g, (letter) => LETTERS[letter]);

/** The words of a name or a question, as they are compared: split, without marks, in lower case, plurals folded. */
export function splitWords(text: string): readonly string[] {
  const words: string[] = [];
  for (const [word, paired] of withoutMarks(text).matchAll(WORDS)) {
    if (paired !== undefined) {
      const characters = [...paired];
      if (characters.length === 1) words.push(paired);
      for (let at = 1; at < characters.length; at += 1) words.push(characters[at - 1] + characters[at]);
      continue;
    }
    const lower = lowered(word);
    if (lower.length > 1) words.push(fold(lower));
  }
  return words;
}

/** Words an English question is built with, which say nothing about the table it is about. */
const QUESTION_WORDS: ReadonlySet<string> = new Set(
  splitWords(
    `an the of in on at to is are was were be been by for from with and or not no as it its this that these those there
     which what who whom whose when where why how many much do does did have has had can could will would should all any
     each every list show give find tell me we you they he she their his her our your number total name than then more
     most least between less after before into over please`,
  ),
);

/** The question, and the one before it in the same conversation. */
export interface RankedQuestion {
  readonly text: string;
  readonly previous?: string;
  /** The text is a list of words to search for and not a sentence, so none of them is dropped as a question word. */
  readonly search?: true;
  /**
   * What the person attached (#3890). A table that one of `texts` names, or that `tables` spells, counts as named in the
   * question. No word of a text is scored: most words of a statement are its language's.
   */
  readonly attached?: { readonly texts: readonly string[]; readonly tables: readonly string[] };
}

/** The words a question is ranked by, each with its weight. */
export function questionWords(question: RankedQuestion): ReadonlyMap<string, number> {
  const weights = new Map<string, number>();
  const add = (text: string, weight: number) => {
    for (const word of splitWords(text)) {
      if (question.search === true || !QUESTION_WORDS.has(word)) weights.set(word, weight);
    }
  };
  add(question.previous ?? "", PREVIOUS_QUESTION_WEIGHT);
  add(question.text, 1);
  return weights;
}

interface WordCounts {
  readonly length: number;
  readonly counts: ReadonlyMap<string, number>;
}

/** `splitWords` that splits each text once: most column names of a schema stand in many of its tables. */
function splitOnce(): typeof splitWords {
  const known = new Map<string, readonly string[]>();
  return (text) => {
    const held = known.get(text);
    if (held !== undefined) return held;
    const words = splitWords(text);
    known.set(text, words);
    return words;
  };
}

/** How many words the texts have, and how often each of the `asked` ones is among them: no score reads another word. */
function countWords(
  texts: readonly string[],
  asked: ReadonlyMap<string, number>,
  split: typeof splitWords,
): WordCounts {
  const counts = new Map<string, number>();
  let length = 0;
  for (const text of texts) {
    const words = split(text);
    length += words.length;
    for (const word of words) {
      if (asked.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return { length, counts };
}

/** The own name of a table, without its container. */
const ownName = (table: AgentInventoryObject): string => addressSegments(table).at(-1)!;

/** One table with what its score is made of. */
interface Entry {
  readonly table: AgentInventoryObject;
  readonly name: WordCounts;
  readonly columns: WordCounts;
  readonly neighbours: Set<Entry>;
  /** How many foreign keys of other tables point here. */
  references: number;
}

/**
 * How many foreign keys a table has to one other, from the columns of the other that each of its own columns refers to.
 *
 * A key of several columns is listed once for each of them, and some readings pair each of its columns with every one it
 * refers to (#463). So a column counts for each of its targets by the part that target has in them, and the target that
 * most keys refer to has the number of keys.
 */
function keysTo(pairs: ReadonlyMap<string, ReadonlySet<string>>): number {
  const counts = new Map<string, number>();
  for (const targets of pairs.values()) {
    for (const target of targets) counts.set(target, (counts.get(target) ?? 0) + 1 / targets.size);
  }
  return Math.round(Math.max(...counts.values()));
}

function entriesOf(inventory: AgentInventory, names: TableNames, asked: ReadonlyMap<string, number>): readonly Entry[] {
  const split = splitOnce();
  const entries = inventory.objects.map((table) => ({
    table,
    name: countWords([ownName(table)], asked, split),
    columns: countWords(
      table.columns.map((column) => column.name),
      asked,
      split,
    ),
    neighbours: new Set<Entry>(),
    references: 0,
  }));
  const byTable = new Map<AgentInventoryObject, Entry>(entries.map((entry) => [entry.table, entry]));
  for (const entry of entries) {
    const referenced = new Map<Entry, Map<string, Set<string>>>();
    for (const key of entry.table.foreignKeys ?? []) {
      const table = names.target(entry.table, key);
      if (table === undefined || table === entry.table) continue;
      const target = byTable.get(table)!;
      const pairs = referenced.get(target) ?? new Map<string, Set<string>>();
      referenced.set(
        target,
        pairs.set(key.columnName, (pairs.get(key.columnName) ?? new Set()).add(key.referencedColumn)),
      );
    }
    for (const [target, pairs] of referenced) {
      entry.neighbours.add(target);
      target.neighbours.add(entry);
      target.references += keysTo(pairs);
    }
  }
  return entries;
}

/** Whether a word stands in the own name of a table or in a column of it. */
const holds = (entry: Entry, word: string): boolean => entry.name.counts.has(word) || entry.columns.counts.has(word);

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The BM25F score of each entry for the words. */
function wordScores(entries: readonly Entry[], words: ReadonlyMap<string, number>): Map<Entry, number> {
  const scores = new Map<Entry, number>(entries.map((entry) => [entry, 0]));
  const nameLength = mean(entries.map((entry) => entry.name.length));
  // Of the tables whose columns were read, or the others would make each of them look wide and its columns count less.
  // Where no table has a column at all, no column matches either, so the length is never divided by.
  const columnLength = mean(
    entries.filter((entry) => entry.table.columnsUnread !== true).map((entry) => entry.columns.length),
  );
  for (const [word, weight] of words) {
    const holding = entries.filter((entry) => holds(entry, word));
    const rarity = Math.log(1 + (entries.length - holding.length + 0.5) / (holding.length + 0.5));
    for (const entry of holding) {
      const inName = entry.name.counts.get(word) ?? 0;
      const inColumns = entry.columns.counts.get(word) ?? 0;
      const frequency =
        (inName === 0
          ? 0
          : (NAME_WEIGHT * inName) / (1 - NAME_LENGTH_SHARE + (NAME_LENGTH_SHARE * entry.name.length) / nameLength)) +
        (inColumns === 0
          ? 0
          : (COLUMN_WEIGHT * inColumns) /
            (1 - COLUMN_LENGTH_SHARE + (COLUMN_LENGTH_SHARE * entry.columns.length) / columnLength));
      const score = weight * rarity * (((SATURATION + 1) * frequency) / (frequency + SATURATION));
      scores.set(entry, scores.get(entry)! + score);
    }
  }
  return scores;
}

const byScore =
  (scores: ReadonlyMap<Entry, number>) =>
  (left: Entry, right: Entry): number =>
    scores.get(right)! - scores.get(left)! || right.references - left.references || byName(left.table, right.table);

/** The scores with what the foreign keys add: from the best tables to their neighbours, and to a table for being referred to. */
function linkedScores(entries: readonly Entry[], own: ReadonlyMap<Entry, number>): Map<Entry, number> {
  const scores = new Map(own);
  const best = entries
    .toSorted(byScore(own))
    .slice(0, LINKING_TABLES)
    .filter((entry) => own.get(entry)! > 0);
  const linksToBest = new Map<Entry, number>();
  for (const entry of best) {
    for (const neighbour of entry.neighbours) {
      const lent = own.get(neighbour)! + LINK_SHARE * own.get(entry)!;
      scores.set(neighbour, Math.max(scores.get(neighbour)!, lent));
      linksToBest.set(neighbour, (linksToBest.get(neighbour) ?? 0) + 1);
    }
  }
  for (const [entry, links] of linksToBest) {
    if (links > 1) scores.set(entry, scores.get(entry)! + JOINING_SHARE * own.get(best[0])!);
  }
  for (const entry of entries) {
    scores.set(entry, scores.get(entry)! + REFERENCE_WEIGHT * Math.log(1 + entry.references));
  }
  return scores;
}

/** A piece of a text as a written name is made of it: a word, a single letter, a number, or one character of `PAIRED`. */
interface NamePart {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Which match of `WORDS` it is of: the characters of a script without spaces share one. */
  readonly run: number;
}

/** The parts of a text that `withoutMarks` has read, none dropped. */
function nameParts(plain: string): readonly NamePart[] {
  return [...plain.matchAll(WORDS)].flatMap((match, run) => {
    let end = match.index;
    return (match[1] === undefined ? [match[0]] : [...match[0]]).map((piece) => {
      const start = end;
      end += piece.length;
      return { text: lowered(piece), start, end, run };
    });
  });
}

/** What two spellings of one name have in common: `sales_archive`, `SalesArchive` and "sales archives" are the same. */
const nameKey = (parts: readonly NamePart[]): string => fold(parts.map(({ text }) => text).join(""));

/** What may stand between two parts of a written name. A dot ends the name, because it stands between two levels. */
const BETWEEN_PARTS: ReadonlySet<string> = new Set(["", " ", "_", "-"]);
/** `fold` takes at most this many letters away. */
const FOLDED_LETTERS = 2;

interface WrittenLevel {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  /** Whether it is written as one word, or as a stretch of one, so it can be meant as the word. */
  readonly isWord: boolean;
}

/** Where a text writes one of the names. Of names that share a part the longest is written, and the others are not. */
function writtenLevels(plain: string, keys: ReadonlySet<string>): readonly WrittenLevel[] {
  const longest = Math.max(...[...keys].map((key) => key.length)) + FOLDED_LETTERS;
  const parts = nameParts(plain);
  const found: { readonly from: number; readonly to: number; readonly key: string }[] = [];
  parts.forEach((first, from) => {
    let length = 0;
    for (let to = from; to < parts.length; to += 1) {
      const part = parts[to];
      length += part.text.length;
      if (length > longest) break;
      if (part !== first && !BETWEEN_PARTS.has(plain.slice(parts[to - 1].end, part.start))) break;
      const key = nameKey(parts.slice(from, to + 1));
      if (keys.has(key)) found.push({ from, to, key });
    }
  });
  const taken = new Set<number>();
  return found
    .toSorted((left, right) => right.to - right.from - (left.to - left.from) || left.from - right.from)
    .flatMap(({ from, to, key }) => {
      const own = Array.from({ length: to - from + 1 }, (_, at) => from + at);
      if (own.some((at) => taken.has(at))) return [];
      for (const at of own) taken.add(at);
      const [first, last] = [parts[from], parts[to]];
      return [{ key, start: first.start, end: last.end, isWord: first.run === last.run }];
    });
}

interface NamedContainers {
  /** What the score of a table is multiplied by. A table without a level that is named is left out. */
  readonly factors: ReadonlyMap<Entry, number>;
  /** The question without the names of containers, and without marks. */
  readonly rest: string;
  /**
   * The words that stand outside the names of containers: of this question, and of the one before where this one names no
   * container itself.
   */
  readonly others: readonly string[];
}

/**
 * The containers the question names: it writes the name of a level, so `erp_2` is not named by "erp".
 *
 * A name written as one word can be meant as the word. So it counts only where the question is ranked by that word, and
 * more tables stand in containers of that name than hold the word themselves. Otherwise a small container called
 * `product` would pass the tables about products in every question about them. A name written as several words needs one
 * that the question is ranked by, so "a date in it" does not name `init`. One without any word, such as `s_1`, counts
 * wherever it is written.
 *
 * A level that every table shares tells none of them from another, so it raises no score.
 */
function namedContainers(
  entries: readonly Entry[],
  question: RankedQuestion,
  words: ReadonlyMap<string, number>,
): NamedContainers {
  const containers = new Map<
    string,
    { readonly path: readonly string[]; readonly keys: readonly string[]; readonly entries: Entry[] }
  >();
  for (const entry of entries) {
    const path = addressContainer(entry.table);
    const address = JSON.stringify(path);
    const held = containers.get(address);
    if (held === undefined) {
      const keys = path.map((level) => nameKey(nameParts(withoutMarks(level))));
      containers.set(address, { path, keys, entries: [entry] });
    } else held.entries.push(entry);
  }
  const every = [...containers.values()];
  /** How many tables stand in containers of each name. */
  const standing = new Map<string, number>();
  for (const { keys, entries: held } of every) {
    for (const key of new Set(keys)) if (key !== "") standing.set(key, (standing.get(key) ?? 0) + held.length);
  }
  const holding = new Map<string, number>();
  const holdersOf = (word: string): number => {
    const known = holding.get(word) ?? entries.filter((entry) => holds(entry, word)).length;
    holding.set(word, known);
    return known;
  };

  const weights = new Map<string, number>();
  /** The text without the names it writes. */
  const read = (text: string, weight: number): string => {
    const plain = withoutMarks(text);
    if (standing.size === 0) return plain;
    const named = writtenLevels(plain, new Set(standing.keys())).filter(({ key, start, end, isWord }) => {
      const own = splitWords(plain.slice(start, end));
      if (!isWord) return own.length === 0 || own.some((word) => words.has(word));
      return own.length > 0 && own.every((word) => words.has(word) && standing.get(key)! > holdersOf(word));
    });
    let left = "";
    let at = 0;
    for (const { key, start, end } of named.toSorted((left, right) => left.start - right.start)) {
      weights.set(key, weight);
      left += `${plain.slice(at, start)} `;
      at = end;
    }
    return left + plain.slice(at);
  };
  const previous = read(question.previous ?? "", PREVIOUS_QUESTION_WEIGHT);
  const rest = read(question.text, 1);
  // A question that names a container itself asks about that one, whatever the question before it was about.
  const namesOne = [...weights.values()].includes(1);
  const others = [...questionWords({ ...question, previous: namesOne ? undefined : previous, text: rest }).keys()];

  const factors = new Map<Entry, number>();
  const isShared = (level: number): boolean => every.every(({ path }) => path[level] === every[0].path[level]);
  const shared = every.length === 0 ? [] : every[0].path.map((_, level) => isShared(level));
  for (const { keys, entries: held } of every) {
    const factor = keys.reduce(
      (product, key, level) =>
        shared[level] === true ? product : product * (1 + NAMED_LEVEL_SHARE * (weights.get(key) ?? 0)),
      1,
    );
    if (factor > 1) for (const entry of held) factors.set(entry, factor);
  }
  return { factors, rest, others };
}

/** The names a question writes out: every run of letters, digits and underscores, with or without a container before it. */
function writtenNames(question: string): readonly string[] {
  return [...question.matchAll(/[\p{L}\p{M}\p{N}_$]+(?:\.[\p{L}\p{M}\p{N}_$]+)*/gu)].map(([name]) =>
    name.toLowerCase(),
  );
}

export interface RankedTables {
  /** Every table of the inventory, the best match first. */
  readonly tables: readonly AgentInventoryObject[];
  /**
   * The tables the question names, or matches by a word of their name or of a column. Where all it matches by are the
   * names of containers, the tables of these too. Empty where it does nothing of this.
   */
  readonly matched: ReadonlySet<AgentInventoryObject>;
  /** Whether a foreign key points from one table to another. Where none does, tables without a match are in the order of their names. */
  readonly anyReference: boolean;
}

/**
 * Every table of the inventory, best match first. The same input gives the same order.
 *
 * `forced` holds names of tables that earlier statements of the conversation used. They come first whatever their
 * score is, after the tables the question itself names exactly: a follow-up such as "and only the open ones?" has no
 * word of the table it is about.
 *
 * A container the question names raises the score of its tables. Only where no table matches by another word do they stand
 * before all others.
 */
export function rankTables(
  inventory: AgentInventory,
  question: RankedQuestion,
  forced: readonly string[] = [],
): RankedTables {
  const names = tableNames(inventory);
  const words = questionWords(question);
  const entries = entriesOf(inventory, names, words);
  const own = wordScores(entries, words);
  const scores = linkedScores(entries, own);
  const { factors, rest, others } = namedContainers(entries, question, words);
  const factorOf = (entry: Entry): number => factors.get(entry) ?? 1;
  for (const [entry, factor] of factors) scores.set(entry, scores.get(entry)! * factor);
  const equal = byScore(scores);
  // A score of nothing stays nothing however often it counts, so the container also decides between equal scores.
  const compare = (left: Entry, right: Entry): number =>
    scores.get(right)! - scores.get(left)! || factorOf(right) - factorOf(left) || equal(left, right);

  const { texts, tables } = question.attached ?? { texts: [], tables: [] };
  const spelled = (spellings: readonly string[]): ReadonlySet<AgentInventoryObject> =>
    new Set(
      spellings.flatMap((name) => {
        const found = names.resolve(name);
        return found.kind === "resolved" ? [found.object] : [];
      }),
    );
  const written = new Set([question.text, ...texts].flatMap(writtenNames));
  const attached = spelled(tables);
  const writtenOut = new Set(
    entries.filter(
      ({ table }) =>
        attached.has(table) || [ownName(table), table.name].some((name) => written.has(name.toLowerCase())),
    ),
  );
  const earlier = spelled(forced);
  const first = (entry: Entry): number => (writtenOut.has(entry) ? 2 : earlier.has(entry.table) ? 1 : 0);
  // "What is in sales?" means the container also where one of its tables is called so.
  const besides = new Set([rest, ...texts.map(withoutMarks)].flatMap(writtenNames));
  const isBesides = ({ table }: Entry): boolean =>
    attached.has(table) || [ownName(table), table.name].some((name) => besides.has(withoutMarks(name).toLowerCase()));
  const onlyContainers =
    factors.size > 0 &&
    ![...writtenOut].some(isBesides) &&
    !entries.some((entry) => others.some((word) => holds(entry, word)));
  const place = (entry: Entry): number => (onlyContainers ? factorOf(entry) : 1);
  const isMatch = (entry: Entry): boolean =>
    own.get(entry)! > 0 || writtenOut.has(entry) || (onlyContainers && factors.has(entry));
  return {
    tables: entries
      .toSorted((left, right) => first(right) - first(left) || place(right) - place(left) || compare(left, right))
      .map((entry) => entry.table),
    matched: new Set(entries.filter(isMatch).map((entry) => entry.table)),
    anyReference: entries.some((entry) => entry.references > 0),
  };
}
