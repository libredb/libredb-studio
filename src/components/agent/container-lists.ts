/**
 * The schemas and databases a person chooses from, and how many tables each holds, as the open dialog has read them.
 * Every list belongs to one opening of the dialog: closing it ends the reading, and the next one reads again, so none
 * of it is old.
 */
import type { AgentContainerCounts, AgentContainerListing, AgentListedContainer } from "@/lib/agent/container-lists";
import { AGENT_CONTAINER_PARENTS_MAX, AGENT_COUNTED_CONTAINERS_MAX } from "@/lib/db/inventory-bounds";
import { pathKey } from "@/lib/db/object-path";
import type { ContainerChoice } from "./chosen-containers";
import { Listeners } from "./conversation-memory";
import { type Answer, sentenceOf } from "./conversation-wire";

type Path = readonly string[];

/** What reads the lists: the conversation's store, for the open database. */
export interface ContainerReads {
  readonly listContainers: (
    parents: readonly Path[] | null,
    signal: AbortSignal,
  ) => Promise<Answer<readonly AgentContainerListing[]>>;
  readonly countContainers: (
    containers: readonly Path[],
    signal: AbortSignal,
  ) => Promise<Answer<readonly AgentContainerCounts[]>>;
}

export type ContainerList =
  | { readonly state: "unasked" | "reading" }
  | {
      readonly state: "read";
      readonly containers: readonly AgentListedContainer[];
      /** How many more there are than the answer named. */
      readonly notNamed: number;
    }
  /** The sentence is null where the server gave no reason. */
  | { readonly state: "unreadable"; readonly sentence: string | null };

export interface ReadContainers {
  /** The top level, read once also the databases that hold a chosen schema are, so that nothing moves after that. */
  readonly top: ContainerList;
  /** What lies below each container of the top level, by its `pathKey`. */
  readonly below: ReadonlyMap<string, ContainerList>;
  readonly counts: ReadonlyMap<string, AgentContainerCounts>;
  /** Why the counting ended, null while it goes on. */
  readonly countsRefused: { readonly sentence: string | null } | null;
  /** How many databases a search still looks into. */
  readonly looking: number;
}

const UNASKED: ContainerList = Object.freeze({ state: "unasked" });
const READING: ContainerList = Object.freeze({ state: "reading" });

export const belowOf = ({ below }: ReadContainers, parent: Path): ContainerList =>
  below.get(pathKey(parent)) ?? UNASKED;

const listOf = (listing: AgentContainerListing): ContainerList =>
  "failure" in listing
    ? { state: "unreadable", sentence: listing.failure }
    : { state: "read", containers: listing.containers, notNamed: listing.notNamed ?? 0 };

export class ContainerLists {
  private read: ReadContainers = {
    top: READING,
    below: new Map(),
    counts: new Map(),
    countsRefused: null,
    looking: 0,
  };
  private visit = new AbortController();
  private wanted: readonly Path[] = [];
  private readonly countedKeys = new Set<string>();
  private isCounting = false;
  private readonly listeners = new Listeners();

  /** `chosen` is the choice as the dialog opened. */
  constructor(
    private readonly reads: ContainerReads,
    private readonly chosen: ContainerChoice,
  ) {}

  readonly subscribe = this.listeners.subscribe;

  readonly snapshot = (): ReadContainers => this.read;

  /** Reads the top level, and answers what ends all reading. */
  readonly open = (): (() => void) => {
    this.visit = new AbortController();
    void this.readTop();
    return () => this.visit.abort();
  };

  private change(next: Partial<ReadContainers>): void {
    this.read = { ...this.read, ...next };
    this.listeners.tell();
  }

  /** What `ask` answers, null once the dialog is closed. */
  private async whileOpen<Value>(ask: (signal: AbortSignal) => Promise<Answer<Value>>): Promise<Answer<Value> | null> {
    const { signal } = this.visit;
    try {
      const answer = await ask(signal);
      return signal.aborted ? null : answer;
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    }
  }

