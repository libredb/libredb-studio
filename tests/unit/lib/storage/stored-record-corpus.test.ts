/**
 * The stored-record corpus: connection records sealed on the base of the declared connection fields change (a2b360bb6)
 * by that commit's `encryptConnections`, captured once into tests/fixtures/storage/stored-records-a2b360bb6.json, read
 * back by today's store. Each record must keep the digest of its identity projection, its sealed values must open to
 * the plaintexts the capture hashed, and its readable values must read as stored: an engine's declared fields may change
 * no record a base server wrote. The storage key the capture sealed under is derived from the fixture's `sealingSeed`,
 * a word that is not a secret, by `sealingKeyOf`, the call the capture made, so no key is committed; every plaintext was
 * a generated UUID, kept only as its SHA-256, written `sha256:<hex>`.
 *
 * The records cover every engine a declaration or a bundled manifest of the base names, each holding every field it
 * takes (the three single-engine fields among them), an editable seed copy with the managed payload's roles and MCP flag
 * and both containers, Kafka records with each mechanism and with none, an editable copy of a Kafka seed, a record of
 * another engine holding a SASL mechanism, a record of a type naming no engine, and one record whose answer is expected
 * to change: a stray text key outside DatabaseConnection on a served engine, which is now secret. Each record is read
 * with nothing installed and with the bundled packages admitted as boot admits them, their manifest grants as package
 * rows. For each Kafka record the capture also kept the base's server fingerprint, agent identity and provider cache key
 * of its plaintext record (`frames`), Kafka's bundled package admitted, which the record opened today must answer.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { providerCacheKey } from "@/lib/db/provider-cache-key";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { canonicalJson } from "@/lib/governance/jcs";
import { withManifestGrants } from "@/lib/provider-host/manifest-grants";
import { decryptConnections } from "@/lib/storage/connection-secrets";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { identityFields, secretFieldValues, withoutSecretFields } from "@/lib/storage/secret-fields";
import type { DatabaseConnection } from "@/lib/types";
import { admittedFor, VALIDATOR } from "../../../helpers/package-catalog";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../../../..");

interface CorpusRecord {
  readonly about: string;
  readonly stored: Record<string, unknown>;
  readonly identity: string;
  readonly digest: string;
  readonly plaintextSha256: Readonly<Record<string, string>>;
  readonly keysOutsideTheRecordType: readonly string[];
  /** The base's frames of a Kafka record's plaintext, Kafka's bundled package admitted; absent for every other. */
  readonly frames?: { readonly fingerprint: string; readonly agentIdentity: string; readonly providerKey: string };
}

const CORPUS = JSON.parse(
  readFileSync(path.join(REPOSITORY_ROOT, "tests/fixtures/storage/stored-records-a2b360bb6.json"), "utf8"),
) as { readonly owner: string; readonly sealingSeed: string; readonly records: readonly CorpusRecord[] };

/** The record whose answer the corpus expects to change. */
const STRAY_ID = "stray";

const sha256Tagged = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const sha256Url = (text: string) => createHash("sha256").update(text, "utf8").digest("base64url");

/** The storage key the capture sealed under: the base64url SHA-256 of its seed word, as the capture derived it. */
const sealingKeyOf = (seed: string) => sha256Url(seed);

/**
 * The bundled provider packages of the tree, admitted as boot admits them: Studio's register with each package's
 * manifest grants as its package rows (`withManifestGrants`).
 */
function installBundledPackages(): void {
  const admitted = ["clickhouse", "kafka", "libsql", "mqtt", "sparkplug", "sqlite"].map((id) => {
    const json = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, `packages/provider-${id}/libredb-provider.json`), "utf8"),
    );
    const verdict = VALIDATOR.validate(json);
    if (!verdict.admitted) throw new Error(`the bundled manifest of ${id} is refused`);
    return admittedFor(`@libredb/provider-${id}`, verdict.manifest);
  });
  const register = admitted.reduce(
    (granted, pkg) => withManifestGrants(granted, pkg, pkg.manifest),
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(composeServerCatalog(admitted, [], register));
}

const snapshot: Record<string, string | undefined> = {};
beforeAll(() => {
  snapshot.STORAGE_ENCRYPTION_KEY = process.env.STORAGE_ENCRYPTION_KEY;
  snapshot.JWT_SECRET = process.env.JWT_SECRET;
  process.env.STORAGE_ENCRYPTION_KEY = sealingKeyOf(CORPUS.sealingSeed);
  delete process.env.JWT_SECRET;
  resetStorageEncryptionKey();
});
afterAll(() => {
  for (const key of ["STORAGE_ENCRYPTION_KEY", "JWT_SECRET"] as const) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
  resetStorageEncryptionKey();
});
afterEach(() => forgetServerCatalog());

