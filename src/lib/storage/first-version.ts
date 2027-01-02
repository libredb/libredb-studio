/**
 * The version of the provider set a store writes in the transaction that creates it from nothing: the engines a new
 * server begins with (src/lib/provider-install/first-choice.ts). The start puts the document here before anything opens
 * the store, so a store the first request creates, because it did not answer at start, writes it too. A process that
 * puts none here, a test, a script or the published library, creates a store without a version.
 *
 * It lives on `globalThis` under a registered symbol, since Next.js bundles the instrumentation, which writes it, apart
 * from the route handlers, which may create the store.
 */
import type { ProviderSetSave } from "./types";

type FirstDocument = Pick<ProviderSetSave, "document" | "digest">;

const KEY = Symbol.for("libredb-studio.first-set-version");

type Holder = { [KEY]?: FirstDocument | null };

export function recordFirstVersion(first: FirstDocument | null): void {
  (globalThis as Holder)[KEY] = first;
}

/** What a store created now writes as its version 1, or null. */
export function firstVersion(): ProviderSetSave | null {
  const first = (globalThis as Holder)[KEY] ?? null;
  if (first === null) return null;
  return {
    ...first,
    baseVersion: 0,
    author: "LibreDB Studio",
    action: "begin",
    subject: "first list",
    now: new Date().toISOString(),
  };
}
