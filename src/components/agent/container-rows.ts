/** The rows of the dialog a person chooses schemas in: which stand there, in which order, for a search and a choice. */
import type { AgentListedContainer } from "@/lib/agent/container-lists";
import { isWithin, objectPathLabel, pathKey } from "@/lib/db/object-path";
import { type ContainerChoice, isBelow } from "./chosen-containers";
import { belowOf, type ContainerList, type ReadContainers } from "./container-lists";

type Path = readonly string[];

/** At most so many rows are drawn. */
const CONTAINER_ROWS_MAX = 100;

export type ContainerRow =
  | {
      readonly kind: "container";
      readonly path: Path;
      readonly isDefault: boolean;
      /** Chosen, and not listed any more. */
      readonly isGone: boolean;
      /** Present on a container with others below it: whether they are shown, and how many there are once read. */
      readonly holds?: { readonly isOpen: boolean; readonly count: number | null };
    }
  /** What stands below an open container in the place of its list. */
  | { readonly kind: "list"; readonly parent: Path; readonly list: ContainerList };

export interface ContainerRows {
  readonly rows: readonly ContainerRow[];
  /** How many containers match, drawn or not. */
  readonly total: number;
  /** How many more there are that the lists do not name, which no search finds. */
  readonly notListed: number;
  /** The databases a search has not looked into, and how many of them could not be read. */
  readonly unread: readonly Path[];
  readonly unreadable: number;
}

export interface ContainerRowsOf {
  readonly read: ReadContainers;
  readonly depth: number;
  /** The choice as the dialog opened. What it holds stands first, whatever is pressed since. */
  readonly first: ContainerChoice;
  readonly search: string;
  /** The containers the person opened or closed, by `pathKey`. */
  readonly pressed: ReadonlyMap<string, boolean>;
}

/** Whether a list was read whole and does not name `path`. */
const lacks = (list: ContainerList, path: Path): boolean =>
  list.state === "read" &&
  list.notNamed === 0 &&
  !list.containers.some((container) => pathKey(container.path) === pathKey(path));

export function containerRows({ read, depth, first, search, pressed }: ContainerRowsOf): ContainerRows {
  const { top } = read;
  if (top.state !== "read") return { rows: [], total: 0, notListed: 0, unread: [], unreadable: 0 };
  const text = search.trim().toLowerCase();
  // An upper name is a part of every name below it, so one that holds the text shows all of them.
  const holdsText = (path: Path): boolean => objectPathLabel(path).toLowerCase().includes(text);
  const stoodChosen = (path: Path): boolean => (first ?? []).some((chosen) => isWithin(chosen, path));
  const rank = ({ path, isDefault }: AgentListedContainer): number =>
    stoodChosen(path) ? 0 : isDefault === true ? 1 : 2;
  const inOrder = (containers: readonly AgentListedContainer[]) =>
    containers.toSorted((one, other) => rank(one) - rank(other));
  const rowOf = ({ path, isDefault = false }: { path: Path; isDefault?: boolean }, isGone = false) =>
    ({ kind: "container", path, isDefault, isGone }) as const;

  const gone = (first ?? []).filter(
    (path) =>
      holdsText(path) &&
      (lacks(top, path.slice(0, 1)) || (path.length > 1 && lacks(belowOf(read, path.slice(0, 1)), path))),
  );
  const rows: ContainerRow[] = gone.map((path) => rowOf({ path }, true));
  let notListed = top.notNamed;
  const unread: Path[] = [];
  let unreadable = 0;
  for (const container of inOrder(top.containers)) {
    const { path, isDefault } = container;
    if (depth === 1) {
      if (holdsText(path)) rows.push(rowOf(container));
      continue;
    }
    const list = belowOf(read, path);
    if (list.state === "unasked") unread.push(path);
    if (list.state === "unreadable") unreadable += 1;
    if (list.state === "read") notListed += list.notNamed;
    const below = list.state === "read" ? inOrder(list.containers).filter((each) => holdsText(each.path)) : [];
    if (!holdsText(path) && below.length === 0) continue;
    const opensItself = text === "" ? isDefault === true || (first ?? []).some((each) => isBelow(each, path)) : true;
    const isOpen = list.state !== "unasked" && (pressed.get(pathKey(path)) ?? opensItself);
    rows.push({
      ...rowOf(container),
      holds: { isOpen, count: list.state === "read" ? list.containers.length + list.notNamed : null },
    });
    if (!isOpen) continue;
    rows.push(...below.map((each) => rowOf(each)));
    if (list.state !== "read" || list.containers.length === 0) rows.push({ kind: "list", parent: path, list });
  }
  const total = rows.filter(({ kind }) => kind === "container").length;
  return { rows: rows.slice(0, CONTAINER_ROWS_MAX), total, notListed, unread, unreadable };
}
