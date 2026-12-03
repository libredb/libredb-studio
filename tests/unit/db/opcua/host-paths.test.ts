/**
 * OPC UA's client certificate and private key paths through the build: five titles of the describe "core admits OPC
 * UA's certificate and key paths like a database file" moved out of the shared test tests/unit/lib/db/provider-files.test.ts,
 * their describe path, titles, inputs, assertions and comments kept. They build OPC UA's own provider through
 * `createDatabaseProvider`, so each reaches the host path step of the legacy open with its engine's real fields. The
 * rule over every engine stays in that file on planted fields: "the host path admission over a record" (the admission
 * in the legacy and the package form, on the legacy stand-in crafted to name two host path fields) and "core admits a
 * record's host path fields like a database file"; through the package open, every reserved case and the absolute
 * path handed to `open` are held in tests/isolated/factory-package-engines.test.ts, "a package engine's host path that
 * names one of Studio's storage files is refused before its open, once per session kind". The pair rule (one path
 * without the other) is OPC UA's provider's. OPC UA's switch removes tests/unit/db/opcua/ whole and names each title
 * here in its case table.
 *
 * Each test runs against a storage location under its own scratch directory, taken again in `beforeAll`, so no file of
 * this checkout is reserved or created. A path through a regular file is `ENOTDIR` on POSIX and absent on Windows, so
 * that case runs off Windows only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { BOOTSTRAP_FILE_NAME, forgetStorageLocation, storageLocation } from "@/lib/data-dir";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { admittedHostPathConnection, PATH_NOT_CHECKED, RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import type { OpcuaConnection } from "@/lib/db/providers/industrial/opcua/connection";
import type { DatabaseConnection } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { ADMITTED_HOST_PATHS, type DatabaseType, type WithAdmittedHostPaths } from "@/lib/types";

const originalStoragePath = process.env.STORAGE_SQLITE_PATH;
const originalDirectory = process.cwd();
let scratch: string;
let info: ReturnType<typeof spyOn>;

beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "libredb-opcua-host-paths-")));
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

/** A connection of `type` holding `fields`, OPC UA's client identity paths typed through its provider's connection type. */
function connection(type: DatabaseType, fields: Partial<OpcuaConnection> = {}): DatabaseConnection {
  return { id: `files-${type}`, name: `files ${type}`, type, createdAt: new Date(0), ...fields } as DatabaseConnection;
}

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
});
