import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as dataDir from "@/lib/data-dir";
import { BOOTSTRAP_FILE_NAME, forgetStorageLocation, LINKS_FOLLOWED_LIMIT, storageLocation } from "@/lib/data-dir";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import {
  admittedFile,
  admittedFileConnection,
  admittedHostPathConnection,
  admittedHostPaths,
  FILE_NAME_NOT_TEXT,
  NO_FILE_AFTER_SCHEME,
  NUL_IN_DATABASE_PATH,
  PATH_NOT_CHECKED,
  RESERVED_PROVIDERS_PATH,
  RESERVED_STATE_DIRECTORY_PATH,
  packageStateDirectory,
  RESERVED_STORAGE_PATH,
  stateDirectoryRoot,
} from "@/lib/db/provider-files";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import type { OpcuaConnection } from "@/lib/db/providers/industrial/opcua/connection";
import type { DatabaseConnection } from "@/lib/db/types";
import { holdsSecretForm, secretForms } from "@/lib/db/utils/server-text";
import { logger } from "@/lib/logger";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import {
  ADMITTED_FILE,
  ADMITTED_HOST_PATHS,
  type DatabaseType,
  TUNNEL_FAR_END,
  type WithAdmittedFile,
  type WithAdmittedHostPaths,
} from "@/lib/types";
import { CENSUS_CONNECTION, censusConnection } from "../../../helpers/census-connection";
import { LEGACY_STAND_IN } from "../../../helpers/fake-legacy-provider";
import { legacyRegisterTable } from "../../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  withCatalog,
  withEngineRecord,
  withStateDirectory,
} from "../../../helpers/package-catalog";

const opensLocalFile = legacyRegisterTable("opensLocalFile");
const hostPathFields = legacyRegisterTable("hostPathFields");

/**
 * Core decides the file a SQLite, DuckDB or LibreDB connection opens, and the root of a state directory an engine
 * declares, before the provider is built (FND-2 slice 3, the provider plugins design section 0.1):
 * `admittedFileConnection` and `stateDirectoryRoot` in `src/lib/db/provider-files.ts`. Each test here runs against a storage location under its own scratch directory, taken
 * again in `beforeAll`, so no file of this checkout is reserved or created.
 *
 * A connection string that names the file is read on the legacy stand-in (tests/helpers/fake-legacy-provider.ts), whose
 * record accepts a connection string, crafted to open a local file (`FILED`) inside `withCatalog`, case by case:
 * outside it the same engine is Studio's own record, an engine that opens no local file. No case builds a provider on
 * it; every refusal comes before the build.
 */
const FILE_TYPES = ["duckdb", "libredb"] as const satisfies readonly DatabaseType[];

/** The legacy stand-in, read under `FILED` as an engine granted a local file that accepts a connection string. */
const STAND_IN = LEGACY_STAND_IN.type;

/** Studio's catalog with the stand-in's record crafted to open a local file, its other grants its own. */
const FILED = craftedCatalog({ [STAND_IN]: { opensLocalFile: true } });

const originalStoragePath = process.env.STORAGE_SQLITE_PATH;
const originalDirectory = process.cwd();
let scratch: string;
let info: ReturnType<typeof spyOn>;

beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "libredb-provider-files-")));
  process.env.STORAGE_SQLITE_PATH = path.join(scratch, "studio", "libredb-storage.db");
  forgetStorageLocation();
});

beforeEach(() => {
  info = spyOn(logger, "info").mockImplementation(() => {});
});

afterEach(() => {
  info.mockRestore();
  process.chdir(originalDirectory);
});

afterAll(() => {
  if (originalStoragePath === undefined) delete process.env.STORAGE_SQLITE_PATH;
  else process.env.STORAGE_SQLITE_PATH = originalStoragePath;
  forgetStorageLocation();
  fs.rmSync(scratch, { recursive: true, force: true });
});

/**
 * A connection of `type` holding `fields`: core's members, and the fields an engine declares for itself, which no core
 * type names (OPC UA's client identity paths among them, typed through its provider's own connection type).
 */
function connection(type: DatabaseType, fields: Partial<OpcuaConnection> = {}): DatabaseConnection {
  return { id: `files-${type}`, name: `files ${type}`, type, createdAt: new Date(0), ...fields } as DatabaseConnection;
}

const admitted = (value: DatabaseConnection): string | undefined => (value as WithAdmittedFile)[ADMITTED_FILE];

/** The refusal `admittedFileConnection` throws for `value`, settled into a value before it is asserted on. */
function refusalOf(value: DatabaseConnection): unknown {
  try {
    admittedFileConnection(value);
    return null;
  } catch (error) {
    return error;
  }
}

