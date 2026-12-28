/**
 * The time a result's rows are waited for, part of the provider host core.
 *
 * A package that reads its rows as the host asks for them answers its execute once it holds the first of them, so the
 * time it states ends there while its statement runs on. `withReadTime` wraps a result source and hands on how long
 * each pull and the close took, which is the rest of that statement's time. What the host does between two pulls is no
 * part of it, so it stands closest to the source: a page's wait for its slot and a turn of the event loop are outside.
 *
 * Core imports only the SDK's public subpaths other than `testing`, Node built-ins and its own files, and keeps no
 * module state (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import type { BatchLimit, ResultSource } from "@libredb/provider-sdk/calls";

/**
 * `source`, with `waited` handed the milliseconds each pull and the close took to answer; one that failed is not told.
 * `columns`, `rowCount` and `sparseRows` are the source's own.
 */
export function withReadTime(source: ResultSource, waited: (ms: number) => void): ResultSource {
  async function timed<Answer>(call: () => Promise<Answer>): Promise<Answer> {
    const start = performance.now();
    const answer = await call();
    waited(performance.now() - start);
    return answer;
  }
  return Object.freeze({
    columns: source.columns,
    ...(source.rowCount === undefined ? {} : { rowCount: source.rowCount }),
    ...(source.sparseRows === true ? { sparseRows: true as const } : {}),
    next: (limit: BatchLimit) => timed(() => source.next(limit)),
    close: () => timed(() => source.close()),
  });
}
