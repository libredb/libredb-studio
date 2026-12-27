/**
 * What a walk left out of an inventory, as its first note tells the model.
 *
 * The names are the database's own, so they are quoted and the note stands inside the fence with the inventory.
 */
import { waitedSeconds } from "@/lib/db/errors";
import type { AgentInventoryLeftOut, AgentLeftOutKind } from "./types";

const formatCount = (count: number): string => count.toLocaleString("en-US");

/** "5,200 Tables", with a floor called one. */
const counted = ({ count, label, labelPlural, atLeast }: AgentLeftOutKind & { readonly count: number }): string =>
  `${atLeast === true ? "at least " : ""}${formatCount(count)} ${count === 1 ? label : labelPlural}`;

const hasCount = (kind: AgentLeftOutKind): kind is AgentLeftOutKind & { readonly count: number } =>
  kind.count !== undefined;

/**
 * The note, with the first `named` of the containers by name and the others counted, so a packing with little room gives
 * the numbers and drops names.
 *
 * A container nothing is held of stands with everything it has. One that was read stands for the kinds it was read
 * without, and a kind that was read in part has a sentence of its own.
 */
export function leftOutNote(leftOut: AgentInventoryLeftOut, named: number): string {
  const { endedAfterMs, level, containers, notNamed = 0, notReached = [] } = leftOut;
  const missing: string[] = [];
  const inPart: string[] = [];
  // An engine without containers has one entry and no name in it to drop.
  const told = level === undefined ? containers : containers.slice(0, named);
  for (const { container, kinds } of told) {
    const where =
      level === undefined || container === undefined ? "" : `the ${level.label} ${JSON.stringify(container)}`;
    const of = where === "" ? "" : ` of ${where}`;
    if (where !== "" && kinds.every(({ held }) => held === 0)) {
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
  const ended = endedAfterMs !== undefined;
  let others = notNamed + containers.length - told.length;
  const more = (count: number, { label, labelPlural }: { readonly label: string; readonly labelPlural: string }) =>
    `${formatCount(count)} more ${count === 1 ? label : labelPlural}`;
  const unreached: string[] = [];
  for (const at of notReached) {
    // Where the time did not end, the walk stopped at the names it has room for, and the two are one number.
    if (!ended && at.label === level?.label) others += at.count;
    else unreached.push(`${more(at.count, at)}${ended ? ", not reached" : ""}`);
  }
  if (others > 0 && level !== undefined) missing.push(more(others, level));
  missing.push(...unreached);
  return [
    "This inventory does not hold the whole database.",
    ...(ended ? [`Its reading ended after ${waitedSeconds(endedAfterMs)}.`] : []),
    ...(missing.length === 0 ? [] : [`Not in it: ${missing.join("; ")}.`]),
    ...inPart,
    `${missing.length + inPart.length === 0 ? "Do" : "All of these exist, so do"} not read an absence below as an absence in the database.`,
  ].join(" ");
}