describe("core decides the file a local-file connection opens (FND-2 slice 3)", () => {
  test("a postgres connection, and any engine whose legacy register row opens no local file, comes back as the same object", () => {
    const postgres = connection("postgres", { database: "app.db", connectionString: "file:app.db" });
    expect(admittedFileConnection(postgres)).toBe(postgres);
    for (const type of Object.keys(opensLocalFile) as DatabaseType[]) {
      if (opensLocalFile[type]) continue;
      const other = connection(type, { database: "app.db" });
      expect(admittedFileConnection(other)).toBe(other);
    }
  });

  test.each(FILE_TYPES)(
    "%s with a relative database is admitted as that path resolved against the working directory, and its database is unchanged",
    (type) => {
      process.chdir(scratch);
      const record = connection(type, { database: "user/app.db" });
      const copy = admittedFileConnection(record);
      expect(copy).not.toBe(record);
      expect(admitted(copy)).toBe(path.join(scratch, "user", "app.db"));
      expect(copy.database).toBe("user/app.db");
      expect(admitted(record)).toBeUndefined();
      const climbing = admittedFileConnection(connection(type, { database: "user/../../app.db" }));
      expect(admitted(climbing)).toBe(path.resolve("user/../../app.db"));
    },
  );

  test("a connection string names the file before database, with a leading file: removed, and DuckDB and LibreDB read database", async () => {
    await withCatalog(FILED, () => {
      const viaScheme = admittedFileConnection(
        connection(STAND_IN, { database: "ignored.db", connectionString: `file:${path.join(scratch, "a.db")}` }),
      );
      expect(admitted(viaScheme)).toBe(path.join(scratch, "a.db"));
      expect(viaScheme.connectionString).toBe(`file:${path.join(scratch, "a.db")}`);
      const plain = admittedFileConnection(
        connection(STAND_IN, { database: "ignored.db", connectionString: path.join(scratch, "b.db") }),
      );
      expect(admitted(plain)).toBe(path.join(scratch, "b.db"));
      const emptyString = admittedFileConnection(
        connection(STAND_IN, { database: path.join(scratch, "c.db"), connectionString: "" }),
      );
      expect(admitted(emptyString)).toBe(path.join(scratch, "c.db"));
    });
    for (const type of ["duckdb", "libredb"] as const) {
      const record = connection(type, {
        database: path.join(scratch, `${type}.db`),
        connectionString: path.join(scratch, "other.db"),
      });
      expect(admitted(admittedFileConnection(record))).toBe(path.join(scratch, `${type}.db`));
    }
  });

  test("exactly :memory: is admitted as :memory:, and :MEMORY: and a padded :memory: are paths", async () => {
    process.chdir(scratch);
    await withCatalog(FILED, () => {
      expect(admitted(admittedFileConnection(connection(STAND_IN, { database: ":memory:" })))).toBe(":memory:");
      expect(admitted(admittedFileConnection(connection(STAND_IN, { connectionString: "file::memory:" })))).toBe(
        ":memory:",
      );
      expect(admitted(admittedFileConnection(connection(STAND_IN, { database: ":MEMORY:" })))).toBe(
        path.join(scratch, ":MEMORY:"),
      );
    });
    expect(admitted(admittedFileConnection(connection("duckdb", { database: ":memory:" })))).toBe(":memory:");
    expect(admitted(admittedFileConnection(connection("duckdb", { database: " :memory: " })))).toBe(
      path.join(scratch, " :memory: "),
    );
  });

  test("an absent or empty name is admitted without a file, a caller's own removed", () => {
    for (const type of FILE_TYPES) {
      const bare = connection(type);
      expect(admittedFileConnection(bare)).toBe(bare);
      const marked = { ...connection(type, { database: "" }), [ADMITTED_FILE]: "/caller/chose.db" };
      const copy = admittedFileConnection(marked);
      expect(admitted(copy)).toBeUndefined();
      expect(ADMITTED_FILE in copy).toBe(false);
      expect(admitted(marked)).toBe("/caller/chose.db");
    }
  });

  test("a connection string that names no file after file: is refused by name when the provider is built, with or without a database", async () => {
    await withCatalog(FILED, async () => {
      for (const fields of [{ connectionString: "file:" }, { connectionString: "file:", database: "x.db" }]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
        const refused = await createDatabaseProvider(connection(STAND_IN, fields)).then(
          () => null,
          (error: unknown) => error,
        );
        expect(refused).toBeInstanceOf(DatabaseConfigError);
        expect((refused as DatabaseConfigError).message).toBe(NO_FILE_AFTER_SCHEME);
        expect((refused as DatabaseConfigError).provider).toBe(STAND_IN);
      }
    });
  });

  test("the refusal of a connection string that is file: holds no form of that connection string", () => {
    expect(holdsSecretForm(NO_FILE_AFTER_SCHEME, secretForms(["file:"]))).toBe(false);
  });

  test("a name that is not text is refused by name", async () => {
    for (const type of FILE_TYPES) {
      const refused = refusalOf(connection(type, { database: 5 as unknown as string }));
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as DatabaseConfigError).message).toBe(FILE_NAME_NOT_TEXT);
      expect((refused as DatabaseConfigError).provider).toBe(type);
    }
    await withCatalog(FILED, () => {
      const refused = refusalOf(connection(STAND_IN, { connectionString: { file: "x" } as unknown as string }));
      expect((refused as DatabaseConfigError).message).toBe(FILE_NAME_NOT_TEXT);
    });
  });

  test("a NUL byte is refused by name with today's SQLite and DuckDB sentence, which LibreDB now shares", async () => {
    for (const type of FILE_TYPES) {
      const refused = refusalOf(connection(type, { database: "a\0b.db" }));
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as DatabaseConfigError).message).toBe(NUL_IN_DATABASE_PATH);
      expect((refused as DatabaseConfigError).provider).toBe(type);
    }
    await withCatalog(FILED, () => {
      const viaString = refusalOf(connection(STAND_IN, { connectionString: "file:a\0b.db" }));
      expect((viaString as DatabaseConfigError).message).toBe(NUL_IN_DATABASE_PATH);
    });
  });

  test("one of Studio's own files is refused by name with the reserved sentence and the connection's own type", () => {
    for (const type of FILE_TYPES) {
      const refused = refusalOf(connection(type, { database: storageLocation().storageFile }));
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as DatabaseConfigError).message).toBe(RESERVED_STORAGE_PATH);
      expect((refused as DatabaseConfigError).provider).toBe(type);
    }
  });

  /**
   * A path the reserved check cannot read: the filesystem answers something other than "no such file" while the check
   * resolves it. Each case is built through createDatabaseProvider, as every route builds, and is refused by name with
   * the filesystem's own reason and the original error as its cause. Each row names the platforms where the
   * filesystem gives that answer, and is skipped elsewhere.
   */
  const onWindows = process.platform === "win32";
  const unreadable: [string, string, boolean, () => string][] = [
    [
      // POSIX reports a path through a regular file as ENOTDIR; Windows reports it as absent (ENOENT), which the check
      // reads as a file that does not exist yet, so it admits the connection (measured in samples.test.ts, "a target
      // through a regular file is refused as target-unreadable on POSIX and admitted on Windows").
      "a path that runs through a regular file (POSIX)",
      "ENOTDIR",
      onWindows,
      () => {
        const plain = path.join(scratch, "plain-file");
        fs.writeFileSync(plain, "");
        return path.join(plain, "x.db");
      },
    ],
    [
      // Windows makes a symbolic link only with a privilege the runner may lack.
      "a symbolic link loop (POSIX)",
      "ELOOP",
      onWindows,
      () => {
        const loop = path.join(scratch, "loop-a");
        fs.rmSync(loop, { force: true });
        fs.rmSync(path.join(scratch, "loop-b"), { force: true });
        fs.symlinkSync(path.join(scratch, "loop-b"), loop);
        fs.symlinkSync(loop, path.join(scratch, "loop-b"));
        return path.join(loop, "x.db");
      },
    ],
    [
      // Windows has no search permission bit, and root searches every directory.
      "a path under a directory the server cannot search (POSIX, not root)",
      "EACCES",
      onWindows || process.getuid?.() === 0,
      () => {
        const locked = path.join(scratch, "locked");
        fs.mkdirSync(locked, { recursive: true });
        fs.chmodSync(locked, 0o000);
        return path.join(locked, "x.db");
      },
    ],
  ];

  for (const [label, code, skip, make] of unreadable) {
    test.skipIf(skip)(
      `${label} (${code}) is refused by name when the provider is built, naming the connection's type and the filesystem's reason`,
      async () => {
        const database = make();
        try {
          for (const type of FILE_TYPES) {
            // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
            const refused = await createDatabaseProvider(connection(type, { database })).then(
              () => null,
              (error: unknown) => error,
            );
            expect(refused).toBeInstanceOf(DatabaseConfigError);
            const error = refused as DatabaseConfigError;
            expect(error.provider).toBe(type);
            expect(error.message.startsWith(`${PATH_NOT_CHECKED}: ${code}: `)).toBe(true);
            expect((error.cause as NodeJS.ErrnoException).code).toBe(code);
          }
        } finally {
          if (code === "EACCES") fs.chmodSync(path.join(scratch, "locked"), 0o700);
        }
      },
    );
  }

  /**
   * A path whose resolution follows more than `LINKS_FOLLOWED_LIMIT` links is one the check cannot read. The real-path
   * read of every path under the chain's directory answers "no such file" here, so the check follows each link itself
   * and the kernel's own link limit never decides.
   */
  // Windows makes a symbolic link only with a privilege the runner may lack (the rows above).
  test.skipIf(onWindows)(
    "a path whose resolution follows more than LINKS_FOLLOWED_LIMIT links is refused by name with ELOOP when the provider is built, for every engine whose legacy register row opens a local file",
    async () => {
      const chain = path.join(scratch, "link-chain");
      fs.mkdirSync(chain);
      for (let i = 1; i <= LINKS_FOLLOWED_LIMIT + 1; i++)
        fs.symlinkSync(path.join(chain, `n${i + 1}`), path.join(chain, `n${i}`));
      const database = path.join(chain, "n1");
      const realpath = fs.realpathSync;
      const missing = spyOn(fs, "realpathSync").mockImplementation(((file: fs.PathLike, options?: unknown) => {
        if (String(file).startsWith(`${chain}${path.sep}`)) {
          throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${String(file)}'`), {
            code: "ENOENT",
          });
        }
        return realpath(file, options as fs.EncodingOption);
      }) as typeof fs.realpathSync);
      try {
        const marked = (Object.keys(opensLocalFile) as DatabaseType[]).filter((type) => opensLocalFile[type]);
        for (const type of marked) {
          // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
          const refused = await createDatabaseProvider(connection(type, { database })).then(
            () => null,
            (error: unknown) => error,
          );
          expect(refused).toBeInstanceOf(DatabaseConfigError);
          const error = refused as DatabaseConfigError;
          expect([type, error.provider]).toEqual([type, type]);
          expect(error.message).toBe(
            `${PATH_NOT_CHECKED}: ELOOP: more than ${LINKS_FOLLOWED_LIMIT} symbolic links followed while resolving '${database}'`,
          );
          expect((error.cause as NodeJS.ErrnoException).code).toBe("ELOOP");
        }
      } finally {
        missing.mockRestore();
      }
    },
  );

  // POSIX reports a path through a regular file as ENOTDIR; Windows reports it as absent (see the rows above).
  test.skipIf(onWindows)(
    "a filesystem error from reading Studio's own storage files is raised as it is, not as the connection's file (POSIX)",
    async () => {
      const plain = path.join(scratch, "storage-under-a-file");
      fs.writeFileSync(plain, "");
      process.env.STORAGE_SQLITE_PATH = path.join(plain, "libredb-storage.db");
      forgetStorageLocation();
      try {
        for (const type of FILE_TYPES) {
          // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
          const refused = await createDatabaseProvider(
            connection(type, { database: path.join(scratch, "valid.db") }),
          ).then(
            () => null,
            (error: unknown) => error,
          );
          expect([type, refused instanceof DatabaseConfigError]).toEqual([type, false]);
          expect([type, (refused as NodeJS.ErrnoException).code]).toEqual([type, "ENOTDIR"]);
        }
      } finally {
        process.env.STORAGE_SQLITE_PATH = path.join(scratch, "studio", "libredb-storage.db");
        forgetStorageLocation();
      }
    },
  );

  test("an error the reserved check raises without a filesystem error code is raised as it is", async () => {
    const fault = new TypeError("not a filesystem answer");
    const check = spyOn(dataDir, "reservedStorageCheck").mockImplementation(() => () => {
      throw fault;
    });
    try {
      await withCatalog(FILED, () => {
        expect(refusalOf(connection(STAND_IN, { database: path.join(scratch, "any.db") }))).toBe(fault);
      });
    } finally {
      check.mockRestore();
    }
  });

  test("a caller-set ADMITTED_FILE on a local-file connection is replaced by core's, other markers survive, and the record is never written", async () => {
    const farEnd = { host: "db.internal", port: 5432 };
    const record = Object.freeze({
      ...connection(STAND_IN, { database: path.join(scratch, "mine.db") }),
      [ADMITTED_FILE]: "/caller/chose.db",
      [TUNNEL_FAR_END]: farEnd,
    });
    const copy = await withCatalog(FILED, () => admittedFileConnection(record));
    expect(admitted(copy)).toBe(path.join(scratch, "mine.db"));
    expect((copy as { [TUNNEL_FAR_END]?: unknown })[TUNNEL_FAR_END]).toBe(farEnd);
    expect(admitted(record)).toBe("/caller/chose.db");
  });

  test("every engine whose legacy register row opens a local file, built by createDatabaseProvider from its census connection, holds an absolute admitted file, and no other engine holds one", async () => {
    const holders: string[] = [];
    for (const type of Object.keys(CENSUS_CONNECTION) as DatabaseType[]) {
      // oxlint-disable-next-line no-await-in-loop -- one build at a time, each read before the next.
      const provider = await createDatabaseProvider(censusConnection(type));
      const file = admitted(provider.config);
      if (file === undefined) continue;
      holders.push(type);
      expect(path.isAbsolute(file)).toBe(true);
    }
    const marked = (Object.keys(opensLocalFile) as DatabaseType[]).filter((type) => opensLocalFile[type]);
    expect(holders.sort()).toEqual(marked.sort());
  });
});