  readonly readTop = async (): Promise<void> => {
    this.change({ top: READING });
    const answer = await this.whileOpen((signal) => this.reads.listContainers(null, signal));
    if (answer === null) return;
    if ("refusal" in answer) {
      this.change({ top: { state: "unreadable", sentence: sentenceOf(answer.refusal) } });
      return;
    }
    const isTop = ({ parent }: AgentContainerListing): boolean => parent.length === 0;
    const listing = answer.value.find(isTop);
    const top: ContainerList = listing === undefined ? { state: "unreadable", sentence: null } : listOf(listing);
    this.takeBelow(answer.value.filter((other) => !isTop(other)));
    if (top.state === "read") {
      const holding = new Set((this.chosen ?? []).filter(({ length }) => length > 1).map(([upper]) => upper));
      const unread = top.containers.filter(({ path: [upper] }) => holding.has(upper)).map(({ path }) => path);
      await this.readBelow(unread);
      if (this.visit.signal.aborted) return;
    }
    this.change({ top });
  };

  private takeBelow(listings: readonly AgentContainerListing[]): void {
    this.setBelow(listings.map((listing) => [listing.parent, listOf(listing)]));
  }

  private setBelow(lists: readonly (readonly [Path, ContainerList])[]): void {
    this.change({
      below: new Map([...this.read.below, ...lists.map(([parent, list]) => [pathKey(parent), list] as const)]),
    });
  }

  /** Reads what lies below `parents`, those left out that are read or on their way. Answers whether all were asked. */
  readonly readBelow = async (parents: readonly Path[], isSearch = false): Promise<boolean> => {
    for (let at = 0; at < parents.length; at += AGENT_CONTAINER_PARENTS_MAX) {
      if (isSearch) this.change({ looking: parents.length - at });
      const batch = parents
        .slice(at, at + AGENT_CONTAINER_PARENTS_MAX)
        .filter((parent) => !["read", "reading"].includes(belowOf(this.read, parent).state));
      if (batch.length === 0) continue;
      this.setBelow(batch.map((parent) => [parent, READING]));
      // oxlint-disable-next-line no-await-in-loop -- one request after the other, so that a search asks no server for all of its databases at once.
      const answer = await this.whileOpen((signal) => this.reads.listContainers(batch, signal));
      if (answer === null) return false;
      if ("refusal" in answer) {
        const unreadable = { state: "unreadable", sentence: sentenceOf(answer.refusal) } as const;
        this.setBelow(batch.map((parent) => [parent, unreadable]));
        return false;
      }
      this.takeBelow(answer.value);
    }
    return true;
  };

  /** Looks into `parents` for a search, a part at a time, until one request is refused. */
  readonly look = async (parents: readonly Path[]): Promise<void> => {
    if (this.read.looking > 0) return;
    await this.readBelow(parents, true);
    if (!this.visit.signal.aborted) this.change({ looking: 0 });
  };

  /** Counts what `containers` hold, the rows on the screen from the top. Each is asked for once. */
  readonly count = (containers: readonly Path[]): void => {
    this.wanted = containers;
    if (!this.isCounting) void this.countWanted();
  };

  private async countWanted(): Promise<void> {
    this.isCounting = true;
    while (this.read.countsRefused === null) {
      const batch = this.wanted
        .filter((path) => !this.countedKeys.has(pathKey(path)))
        .slice(0, AGENT_COUNTED_CONTAINERS_MAX);
      if (batch.length === 0) break;
      for (const path of batch) this.countedKeys.add(pathKey(path));
      // oxlint-disable-next-line no-await-in-loop -- one request after the other: the rows on the screen may change meanwhile.
      const answer = await this.whileOpen((signal) => this.reads.countContainers(batch, signal));
      if (answer === null) break;
      if ("refusal" in answer) this.change({ countsRefused: { sentence: sentenceOf(answer.refusal) } });
      else {
        const counts = answer.value.map((counted) => [pathKey(counted.container), counted] as const);
        this.change({ counts: new Map([...this.read.counts, ...counts]) });
      }
    }
    this.isCounting = false;
  }
}
