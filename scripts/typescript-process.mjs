/**
 * A live `tsc --api` process. TypeScript 7.1 binaries built with Go 1.26 or 1.27 can stop at the compiler's blocking
 * stdin read when a garbage collection misses that read (microsoft/TypeScript#65871, golang/go#81759). A `ping` is
 * another stdin message, so sending one every 100 ms lets the stopped read return and the collection finish. The
 * compiler answers pings beside its other work. Remove this workaround when the pinned TypeScript ships a compiler
 * built with a Go runtime that has the fix.
 */
const PING_EVERY_MS = 100;

/** @typedef {import("typescript/async").API} API */
/** @typedef {{ client: { apiRequest(method: string, params: undefined): Promise<unknown> } }} RequestClient */

/**
 * Runs `work` with a compiler, waking its stdin read while work or shutdown is unanswered, and closes the compiler when
 * `work` settles. A ping is best effort: the work request or close reports a compiler that exited, so an overlapping
 * ping rejection is not a second error to surface.
 *
 * @template R
 * @param {API} compiler
 * @param {(compiler: API) => Promise<R>} work
 * @returns {Promise<R>}
 */
export async function withCompilerProcess(compiler, work) {
  // TypeScript declares `client` only as internal JavaScript, but its `ping` request has no public API wrapper. The
  // native server answers it with "pong"; other API requests use this same transport.
  const { client } = /** @type {RequestClient} */ (/** @type {unknown} */ (compiler));
  const pings = setInterval(() => {
    try {
      void client.apiRequest("ping", undefined).catch(() => {});
    } catch {
      // A synchronous refusal is the same compiler-exit race as an asynchronous one.
    }
  }, PING_EVERY_MS);
  // The keepalive must never keep its parent process alive after the work has ended.
  pings.unref();
  try {
    return await work(compiler);
  } finally {
    try {
      // Pings continue through close: its request can meet the same stopped runtime as any other.
      await compiler.close();
    } finally {
      clearInterval(pings);
    }
  }
}
