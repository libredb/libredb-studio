/**
 * The reserved engine ids: the engine ids each LibreDB provider package had in the published provider catalog, by
 * package, `distribution/reserved-engines.json` (`RESERVED_ENGINES`). The lock command refuses a package that serves one
 * of them under another name until the operator hands it over, and the server names such a package at its start
 * (src/lib/provider-host/reserved-engines.ts, the one reader).
 *
 * What it reads: the catalog package `@libredb/provider-catalog`, which the root package.json pins exactly among its
 * development dependencies, so a checkout writes and checks the file without the network, and the root lockfile holds
 * the package's integrity. Its `catalog.json` goes through the installer's own reader (`readProviderCatalog`,
 * src/lib/provider-install/catalog.ts), and a catalog that reader refuses is an error naming the first refusal.
 *
 * What it holds (`reservedEnginesText`): `catalog`, the version it was written from, `prefix`, what every package's npm
 * name begins with, and `packages`, for each package by the rest of its name the engine ids of all its versions
 * together, a withdrawn version's too, since a connection saved with it names its engine still. Names and ids are in
 * code unit order, so the same catalog always gives the same bytes. No package's whole name stands in it: the server
 * imports the file, and the build output check (scripts/check-build-output.ts) takes a whole name in the Next.js build
 * for a package that passed through it.
 *
 * The command line is `--write` alone (`bun run engines:reserved`), which writes the file where its text differs; any
 * other command line prints the usage and answers 2. tests/unit/reserved-engines.test.ts holds the committed file to the
 * installed catalog and to the bundled set.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ProviderCatalog, readProviderCatalog } from "../src/lib/provider-install/catalog";
import { CATALOG_PACKAGE } from "../src/lib/provider-install/package-rules";

/** The file, relative to the repository's root. */
export const RESERVED_ENGINES = "distribution/reserved-engines.json";

/** What every provider package's npm name begins with: the catalog's reader takes no other name. */
const PACKAGE_PREFIX = "@libredb/provider-";

const USAGE = "Usage: bun run engines:reserved, which runs bun scripts/reserved-engines.ts --write";

/** A catalog and the version of the package that holds it. */
export interface VersionedCatalog {
  readonly version: string;
  readonly catalog: ProviderCatalog;
}

/**
 * The catalog of the catalog package at `directory`, the installed one.
 *
 * @throws {Error} Naming the package's version and the first refusal's rule and pointer, for a catalog Studio's reader
 *   refuses.
 */
export function installedCatalog(
  directory: string = path.dirname(fileURLToPath(import.meta.resolve("@libredb/provider-catalog/package.json"))),
): VersionedCatalog {
  const { version } = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as { version: string };
  const catalog = readProviderCatalog(readFileSync(path.join(directory, "catalog.json")));
  if (Array.isArray(catalog)) {
    const [first] = catalog;
    throw new Error(
      `${CATALOG_PACKAGE} ${version} holds a catalog Studio does not read: ${first?.rule} at ${first?.pointer}`,
    );
  }
  return { version, catalog: catalog as ProviderCatalog };
}

/** The file's text for a catalog: two-space JSON and a final newline. */
export function reservedEnginesText({ version, catalog }: VersionedCatalog): string {
  const packages = Object.keys(catalog.packages)
    .sort()
    .map((name) => {
      const versions = Object.values(catalog.packages[name] ?? {});
      return [name.slice(PACKAGE_PREFIX.length), [...new Set(versions.flatMap(({ engines }) => engines))].sort()];
    });
  const file = { catalog: version, prefix: PACKAGE_PREFIX, packages: Object.fromEntries(packages) };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Where the command line's lines go. */
export interface ReservedEnginesIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** The command line over the repository at `root`; returns the exit code. */
export function main(argv: readonly string[], root: string, io: ReservedEnginesIo): number {
  if (argv.length !== 1 || argv[0] !== "--write") {
    io.error(USAGE);
    return 2;
  }
  const text = reservedEnginesText(installedCatalog());
  const file = path.join(root, RESERVED_ENGINES);
  if (readFileSync(file, "utf8") === text) {
    io.log(`${RESERVED_ENGINES} is current`);
    return 0;
  }
  writeFileSync(file, text);
  io.log(`wrote ${RESERVED_ENGINES}`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), path.resolve(import.meta.dir, ".."), {
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  });
}
