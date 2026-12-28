/**
 * The host's description budget, part of the provider host core: how many objects are described at once.
 *
 * A package answers the description of a whole folder in one piece, every column, key and index of its objects as
 * values: about 110 MiB of heap for 5,000 tables of 60 columns. Its reader makes something smaller of them, but until
 * then they stand in memory, and with several readers they would all at once. So a reader takes room for as many objects
 * as it asks a package to describe, before it asks, and gives it back once it let go of what it was answered. One that
 * finds too little room waits for it, in arrival order, until its signal aborts; it holds nothing while it waits.
 *
 * Small folders have room of their own, so the reader of a small schema never waits for a large one, nor for a large
 * one's database when that does not answer.
 *
 * The room is counted in objects, which is all the host knows before the answer. A host core holds one budget
 * (src/lib/provider-host/core/host-core.ts) of `objectsAtOnce` objects. The editor's inventory takes room of it
 * (`folderDescriptions` in src/lib/api/object-tree.ts); the agent's walk does not, since it bounds the columns it reads
 * (src/lib/agent/inventory-walk.ts).
 *
 * `state()` answers the budget's counts as data, for a test or a debugger. Core imports only the SDK's public subpaths
 * other than `testing`, Node built-ins and its own files, and keeps no module state: each budget's line lives in the
 * budget (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import { budgetLine } from "./budget-line";

/** The objects of one whole inventory (`INVENTORY_LIMIT` in src/lib/db/inventory-bounds.ts), the most one read describes. */
const ONE_INVENTORY = 5_000;

const MEBIBYTE = 1_048_576;

/** Up to how many objects a folder is small, and how many objects of small folders are described at once. */
const SMALL_FOLDER = 500;
const SMALL_FOLDERS_AT_ONCE = 2_000;

/** The heap Studio needs for all else, and what one inventory of tables of 60 columns needs, each with room to spare. */
const HEAP_FOR_ALL_ELSE = 256 * MEBIBYTE;
const HEAP_FOR_ONE_INVENTORY = 192 * MEBIBYTE;

/** Room for the description of some objects; released exactly once. */
export interface DescriptionRoom {
  /**
   * Gives the room back, to those who wait for some.
   *
   * @throws {Error} For room already released, a defect of the host.
   */
  release(): void;
}

/** The counts of one room of a budget, as data. */
interface RoomState {
  /** The most objects described in it at once. */
  readonly objects: number;
  readonly described: number;
  /** How many readers wait for some of it. */
  readonly waiting: number;
}

/** A budget of objects described at once. */
export interface DescriptionBudget {
  /**
   * Room for the description of a folder of `objects` objects: at once when there is as much, otherwise once enough was
   * given back, in arrival order. More objects than the whole room have it once nothing else is described in it.
   * Rejects with the signal's reason, by reference, when `signal` aborts first or had aborted already, and the taker
   * leaves the line.
   */
  take(objects: number, signal: AbortSignal): Promise<DescriptionRoom>;
  state(): { readonly small: RoomState; readonly large: RoomState };
}

const RELEASED_TWICE =
  "The room for a description was released twice, a defect of the host: each read releases its room exactly once.";

/** A new budget of `objects` objects described at once, beside those of small folders, none of them taken. */
export function createDescriptionBudget(objects: number): DescriptionBudget {
  const small = roomOf(SMALL_FOLDERS_AT_ONCE);
  const large = roomOf(objects);
  return Object.freeze({
    take: (size: number, signal: AbortSignal) => (size <= SMALL_FOLDER ? small : large).take(size, signal),
    state: () => ({ small: small.state(), large: large.state() }),
  });
}

/** Room for `objects` objects, none of it taken, and the line of those who wait for some. */
function roomOf(objects: number) {
  let described = 0;
  const line = budgetLine<DescriptionRoom>(
    (size) => described === 0 || described + size <= objects,
    (size) => {
      described += size;
      let released = false;
      return Object.freeze({
        release(): void {
          if (released) throw new Error(RELEASED_TWICE);
          released = true;
          described -= size;
          line.serve();
        },
      });
    },
  );
  return {
    take: (size: number, signal: AbortSignal) => line.take(size, signal),
    state: (): RoomState => ({ objects, described, waiting: line.length }),
  };
}

/**
 * How many objects a process whose heap may grow to `heapLimit` bytes describes at once: one whole inventory at the
 * least, which a heap of 256 MiB has room for, and more in a larger one. Most of a description's time is the database's,
 * so readers side by side end sooner: ten readers of 5,000 tables of 60 columns had their answers after 23 s one at a
 * time and after 12 s five at a time, from a database server with four CPUs.
 */
export function objectsAtOnce(heapLimit: number): number {
  return ONE_INVENTORY * Math.max(1, Math.floor((heapLimit - HEAP_FOR_ALL_ELSE) / HEAP_FOR_ONE_INVENTORY));
}
