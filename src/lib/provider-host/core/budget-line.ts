/**
 * The line of those who wait for room in a budget of the host, part of the provider host core.
 *
 * Each is served in the order it came, once there is room of the size it asked for, and leaves the line when its signal
 * aborts. The page budget (./page-budget.ts), the answer budget (./answer-budget.ts), the row budget (./row-budget.ts)
 * and the description budget (./description-budget.ts) hold one each.
 *
 * Core imports only the SDK's public subpaths other than `testing`, Node built-ins and its own files, and keeps no
 * module state (tests/unit/lib/provider-host/core-boundary.test.ts).
 */

/** A line for the room `grant` hands out. */
export interface BudgetLine<Room> {
  /** How many wait. */
  readonly length: number;
  /**
   * Room of `size`: at once where nobody waits and there is as much, otherwise once `serve` finds it for this taker, in
   * arrival order. Rejects with the signal's reason, by reference, when `signal` aborts first or had aborted already,
   * and the taker leaves the line.
   */
  take(size: number, signal: AbortSignal): Promise<Room>;
  /** Serves those who wait, from the first, as long as there is room for the next: called whenever some was given back. */
  serve(): void;
}

/** A new line, nobody in it, for the room `grant` hands out where `fits` says there is as much. */
export function budgetLine<Room>(fits: (size: number) => boolean, grant: (size: number) => Room): BudgetLine<Room> {
  const waiters: { readonly size: number; readonly admit: () => void }[] = [];
  const serve = (): void => {
    for (let next = waiters[0]; next !== undefined && fits(next.size); next = waiters[0]) {
      waiters.shift();
      next.admit();
    }
  };
  return {
    get length() {
      return waiters.length;
    },
    take(size, signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      if (waiters.length === 0 && fits(size)) return Promise.resolve(grant(size));
      return new Promise<Room>((resolve, reject) => {
        const waiter = {
          size,
          admit: (): void => {
            signal.removeEventListener("abort", leave);
            resolve(grant(size));
          },
        };
        const leave = (): void => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(signal.reason);
          // Those behind it may fit where it did not.
          serve();
        };
        signal.addEventListener("abort", leave, { once: true });
        waiters.push(waiter);
      });
    },
    serve,
  };
}
