/**
 * The published library's sessions (src/lib/provider-host/library-sessions.ts): a host of `@libredb/studio/providers`
 * catches the admission's refused bundled lock by the class the entry exports.
 *
 * This file runs under Bun, in one process: the loader's registry keeps every package the process admitted and the
 * server catalog's slot is the process's, so each case reads the state the case before it left, in order. In a checkout
 * the entry's own bundled providers directory (src/lib/provider-host/library-providers-directory.cjs) names a directory
 * that does not exist, so the entry's own admission is refused as a whole.
 */
import { describe, expect, test } from "bun:test";
import { LibraryProvidersLockError as EntryLockError, admitBundledProviders } from "@/exports/providers";
import { serverCatalogBooting, serverCatalogBootUnfinished, serverCatalogInstalled } from "@/lib/db/server-catalog";

/** What `run` rejected with; fails when it resolves. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("the call resolved");
}

describe("the published library's sessions", () => {
  test("a host catches the library's refused bundled lock by the class the providers entry exports", async () => {
    const refused = await rejection(() => admitBundledProviders());
    expect(refused).toBeInstanceOf(EntryLockError);
    expect((refused as InstanceType<typeof EntryLockError>).refusal.rule).toBe("directory-missing");
    // The refusal is the instance's own answer: no boot is left begun or unfinished.
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
  });
});