/**
 * OPC UA's `clientCertificatePath` and `clientPrivateKeyPath` (its legacy register row's host path fields) name files on Studio's own host that
 * the provider reads, so core admits them as it admits a local-file connection's database: resolved against the working
 * directory when the provider is built, refused by name when one names Studio's own storage files, and handed to the
 * provider under `ADMITTED_HOST_PATHS` (`admittedHostPathConnection` in `src/lib/db/provider-files.ts`).
 */
describe("core admits OPC UA's certificate and key paths like a database file", () => {
  const FIELDS = ["clientCertificatePath", "clientPrivateKeyPath"] as const;
  const hostPaths = (value: DatabaseConnection) => (value as WithAdmittedHostPaths)[ADMITTED_HOST_PATHS];
  const other = (field: (typeof FIELDS)[number]): (typeof FIELDS)[number] =>
    field === "clientCertificatePath" ? "clientPrivateKeyPath" : "clientCertificatePath";
  const onWindows = process.platform === "win32";

  /** What building `value` with createDatabaseProvider threw, settled into a value before it is asserted on. */
  async function buildRefusal(value: DatabaseConnection): Promise<unknown> {
    return createDatabaseProvider(value).then(
      () => null,
      (error: unknown) => error,
    );
  }

  test("either path naming one of Studio's own storage files is refused by name, with the field and the connection's type, before any provider is built", async () => {
    const { storageFile, dataDirectory } = storageLocation();
    const bootstrap = path.join(dataDirectory, BOOTSTRAP_FILE_NAME);
    const ownFiles = [storageFile, `${storageFile}-wal`, bootstrap, `${bootstrap}.bak`];
    for (const field of FIELDS) {
      for (const own of ownFiles) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
        const refused = await buildRefusal(
          connection("opcua", { [field]: own, [other(field)]: path.join(scratch, "scratch.pem") }),
        );
        expect([field, own, refused instanceof DatabaseConfigError]).toEqual([field, own, true]);
        expect((refused as DatabaseConfigError).message).toBe(`${field}: ${RESERVED_STORAGE_PATH}`);
        expect((refused as DatabaseConfigError).provider).toBe("opcua");
      }
    }
  });

  test("a relative path is resolved against the working directory when the provider is built, and the provider is handed the absolute path", async () => {
    process.chdir(scratch);
    const record = connection("opcua", { clientCertificatePath: "pki/c.pem", clientPrivateKeyPath: "pki/../k.pem" });
    const provider = await createDatabaseProvider(record);
    expect(hostPaths(provider.config)).toEqual({
      clientCertificatePath: path.join(scratch, "pki", "c.pem"),
      clientPrivateKeyPath: path.join(scratch, "k.pem"),
    });
    expect(Object.isFrozen(hostPaths(provider.config))).toBe(true);
    expect((provider.config as OpcuaConnection).clientCertificatePath).toBe("pki/c.pem");
    expect((provider.config as OpcuaConnection).clientPrivateKeyPath).toBe("pki/../k.pem");
    expect(hostPaths(record)).toBeUndefined();
  });

  test("an absent, null or empty path is not admitted, and the provider's pair rule still answers one without the other", async () => {
    for (const empty of [undefined, null, ""]) {
      const neither = admittedHostPathConnection(
        connection("opcua", { clientCertificatePath: empty, clientPrivateKeyPath: empty } as never),
      );
      expect([empty, hostPaths(neither)]).toEqual([empty, {}]);
      const one = admittedHostPathConnection(
        connection("opcua", {
          clientCertificatePath: path.join(scratch, "c.pem"),
          clientPrivateKeyPath: empty,
        } as never),
      );
      expect([empty, hostPaths(one)]).toEqual([empty, { clientCertificatePath: path.join(scratch, "c.pem") }]);
    }
    const provider = await createDatabaseProvider(
      connection("opcua", { host: "opc.tcp://127.0.0.1:1/", clientCertificatePath: path.join(scratch, "c.pem") }),
    );
    await expect(provider.connect()).rejects.toThrow(/supplied together or not at all/);
  });

  test("a path that is not text, or holds a NUL byte, is refused by name", async () => {
    for (const field of FIELDS) {
      for (const [value, message] of [
        [42, `Invalid ${field}: the file it names must be text`],
        [{ path: "c.pem" }, `Invalid ${field}: the file it names must be text`],
        [`${path.join(scratch, "c.pem")}\0.txt`, `Invalid ${field}: NUL bytes are not allowed`],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
        const refused = await buildRefusal(connection("opcua", { [field]: value } as never));
        expect([field, refused instanceof DatabaseConfigError]).toEqual([field, true]);
        expect((refused as DatabaseConfigError).message).toBe(message);
        expect((refused as DatabaseConfigError).provider).toBe("opcua");
      }
    }
  });

  // POSIX reports a path through a regular file as ENOTDIR; Windows reports it as absent (the rows above).
  test.skipIf(onWindows)(
    "a path the check cannot read is refused by name with the filesystem's reason (POSIX)",
    async () => {
      const plain = path.join(scratch, "plain-pem");
      fs.writeFileSync(plain, "");
      for (const field of FIELDS) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
        const refused = await buildRefusal(connection("opcua", { [field]: path.join(plain, "c.pem") }));
        expect([field, refused instanceof DatabaseConfigError]).toEqual([field, true]);
        const error = refused as DatabaseConfigError;
        expect(error.provider).toBe("opcua");
        expect(error.message.startsWith(`${field}: ${PATH_NOT_CHECKED}: ENOTDIR: `)).toBe(true);
        expect((error.cause as NodeJS.ErrnoException).code).toBe("ENOTDIR");
      }
    },
  );

  test("a caller-set ADMITTED_HOST_PATHS is replaced by core's, and an engine with no host path field comes back as the same object", () => {
    const farEnd = { host: "plc.internal", port: 4840 };
    const record = Object.freeze({
      ...connection("opcua", { clientCertificatePath: path.join(scratch, "c.pem") }),
      [ADMITTED_HOST_PATHS]: { clientCertificatePath: "/caller/chose.pem", clientPrivateKeyPath: "/caller/k.pem" },
      [TUNNEL_FAR_END]: farEnd,
    });
    const copy = admittedHostPathConnection(record);
    expect(hostPaths(copy)).toEqual({ clientCertificatePath: path.join(scratch, "c.pem") });
    expect((copy as { [TUNNEL_FAR_END]?: unknown })[TUNNEL_FAR_END]).toBe(farEnd);
    expect(hostPaths(record)).toEqual({
      clientCertificatePath: "/caller/chose.pem",
      clientPrivateKeyPath: "/caller/k.pem",
    });

    const postgres = connection("postgres", { clientCertificatePath: "/etc/c.pem" });
    expect(admittedHostPathConnection(postgres)).toBe(postgres);
    const marked = { ...postgres, [ADMITTED_HOST_PATHS]: { clientCertificatePath: "/caller/chose.pem" } };
    const unmarked = admittedHostPathConnection(marked);
    expect(unmarked).not.toBe(marked);
    expect(ADMITTED_HOST_PATHS in unmarked).toBe(false);
    expect(hostPaths(marked)).toEqual({ clientCertificatePath: "/caller/chose.pem" });
  });

  test("every host path field a served record's grant names is operator-only on that record, so only an operator's seed file or an embedder's own code names one", () => {
    const named = (Object.keys(hostPathFields) as DatabaseType[]).flatMap((type) => {
      const record = servedEngineRecord(type);
      return record.grants.hostPathFields.map((field) => [
        type,
        field,
        record.connection.operatorOnlyFields.includes(field),
      ]);
    });
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter(([, , operatorOnly]) => operatorOnly !== true)).toEqual([]);
  });

  test("every engine whose legacy register row names a host path field, built from its census connection with both paths set, holds absolute admitted paths, and no other engine holds any", async () => {
    const holders: string[] = [];
    for (const type of Object.keys(CENSUS_CONNECTION) as DatabaseType[]) {
      const census: OpcuaConnection = {
        ...censusConnection(type),
        clientCertificatePath: "census-c.pem",
        clientPrivateKeyPath: "census-k.pem",
      };
      // oxlint-disable-next-line no-await-in-loop -- one build at a time, each read before the next.
      const provider = await createDatabaseProvider(census);
      const admittedPaths = hostPaths(provider.config);
      if (admittedPaths === undefined) continue;
      holders.push(type);
      expect(Object.keys(admittedPaths).sort()).toEqual([...hostPathFields[type]].sort());
      for (const file of Object.values(admittedPaths))
        expect(typeof file === "string" && path.isAbsolute(file)).toBe(true);
    }
    const named = (Object.keys(hostPathFields) as DatabaseType[]).filter((type) => hostPathFields[type].length > 0);
    expect(holders.sort()).toEqual(named.sort());
    expect(named).toEqual(["opcua"]);
  });
});

