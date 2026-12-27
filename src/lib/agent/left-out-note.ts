/**
 * What a walk left out of an inventory, as its first note tells the model.
 *
 * The names are the database's own, so they are quoted and the note stands inside the fence with the inventory.
 */
import { waitedSeconds } from "@/lib/db/errors";
import type { AgentInventoryNoun } from "./inventory-noun";
import { isHeldInPart, leavesNamesOut, leftOutCounts } from "./inventory-objects";
import type { AgentInventoryLeftOut, AgentLeftOutCount, AgentLeftOutKind } from "./types";

const formatCount = (count: number): string => count.toLocaleString("en-US");

/** "5,200 Tables", with a floor called one. */
const counted = ({ count, label, labelPlural, atLeast }: AgentLeftOutKind & { readonly count: number }): string =>
  `${atLeast === true ? "at least " : ""}${formatCount(count)} ${count === 1 ? label : labelPlural}`;

/** "3 more Schemas", or "3 Schemas" where nothing was named that they could be more than. */
const others = ({ count, label, labelPlural }: AgentLeftOutCount, isMore: boolean): string =>
  `${formatCount(count)} ${isMore ? "more " : ""}${count === 1 ? label : labelPlural}`;

const hasCount = (kind: AgentLeftOutKind): kind is AgentLeftOutKind & { readonly count: number } =>
  kind.count !== undefined;

/**
 * The note, with the first `named` of the containers by name and the others counted, so a packing with little room gives
 * the numbers and drops names.
 *
 * A container nothing is held of stands with everything it has. One that was read stands for the kinds it was read
 * without, and a kind that was read in part has a sentence of its own. Where every name is there and columns are not,
 * the note says that alone.
 */
export function leftOutNote(leftOut: AgentInventoryLeftOut, named: number, noun: AgentInventoryNoun): string {
  const { endedAfterMs, level, containers, notReached = [], columnsOf = 0 } = leftOut;
  const ended = endedAfterMs === undefined ? [] : [`Its reading ended after ${waitedSeconds(endedAfterMs)}.`];
  const columns =
    columnsOf === 0
      ? []
      : [
          `The columns of ${formatCount(columnsOf)} of its ${noun.plural} were not read, and each of those says so: do not guess them.`,
        ];
  if (!leavesNamesOut(leftOut)) return [...ended, ...columns].join(" ");
  const missing: string[] = [];
  const inPart: string[] = [];
  // An engine without containers has one entry and no name in it to drop.
  const told = level === undefined ? containers : containers.slice(0, named);
  for (const { container, kinds } of told) {
    const where =
      level === undefined || container === undefined ? "" : `the ${level.label} ${JSON.stringify(container)}`;
    const of = where === "" ? "" : ` of ${where}`;
    if (where !== "" && !isHeldInPart({ kinds })) {
      const all = kinds.map((kind) => (hasCount(kind) ? counted(kind) : `${kind.labelPlural} that were not counted`));
      missing.push(`${where} (${all.join(", ")})`);
      continue;
    }
    for (const kind of kinds) {
      if (!hasCount(kind)) missing.push(`the ${kind.labelPlural}${of}, which were not counted`);
      else if (kind.held === 0) missing.push(`${kind.atLeast === true ? "" : "the "}${counted(kind)}${of}`);
      else if (kind.held < kind.count) {
        inPart.push(
          `It holds ${formatCount(kind.held)} of ${kind.atLeast === true ? "" : "the "}${counted(kind)}${of}.`,
        );
      }
    }
  }
  // Where the time did not end, the walk stopped at the names it has room for, and what it did not reach is one number
  // with the containers that have no name here.
  const isEnded = endedAfterMs !== undefined;
  const rest = leftOutCounts(isEnded ? { ...leftOut, notReached: [] } : leftOut, told.length);
  const isMore = missing.length > 0;
  missing.push(...rest.whole.map((at) => others(at, isMore)));
  if (isEnded) missing.push(...notReached.map((at) => `${others(at, isMore)}, not reached`));
  return [
    "This inventory does not hold the whole database.",
    ...ended,
    ...(missing.length === 0 ? [] : [`Not in it: ${missing.join("; ")}.`]),
    ...inPart,
    ...(rest.inPart === undefined
      ? []
      : [
          `${others(rest.inPart, isMore || inPart.length > 0)} ${rest.inPart.count === 1 ? "is" : "are"} in it only in part.`,
        ]),
    ...columns,
    "Do not read an absence below as an absence in the database.",
  ].join(" ");
}
