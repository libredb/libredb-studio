/**
 * The catalog the published library serves (src/workspace/library-catalog.ts): the legacy records its bundle carries,
 * composed when the bundle loads, then the engines of the provider packages its build carries, composed at build time
 * from their packages (scripts/library-providers.ts), each by the composer the server's client catalog is composed
 * with, so it equals what GET /api/engines answers for a server whose bundled providers directory holds the same
 * packages, but for the agent rail's words, which the library, holding no agent module, composes none of; and read by
 * the library alone.
 *
 * A package here is the session fixture's (tests/helpers/package-session-fixture.ts), written into a scratch
 * providers directory under the system's temporary directory by its real path and admitted once in this process, since
 * the loader's registry refuses a second admission of a package name; no file mode or line ending is relied on.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { bootAdmission, PROVIDER_IMPORT_DEADLINE_MS } from "@/lib/provider-host/boot";
import { LIBRARY_CATALOG, libraryCatalogOf } from "@/workspace/library-catalog";
import { libraryPackageEnginesOf, libraryPackageEnginesText } from "../../../../scripts/library-providers";
import { type SessionPackage, sessionPackageFiles } from "../../../helpers/package-session-fixture";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../../helpers/provider-artifacts";
import { valueImportsOf } from "../../../helpers/value-import-closure";
import { shippedEngines } from "../../../helpers/shipped-engines";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");

/** Every `.ts` and `.tsx` file under `src`, repository-relative with forward slashes. */
function sourceFiles(): string[] {
  return readdirSync(join(REPO_ROOT, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => relative(REPO_ROOT, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

const scratch = scratchDirectory("libredb-library-catalog-test-");

afterEach(() => {
  forgetServerCatalog();
});

afterAll(() => {
  removeScratch(scratch);
});

describe("library catalog", () => {
  test("the library composes the bundled catalog", () => {
    forgetServerCatalog();
    const served = servedClientCatalog().catalog;
    // A legacy engine carries rail words exactly where its declaration states a language with an agent part as data:
    // the legacy part of the shipped engines that state one. The library carries none, its packages' engines included.
    const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData?.agent);
    expect(stating.length).toBeGreaterThan(0);
    expect(served.engines.filter(({ agentRail }) => agentRail !== null).map(({ id }) => id)).toEqual(
      stating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
    );
    expect(LIBRARY_CATALOG.engines.every(({ agentRail }) => agentRail === null)).toBe(true);
    const withoutRail = { ...served, engines: served.engines.map((engine) => ({ ...engine, agentRail: null })) };
    expect(canonicalJsonText(LIBRARY_CATALOG, "library catalog")).toBe(canonicalJsonText(withoutRail, "served"));
    expect(LIBRARY_CATALOG.engines.map(({ id }) => id)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(LIBRARY_CATALOG.unavailable).toEqual([]);
  });

  test("the library's catalog holds the listed packages' engines as declared data, equal to a server bundling the same packages", async () => {
    const pkg: SessionPackage = {
      name: "@acme/provider-listed",
      engine: "acmelisted",
      edit: (engine) => {
        (engine as Record<string, unknown>).displayName = "Acme Listed";
      },
    };
    const providers = join(scratch, "providers");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    writeLock(providers, [lockEntryOf(providers, fixture)]);
    const answer = await bootAdmission(
      { bundled: providers, operator: null },
      PROVIDER_IMPORT_DEADLINE_MS,
      STUDIO_GRANT_REGISTER,
      MODULE_MCP_TOOLS,
    );
    if (!answer.read) throw new Error(answer.refusal.sentence);
    expect(answer.refused).toEqual([]);

    // The server bundling the package: its catalog as GET /api/engines answers it, without the agent rail's words.
    forgetServerCatalog();
    installServerCatalog(composeServerCatalog(answer.admitted, answer.refused, STUDIO_GRANT_REGISTER));
    const served = servedClientCatalog().catalog;
    const withoutRail = { ...served, engines: served.engines.map((engine) => ({ ...engine, agentRail: null })) };

    // The library: the package's engines composed by the stage step, written as its data module and read back as data.
    const dataModule = join(scratch, "library-package-engines.mjs");
    writeFileSync(
      dataModule,
      libraryPackageEnginesText(libraryPackageEnginesOf(answer.admitted, STUDIO_GRANT_REGISTER)),
    );
    const { LIBRARY_PACKAGE_ENGINES } = (await import(pathToFileURL(dataModule).href)) as {
      LIBRARY_PACKAGE_ENGINES: readonly ClientEngine[];
    };
    const library = libraryCatalogOf(LIBRARY_PACKAGE_ENGINES);

    expect(canonicalJsonText(library, "library catalog")).toBe(canonicalJsonText(withoutRail, "served"));
    expect(library.engines.map(({ id }) => id)).toEqual([...SHIPPED_DATABASE_TYPES, "acmelisted"]);
    expect(JSON.stringify(library.engines.at(-1)?.client)).toContain('"Acme Listed"');
    expect(Object.isFrozen(library.engines)).toBe(true);
    expect(library.unavailable).toEqual([]);
  });

  test("only src/workspace and src/exports import the library's catalog", () => {
    const importers = sourceFiles().filter((file) => valueImportsOf(file).includes("src/workspace/library-catalog.ts"));
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((file) => !file.startsWith("src/workspace/") && !file.startsWith("src/exports/"))).toEqual(
      [],
    );
  });
});
