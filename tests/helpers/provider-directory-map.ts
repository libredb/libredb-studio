import { readdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseType } from "@/lib/types";

/**
 * The provider directories that serve more than one type-id, with the files each type-id reads.
 *
 * CLAUDE.md's layout is one type-id per file or per directory, and two censuses lean on it: the container path shape
 * census attributes a caller file to the type-id its name or directory names, and the connection dialog's field
 * census reads a type's whole directory as that type's source. A directory that serves two type-ids breaks both, so
 * its split is DECLARED here, once, for both censuses, rather than inferred twice: a file name prefix marks the
 * type-id whose file it is, and the unprefixed files every type-id of the directory reads are listed as shared.
 * `tests/unit/helpers/provider-directory-map.test.ts` holds the table equal to the directory on disk, so a new file is
 * claimed the day it lands.
 *
 * `sql/search/` serves two type-ids, `elasticsearch` and `opensearch`: its connection layer is both, and a per-engine
 * contract module named after its type-id (`elasticsearch-*`, `opensearch-*`) is that type-id's.
 */
export interface ProviderDirectoryEntry {
  /** A file name prefix and the one type-id whose files it marks. */
  readonly byPrefix: Readonly<Record<string, DatabaseType>>;
  /** The unprefixed files every type-id of the directory reads, by file name. */
  readonly shared: readonly string[];
}

/** Where provider directories live, which the table's keys are relative to. */
export const PROVIDERS_ROOT = path.resolve(import.meta.dir, "../../src/lib/db/providers");

export const PROVIDER_DIRECTORY_MAP: Readonly<Record<string, ProviderDirectoryEntry>> = Object.freeze({
  "sql/search": Object.freeze({
    byPrefix: Object.freeze({
      "elasticsearch-": "elasticsearch",
      "opensearch-": "opensearch",
    }),
    shared: Object.freeze(["http-transport.ts", "index.ts", "introspect.ts", "transport.ts"]),
  }),
});

/** The table's key for a directory, or undefined for a directory outside the providers root or not in the table. */
function entryKey(directory: string): string | undefined {
  const key = path.relative(PROVIDERS_ROOT, directory).split(path.sep).join("/");
  return Object.hasOwn(PROVIDER_DIRECTORY_MAP, key) ? key : undefined;
}

/** Every type-id a directory entry serves, once each, in the order its prefixes first name it. */
function typeIdsOf(entry: ProviderDirectoryEntry): DatabaseType[] {
  return [...new Set(Object.values(entry.byPrefix))];
}

/**
 * The type-ids a provider file serves, or null when its directory serves one type-id and the table has no say.
 *
 * A file in a mapped directory that is neither prefixed nor declared shared throws, naming it: attributing it to
 * nobody would let its reads vanish from both censuses.
 */
export function typeIdsOfProviderFile(file: string): readonly DatabaseType[] | null {
  const key = entryKey(path.dirname(file));
  if (key === undefined) return null;
  const entry = PROVIDER_DIRECTORY_MAP[key];
  const name = path.basename(file);
  if (entry.shared.includes(name)) return typeIdsOf(entry);
  const prefix = Object.keys(entry.byPrefix).find((candidate) => name.startsWith(candidate));
  if (prefix === undefined) {
    throw new Error(`${key}/${name} is neither a prefixed nor a declared shared file of its directory`);
  }
  return [entry.byPrefix[prefix]];
}

/**
 * The absolute paths of the `.ts` files in `directory` that `type` reads: its prefixed files and the shared ones.
 * Null for a directory the table does not map, which the caller reads whole; a type the directory does not serve
 * throws, naming both.
 */
export function providerDirectoryFiles(directory: string, type: DatabaseType): readonly string[] | null {
  const key = entryKey(directory);
  if (key === undefined) return null;
  if (!typeIdsOf(PROVIDER_DIRECTORY_MAP[key]).includes(type)) throw new Error(`${key} serves no ${type} files`);
  return readdirSync(directory)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => path.join(directory, name))
    .filter((file) => typeIdsOfProviderFile(file)?.includes(type));
}
