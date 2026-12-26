/**
 * Credential encryption against a real STORAGE_PROVIDER=libredb file, through the factory a server uses
 * (docs/STORAGE.md, "Credential Encryption at Rest"): what a stolen copy of the file holds, and what the re-seal leaves
 * in it. A LibreDB file is a log, so a value that was replaced stays in it until the file is rewritten.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetStorageLocation } from "@/lib/data-dir";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { STORAGE_META } from "@/lib/storage/document-tables";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import { LibreDBStorageProvider } from "@/lib/storage/providers/libredb";
import { resealBackupLabel, resealStore } from "@/lib/storage/reseal";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";
import { insideStore } from "../../helpers/libredb-store";
import { sealVersionOne } from "../../helpers/storage-envelope-v1";

// PostgreSQL, the connection type the cases here name, is served by its provider package.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

const ENVIRONMENT = [
  "JWT_SECRET",
  "STORAGE_PROVIDER",
  "STORAGE_LIBREDB_PATH",
  "STORAGE_ENCRYPTION_KEY",
  "STORAGE_ENCRYPTION_REQUIRE_V2",
  "STORAGE_ENCRYPTION_RESEAL",
] as const;
const saved = Object.fromEntries(ENVIRONMENT.map((name) => [name, process.env[name]]));

let dir: string;
let file: string;
let warnings: ReturnType<typeof spyOn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "libredb-storage-libredb-enc-"));
  file = join(dir, "store.libredb");
  for (const name of ENVIRONMENT) delete process.env[name];
  process.env.JWT_SECRET = randomBytes(32).toString("base64url");
  process.env.STORAGE_PROVIDER = "libredb";
  process.env.STORAGE_LIBREDB_PATH = file;
  resetStorageEncryptionKey();
  forgetStorageLocation();
  warnings = spyOn(logger, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await closeStorageProvider();
  warnings.mockRestore();
  for (const name of ENVIRONMENT) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetStorageEncryptionKey();
  forgetStorageLocation();
  rmSync(dir, { recursive: true, force: true });
});

const connection = (password: string) =>
  [{ id: "c1", name: "Prod", type: "postgres", host: "db.internal", password }] as never;

describe("control 3.1: credential encryption at rest against a real STORAGE_PROVIDER=libredb file", () => {
  test("a password never reaches the file, and is read back under the key that sealed it alone", async () => {
    const password = randomUUID();
    await (await getStorageProvider())!.setCollection("ada", "connections", connection(password));
    const bytes = readFileSync(file, "utf8");
    expect(bytes).toContain("db.internal");
    expect(bytes).not.toContain(password);
    expect(await (await getStorageProvider())!.getCollection("ada", "connections")).toMatchObject([{ password }]);

    await closeStorageProvider();
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const [read] = (await (await getStorageProvider())!.getCollection("ada", "connections"))!;
    expect(read).toMatchObject({ host: "db.internal" });
    expect(read.password).toBeUndefined();
  });

  test("the re-seal leaves no version 1 envelope in the store file, and all of them in the backup beside it", async () => {
    const password = randomUUID();
    const envelope = sealVersionOne(password);
    const earlier = new LibreDBStorageProvider();
    await earlier.initialize();
    await earlier.setCollection("ada", "connections", connection(envelope));
    await earlier.close();
    // As in a store that was there before version 1 was retired.
    insideStore(file, (tx) => STORAGE_META.deleteWhere(tx, () => true));

    const provider = (await getStorageProvider())!;
    const now = new Date("2026-11-22T05:30:00.000Z");
    const backup = `${file}.${resealBackupLabel(now)}`;
    expect(await resealStore(provider, now)).toMatchObject({ kind: "rewritten", resealed: 1, backup });
    expect(readFileSync(file, "utf8")).not.toContain(envelope);
    expect(readFileSync(backup, "utf8")).toContain(envelope);
    expect(await provider.getCollection("ada", "connections")).toMatchObject([{ password }]);
    expect(await provider.readEnvelopeState()).toBe("v1-retired");
  });
});
