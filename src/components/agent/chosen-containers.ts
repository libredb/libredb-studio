/**
 * What a person limits their questions to: the schemas, databases or keyspaces they chose, as paths, or null for no
 * limit. An upper one stands for everything below it, so none of those is in the choice beside it.
 */
import type { AgentAttachment } from "@/lib/agent/attachments";
import type { ClientAgentContainers } from "@/lib/catalog/client-catalog";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import type { ConversationPlace } from "./conversation-wire";
import { choiceOf, everythingOf, nameTheModelWrote, onlyIn, threeNames, wholeOf } from "./copy";

type Path = readonly string[];
export type ContainerChoice = readonly Path[] | null;

const isSame = (one: Path, other: Path): boolean => pathKey(one) === pathKey(other);

/** Whether `path` lies in `above`, and is not it. */
export const isBelow = (path: Path, above: Path): boolean =>
  path.length > above.length && isSame(path.slice(0, above.length), above);

export const isChosen = (choice: ContainerChoice, path: Path): boolean =>
  choice?.some((chosen) => isSame(chosen, path)) ?? false;

/** Whether a chosen container above `path` stands for it. */
export const isCovered = (choice: ContainerChoice, path: Path): boolean =>
  choice?.some((chosen) => isBelow(path, chosen)) ?? false;

/** The choice after a press on `path`: it goes in, in the place of everything below it, or it goes out. */
export function toggled(choice: ContainerChoice, path: Path): ContainerChoice {
  const others = (choice ?? []).filter((chosen) => !isSame(chosen, path) && !isBelow(chosen, path));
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

/** An object's address without the database that it begins with on a connection that reaches a whole server. */
const nameIn = (address: Path, { catalog }: ConversationPlace): Path =>
  catalog === undefined ? address : address.slice(1);

/**
 * The container an object of the tree stands in, at most `depth` parts long: one can stand on an upper level, and one
 * of a table, such as an index, has the table before its own name.
 */
export const containerOf = (address: Path, place: ConversationPlace, depth: number): Path =>
  nameIn(address, place).slice(0, -1).slice(0, depth);

/** An attached object that a choice does not cover, and the container that would cover it. */
export interface OutsideObject {
  readonly name: Path;
  readonly container: Path;
}

/** The attached objects outside the choice, the first one of each container. */
export function outsideChoice(
  choice: ContainerChoice,
  attached: readonly AgentAttachment[],
  place: ConversationPlace,
  depth: number,
): readonly OutsideObject[] {
  if (choice === null) return [];
  const found = new Map<string, OutsideObject>();
  for (const attachment of attached) {
    if (attachment.kind !== "object") continue;
    const container = containerOf(attachment.address, place, depth);
    if (container.length === 0 || isChosen(choice, container) || isCovered(choice, container)) continue;
    const key = pathKey(container);
    if (!found.has(key)) found.set(key, { name: nameIn(attachment.address, place), container });
  }
  return [...found.values()];
}
