/**
 * The declared table of provider directories that serve more than one type-id.
 *
 * Two censuses read it: the container path shape census attributes a caller file to its type-id through it, and the
 * connection dialog's field census reads each type's own files through it. A table that missed a file would let a
 * new module's reads go to no type-id, and one that named a deleted file would read nothing, so both are held here
 * against the directory as it is on disk. The cases of a prefixed, a shared and an undeclared file read the table's
 * first directory as it is on disk, so they name no engine and hold while any directory is mapped.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseType } from "@/lib/types";
import {
  PROVIDER_DIRECTORY_MAP,
  PROVIDERS_ROOT,
  providerDirectoryFiles,
  typeIdsOfProviderFile,
} from "../../helpers/provider-directory-map";

const SEARCH = path.join(PROVIDERS_ROOT, "sql/search");

/** The table's first directory: its key, its absolute path, its entry, its type-ids and its `.ts` files on disk. */
function firstDirectory() {
  const first = Object.entries(PROVIDER_DIRECTORY_MAP)[0];
  if (first === undefined)
    throw new Error("PROVIDER_DIRECTORY_MAP maps no directory, so these cases have none to read");
  const [key, entry] = first;
  const directory = path.join(PROVIDERS_ROOT, key);
  const files = readdirSync(directory).filter((name) => name.endsWith(".ts"));
  const types = [...new Set(Object.values(entry.byPrefix))];
  return { key, directory, entry, files, types };
}

/** The first of `files` that `prefix` selects. */
function prefixedFile(files: readonly string[], prefix: string): string {
  const found = files.find((name) => name.startsWith(prefix));
  if (found === undefined) throw new Error(`no file starts with ${prefix}`);
  return found;
}

describe("PROVIDER_DIRECTORY_MAP", () => {
  for (const [directory, entry] of Object.entries(PROVIDER_DIRECTORY_MAP)) {
    const onDisk = readdirSync(path.join(PROVIDERS_ROOT, directory)).filter((name) => name.endsWith(".ts"));

    test(`${directory}: every file on disk is a prefixed file or a declared shared file`, () => {
      const prefixes = Object.keys(entry.byPrefix);
      const unclaimed = onDisk.filter(
        (name) => !entry.shared.includes(name) && !prefixes.some((prefix) => name.startsWith(prefix)),
      );
      expect(unclaimed).toEqual([]);
    });

    test(`${directory}: every declared shared file exists, and every prefix selects a file`, () => {
      expect(entry.shared.filter((name) => !onDisk.includes(name))).toEqual([]);
      for (const prefix of Object.keys(entry.byPrefix)) {
        expect(onDisk.some((name) => name.startsWith(prefix))).toBe(true);
      }
    });
  }
});

describe("typeIdsOfProviderFile", () => {
  test("a prefixed file serves the one type-id its prefix names", () => {
    const { directory, entry, files } = firstDirectory();
    for (const [prefix, type] of Object.entries(entry.byPrefix)) {
      expect(typeIdsOfProviderFile(path.join(directory, prefixedFile(files, prefix)))).toEqual([type]);
    }
  });

  test("a per-engine contract module is named after its type-id and serves that one type-id", () => {
    const { directory, entry, files } = firstDirectory();
    const named = Object.entries(entry.byPrefix).filter(([prefix, type]) => prefix === `${type}-`);
    expect(named.length).toBeGreaterThan(0);
    for (const [prefix, type] of named) {
      expect(typeIdsOfProviderFile(path.join(directory, prefixedFile(files, prefix)))).toEqual([type]);
    }
  });

  test("a search contract module serves the one type-id it is named after", () => {
    expect(typeIdsOfProviderFile(path.join(SEARCH, "elasticsearch-engine-facets.ts"))).toEqual(["elasticsearch"]);
    expect(typeIdsOfProviderFile(path.join(SEARCH, "opensearch-engine-facets.ts"))).toEqual(["opensearch"]);
    expect(typeIdsOfProviderFile(path.join(SEARCH, "transport.ts"))).toEqual(["elasticsearch", "opensearch"]);
  });

  test("a shared file serves every type-id of its directory", () => {
    const { directory, entry, types } = firstDirectory();
    expect(types.length).toBeGreaterThan(1);
    for (const shared of entry.shared) expect(typeIdsOfProviderFile(path.join(directory, shared))).toEqual(types);
  });

  test("a file in a directory that serves one type-id is not the table's to answer", () => {
    expect(typeIdsOfProviderFile(path.join(PROVIDERS_ROOT, "sql/trino/objects.ts"))).toBeNull();
    expect(typeIdsOfProviderFile(path.join(PROVIDERS_ROOT, "sql/mssql.ts"))).toBeNull();
  });

  test("a file the table does not declare is refused by name, never attributed to nobody", () => {
    const { key, directory } = firstDirectory();
    expect(() => typeIdsOfProviderFile(path.join(directory, "acmeplanted.ts"))).toThrow(
      `${key}/acmeplanted.ts is neither a prefixed nor a declared shared file of its directory`,
    );
  });
});

/** A type-id no engine of Studio's has, for the cases about a directory or a type the table does not hold. */
const PLANTED_TYPE = "acmeplanted" as DatabaseType;

describe("providerDirectoryFiles", () => {
  test("each type reads its prefixed files and the shared files, never the other type's", () => {
    const { directory, entry, files, types } = firstDirectory();
    for (const type of types) {
      const read = providerDirectoryFiles(directory, type);
      for (const [prefix, owner] of Object.entries(entry.byPrefix)) {
        const file = path.join(directory, prefixedFile(files, prefix));
        if (owner === type) expect(read).toContain(file);
        else expect(read).not.toContain(file);
      }
      for (const shared of entry.shared) expect(read).toContain(path.join(directory, shared));
    }
  });

  test("a directory the table does not map answers null", () => {
    expect(providerDirectoryFiles(path.join(PROVIDERS_ROOT, "acme/planted"), PLANTED_TYPE)).toBeNull();
  });

  test("a type the directory does not serve is refused by name", () => {
    const { key, directory } = firstDirectory();
    expect(() => providerDirectoryFiles(directory, PLANTED_TYPE)).toThrow(`${key} serves no acmeplanted files`);
  });
});
