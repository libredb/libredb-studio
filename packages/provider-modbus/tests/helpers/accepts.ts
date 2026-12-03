/**
 * A count of the connections a test server accepted, with a signal for the n-th.
 *
 * A dial settles when the client's socket connects, and the server's connection callback may run on a later turn of the
 * event loop (macOS delivers it so), so a test that says a dial reached a server waits on `reached(n)` rather than
 * reading `count()` straight after the dial. A test that says no dial reached the server reads `count()` as it stands.
 */
export interface AcceptCount {
  /** The connections accepted so far. */
  readonly count: () => number;
  /** Resolves once `n` connections have been accepted, at once if they already have; the test's own timeout bounds it. */
  readonly reached: (n: number) => Promise<void>;
  /** Records one accepted connection: the server's connection callback calls it. */
  readonly accept: () => void;
}

export function acceptCount(): AcceptCount {
  let accepted = 0;
  const waiting: Array<{ readonly n: number; readonly resolve: () => void }> = [];
  return {
    count: () => accepted,
    reached: (n) =>
      new Promise<void>((resolve) => {
        if (accepted >= n) resolve();
        else waiting.push({ n, resolve });
      }),
    accept: () => {
      accepted += 1;
      for (let at = waiting.length - 1; at >= 0; at -= 1) {
        const waiter = waiting[at];
        if (waiter !== undefined && accepted >= waiter.n) {
          waiting.splice(at, 1);
          waiter.resolve();
        }
      }
    },
  };
}
