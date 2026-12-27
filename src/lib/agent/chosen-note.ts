/**
 * What a question was limited to, as the model reads it: the first note of its schema.
 *
 * The names are the database's own, so they are quoted and the note stands inside the fence with the inventory. What the
 * model has to do about it is Studio's own sentence and names nothing (`limitedSentence` in investigation.ts).
 */
import { AGENT_LEFT_OUT_NAMED_MAX } from "@/lib/db/inventory-bounds";
import type { AgentChosenContainers } from "./types";

type Path = readonly string[];
interface Level {
  readonly label: string;
  readonly labelPlural: string;
}

const formatCount = (count: number): string => count.toLocaleString("en-US");

/** `parts` as a list in a sentence. */
const listed = (parts: readonly string[]): string =>
  parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** The paths of each level that has some, outermost first, with that level's words. */
function byLevel(paths: readonly Path[], levels: readonly Level[]) {
  return levels
    .map((level, at) => ({ level, paths: paths.filter((path) => path.length === at + 1) }))
    .filter((group) => group.paths.length > 0);
}

/**
 * The first `named` of `paths` by name, and the others counted with the `unnamed` that no listing named. The word of
 * their level stands first where `wordFirst` says so.
 */
function told(paths: readonly Path[], level: Level, named: number, wordFirst: boolean, unnamed = 0): string {
  const { label, labelPlural } = level;
  const names = paths.slice(0, named).map((path) => JSON.stringify(path.join(".")));
  const rest = paths.length - names.length + unnamed;
  if (names.length === 0) return `${formatCount(rest)} ${rest === 1 ? label : labelPlural}`;
  if (wordFirst) {
    const word = paths.length === 1 ? label : labelPlural;
    return `the ${word} ${listed(rest === 0 ? names : [...names, `${formatCount(rest)} more`])}`;
  }
  return listed(rest === 0 ? names : [...names, `${formatCount(rest)} more ${rest === 1 ? label : labelPlural}`]);
}

/**
 * The note, with the first `named` of what the question does not cover by name. What it covers is named in every form,
 * because a model that is not told it cannot keep to it.
 */
export function chosenNote(chosen: AgentChosenContainers, levels: readonly Level[], named: number): string {
  const { containers, others = [], othersNotNamed = 0 } = chosen;
  const covered = byLevel(containers, levels).map(({ level, paths }) =>
    told(paths, level, AGENT_LEFT_OUT_NAMED_MAX, true),
  );
  // Of two levels nothing says on which one those stand that the listing did not name.
  const isOneLevel = levels.length === 1;
  let left = named;
  const outside = byLevel(others, levels).map(({ level, paths }) => {
    const text = told(paths, level, left, !isOneLevel, isOneLevel ? othersNotNamed : 0);
    left = Math.max(0, left - paths.length);
    return text;
  });
  if (!isOneLevel && othersNotNamed > 0) outside.push(`${formatCount(othersNotNamed)} more`);
  return [
    `This question is limited to ${listed(covered)}.`,
    ...(outside.length === 0 ? [] : [`Not part of it: ${outside.join("; ")}.`]),
  ].join(" ");
}
