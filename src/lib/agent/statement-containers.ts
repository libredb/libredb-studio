/**
 * Which tables a statement names outside the schemas or databases its question was limited to, and the sentence that
 * says so.
 *
 * It is not a permission: the names are what a reader of the statement found, and a name with a schema Studio does not
 * know, such as that of a system catalog or an alias before its column, is sent, since the engine answers it. What it
 * stops is a question about one schema that is answered from another one.
 */
import { nameForPrompt } from "@/lib/ai/untrusted-content";
import { isWithin, pathKey } from "@/lib/db/object-path";
import type { AgentChosenContainers } from "./types";

type Path = readonly string[];

/** A name the question does not cover, its parts as the statement wrote them. */
export type OutsideName =
  /** In a container that was listed and not chosen, `path`. */
  | { readonly kind: "outside"; readonly name: Path; readonly path: Path }
  /**
   * To be written in full, `missing` being the level that is not stated. `lookedIn` is the front the session gives it,
   * where that is known and not covered: the name can mean a table there, and nothing says that it does.
   */
  | { readonly kind: "in-full"; readonly name: Path; readonly missing: number; readonly lookedIn?: Path };

export interface StatementOutside {
  /** In the order of the statement, each name once. At least one. */
  readonly names: readonly [OutsideName, ...OutsideName[]];
}

/** How many names a refusal writes, and how many of the covered containers. */
const NAMED_MAX = 3;
const COVERED_NAMED_MAX = 10;

const folded = (path: Path): Path => path.map((part) => part.toLowerCase());

/** What the names are held to, compared without case. */
interface Known {
  readonly depth: number;
  readonly chosen: readonly Path[];
  /** Each container beside the chosen ones, as listed and as compared. */
  readonly others: readonly { readonly path: Path; readonly key: Path }[];
  readonly session: Path | undefined;
  /** The own name of every chosen and listed container, so one with a dot in it is not read as an address. */
  readonly names: ReadonlySet<string | undefined>;
  /** The own name of every covered table, for the same reason. */
  readonly tables: ReadonlySet<string | undefined>;
}

/** The container `name` states: its parts before the table, a part that holds a whole address read at its dots. */
function containerOf(name: Path, { depth, names, tables }: Known): Path {
  const parts = folded(name);
  const addressed = (part: string): Path => (names.has(part) ? [part] : part.split("."));
  // Alone, the part is the table with its address, unless a covered table is called just so. After a container it is a
  // table, whose name may have a dot.
  const alone = parts.length === 1 && !tables.has(parts[0]);
  const written = alone ? parts.flatMap(addressed).slice(0, -1) : parts.slice(0, -1).flatMap(addressed);
  return written.slice(-depth);
}

/** What `name` is refused for, or null where it is sent. */
function judged(name: Path, chosen: AgentChosenContainers, known: Known): OutsideName | null {
  const { depth, session } = known;
  const written = containerOf(name, known);
  const missing = depth - written.length;
  const front = Array.from({ length: missing }, (_, at) => session?.[at]);
  const container = [...front, ...written].map((part) => (part === "" ? undefined : part));
  if (known.chosen.some((path) => isWithin(container, path))) return null;

  const endsSo = (path: Path) => isWithin(path.slice(missing), written);
  if (missing > 0 && written.length > 0 && !written.includes("")) {
    const endsChosen = known.chosen.some(endsSo);
    if (front.includes(undefined)) {
      // Nothing says what comes before the written parts, so they are held to the ends of the listed paths.
      const other = endsChosen ? undefined : known.others.find(({ key }) => endsSo(key));
      return other === undefined ? null : { kind: "outside", name, path: other.path };
    }
    if (endsChosen) return { kind: "in-full", name, missing: missing - 1, lookedIn: chosen.session?.slice(0, missing) };
  }

  const unknown = container.indexOf(undefined);
  if (unknown !== -1 && known.chosen.some((path) => isWithin(container, path.slice(0, unknown)))) {
    return { kind: "in-full", name, missing: unknown };
  }
  if (written.length === 0 && chosen.session !== undefined) {
    return { kind: "in-full", name, missing: missing - 1, lookedIn: chosen.session };
  }
  const other = known.others.find(({ key }) => isWithin(container, key));
  if (other === undefined) return null;
  // Only the session's own front puts it there, and nothing the statement says.
  if (other.path.length <= missing) {
    return { kind: "in-full", name, missing: missing - 1, lookedIn: chosen.session?.slice(0, missing) };
  }
  return { kind: "outside", name, path: other.path };
}

