/**
 * What a person limits their questions to: the schemas, databases or keyspaces they chose, as paths, or null for no
 * limit. An upper one stands for everything below it, so none of those is in the choice beside it.
 */
import { type AgentAttachment, containerOf, isOutsideLimit } from "@/lib/agent/attachments";
import type { ClientAgentContainers } from "@/lib/catalog/client-catalog";
import { isWithin, objectPathLabel, pathKey } from "@/lib/db/object-path";
import type { ConversationPlace } from "./conversation-wire";
import { choiceOf, everythingOf, nameTheModelWrote, onlyIn, threeNames, wholeOf } from "./copy";

type Path = readonly string[];
export type ContainerChoice = readonly Path[] | null;

const isSame = (one: Path, other: Path): boolean => pathKey(one) === pathKey(other);

/** Whether `path` lies in `above`, and is not it. */
export const isBelow = (path: Path, above: Path): boolean => path.length > above.length && isWithin(path, above);

export const isChosen = (choice: ContainerChoice, path: Path): boolean =>
  choice?.some((chosen) => isSame(chosen, path)) ?? false;

/** Whether a chosen container above `path` stands for it. */
export const isCovered = (choice: ContainerChoice, path: Path): boolean =>
  choice?.some((chosen) => isBelow(path, chosen)) ?? false;

/** The choice after a press on `path`: it goes in, in the place of everything below it, or it goes out. */
export function toggled(choice: ContainerChoice, path: Path): ContainerChoice {
  const others = (choice ?? []).filter((chosen) => !isWithin(chosen, path));
  if (!isChosen(choice, path)) return [...others, path];
  return others.length === 0 ? null : others;
}

/** The chosen ones by name: "erp, ods in Sales" where all are in one, "Sales.erp, all of Accounting" where not. */
export function choiceNames(choice: readonly Path[]): string {
  const [first] = choice;
  const isMixed = choice.some(({ length }) => length !== first.length);
  const above = first.slice(0, -1);
  const isInOne = above.length > 0 && !isMixed && choice.every((path) => isSame(path.slice(0, -1), above));
  const deepest = Math.max(...choice.map(({ length }) => length));
  const names = choice.map((path) => {
    const name = nameTheModelWrote(isInOne ? (path.at(-1) as string) : objectPathLabel(path));
    return path.length < deepest ? wholeOf(name) : name;
  });
  return isInOne ? onlyIn(threeNames(names), nameTheModelWrote(objectPathLabel(above))) : threeNames(names);
}

/** What the button says: the choice by name, or what a question without one covers. */
export function choiceLabel(choice: ContainerChoice, { levels, reads }: ClientAgentContainers): string {
  if (choice === null) return everythingOf(levels[levels.length - 1], reads);
  const deepest = Math.max(...choice.map(({ length }) => length));
  return choiceOf(levels[deepest - 1], choice.length, choiceNames(choice));
}

/** An attached object that a choice does not cover. */
export interface OutsideObject {
  readonly name: Path;
  readonly standsIn: Path;
  /** What covers it once it is chosen. Null for an object of another database than the open one. */
  readonly container: Path | null;
}

/** The attached objects outside the choice, by the rule the model is told by: the first one of each container. */
export function outsideChoice(
  choice: ContainerChoice,
  attached: readonly AgentAttachment[],
  place: ConversationPlace,
  depth: number,
): readonly OutsideObject[] {
  if (choice === null) return [];
  const database = place.catalog ?? null;
  const found: OutsideObject[] = [];
  for (const attachment of attached) {
    if (attachment.kind !== "object" || !isOutsideLimit(attachment, choice, database, depth)) continue;
    const { address } = attachment;
    const container = containerOf(address, database, depth);
    const standsIn = container ?? address.slice(0, 1);
    if (found.some((other) => (other.container === null) === (container === null) && isSame(other.standsIn, standsIn)))
      continue;
    found.push({ name: container === null || database === null ? address : address.slice(1), standsIn, container });
  }
  return found;
}