/**
 * The host path admission over a record (`admittedHostPaths`), read in the legacy form, which names the connection's
 * type and the filesystem's message, and in the package form, which names no provider and the filesystem's error code
 * alone: one verdict either way, on the legacy stand-in crafted to name two host path fields of its own, names no core
 * type holds, as a package engine's are. A path through a regular
 * file is `ENOTDIR` on POSIX and absent on Windows, so that case runs off Windows only.
 */
describe("the host path admission over a record", () => {
  const FIELDS = ["acmeCertificatePath", "acmeKeyPath"] as const;
  const HOSTED = craftedCatalog({ [STAND_IN]: { hostPathFields: Object.freeze([...FIELDS]) } });
  const LEGACY_FORM = Object.freeze({ provider: STAND_IN, filesystemDetail: "message" } as const);
  const PACKAGE_FORM = Object.freeze({ provider: undefined, filesystemDetail: "code" } as const);

  test("the host path admission answers one verdict in the legacy form and in the package form", () => {
    const engine = HOSTED.engines.get(STAND_IN) as EngineRecord;
    const unhosted = servedEngineRecord(STAND_IN);
    const thrown = (fields: Record<string, unknown>, form: typeof LEGACY_FORM | typeof PACKAGE_FORM) => {
      try {
        admittedHostPaths(engine, connection(STAND_IN, fields), form);
      } catch (error) {
        return error as DatabaseConfigError;
      }
      throw new Error("expected a refusal");
    };

    // Admitted: the same frozen record of absolute paths in either form, an empty one where none is set, and none at
    // all for a record whose grant names no host path field.
    process.chdir(scratch);
    const both = { acmeCertificatePath: "pki/c.pem", acmeKeyPath: path.join(scratch, "k.pem") };
    for (const form of [LEGACY_FORM, PACKAGE_FORM]) {
      const admitted = admittedHostPaths(engine, connection(STAND_IN, both), form);
      expect(admitted).toEqual({
        acmeCertificatePath: path.join(scratch, "pki", "c.pem"),
        acmeKeyPath: path.join(scratch, "k.pem"),
      });
      expect(Object.isFrozen(admitted)).toBe(true);
      expect(admittedHostPaths(engine, connection(STAND_IN), form)).toEqual({});
      expect(admittedHostPaths(unhosted, connection(STAND_IN, both), form)).toBeNull();
    }

    // Refused: the same sentence in either form, naming the connection's type or no provider.
    const { storageFile } = storageLocation();
    for (const field of FIELDS) {
      for (const [value, sentence] of [
        [storageFile, `${field}: ${RESERVED_STORAGE_PATH}`],
        [42, `Invalid ${field}: the file it names must be text`],
        [`${path.join(scratch, "c.pem")}\0.txt`, `Invalid ${field}: NUL bytes are not allowed`],
      ] as const) {
        const legacy = thrown({ [field]: value }, LEGACY_FORM);
        const pkg = thrown({ [field]: value }, PACKAGE_FORM);
        expect([field, legacy.message, legacy.provider]).toEqual([field, sentence, STAND_IN]);
        expect([field, pkg.message, pkg.provider]).toEqual([field, sentence, undefined]);
      }
    }

    // A path the check cannot read: the filesystem's message and its cause in the legacy form, its code alone in the
    // package form, so the package's refusal never holds the path (POSIX: ENOTDIR).
    if (process.platform !== "win32") {
      const plain = path.join(scratch, "plain-host-path");
      fs.writeFileSync(plain, "");
      const through = path.join(plain, "c.pem");
      for (const field of FIELDS) {
        const legacy = thrown({ [field]: through }, LEGACY_FORM);
        expect(legacy.message.startsWith(`${field}: ${PATH_NOT_CHECKED}: ENOTDIR: `)).toBe(true);
        expect((legacy.cause as NodeJS.ErrnoException).code).toBe("ENOTDIR");
        const pkg = thrown({ [field]: through }, PACKAGE_FORM);
        expect(pkg.message).toBe(`${field}: ${PATH_NOT_CHECKED}: ENOTDIR`);
        expect(pkg.cause).toBeUndefined();
        expect(pkg.provider).toBeUndefined();
      }
    }
  });
});

