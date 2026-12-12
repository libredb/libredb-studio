/**
 * The provider SDK's entries Studio's browser code may import, by specifier: the one list Studio's browser boundary
 * guards read (tests/unit/lib/client-import-graph.test.ts, tests/unit/lib/api/object-edit-wire.test.ts,
 * tests/unit/lib/agent/plan-draft-boundary.test.ts, tests/unit/db/confirmation-gate-imports.test.ts and
 * tests/unit/db/vector/seam-guard.test.ts).
 *
 * Studio names an SDK entry, never an SDK file: which entries Studio's browser closures import is Studio's to hold,
 * here, and what each entry reaches (its value import closure, free of a bare or `node:` specifier and of the
 * manifest's request-form composer) is the SDK's own guard to hold in the plugins repository, which mirrors this list
 * by its text. So an entry the browser starts to import is an edit of this list that a reviewer sees, and the SDK's
 * guard follows it. The root entry and `./manifest`, which reach the manifest's request-form composer, are on purpose
 * absent.
 *
 * Measured 2026-12-12 over the value import closures of every `"use client"` module under src/: exactly these ten.
 * tests/unit/lib/client-import-graph.test.ts holds the list exact, so an entry no client module imports fails as
 * stale and an imported entry the list does not name fails as unlisted, each by its specifier.
 */

/** The SDK's package name, whose entries are `@libredb/provider-sdk` and `@libredb/provider-sdk/<entry>`. */
export const SDK_PACKAGE = "@libredb/provider-sdk";

/** The SDK entries Studio's browser code may import, by specifier, sorted. */
export const SDK_BROWSER_ENTRIES: readonly string[] = [
  "@libredb/provider-sdk/absent-readings",
  "@libredb/provider-sdk/calls",
  "@libredb/provider-sdk/completion",
  "@libredb/provider-sdk/console",
  "@libredb/provider-sdk/plan",
  "@libredb/provider-sdk/rows",
  "@libredb/provider-sdk/sql",
  "@libredb/provider-sdk/tokenizer",
  "@libredb/provider-sdk/values",
  "@libredb/provider-sdk/vector",
];

/** Whether `specifier` names the SDK: its root entry or a subpath of it. */
export function isSdkSpecifier(specifier: string): boolean {
  return specifier === SDK_PACKAGE || specifier.startsWith(`${SDK_PACKAGE}/`);
}

/**
 * The SDK specifiers among `specifiers` that are no browser entry, each once and sorted: the import a browser
 * boundary guard refuses by its specifier.
 */
export function nonBrowserSdkSpecifiers(specifiers: Iterable<string>): string[] {
  return [...new Set(specifiers)]
    .filter((specifier) => isSdkSpecifier(specifier) && !SDK_BROWSER_ENTRIES.includes(specifier))
    .sort();
}
