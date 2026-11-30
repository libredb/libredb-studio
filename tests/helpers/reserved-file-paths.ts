/**
 * Studio's reserved paths taken under a scratch directory, for the tests of the local file core admits for a provider
 * package's engine before its open (`admittedFile` in src/lib/db/provider-files.ts; docs/providers/CONTRACT.md, clause
 * C-109): the storage location (`STORAGE_SQLITE_PATH`), the providers directory (`LIBREDB_PROVIDERS_DIR`) and the
 * bundled providers directory (`LIBREDB_BUNDLED_PROVIDERS_DIR`) are set to paths in it and taken again, and `restore`
 * sets each variable back and forgets them, so nothing reads or writes the checkout's or the owner's data directory.
 *
 * The scratch directory is named by its real path, since macOS's temporary directory is a link, so every reserved path
 * reaches the same step of the check on every platform. The one case that reads the filesystem's answer, a path through
 * a regular file, is `ENOTDIR` on POSIX and an absent path on Windows, where the connection is admitted: it is listed
 * only off Windows.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { forgetStorageLocation } from "@/lib/data-dir";
import {
  FILE_NAME_NOT_TEXT,
  NO_FILE_AFTER_SCHEME,
  NUL_IN_DATABASE_PATH,
  PATH_NOT_CHECKED,
  RESERVED_PROVIDERS_PATH,
  RESERVED_STORAGE_PATH,
} from "@/lib/db/provider-files";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { removeScratch, scratchDirectory } from "./provider-artifacts";

/** The variables the scratch sets, each read once per process until it is forgotten. */
const VARIABLES = ["STORAGE_SQLITE_PATH", "LIBREDB_PROVIDERS_DIR", "LIBREDB_BUNDLED_PROVIDERS_DIR"] as const;

/** The reserved paths of a scratch taken by `takeReservedScratch`. */
export interface ReservedScratch {
  /** The scratch directory, by its real path. */
  readonly directory: string;
  /** Studio's storage database. */
  readonly storageFile: string;
  /** The providers directory. */
  readonly providersDirectory: string;
  /** The bundled providers directory. */
  readonly bundledDirectory: string;
  /** A regular file in the scratch, which no reserved check reserves. */
  readonly plainFile: string;
  /** Sets each variable back, forgets the locations, and removes the scratch, but not a providers directory given. */
  restore(): void;
}

/**
 * Takes Studio's storage location and both providers directories under a new scratch directory named by `prefix`, the
 * providers directory being `providers` where a case admitted its packages from one already.
 */
export function takeReservedScratch(prefix: string, providers?: string): ReservedScratch {
  const directory = scratchDirectory(prefix);
  const saved = VARIABLES.map((name) => [name, process.env[name]] as const);
  const providersDirectory = providers ?? path.join(directory, "providers");
  const bundledDirectory = path.join(directory, "bundled");
  mkdirSync(providersDirectory, { recursive: true });
  mkdirSync(bundledDirectory, { recursive: true });
  const plainFile = path.join(directory, "plain-file");
  writeFileSync(plainFile, "");
  const storageFile = path.join(directory, "studio", "libredb-storage.db");
  process.env.STORAGE_SQLITE_PATH = storageFile;
  process.env.LIBREDB_PROVIDERS_DIR = providersDirectory;
  process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundledDirectory;
  forgetStorageLocation();
  forgetProvidersDirectory();
  return {
    directory,
    storageFile,
    providersDirectory,
    bundledDirectory,
    plainFile,
    restore() {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      forgetStorageLocation();
      forgetProvidersDirectory();
      removeScratch(directory);
    },
  };
}

/** A connection's fields a reserved case posts, the sentence core refuses them with, and the case's label. */
export interface ReservedFileCase {
  readonly label: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly sentence: string;
}

/**
 * Each of core's refusals of a local file, on an engine whose declaration accepts a connection string: Studio's storage
 * file, a file in the providers directory, its lock, a file in the bundled providers directory, a NUL byte, a name
 * that is not text, a connection string that names no file after its scheme, and, off Windows, a path through a regular
 * file, whose components hold a marker generated at run time.
 */
export function reservedFileCases(scratch: ReservedScratch): readonly ReservedFileCase[] {
  return [
    { label: "the storage file", fields: { database: scratch.storageFile }, sentence: RESERVED_STORAGE_PATH },
    {
      label: "a file in the providers directory",
      fields: { database: path.join(scratch.providersDirectory, "acme", "1.0.0", "index.mjs") },
      sentence: RESERVED_PROVIDERS_PATH,
    },
    {
      label: "the providers lock",
      fields: { database: path.join(scratch.providersDirectory, LOCK_FILE_NAME) },
      sentence: RESERVED_PROVIDERS_PATH,
    },
    {
      label: "a file in the bundled providers directory",
      fields: { database: path.join(scratch.bundledDirectory, "acme.db") },
      sentence: RESERVED_PROVIDERS_PATH,
    },
    { label: "a NUL byte", fields: { database: "acme\0.db" }, sentence: NUL_IN_DATABASE_PATH },
    { label: "a name that is not text", fields: { database: 5 }, sentence: FILE_NAME_NOT_TEXT },
    { label: "no file after the scheme", fields: { connectionString: "file:" }, sentence: NO_FILE_AFTER_SCHEME },
    ...(process.platform === "win32"
      ? []
      : [
          {
            label: "a path through a regular file",
            fields: { database: path.join(scratch.plainFile, randomUUID(), "acme.db") },
            sentence: `${PATH_NOT_CHECKED}: ENOTDIR`,
          },
        ]),
  ];
}