/** What today's store answers for `record`: its identity, its digest, what a read omits, and each value read. */
function readBack(record: CorpusRecord) {
  const stored = record.stored as unknown as DatabaseConnection;
  const classes = storedFieldClasses(stored.type);
  const identity = canonicalJson(identityFields(stored, classes));
  const read = decryptConnections(CORPUS.owner, [stored], "v1-retired", storedFieldClasses);
  const opened = read.connections[0] as DatabaseConnection;
  const openedSecrets = Object.fromEntries(
    Object.entries(secretFieldValues(opened, classes)).map(([field, value]) => [field, sha256Tagged(value)]),
  );
  return {
    identity,
    digest: sha256Url(identity),
    omitted: read.omitted,
    opened,
    openedSecrets,
    readable: withoutSecretFields(opened, classes),
  };
}

/** The corpus's Kafka records, each with the frames the capture kept. */
const KAFKA_RECORDS = CORPUS.records.filter((record) => record.stored.type === "kafka");

/** The base's frames `names` of a Kafka record, read by name; throws for a record the capture kept none for. */
function framesOf<Name extends keyof NonNullable<CorpusRecord["frames"]>>(
  record: CorpusRecord,
  ...names: Name[]
): Pick<NonNullable<CorpusRecord["frames"]>, Name> {
  const { frames } = record;
  if (frames === undefined) throw new Error(`the corpus keeps no frames of ${String(record.stored.id)}`);
  return Object.fromEntries(names.map((name) => [name, frames[name]])) as Pick<
    NonNullable<CorpusRecord["frames"]>,
    Name
  >;
}

describe("the stored-record corpus of the base", () => {
  test.each([
    ["nothing installed", () => undefined],
    ["the bundled packages admitted", installBundledPackages],
  ])(
    "every stored record of the base keeps its envelope digest, its sealed values open and its readable values read as on the base, with %s",
    (_state, install) => {
      install();
      const records = CORPUS.records.filter((record) => record.stored.id !== STRAY_ID);
      expect(records.length).toBeGreaterThan(40);
      for (const record of records) {
        const answer = readBack(record);
        const id = record.stored.id;
        expect({ id, identity: answer.identity, digest: answer.digest }).toEqual({
          id,
          identity: record.identity,
          digest: record.digest,
        });
        expect({ id, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
          id,
          omitted: [],
          opened: record.plaintextSha256,
        });
        const storedReadable = withoutSecretFields(record.stored as never, storedFieldClasses(record.stored.type));
        expect({ id, readable: answer.readable }).toEqual({ id, readable: storedReadable });
      }
    },
  );

  test("a stray text field on a served engine's record is sealed and its unsealed value is omitted as mixed, the one answer the corpus expects to change", () => {
    const stray = CORPUS.records.find((record) => record.stored.id === STRAY_ID);
    if (stray === undefined) throw new Error("the corpus holds no stray record");
    expect(stray.keysOutsideTheRecordType).toEqual(["strayNote"]);
    const answer = readBack(stray);

    // Its digest is the base's: the stray key was never an identity field.
    expect([answer.identity, answer.digest]).toEqual([stray.identity, stray.digest]);
    // Its password opens; the stray value, unsealed beside it, was put there outside Studio and is omitted.
    expect(answer.omitted).toEqual([{ id: STRAY_ID, path: "strayNote", reason: "mixed" }]);
    expect(answer.openedSecrets).toEqual(stray.plaintextSha256);
    expect(Object.hasOwn(answer.readable, "strayNote")).toBe(false);
  });

  test("each Kafka record's fingerprint and agent identity are the base's, and its provider cache key keeps the base's partition", async () => {
    installBundledPackages();
    expect(KAFKA_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-kafka",
      "kafka-PLAIN",
      "kafka-SCRAM-SHA-256",
      "kafka-SCRAM-SHA-512",
      "kafka-none",
      "seed:events",
    ]);
    for (const record of KAFKA_RECORDS) {
      const { opened } = readBack(record);
      const id = record.stored.id;
      expect({
        id,
        fingerprint: await connectionFingerprint(opened),
        agentIdentity: connectionIdentity(opened),
        providerKey: await providerCacheKey(opened),
      }).toEqual({ id, ...framesOf(record, "fingerprint", "agentIdentity", "providerKey") });
    }
    // Under one id, each mechanism and none answer a key of their own: the partition the base's keys draw.
    const none = KAFKA_RECORDS.find((record) => record.stored.id === "kafka-none");
    if (none === undefined) throw new Error("the corpus holds no Kafka record without a mechanism");
    const opened = readBack(none).opened;
    const keys = await Promise.all(
      [undefined, "PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"].map((mechanism) =>
        providerCacheKey(mechanism === undefined ? opened : ({ ...opened, saslMechanism: mechanism } as never)),
      ),
    );
    expect(new Set(keys).size).toBe(4);
  });
});