/**
 * The root of a state directory an engine declares (`stateDirectoryRoot`), on a planted declaration: the root OPC UA's
 * PKI root resolved to before it was declared as its engine's state directory, with the same three outcomes and the same
 * sentence, built from the declared variable's name. The scratch is a drive path on the Windows leg, so the absolute case
 * is one there too.
 */
describe("core resolves a declared state directory's root", () => {
  const DECLARED = Object.freeze({ name: "acme-state", environment: "ACME_STATE_ROOT" });

  afterEach(() => {
    delete process.env[DECLARED.environment];
  });

  test("a declared state directory resolves as OPC UA's PKI root did", () => {
    const root = path.join(scratch, "pki");
    process.env[DECLARED.environment] = `  ${root}  `;
    expect(stateDirectoryRoot(DECLARED, STAND_IN)).toBe(root);

    for (const value of [undefined, "", "   "]) {
      if (value === undefined) delete process.env[DECLARED.environment];
      else process.env[DECLARED.environment] = value;
      const expected = path.join(storageLocation().dataDirectory, DECLARED.name);
      process.chdir(scratch);
      expect([value, stateDirectoryRoot(DECLARED, STAND_IN)]).toEqual([value, expected]);
      expect(expected).toBe(path.join(scratch, "studio", "acme-state"));
      // The resolver makes no directory.
      expect(fs.existsSync(expected)).toBe(false);
    }

    process.env[DECLARED.environment] = "relative/pki";
    let refused: unknown = null;
    try {
      stateDirectoryRoot(DECLARED, STAND_IN);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as DatabaseConfigError).message).toBe(
      "ACME_STATE_ROOT is an absolute path, and this one is relative: relative/pki. A relative path would " +
        "resolve against whatever directory the server happened to start in.",
    );
    expect((refused as DatabaseConfigError).provider).toBe(STAND_IN);
  });
});

/**
 * The providers directory (`LIBREDB_PROVIDERS_DIR`, src/lib/provider-host/providers-dir.ts) holds the packages Studio
 * may load and their lock, so no connection's file or host path names it, a path in it or its lock: each is refused by
 * name, after the storage check, before any provider is built.
 */