/**
 * The names among `names` that a question limited to `chosen` does not cover, on an engine with `depth` levels of
 * containers, or null where the statement can be sent. The last part of a name is its table and those before it its
 * container; the start of one that is not written is the session's own. `tables` are the own names of the covered
 * tables, where the run has read them.
 */
export function outsideChosen(
  names: readonly Path[],
  chosen: AgentChosenContainers,
  depth: number,
  tables: readonly string[] = [],
): StatementOutside | null {
  if (depth === 0) return null;
  const others = (chosen.others ?? []).map((path) => ({ path, key: folded(path) }));
  const paths = chosen.containers.map(folded);
  const session = chosen.session === undefined ? undefined : folded(chosen.session);
  const known: Known = {
    depth,
    chosen: paths,
    others,
    session,
    names: new Set([...paths, ...others.map(({ key }) => key)].flat()),
    tables: new Set(folded(tables)),
  };
  const seen = new Set<string>();
  const [first, ...rest] = names.flatMap((name) => {
    const key = pathKey(folded(name));
    if (seen.has(key)) return [];
    seen.add(key);
    return judged(name, chosen, known) ?? [];
  });
  return first === undefined ? null : { names: [first, ...rest] };
}

const written = (path: Path): string => nameForPrompt(path.join("."));

/** `parts` as a list in a sentence. */
export const listed = (parts: readonly string[]): string =>
  parts.length === 1 ? (parts[0] as string) : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** What a question covers in a sentence of Studio's own, at most ten names and the rest counted. */
export function coveredNames(containers: readonly Path[]): string {
  const names = containers.slice(0, COVERED_NAMED_MAX).map(written);
  const uncounted = containers.length - names.length;
  return listed(uncounted === 0 ? names : [...names, `${uncounted} more`]);
}

/**
 * The refusal of a statement, for the model and for the person alike. `levels` are the engine's own, outermost first,
 * and `fullNameOf` answers the full name of the covered table a name can mean, where the run has read one.
 */
export function outsideSentence(
  { names }: StatementOutside,
  { containers }: AgentChosenContainers,
  levels: readonly { readonly label: string }[],
  fullNameOf: (name: Path) => string | undefined = () => undefined,
): string {
  const words = levels.map(({ label }) => label.toLowerCase());
  const said = names.slice(0, NAMED_MAX).map((outside) => {
    const name = written(outside.name);
    if (outside.kind === "outside") {
      return `${name} is in the ${words[outside.path.length - 1]} ${written(outside.path)}.`;
    }
    const why =
      outside.lookedIn === undefined
        ? `${name} does not say which ${words[outside.missing]} it is in.`
        : `${name} has no ${words[outside.missing]} before it, so it can mean a table in ${written(outside.lookedIn)}, which this question does not cover.`;
    const full = fullNameOf(outside.name);
    return full === undefined
      ? `${why} Write the name in full, with its ${listed(words)}. A system view has ${words.length === 1 ? "one" : "them"} too.`
      : `${why} Write the name in full, for example ${nameForPrompt(full)}.`;
  });
  const more = names.length - said.length;
  if (more > 0) said.push(`The query has ${more} more such ${more === 1 ? "name" : "names"}.`);
  if (names.some(({ kind }) => kind === "outside")) {
    said.push(`This question covers only ${coveredNames(containers)}, so the query was not sent.`);
  }
  return said.join(" ");
}

/** What is said of a name asked for that stands in a listed container the question does not cover, where it does. */
export function uncoveredSentence(name: Path, chosen: AgentChosenContainers, depth: number): string | undefined {
  const outside = outsideChosen([name], chosen, depth)?.names[0];
  return outside?.kind === "outside"
    ? `${written(name)} is in ${written(outside.path)}, which this question does not cover.`
    : undefined;
}

/** The names among `names` that stand in a listed container the question does not cover, as the statement wrote them. */
export const outsideNames = (names: readonly Path[], chosen: AgentChosenContainers, depth: number): readonly Path[] =>
  (outsideChosen(names, chosen, depth)?.names ?? []).flatMap((outside) =>
    outside.kind === "outside" ? [outside.name] : [],
  );

/**
 * The covered table a name that is to be written in full can mean, as one of `addresses`: one that starts and ends as
 * the name does, with whatever the name leaves out between them.
 */
export function coveredTable(name: Path, addresses: readonly Path[]): Path | undefined {
  const parts = folded(name);
  const front = parts.includes("") ? parts.slice(0, parts.indexOf("")) : [];
  const end = parts.slice(parts.lastIndexOf("") + 1);
  return addresses.find((address) => {
    const key = folded(address);
    return isWithin(key, front) && isWithin(key.slice(-end.length), end);
  });
}
