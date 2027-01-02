/**
 * A clock that moves only by its timers: each runs as soon as nothing else can go on, so a wait of half a minute takes
 * no time and a test reads from `seconds` when it ended.
 */
export function steppedClock() {
  let now = 0;
  let timers: { readonly at: number; readonly run: () => void }[] = [];
  return {
    /** How far the clock has moved, in seconds. */
    seconds: () => now / 1000,
    /** How many timers still wait. */
    waiting: () => timers.length,
    /** Moves the clock without running a timer, as a call that blocks the process does. */
    block(ms: number) {
      now += ms;
    },
    /** Runs `run` once after `ms`; answers the cancel. */
    after(ms: number, run: () => void): () => void {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
    /** Stands in for the process's own timers until `restore`, for code that takes no clock. */
    asTimers(): { readonly restore: () => void } {
      const { setTimeout: set, clearTimeout: clear } = globalThis;
      globalThis.setTimeout = ((run: () => void, ms: number) => this.after(ms, run)) as never;
      globalThis.clearTimeout = ((cancel: () => void) => cancel()) as never;
      return { restore: () => void Object.assign(globalThis, { setTimeout: set, clearTimeout: clear }) };
    },
    /** Runs the timers in their order until `promise` settles, and answers it. */
    async until<T>(promise: Promise<T>): Promise<T> {
      const settled = promise.then(
        () => true,
        () => true,
      );
      for (;;) {
        // Every promise that can settle without a timer has settled by then.
        // oxlint-disable-next-line no-await-in-loop -- one timer after the other.
        const isSettled = await Promise.race([settled, new Promise<false>((go) => setImmediate(go, false))]);
        if (isSettled) return promise;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        if (next === undefined) throw new Error("The promise waits and no timer is left to settle it");
        now = Math.max(now, next.at);
        next.run();
      }
    },
  };
}