describe("core refuses a connection naming the providers directory", () => {
  const originalProviders = process.env.LIBREDB_PROVIDERS_DIR;
  const originalBundled = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;

  afterEach(() => {
    if (originalProviders === undefined) delete process.env.LIBREDB_PROVIDERS_DIR;
    else process.env.LIBREDB_PROVIDERS_DIR = originalProviders;
    if (originalBundled === undefined) delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    else process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = originalBundled;
    forgetProvidersDirectory();
  });

  test("a file or host path naming the bundled providers directory, a path in it or its lock is refused by name before any provider is built", async () => {
    const bundled = path.join(scratch, "bundled-reserved", "providers");
    const artifactFile = path.join(bundled, "acme-provider", "1.0.0", "dist", "index.mjs");
    fs.mkdirSync(path.dirname(artifactFile), { recursive: true });
    fs.writeFileSync(artifactFile, "export default {};\n");
    fs.writeFileSync(path.join(bundled, LOCK_FILE_NAME), "{}\n");
    delete process.env.LIBREDB_PROVIDERS_DIR;
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    forgetProvidersDirectory();
    const named = [bundled, artifactFile, path.join(bundled, "later.db"), path.join(bundled, LOCK_FILE_NAME)];

    const fileType = (Object.keys(opensLocalFile) as DatabaseType[]).find((type) => opensLocalFile[type]);
    const hostPathType = (Object.keys(hostPathFields) as DatabaseType[]).find(
      (type) => hostPathFields[type].length > 0,
    );
    expect(fileType).toBeDefined();
    expect(hostPathType).toBeDefined();
    const field = hostPathFields[hostPathType as DatabaseType][0] as string;
    for (const file of named) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
      const fileRefused = await createDatabaseProvider(connection(fileType as DatabaseType, { database: file })).then(
        () => null,
        (error: unknown) => error,
      );
      expect([file, fileRefused instanceof DatabaseConfigError]).toEqual([file, true]);
      expect((fileRefused as DatabaseConfigError).message).toBe(RESERVED_PROVIDERS_PATH);
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
      const hostRefused = await createDatabaseProvider(
        connection(hostPathType as DatabaseType, { [field]: file }),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect([field, file, hostRefused instanceof DatabaseConfigError]).toEqual([field, file, true]);
      expect((hostRefused as DatabaseConfigError).message).toBe(`${field}: ${RESERVED_PROVIDERS_PATH}`);
    }

    const sibling = admittedFileConnection(connection(fileType as DatabaseType, { database: `${bundled}-old.db` }));
    expect(admitted(sibling)).toBe(`${bundled}-old.db`);
  });

  test("a file or host path naming the providers directory, a path in it or its lock is refused by name before any provider is built", async () => {
    const providers = path.join(scratch, "providers-reserved", "providers");
    const artifactFile = path.join(providers, "acme-provider", "1.0.0", "dist", "index.mjs");
    fs.mkdirSync(path.dirname(artifactFile), { recursive: true });
    fs.writeFileSync(artifactFile, "export default {};\n");
    fs.writeFileSync(path.join(providers, LOCK_FILE_NAME), "{}\n");
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    forgetProvidersDirectory();
    const named = [providers, artifactFile, path.join(providers, "later.db"), path.join(providers, LOCK_FILE_NAME)];

    const fileTypes = (Object.keys(opensLocalFile) as DatabaseType[]).filter((type) => opensLocalFile[type]);
    expect(fileTypes.length).toBeGreaterThan(0);
    for (const type of fileTypes) {
      for (const file of named) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
        const refused = await createDatabaseProvider(connection(type, { database: file })).then(
          () => null,
          (error: unknown) => error,
        );
        expect([type, file, refused instanceof DatabaseConfigError]).toEqual([type, file, true]);
        expect((refused as DatabaseConfigError).message).toBe(RESERVED_PROVIDERS_PATH);
        expect((refused as DatabaseConfigError).provider).toBe(type);
      }
    }

    const hostPathTypes = (Object.keys(hostPathFields) as DatabaseType[]).filter(
      (type) => hostPathFields[type].length > 0,
    );
    expect(hostPathTypes.length).toBeGreaterThan(0);
    for (const type of hostPathTypes) {
      for (const field of hostPathFields[type]) {
        for (const file of named) {
          // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
          const refused = await createDatabaseProvider(connection(type, { [field]: file })).then(
            () => null,
            (error: unknown) => error,
          );
          expect([type, field, file, refused instanceof DatabaseConfigError]).toEqual([type, field, file, true]);
          expect((refused as DatabaseConfigError).message).toBe(`${field}: ${RESERVED_PROVIDERS_PATH}`);
          expect((refused as DatabaseConfigError).provider).toBe(type);
        }
      }
    }

    // A sibling of the providers directory is a file like any other.
    const sibling = admittedFileConnection(
      connection(fileTypes[0] as DatabaseType, { database: `${providers}-old.db` }),
    );
    expect(admitted(sibling)).toBe(`${providers}-old.db`);
  });

  test("a candidate the providers check cannot read is refused as not checked, naming the field", () => {
    const providers = path.join(scratch, "providers-unchecked", "providers");
    fs.mkdirSync(providers, { recursive: true });
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    forgetProvidersDirectory();
    const candidate = path.join(scratch, "providers-unchecked", "free.db");
    const fault = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    const realStat = fs.statSync;
    // The providers check reads identities as bigint stats, the storage check as plain ones, so only the former fails.
    const stat = spyOn(fs, "statSync").mockImplementation(((target: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (target === candidate && options?.bigint === true) throw fault;
      return realStat(target, options);
    }) as typeof fs.statSync);
    let refused: unknown = null;
    try {
      admittedHostPathConnection(connection("opcua", { clientCertificatePath: candidate }));
    } catch (error) {
      refused = error;
    } finally {
      stat.mockRestore();
    }
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as DatabaseConfigError).message).toBe(
      `clientCertificatePath: ${PATH_NOT_CHECKED}: EACCES: permission denied`,
    );
    expect((refused as DatabaseConfigError).cause).toBe(fault);
  });
});

/**
 * A state directory an engine declares (`EngineRecord.stateDirectory`) holds that engine's own state, such as a client
 * identity, so no connection's database file names it, its root or a path in it: each is refused by name, after the
 * storage and providers checks, under any file-access posture, before any provider is built. A host path field still
 * may name a file in it, since that is how an operator points an engine at a certificate it keeps there.
 *
 * The planted declaration is on the legacy stand-in's record, crafted inside `withCatalog`; the declared root lies
 * under the scratch storage location, named by its real path (macOS's temporary directory is a link). The letter case
 * case is key-based and holds on every platform; the symbolic link case runs off Windows only, where making a link
 * needs a privilege the runner may lack.
 */
