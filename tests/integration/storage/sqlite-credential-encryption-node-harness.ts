/**
 * Node-runtime harness for a real STORAGE_PROVIDER=sqlite credential-encryption round trip.
 *
 * Bun cannot load better-sqlite3 in-process ("'better-sqlite3' is not yet supported in Bun"), so
 * the storage layer's SQLite provider - decorated with the same withCredentialEncryption() the
 * factory applies in production - is exercised in a real `node` subprocess: the test bundles this
 * file with `bun build --target=node --external better-sqlite3` and runs the bundle with
 * `node <bundle> <db-path>`.
 *
 * What this proves that tests/security/credential-at-rest.test.ts cannot: that file uses an
 * in-memory CaptureProvider standing in for a real store. This harness writes through a REAL
 * better-sqlite3 file, checkpoints its WAL, and inspects the actual bytes on disk - the threat
 * model the posture page names (a stolen file, dump, backup or snapshot) - rather than an
 * in-process JavaScript object.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProviderFunctions, ProviderImpl } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "../../../src/lib/db/claim-grants";
import { installServerCatalog } from "../../../src/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "../../../src/lib/db/server-catalog-compose";
import { hostManifestValidator } from "../../../src/lib/provider-host/admission";
import { withManifestGrants } from "../../../src/lib/provider-host/manifest-grants";
import { withCredentialEncryption } from "../../../src/lib/storage/encrypting-provider";
import { resetStorageEncryptionKey } from "../../../src/lib/storage/encryption";
import { SQLiteStorageProvider } from "../../../src/lib/storage/providers/sqlite";
import type { DatabaseConnection } from "../../../src/lib/types";
import { bundledPackage } from "../../../scripts/bundled-set.mjs";

const USER_ID = "u@example.org";
const CANARY = "HARNESS-CANARY-PASSWORD";

function connection(): DatabaseConnection {
  return {
    id: "c1",
    name: "Prod",
    type: "postgres",
    host: "db.internal",
    password: CANARY,
    createdAt: new Date(0),
  };
}

/**
 * The eleven connection field names one engine states (#3309), by the nine engines that state them: each engine's
 * committed package is admitted as boot admits it, its manifest's grants as its package row. The test helpers that do
 * this read the repository root from Bun's `import.meta.dir`, which this Node bundle has no value for, so the root is
 * the harness's third argument.
 */
const SINGLE_ENGINE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  snowflake: ["authMethod"],
  bigquery: ["location"],
  s3: ["region"],
  kubernetes: ["namespaces", "tlsServerName"],
  mongodb: ["authSource"],
  cassandra: ["localDataCenter"],
  oracle: ["serviceName"],
  mssql: ["instanceName"],
  elasticsearch: ["apiKeyId", "apiKeySecret"],
};

