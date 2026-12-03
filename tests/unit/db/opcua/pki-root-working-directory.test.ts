/**
 * OPC UA's PKI root and the working directory: two titles of the describe "the files Studio protects and the file a
 * provider opens do not move with the working directory (FND-2 slice 3)" moved out of the shared test
 * tests/integration/db/reserved-storage-working-directory.test.ts, their describe path, titles, inputs and assertions
 * kept. They build OPC UA's own provider and read the root it holds with `markersReachableFrom`. The rule over every
 * engine stays in that file on the legacy stand-in with a planted state directory: "a legacy provider is handed the
 * state directory root core decided when it was built, after the working directory and its variable change" and "a
 * legacy provider built after the working directory changed, with its state directory's variable unset, is handed the
 * root under the storage location, not under the new working directory". OPC UA's switch removes tests/unit/db/opcua/
 * whole and names each title here in its case table.
 *
 * This file changes its own working directory: it takes Studio's storage location in a scratch directory T, as a boot
 * does, then moves to another, U, as a module loaded into Studio's process could. Everything it changes is restored in
 * `afterAll`. Both directories are real paths, since on macOS the temporary directory is a symbolic link.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { forgetStorageLocation, storageLocation } from "@/lib/data-dir";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { DatabaseConnection } from "@/lib/types";
import { markersReachableFrom } from "../../../helpers/reachable-markers";

const originalDirectory = process.cwd();
const originalStoragePath = process.env.STORAGE_SQLITE_PATH;
const originalPkiRoot = process.env.LIBREDB_OPCUA_PKI_ROOT;
let first: string;
let later: string;

beforeAll(() => {
  first = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "libredb-opcua-cwd-first-")));
  later = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "libredb-opcua-cwd-later-")));
  delete process.env.STORAGE_SQLITE_PATH;
  delete process.env.LIBREDB_OPCUA_PKI_ROOT;
  process.chdir(first);
  forgetStorageLocation();
  storageLocation();
});

afterAll(() => {
  process.chdir(originalDirectory);
  if (originalStoragePath === undefined) delete process.env.STORAGE_SQLITE_PATH;
  else process.env.STORAGE_SQLITE_PATH = originalStoragePath;
  if (originalPkiRoot === undefined) delete process.env.LIBREDB_OPCUA_PKI_ROOT;
  else process.env.LIBREDB_OPCUA_PKI_ROOT = originalPkiRoot;
  forgetStorageLocation();
  fs.rmSync(first, { recursive: true, force: true });
  fs.rmSync(later, { recursive: true, force: true });
});

function connection(type: DatabaseConnection["type"], fields: Partial<DatabaseConnection>): DatabaseConnection {
  return { id: `cwd-${type}`, name: `cwd ${type}`, type, createdAt: new Date(0), ...fields } as DatabaseConnection;
}

describe("the files Studio protects and the file a provider opens do not move with the working directory (FND-2 slice 3)", () => {
  test("an OPC UA provider keeps the PKI root core decided when it was built, after the working directory and LIBREDB_OPCUA_PKI_ROOT change", async () => {
    process.chdir(first);
    const provider = await createDatabaseProvider(
      connection("opcua", { host: "opc.tcp://127.0.0.1:1", securityMode: "None" } as Partial<DatabaseConnection>),
    );
    process.chdir(later);
    process.env.LIBREDB_OPCUA_PKI_ROOT = path.join(later, "moved-pki");
    try {
      const decided = path.join(first, "data", "opcua-pki");
      expect(markersReachableFrom(provider, [decided])).not.toEqual([]);
      expect(markersReachableFrom(provider, [later])).toEqual([]);
    } finally {
      delete process.env.LIBREDB_OPCUA_PKI_ROOT;
    }
  });

  test("an OPC UA provider built after the working directory changed, with LIBREDB_OPCUA_PKI_ROOT unset, takes its default root from the storage location, not from the new working directory", async () => {
    process.chdir(later);
    const provider = await createDatabaseProvider(
      connection("opcua", { host: "opc.tcp://127.0.0.1:1", securityMode: "None" } as Partial<DatabaseConnection>),
    );
    expect(markersReachableFrom(provider, [path.join(first, "data", "opcua-pki")])).not.toEqual([]);
    expect(markersReachableFrom(provider, [later])).toEqual([]);
  });
});