describe("core refuses a file in a declared state directory", () => {
  const STATE_VARIABLE = "ACME_STATE_ROOT";
  const DECLARED = Object.freeze({ name: "acme-state", environment: STATE_VARIABLE });
  const declaring = (catalog: ReturnType<typeof craftedCatalog>) =>
    withEngineRecord(catalog, STAND_IN, (engine) => ({ ...engine, stateDirectory: DECLARED }) as EngineRecord);
  const DECLARING = declaring(FILED);
  const onWindows = process.platform === "win32";
  const defaultRoot = () => path.join(storageLocation().dataDirectory, "acme-state");

  afterEach(() => {
    delete process.env[STATE_VARIABLE];
  });

  /** What the package form of the admission (no provider named, the filesystem's code alone) throws for `database`. */
  function packageRefusal(database: string): unknown {
    try {
      admittedFile(servedEngineRecord(STAND_IN), connection(STAND_IN, { database }), {
        provider: undefined,
        filesystemDetail: "code",
      });
      return null;
    } catch (error) {
      return error;
    }
  }

  /** Holds `refused` to the state directory refusal naming `provider`. */
  function expectStateRefusal(label: string, refused: unknown, provider: DatabaseType | undefined): void {
    expect([label, refused instanceof DatabaseConfigError]).toEqual([label, true]);
    expect([label, (refused as DatabaseConfigError).message]).toEqual([label, RESERVED_STATE_DIRECTORY_PATH]);
    expect([label, (refused as DatabaseConfigError).provider]).toEqual([label, provider]);
  }

  test("a file in a declared state directory, its root included, is refused by name for every engine granted a local file", async () => {
    await withCatalog(DECLARING, async () => {
      const root = defaultRoot();
      fs.rmSync(root, { recursive: true, force: true });
      const named = () => [path.join(root, "trusted", "certs", "new.pem"), root, path.join(root, "absent.db")];
      for (const present of [false, true]) {
        if (present) fs.mkdirSync(path.join(root, "trusted", "certs"), { recursive: true });
        for (const file of named()) {
          for (const type of [...FILE_TYPES, STAND_IN]) {
            expectStateRefusal(`${type} ${file} ${present}`, refusalOf(connection(type, { database: file })), type);
          }
          expectStateRefusal(`package ${file} ${present}`, packageRefusal(file), undefined);
          for (const allowExternalFileAccess of [true, false]) {
            for (const type of FILE_TYPES) {
              // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
              const refused = await createDatabaseProvider(
                connection(type, { database: file }),
                {},
                {
                  allowExternalFileAccess,
                },
              ).then(
                () => null,
                (error: unknown) => error,
              );
              expectStateRefusal(`built ${type} ${file} ${allowExternalFileAccess}`, refused, type);
            }
          }
        }
      }
      expect(fs.existsSync(path.join(root, "absent.db"))).toBe(false);
      fs.rmSync(root, { recursive: true, force: true });
    });
  });

  test("a path that only shares a declared state directory's prefix is admitted", async () => {
    await withCatalog(DECLARING, () => {
      const data = storageLocation().dataDirectory;
      for (const file of [path.join(data, "acme-state-other", "x.db"), path.join(data, "acme-statex")]) {
        for (const type of [...FILE_TYPES, STAND_IN]) {
          expect([type, admitted(admittedFileConnection(connection(type, { database: file })))]).toEqual([type, file]);
        }
      }
    });
  });

  test("another spelling of a path in a declared state directory is refused", async () => {
    await withCatalog(DECLARING, () => {
      const data = storageLocation().dataDirectory;
      const root = defaultRoot();
      fs.mkdirSync(root, { recursive: true });
      try {
        process.chdir(data);
        const spellings = [
          path.join("acme-state", "x.db"),
          path.join(data, "elsewhere", "..", "acme-state", "x.db"),
          path.join(data, "ACME-STATE", "x.db"),
        ];
        if (!onWindows) {
          const link = path.join(scratch, "link-to-state");
          fs.rmSync(link, { force: true });
          fs.symlinkSync(root, link);
          spellings.push(path.join(link, "x.db"), link);
        }
        for (const file of spellings) {
          for (const type of FILE_TYPES) {
            expectStateRefusal(`${type} ${file}`, refusalOf(connection(type, { database: file })), type);
          }
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  test("the directory a state directory's variable names is reserved beside its default, and a relative value reserves nothing", async () => {
    await withCatalog(DECLARING, () => {
      const elsewhere = path.join(scratch, "elsewhere-state");
      process.env[STATE_VARIABLE] = `  ${elsewhere}  `;
      for (const file of [path.join(elsewhere, "x.db"), elsewhere, path.join(defaultRoot(), "x.db")]) {
        expectStateRefusal(file, refusalOf(connection("duckdb", { database: file })), "duckdb");
      }

      process.chdir(scratch);
      process.env[STATE_VARIABLE] = "relative/state";
      const outside = admittedFileConnection(connection("duckdb", { database: "relative/state/x.db" }));
      expect(admitted(outside)).toBe(path.join(scratch, "relative", "state", "x.db"));
      expectStateRefusal(
        "default",
        refusalOf(connection("duckdb", { database: path.join(defaultRoot(), "x.db") })),
        "duckdb",
      );
    });
  });

  test("a connection string that names a file in a declared state directory is refused, and Studio's own files keep their sentences", async () => {
    const originalProviders = process.env.LIBREDB_PROVIDERS_DIR;
    const providers = path.join(scratch, "state-providers", "providers");
    fs.mkdirSync(providers, { recursive: true });
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    forgetProvidersDirectory();
    try {
      await withCatalog(DECLARING, () => {
        const inRoot = path.join(defaultRoot(), "x.db");
        for (const connectionString of [`file:${inRoot}`, inRoot]) {
          expectStateRefusal(
            connectionString,
            refusalOf(connection(STAND_IN, { database: "ignored.db", connectionString })),
            STAND_IN,
          );
        }

        // A state directory's variable naming the data directory or the providers directory takes no file from the
        // check before it: the storage file and a file in the providers directory keep their own sentences.
        const { storageFile, dataDirectory } = storageLocation();
        process.env[STATE_VARIABLE] = dataDirectory;
        expect((refusalOf(connection("duckdb", { database: storageFile })) as Error).message).toBe(
          RESERVED_STORAGE_PATH,
        );
        expectStateRefusal(
          "beside the storage file",
          refusalOf(connection("duckdb", { database: path.join(dataDirectory, "mine.db") })),
          "duckdb",
        );
        process.env[STATE_VARIABLE] = providers;
        expect((refusalOf(connection("duckdb", { database: path.join(providers, "a.db") })) as Error).message).toBe(
          RESERVED_PROVIDERS_PATH,
        );
      });
    } finally {
      if (originalProviders === undefined) delete process.env.LIBREDB_PROVIDERS_DIR;
      else process.env.LIBREDB_PROVIDERS_DIR = originalProviders;
      forgetProvidersDirectory();
    }
  });

  test("a host path field may name a file in a declared state directory, which only a database file may not", async () => {
    const field = "acmeCertificatePath";
    const catalog = declaring(craftedCatalog({ [STAND_IN]: { hostPathFields: [field] } }));
    await withCatalog(catalog, () => {
      const inRoot = path.join(defaultRoot(), "own", "certs", "client.pem");
      const copy = admittedHostPathConnection(connection(STAND_IN, { [field]: inRoot }));
      expect((copy as WithAdmittedHostPaths)[ADMITTED_HOST_PATHS]).toEqual({ [field]: inRoot });

      let refused: unknown = null;
      try {
        admittedHostPathConnection(connection(STAND_IN, { [field]: storageLocation().storageFile }));
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as DatabaseConfigError).message).toBe(`${field}: ${RESERVED_STORAGE_PATH}`);
    });
  });
});

/**
 * The root of the state directory a provider package's manifest states (`packageStateDirectory`), read from its engine
 * record alone: each record is composed in memory from a planted manifest, a package Studio's distribution ships
 * (`bundled`) declaring the directory and any other package declaring none. The storage location is this file's
 * scratch, so the default root is `<scratch>/studio/<name>`, a drive path on the Windows leg.
 */
describe("a package's declared state directory", () => {
  const DECLARED = Object.freeze({ name: "acme-state", environment: "ACME_STATE_ROOT" });
  const onWindows = process.platform === "win32";

  /** The record of engine `id` of package `name`, stating `declared`, composed alone and shipped where `bundled`. */
  function recordOf(
    name: string,
    id: string,
    bundled: boolean,
    declared: { readonly name: string; readonly environment: string } = DECLARED,
  ): EngineRecord {
    const manifest = admittedManifest(id, undefined, [], withStateDirectory(declared.name, declared.environment));
    const { engines } = composeServerCatalog([admittedFor(name, manifest, { bundled })], [], STUDIO_GRANT_REGISTER);
    return engines.get(id) as EngineRecord;
  }

  /** The error `run` throws, settled into a value before it is asserted on. */
  function thrownBy(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    throw new Error("nothing was thrown");
  }

  afterEach(() => {
    delete process.env[DECLARED.environment];
  });

  test("a package's declared state directory resolves as a legacy one does, and only for a package Studio ships", () => {
    const shipped = recordOf("acme-stated", "acmestated", true);
    const root = path.join(scratch, "state");
    process.env[DECLARED.environment] = `  ${root}  `;
    expect(packageStateDirectory(shipped)).toBe(root);
    expect(stateDirectoryRoot(DECLARED, undefined)).toBe(root);

    for (const value of [undefined, "", "   "]) {
      if (value === undefined) delete process.env[DECLARED.environment];
      else process.env[DECLARED.environment] = value;
      process.chdir(scratch);
      const expected = path.join(scratch, "studio", DECLARED.name);
      expect([value, packageStateDirectory(shipped)]).toEqual([value, expected]);
      expect([value, stateDirectoryRoot(DECLARED, undefined)]).toEqual([value, expected]);
      // Nothing is created.
      expect(fs.existsSync(expected)).toBe(false);
    }

    process.env[DECLARED.environment] = "relative/state";
    const refused = thrownBy(() => packageStateDirectory(shipped));
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as DatabaseConfigError).message).toBe(
      "ACME_STATE_ROOT is an absolute path, and this one is relative: relative/state. A relative path would " +
        "resolve against whatever directory the server happened to start in.",
    );
    expect((refused as DatabaseConfigError).provider).toBeUndefined();

    // A package Studio's distribution does not ship, and one whose manifest states none, are handed no root.
    process.env[DECLARED.environment] = root;
    expect(packageStateDirectory(recordOf("acme-stated-operator", "acmestatedop", false))).toBeUndefined();
    const quiet = composeServerCatalog(
      [admittedFor("acme-quiet", admittedManifest("acmequiet"), { bundled: true })],
      [],
      STUDIO_GRANT_REGISTER,
    ).engines.get("acmequiet") as EngineRecord;
    expect(packageStateDirectory(quiet)).toBeUndefined();
  });

  test("a state directory whose default root is one of Studio's own paths is refused by name, and the variable answers it", () => {
    const saved = [process.env.STORAGE_SQLITE_PATH, process.env.LIBREDB_PROVIDERS_DIR] as const;
    // A storage file whose name holds no dot, so a state directory's name may equal it; the providers directory lies
    // in the data directory.
    const data = path.join(scratch, "reserved-names");
    const providers = path.join(data, "acme-providers");
    fs.mkdirSync(providers, { recursive: true });
    process.env.STORAGE_SQLITE_PATH = path.join(data, "acmestore");
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    forgetStorageLocation();
    forgetProvidersDirectory();
    try {
      expect(storageLocation().dataDirectory).toBe(data);
      ["acmestore", "acmestore-wal", "acme-providers"].forEach((name, index) => {
        const engine = recordOf(`acme-reserved-${index}`, `acmereserved${index}`, true, {
          name,
          environment: DECLARED.environment,
        });
        const refused = thrownBy(() => packageStateDirectory(engine));
        expect([name, refused instanceof DatabaseConfigError]).toEqual([name, true]);
        expect((refused as DatabaseConfigError).message).toBe(
          `The directory this engine's provider keeps its state in, ${name} under the server's data directory, is one of the server's own storage files or lies in a providers directory. Set ACME_STATE_ROOT to an absolute directory elsewhere.`,
        );
        expect((refused as DatabaseConfigError).provider).toBeUndefined();
        expect((refused as DatabaseConfigError).message).not.toContain(data);

        const elsewhere = path.join(scratch, `elsewhere-${index}`);
        process.env[DECLARED.environment] = elsewhere;
        expect([name, packageStateDirectory(engine)]).toEqual([name, elsewhere]);
        delete process.env[DECLARED.environment];
      });
      // A name that is none of Studio's paths is its default root.
      const free = recordOf("acme-reserved-free", "acmereservedfree", true);
      expect(packageStateDirectory(free)).toBe(path.join(data, DECLARED.name));
    } finally {
      for (const [name, value] of [
        ["STORAGE_SQLITE_PATH", saved[0]],
        ["LIBREDB_PROVIDERS_DIR", saved[1]],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      forgetStorageLocation();
      forgetProvidersDirectory();
    }
  });

  // POSIX answers ENOTDIR for a path through a regular file; Windows reports such a path absent, so nothing throws.
  test.skipIf(onWindows)(
    "a declared root below a regular file is the server's error at a database file's admission, not the connection's refusal",
    async () => {
      const shipped = admittedFor(
        "acme-stated-below",
        admittedManifest("acmestatedbelow", undefined, [], withStateDirectory(DECLARED.name, DECLARED.environment)),
        { bundled: true },
      );
      const catalog = composeServerCatalog([shipped], [], STUDIO_GRANT_REGISTER);
      const file = path.join(scratch, "regular-file");
      fs.writeFileSync(file, "");
      const below = path.join(file, "state");
      process.env[DECLARED.environment] = below;
      await withCatalog(catalog, () => {
        const database = path.join(scratch, "elsewhere.db");
        const error = thrownBy(() => admittedFileConnection(connection("duckdb", { database })));
        expect(error).not.toBeInstanceOf(DatabaseConfigError);
        expect((error as NodeJS.ErrnoException).code).toBe("ENOTDIR");
        // The declaring engine's open is handed the path, and its own library fails when it makes the tree.
        expect(packageStateDirectory(catalog.engines.get("acmestatedbelow") as EngineRecord)).toBe(below);
      });
    },
  );
});