/** Installs the catalog serving the nine engines' bundled packages under `root` (scripts/bundled-set.mjs), with no package code. */
function installSingleEnginePackages(root: string): void {
  const validator = hostManifestValidator(
    fs.readFileSync(path.join(root, "packages/provider-sdk/src/manifest/manifest.schema.json")),
  );
  const admitted: AdmittedForCatalog[] = Object.keys(SINGLE_ENGINE_FIELDS).map((type) => {
    const bundled = bundledPackage(root, `provider-${type}`);
    const verdict = validator.validate(JSON.parse(fs.readFileSync(bundled.manifestFile, "utf8")));
    if (!verdict.admitted) throw new Error(`the committed manifest of ${type} is refused`);
    const { manifest } = verdict;
    const functions: ProviderFunctions = Object.fromEntries(manifest.engines.map((engine) => [engine.id, {}]));
    return {
      name: `@libredb/provider-${type}`,
      version: "1.0.0",
      digest: `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`,
      directory: bundled.directory,
      bundled: true,
      manifest,
      record: { contract: "0.1", manifest, impl: {} as ProviderImpl<unknown>, functions },
    };
  });
  const register = admitted.reduce(
    (granted, pkg) => withManifestGrants(granted, pkg, pkg.manifest),
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(composeServerCatalog(admitted, [], register));
}

/** A connection of `type` holding each field its engine states alone, every value a generated text. */
function singleEngineConnection(type: string): DatabaseConnection {
  const fields = Object.fromEntries(
    (SINGLE_ENGINE_FIELDS[type] ?? []).map((field) => [
      field,
      field === "authMethod" ? "keypair" : `${field}-${randomUUID()}`,
    ]),
  );
  return {
    id: `moved-${type}`,
    name: `Moved ${type}`,
    type,
    host: `${type}.internal`,
    password: randomUUID(),
    createdAt: "2026-12-01T00:00:00.000Z",
    ...fields,
  } as unknown as DatabaseConnection;
}

async function main(): Promise<void> {
  const dbPath = process.argv[2];
  const root = process.argv[3];
  if (!dbPath || !root) {
    throw new Error("usage: node sqlite-credential-encryption-node-harness.mjs <db-path> <repository-root>");
  }

  const report: Record<string, unknown> = { runtime: typeof Bun === "undefined" ? "node" : "bun" };

  // Phase 1: write a connection carrying the canary password, under the FIRST key.
  process.env.JWT_SECRET = "harness-first-jwt-secret-at-least-32-chars";
  delete process.env.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();

  const writer = withCredentialEncryption(new SQLiteStorageProvider(dbPath));
  await writer.initialize();
  await writer.setCollection(USER_ID, "connections", [connection()]);
  await writer.close();

  // Checkpoint the WAL into the main file and inspect the ACTUAL PERSISTED ROW plus the RAW BYTES
  // ON DISK - not the API surface, the file a backup or volume snapshot would actually contain.
  const { default: Database } = await import("better-sqlite3");
  const raw = new Database(dbPath);
  raw.pragma("wal_checkpoint(TRUNCATE)");
  const row = raw
    .prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = ?")
    .get(USER_ID, "connections") as { data: string };
  raw.close();

  const fileBytes = fs.readFileSync(dbPath).toString("latin1");
  report.canaryInFile = fileBytes.includes(CANARY);
  report.rowContainsCanary = row.data.includes(CANARY);
  report.rowLooksSealed = /"password":"v2:/.test(row.data);

  // Phase 2: rotate the key (a fresh JWT_SECRET, exactly what an operator does) and read back
  // through a NEW provider instance against the SAME on-disk file.
  process.env.JWT_SECRET = "harness-second-jwt-secret-totally-different-value";
  resetStorageEncryptionKey();

  const reader = withCredentialEncryption(new SQLiteStorageProvider(dbPath));
  await reader.initialize();
  const afterRotation = await reader.getCollection(USER_ID, "connections");
  await reader.close();

  report.survivesRotation = Array.isArray(afterRotation) && afterRotation.length === 1;
  const first = afterRotation?.[0] as (DatabaseConnection & Record<string, unknown>) | undefined;
  report.passwordOmittedAfterRotation = first ? !("password" in first) : null;
  report.hostStillReadableAfterRotation = first?.host ?? null;

  // Phase 3: under the rotated key, the nine engines' connections written through the same decorator to a second file,
  // their packages served. Neither half of Elasticsearch's API key pair, nor any password, is in the file's bytes, both
  // halves are sealed in the row, and each connection reads back as written.
  installSingleEnginePackages(root);
  const keysPath = `${dbPath}.single-engine.db`;
  const connections = Object.keys(SINGLE_ENGINE_FIELDS).map(singleEngineConnection);
  const keyWriter = withCredentialEncryption(new SQLiteStorageProvider(keysPath));
  await keyWriter.initialize();
  await keyWriter.setCollection(USER_ID, "connections", connections);
  await keyWriter.close();
  const keysRaw = new Database(keysPath);
  keysRaw.pragma("wal_checkpoint(TRUNCATE)");
  const keysRow = keysRaw
    .prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = ?")
    .get(USER_ID, "connections") as { data: string };
  keysRaw.close();
  const keys = connections.find((connection) => connection.type === "elasticsearch") as unknown as Record<
    string,
    string
  >;
  const plaintexts = [keys.apiKeyId, keys.apiKeySecret, ...connections.map((connection) => connection.password)];
  const keysBytes = fs.readFileSync(keysPath).toString("latin1");
  report.singleEnginePlaintextInFile = plaintexts.some((value) => keysBytes.includes(value as string));
  report.singleEngineKeyPairSealed = /"apiKeyId":"v2:/.test(keysRow.data) && /"apiKeySecret":"v2:/.test(keysRow.data);
  const keyReader = withCredentialEncryption(new SQLiteStorageProvider(keysPath));
  await keyReader.initialize();
  const readBack = await keyReader.getCollection(USER_ID, "connections");
  await keyReader.close();
  report.singleEngineReadsBackAsWritten = JSON.stringify(readBack) === JSON.stringify(connections);

  console.log(JSON.stringify(report));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
