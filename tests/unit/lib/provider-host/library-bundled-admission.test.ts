/**
 * The providers entry's `admitBundledProviders` in a checkout of Studio (src/lib/provider-host/library-admission.ts):
 * the list it admits is the module the library's build replaces, and in a checkout that module lists no package
 * (src/lib/provider-host/library-bundled-packages.ts), so the entry admits nothing, refuses nothing and installs a
 * catalog that serves no engine.
 *
 * Its own file, since the admission installs the process's server catalog once per instance, and the entry's instance
 * is the module's.
 */
import { afterAll, expect, test } from "bun:test";
import { admitBundledProviders } from "@/exports/providers";
import { forgetServerCatalog, serverCatalogInstalled, servedEngines } from "@/lib/db/server-catalog";

afterAll(forgetServerCatalog);

test("in a checkout the providers entry's admission admits no package, refuses none, and installs a catalog that serves no engine", async () => {
  forgetServerCatalog();

  const summary = await admitBundledProviders();

  expect(summary).toEqual({ admitted: [], refused: [] });
  expect(serverCatalogInstalled()).toBe(true);
  expect(servedEngines().size).toBe(0);
  // The first call's promise answers every later call.
  expect(await admitBundledProviders()).toBe(summary);
});
