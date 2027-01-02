/**
 * The stored-record corpus: connection records sealed on the base of the declared connection fields change (a2b360bb6)
 * by that commit's `encryptConnections`, captured once into tests/fixtures/storage/stored-records-a2b360bb6.json, read
 * back by today's store. Each record must keep the digest of its identity projection, its sealed values must open to
 * the plaintexts the capture hashed, and its readable values must read as stored: an engine's declared fields may change
 * no record a base server wrote. The storage key the capture sealed under is derived from the fixture's `sealingSeed`,
 * a word that is not a secret, by `sealingKeyOf`, the call the capture made, so no key is committed; every plaintext of
 * the records before the eleven names below was a generated UUID, kept only as its SHA-256, written `sha256:<hex>`.
 *
 * The records cover every engine a declaration or a bundled manifest of the base names, each holding every field it
 * takes (the three single-engine fields among them), an editable seed copy with the managed payload's roles and MCP flag
 * and both containers, Kafka records with each mechanism and with none, an editable copy of a Kafka seed, a record of
 * another engine holding a SASL mechanism, a record of a type naming no engine, OPC UA records with each security
 * mode, with none, with a server certificate pin alone, with both fields the empty text and behind an SSH tunnel that
 * pins its own bastion's key, with a security policy URI alone, with a client certificate path and its key path, with a
 * mode, a pin, a policy and both paths, with the policy and both paths the empty text and with a certificate path and no
 * key path, an editable copy of an OPC UA seed and one that still carries its policy and both paths, records of another
 * engine holding a policy URI, a client certificate path or a client private key path, Oxia records with no data
 * server, with two, with two beside the consent to a token without TLS, with the list the empty text and with two under
 * an SSL mode with a CA, an editable copy of an Oxia seed with its list, and the records whose answer is expected to
 * change:
 * a stray text key outside DatabaseConnection on a served engine, which is now secret, and the records of another
 * engine holding a SASL mechanism, an AMQP port, a register map, a host key pin, a security mode, a server certificate
 * pin, a policy URI, a client identity path or data servers, which Kafka, RabbitMQ, Modbus, NETCONF, OPC UA and Oxia now
 * declare for themselves, so each is a stray text key of that record. A Kafka record that holds its mechanism is kept exactly as stored while Kafka's package is not served, since
 * only Kafka classifies the field, and opens as on the base once it is; so is a Modbus record, which holds its register
 * map, while Modbus's package is not served, a RabbitMQ record that holds its AMQP port, while RabbitMQ's package
 * is not served, and a NETCONF record that holds its host key pin, while NETCONF's package is not served. Each record is read
 * with nothing installed and with the bundled packages admitted as boot admits them, their manifest grants as package
 * rows. For each Kafka, RabbitMQ, Modbus, NETCONF and OPC UA record the capture also kept the base's server fingerprint, agent
 * identity and provider cache key of its plaintext record (`frames`), Kafka's bundled package admitted, which the record
 * opened today must answer, except the provider cache key of a NETCONF record holding a pin or an OPC UA record
 * holding a mode or a pin, which each engine's declaration now frames in the key, and the provider cache key and the
 * agent identity of an Oxia record listing data servers, which Oxia's declaration frames at the declared place of each; the RabbitMQ, Modbus and NETCONF records include ones without their field, an editable copy
 * of a seed of each, a RabbitMQ copy holding a role, a sign-in method and a location, which the agent identity frames
 * after the AMQP port, and a NETCONF record behind an SSH tunnel that pins its own bastion's key; the Oxia records'
 * frames are kept too. `seedCopies` holds,
 * for a RabbitMQ seed with a literal and a resolved AMQP port, a Modbus seed with a register map, two PostgreSQL seeds
 * carrying a register map (one beside an OPC UA seed-only field), NETCONF seeds with a literal pin, a pin written as a
 * reference and no pin, a PostgreSQL seed carrying a pin, and a MySQL seed carrying a pin, an OPC UA mode and an
 * Elasticsearch API key id, OPC UA seeds with a literal mode and pin, with neither, with every field OPC UA takes, with a
 * pin written as a reference, and with a mode outside the three modes, written as a reference or written as a number,
 * and PostgreSQL seeds carrying the mode Sign or a mode outside the three, OPC UA seeds with a policy URI alone, with
 * both paths, with a mode, a policy and both paths, with the policy and both paths written as references, with a path or
 * a policy written as a number and with a certificate path and no key path, and PostgreSQL seeds carrying a key path or
 * a certificate path written as a number, Oxia seeds with a literal list of data servers, a list written as a reference,
 * no list and a list written as a number, and PostgreSQL seeds carrying a list as text or as a number, the base's listed
 * connection without its
 * creation time, or the issues the base refused the file with. The refusals of an OPC UA mode outside the three, or not
 * text, and of a PostgreSQL seed's mode outside the three keep the base's path, each in today's sentence; a PostgreSQL
 * seed carrying data servers has them stripped, as text or as a number.
 *
 * Read roots: an OPC UA record holding roots alone, whose frames the capture also kept under each of seven root lists
 * (`frames.byRoots`: none, the empty list, either root alone, both in each order, and one root whose text joins both by a
 * comma), and a PostgreSQL record holding roots, which stay a public member of every record; and OPC UA seeds with two
 * roots, with roots and `mcp`, with `mcp` and no roots, and with the empty list, PostgreSQL seeds carrying roots alone
 * and beside an Elasticsearch API key id, a Kafka seed carrying roots, and an OPC UA seed whose file sets roots in its
 * `defaults`, which the capture kept beside the entry.
 *
 * The eleven connection field names one engine states (#3309): for each of the nine engines that state one, Snowflake's
 * sign-in method, BigQuery's location, S3's region, Kubernetes's namespaces and TLS server name, MongoDB's
 * authentication database, Cassandra's local data center, Oracle's service name, Microsoft SQL Server's instance name and
 * Elasticsearch's API key pair, a record with every field it takes, one without the fields it states alone, one with
 * each the empty text and an editable seed copy, each with the base's frames; a PostgreSQL record holding each of the
 * eleven names, and one holding the empty text for each of the four the base classified identity, with the base's
 * frames; and seed copies of each engine with its fields written literally, with none of them and, where the base
 * resolved the field, written as a reference, and of a Kafka seed carrying each name as text and as a number. Each of
 * their values of a secret-classed field is a marker of sixteen x and a decimal index, distinct per record and field,
 * and the API key pair's variables are sixteen v and 1 or 2, each under 3.0 bits per character so that a secret
 * scanner's entropy rule never reports the fixture; a sealed one is kept as its SHA-256 as the others are. The same
 * eleven names on a PostgreSQL record whose values are version 1 envelopes are sealed in the test, since the base
 * sealed version 2.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import type { ProviderFunctions } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { providerCacheKey } from "@/lib/db/provider-cache-key";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { seedOnlyRefusal } from "@/lib/db/connection-fields";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { canonicalJson } from "@/lib/governance/jcs";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { resolveConnectionCredentials } from "@/lib/seed/credential-resolver";
import { SeedConfigSchema } from "@/lib/seed/types";
import { withManifestGrants } from "@/lib/provider-host/manifest-grants";
import { decryptConnections } from "@/lib/storage/connection-secrets";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { identityFields, secretFieldValues, withoutSecretFields } from "@/lib/storage/secret-fields";
import { sealVersionOne } from "../../../helpers/storage-envelope-v1";
import {
  SINGLE_ENGINE_FIELDS,
  SINGLE_ENGINE_NAMES,
  type SingleEngineType,
} from "../../../helpers/single-engine-fields";
import type { DatabaseConnection } from "@/lib/types";
import { bundledPackage } from "../../../../scripts/bundled-set.mjs";
import { admittedFor, VALIDATOR } from "../../../helpers/package-catalog";
import { publishedFunctionTables } from "../../../helpers/planted-client-catalog";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../../../..");

interface CorpusRecord {
  readonly about: string;
  readonly stored: Record<string, unknown>;
  readonly identity: string;
  readonly digest: string;
  readonly plaintextSha256: Readonly<Record<string, string>>;
  readonly keysOutsideTheRecordType: readonly string[];
  /**
   * The base's frames of a Kafka, RabbitMQ, Modbus, NETCONF, OPC UA or Oxia record's plaintext, Kafka's bundled package
   * admitted.
   */
  readonly frames?: {
    readonly fingerprint: string;
    readonly agentIdentity: string;
    readonly providerKey: string;
    /** The same three with the record's read roots replaced by each root list, `roots` absent where none was set. */
    readonly byRoots?: readonly {
      readonly roots?: readonly string[];
      readonly fingerprint: string;
      readonly agentIdentity: string;
      readonly providerKey: string;
    }[];
  };
}

/** A seed entry and what the base answered for it: its listed connection without `createdAt`, or its issues. */
interface SeedCopy {
  readonly about: string;
  readonly entry: Record<string, unknown>;
  /** The `defaults` of the file the entry was read in, where that file set any. */
  readonly defaults?: Record<string, unknown>;
  readonly listed?: Record<string, unknown>;
  readonly issues?: readonly { readonly path: string; readonly message: string }[];
}

const CORPUS = JSON.parse(
  readFileSync(path.join(REPOSITORY_ROOT, "tests/fixtures/storage/stored-records-a2b360bb6.json"), "utf8"),
) as {
  readonly owner: string;
  readonly sealingSeed: string;
  readonly records: readonly CorpusRecord[];
  readonly seedCopies: readonly SeedCopy[];
};

/** The variable the capture resolved a seed's AMQP port from, and the port it held: a port, not a secret. */
const LISTENER_VARIABLE = "CORPUS_AMQP_LISTENER";
const LISTENER_PORT = "5672";

/** The variable the capture set beside a NETCONF seed's pin reference, and the pin it held: public key material. */
const PIN_VARIABLE = "CORPUS_HOST_KEY_PIN";
const PIN_VALUE = "SHA256:corpus-host-key-pin";

/**
 * The variables the capture set beside an OPC UA seed's references: a server certificate pin, the SHA-256 of a word
 * (public certificate material), and a security mode.
 */
const THUMBPRINT_VARIABLE = "CORPUS_SERVER_CERTIFICATE_PIN";
const THUMBPRINT_VALUE = createHash("sha256").update("corpus-server-certificate", "utf8").digest("hex");
const MODE_VARIABLE = "CORPUS_SECURITY_MODE";
const MODE_VALUE = "Sign";

/** The variable the capture set beside an Oxia seed's data servers reference, and the list it held: public addresses. */
const SERVERS_VARIABLE = "CORPUS_DATA_SERVERS";
const SERVERS_VALUE = "oxia-0.internal:6648,oxia-1.internal:6648";

/** The eleventh: another engine's record holding data servers, which Oxia now declares for itself. */
const DATA_SERVERS_ID = "postgres-data-servers";

/** The record whose answer the corpus expects to change. */
const STRAY_ID = "stray";

/** The second record whose answer the corpus expects to change: another engine's record holding a SASL mechanism. */
const MECHANISM_ID = "postgres-mechanism";

/** The third: another engine's record holding an AMQP port, which RabbitMQ now declares for itself. */
const AMQP_PORT_ID = "postgres-amqp";

/** The fourth: another engine's record holding a register map, which Modbus now declares for itself. */
const REGISTER_MAP_ID = "postgres-map";

/** The fifth: another engine's record holding a host key pin, which NETCONF now declares for itself. */
const HOST_KEY_PIN_ID = "postgres-pin";

/**
 * The sixth and seventh: another engine's records holding a security mode or a server certificate pin, which OPC UA now
 * declares for itself, each with the field it holds.
 */
const OPCUA_FIELD_RECORDS = [
  ["postgres-mode", "securityMode"],
  ["postgres-thumbprint", "serverCertificateThumbprint"],
] as const;

/**
 * The eighth to tenth: another engine's records holding a security policy URI, a client certificate path or a client
 * private key path, which OPC UA now declares for itself, each with the field it holds.
 */
const OPCUA_OPERATOR_ONLY_RECORDS = [
  ["postgres-policy", "securityPolicyUri"],
  ["postgres-certificate", "clientCertificatePath"],
  ["postgres-key", "clientPrivateKeyPath"],
] as const;

/** The fields OPC UA declares for itself, in its declaration's order: a record holding one frames it in the key. */
const OPCUA_DECLARED_FIELDS = [
  "securityMode",
  "serverCertificateThumbprint",
  "securityPolicyUri",
  "clientCertificatePath",
  "clientPrivateKeyPath",
] as const;

/** The four of the eleven the base classified identity: a record holding one was captured with the empty text too. */
const IDENTITY_SINGLE_ENGINE_NAMES = ["tlsServerName", "authSource", "serviceName", "instanceName"] as const;

/** The records of the nine engines that state one of the eleven names, each with the frames the capture kept. */
const SINGLE_ENGINE_RECORD_IDS = Object.keys(SINGLE_ENGINE_FIELDS).flatMap((type) => [
  `${type}-every`,
  `${type}-none`,
  `${type}-empty`,
  `seed:${type}`,
]);

/** The PostgreSQL records holding one of the eleven names, as text or as the empty text, in the capture's order. */
const SINGLE_ENGINE_STRAY_IDS = SINGLE_ENGINE_NAMES.flatMap((field) =>
  (IDENTITY_SINGLE_ENGINE_NAMES as readonly string[]).includes(field)
    ? [`postgres-${field}`, `postgres-${field}-empty`]
    : [`postgres-${field}`],
);

/** The variables the capture set beside the nine engines' seed references, each with the public text it held. */
const SINGLE_ENGINE_VARIABLES: Readonly<Record<string, string>> = {
  CORPUS_REGION: "eu-central-1",
  CORPUS_TLS_SERVER_NAME: "kubernetes.corpus.internal",
  CORPUS_AUTH_METHOD: "keypair",
};

/**
 * The variables the capture set beside Elasticsearch's API key pair references, each a low-entropy marker that is not a
 * secret, sixteen v and a digit, built here by the call the capture made.
 */
const KEY_PAIR_VARIABLES: Readonly<Record<string, string>> = {
  CORPUS_API_KEY_ID: "v".repeat(16).concat("1"),
  CORPUS_API_KEY_HALF: "v".repeat(16).concat("2"),
};

/** The seed entries of the nine engines, in the capture's order: a listed copy, or the issues the base refused it with. */
const SINGLE_ENGINE_SEED_IDS = Object.keys(SINGLE_ENGINE_FIELDS).flatMap((type) =>
  ["snowflake", "s3", "kubernetes", "elasticsearch"].includes(type)
    ? [`${type}-literal`, `${type}-without`, `${type}-reference`]
    : [`${type}-literal`, `${type}-without`],
);

/** The Kafka seeds carrying one of the eleven names as text or as a number, in the capture's order. */
const SINGLE_ENGINE_KAFKA_SEED_IDS = SINGLE_ENGINE_NAMES.flatMap((field) => [
  `kafka-${field.toLowerCase()}`,
  `kafka-${field.toLowerCase()}-number`,
]);

/**
 * The nine engines, each of which declares its field for itself (#3309): the names they state left core's field
 * vocabulary, so a record of one of them that holds its field is classified only by its package, and another engine's
 * record holding one of the names holds a stray text key.
 */
const MOVED_TYPES: readonly SingleEngineType[] = [
  "snowflake",
  "bigquery",
  "s3",
  "kubernetes",
  "mongodb",
  "cassandra",
  "oracle",
  "mssql",
  "elasticsearch",
];

/** The names the engines of `MOVED_TYPES` declare for themselves, in the capture's order. */
const MOVED_NAMES: readonly string[] = MOVED_TYPES.flatMap((type) => SINGLE_ENGINE_FIELDS[type]);

/** The moved names `record` holds, in the capture's order, as text or as the empty text. */
const movedNamesOf = (record: CorpusRecord): string[] =>
  MOVED_NAMES.filter((name) => Object.hasOwn(record.stored, name));

/** Whether `record` is of an engine of `MOVED_TYPES` and holds the field it declares for itself. */
const holdsOwnMovedField = (record: CorpusRecord): boolean =>
  (MOVED_TYPES as readonly string[]).includes(record.stored.type as string) && movedNamesOf(record).length > 0;

/** Whether `record` holds a moved name core stored as identity, bound into every sealed value of the record on the base. */
const holdsMovedIdentityName = (record: CorpusRecord): boolean =>
  movedNamesOf(record).some((name) => (IDENTITY_SINGLE_ENGINE_NAMES as readonly string[]).includes(name));

/** The two of the eleven the base classified secret: a record holding one was captured with the value sealed. */
const SECRET_SINGLE_ENGINE_NAMES = ["apiKeyId", "apiKeySecret"] as const;

/** Whether `record` holds a moved name core sealed on the base, as it sealed a password. */
const holdsMovedSecretName = (record: CorpusRecord): boolean =>
  movedNamesOf(record).some((name) => (SECRET_SINGLE_ENGINE_NAMES as readonly string[]).includes(name));

/** Whether `record` holds a moved name its engine does not declare, a stray text key of the record now. */
const holdsStrayMovedName = (record: CorpusRecord): boolean =>
  movedNamesOf(record).some(
    (name) =>
      !(
        (SINGLE_ENGINE_FIELDS as Readonly<Record<string, readonly string[]>>)[record.stored.type as string] ?? []
      ).includes(name),
  );

/** The Kafka seeds carrying a moved name as a number, refused by name now where the base refused the number's type. */
const MOVED_NUMBER_SEED_IDS = MOVED_NAMES.map((name) => `kafka-${name.toLowerCase()}-number`);

const sha256Tagged = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const sha256Url = (text: string) => createHash("sha256").update(text, "utf8").digest("base64url");

/** The storage key the capture sealed under: the base64url SHA-256 of its seed word, as the capture derived it. */
const sealingKeyOf = (seed: string) => sha256Url(seed);

/**
 * The bundled provider packages of the tree, admitted as boot admits them: Studio's register with each package's
 * manifest grants as its package rows (`withManifestGrants`).
 */
/** The bundled packages' function tables by key, read once before the cases run. */
let functionTables: Record<string, ProviderFunctions> = {};

/**
 * The function table of OPC UA, whose seed check of its read roots a seed load calls, and of each of the nine engines
 * that state one of the eleven single-engine field names (#3309), whose seeds the corpus loads; every other package is
 * admitted without its own, as before.
 */
function functionsOf(id: string): { readonly functions?: ProviderFunctions } {
  if (id !== "opcua" && !Object.hasOwn(SINGLE_ENGINE_FIELDS, id)) return {};
  const functions = functionTables[`provider-${id}`];
  if (functions === undefined) throw new Error(`the bundled set holds no package of the key provider-${id}`);
  return { functions };
}

/**
 * Installs the catalog of the bundled packages these cases read, PostgreSQL's among them since its move into its
 * provider package (#3177): a PostgreSQL record read with nothing installed is now an unserved engine's, so its cases,
 * which read it with nothing installed and with the packages installed while it was a legacy engine, read it once,
 * installed, as a distribution serves it.
 */
function installBundledPackages(): void {
  const admitted = [
    "bigquery",
    "cassandra",
    "clickhouse",
    "elasticsearch",
    "kafka",
    "kubernetes",
    "libsql",
    "modbus",
    "mongodb",
    "mqtt",
    "mssql",
    "mysql",
    "netconf",
    "opcua",
    "oracle",
    "oxia",
    "postgres",
    "rabbitmq",
    "s3",
    "snmp",
    "snowflake",
    "sparkplug",
    "sqlite",
  ].map((id) => {
    const { name, manifestFile } = bundledPackage(REPOSITORY_ROOT, `provider-${id}`);
    const verdict = VALIDATOR.validate(JSON.parse(readFileSync(manifestFile, "utf8")));
    if (!verdict.admitted) throw new Error(`the bundled manifest of ${id} is refused`);
    return admittedFor(name, verdict.manifest, functionsOf(id));
  });
  const register = admitted.reduce(
    (granted, pkg) => withManifestGrants(granted, pkg, pkg.manifest),
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(composeServerCatalog(admitted, [], register));
}

const snapshot: Record<string, string | undefined> = {};
beforeAll(async () => {
  functionTables = await publishedFunctionTables();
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
  const classes = storedFieldClasses(stored.type)?.classes ?? null;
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

/** The Kafka records that hold a mechanism, a field only Kafka's package classifies. */
const MECHANISM_RECORDS = KAFKA_RECORDS.filter((record) => Object.hasOwn(record.stored, "saslMechanism"));

/** The corpus's Modbus records: each holds its register map, a field only Modbus's package classifies. */
const REGISTER_MAP_RECORDS = CORPUS.records.filter((record) => record.stored.type === "modbus");

/** The RabbitMQ records that hold an AMQP port, a field only RabbitMQ's package classifies. */
const AMQP_PORT_RECORDS = CORPUS.records.filter(
  (record) => record.stored.type === "rabbitmq" && Object.hasOwn(record.stored, "amqpPort"),
);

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

/** Today's server fingerprint and agent identity of `opened`, each with the fields its engine declares for it. */
async function frameRolesOf(opened: DatabaseConnection) {
  const { fingerprintFields, agentIdentityFields } = servedEngineRecord(opened.type).connection;
  return {
    fingerprint: await connectionFingerprint(opened, fingerprintFields),
    agentIdentity: connectionIdentity(opened, agentIdentityFields),
  };
}

/** The corpus's NETCONF records, each with the frames the capture kept. */
const NETCONF_RECORDS = CORPUS.records.filter((record) => record.stored.type === "netconf");

/** The NETCONF records that hold a host key pin, a field only NETCONF's package classifies. */
const HOST_KEY_PIN_RECORDS = NETCONF_RECORDS.filter((record) => Object.hasOwn(record.stored, "hostKeyFingerprint"));

/** The corpus's Oxia records, each with the frames the capture kept. */
const OXIA_RECORDS = CORPUS.records.filter((record) => record.stored.type === "oxia");

/** The Oxia records that hold data servers, a field only Oxia's package classifies. */
const DATA_SERVERS_RECORDS = OXIA_RECORDS.filter((record) => Object.hasOwn(record.stored, "dataServers"));

/** The corpus's Oxia seed entries, in the capture's order: a listed copy, or the issues the base refused it with. */
const OXIA_SEED_IDS = ["cluster-literal", "cluster-reference", "cluster-none", "cluster-number"] as const;

/** The PostgreSQL seeds carrying data servers, whose answer changes: the list is stripped, as text or as a number. */
const DATA_SERVERS_STRIPPED_SEED_IDS = ["pg-data-servers", "pg-data-servers-number"] as const;

/** The corpus's OPC UA records, each with the frames the capture kept. */
const OPCUA_RECORDS = CORPUS.records.filter((record) => record.stored.type === "opcua");

/**
 * The corpus's OPC UA seed entries and the PostgreSQL seeds carrying an OPC UA field whose answer is the base's, in the
 * capture's order: a listed copy, or the issues the base refused the file with, each at its field in the base's words.
 */
const OPCUA_SEED_IDS = [
  "plant-literal",
  "plant-none",
  "plant-every",
  "plant-pin-reference",
  "pg-mode",
  "plant-policy",
  "plant-pair",
  "plant-secured",
  "plant-identity-references",
  "plant-path-number",
  "plant-policy-number",
  "plant-certificate-alone",
  "pg-key-path",
  "pg-path-number",
] as const;

/** The load's refusal of an OPC UA seed's mode outside the three choices its engine declares. */
const undeclaredModeSentence = (id: string) =>
  `Seed connection "${id}": securityMode is refused: it is not one of the choices the opcua engine declares for this field. Write one of the choices its connection dialog offers, or remove securityMode from this connection.`;

/**
 * The refusal of a seed of PostgreSQL, served from its provider package since #3177, at the base's path: the same field
 * refused, in the words the seed schema gives a field a package does not declare, where the base gave the engine that
 * reads the field its own sentence (the parity ledger's postgres/seedForeignFieldWords answer change).
 */
const packageFieldRefusal =
  (id: string) =>
  ({ path }: { readonly path: string; readonly message: string }) => {
    const field = path.split(".").at(-1) as string;
    return {
      path,
      message: `Seed connection "${id}": ${field} is refused: the postgres engine's provider package declares no such connection field, so its provider would never read it. Remove ${field} from this connection.`,
    };
  };

/** The engine whose bundled provider package states each of these fields seed-only (`connection.seedOnly`). */
const SEED_ONLY_OWNERS: Readonly<Record<string, string>> = {
  registerMap: "modbus",
  hostKeyFingerprint: "netconf",
  securityMode: "opcua",
  securityPolicyUri: "opcua",
  clientCertificatePath: "opcua",
  clientPrivateKeyPath: "opcua",
  apiKeyId: "elasticsearch",
  apiKeySecret: "elasticsearch",
};

/**
 * The refusal of a seed of another engine carrying the field at `path`, which a bundled package states seed-only
 * (`SEED_ONLY_OWNERS`): that package's declared sentence under the connection's name, where the base gave the same
 * sentence without it and the provider packages' seeds gave core's sentence until the declared one was wired again.
 */
const seedOnlyFieldRefusal =
  (id: string) =>
  ({ path }: { readonly path: string }) => {
    const field = path.split(".").at(-1) as string;
    const row = servedEngineRecord(SEED_ONLY_OWNERS[field] as string).connection.seedOnly;
    if (row === null) throw new Error(`no bundled package states ${field} seed-only`);
    return { path, message: `Seed connection "${id}": ${seedOnlyRefusal(row, field)}` };
  };

/**
 * Today's refusal of the base's issue of a seed of `type`: another engine's seed-only field in its owner's sentence
 * (`seedOnlyFieldRefusal`), any other issue of a PostgreSQL seed in its package's words (`packageFieldRefusal`), and
 * any other issue as the base gave it.
 */
const todaysRefusal =
  (id: string, type: string) =>
  (issue: { readonly path: string; readonly message: string }): { readonly path: string; readonly message: string } => {
    const owner = SEED_ONLY_OWNERS[issue.path.split(".").at(-1) as string];
    if (owner !== undefined && owner !== type) return seedOnlyFieldRefusal(id)(issue);
    return type === "postgres" ? packageFieldRefusal(id)(issue) : issue;
  };

/**
 * The OPC UA seed entries whose refusal keeps the base's path in today's sentence: a mode outside the three choices OPC
 * UA declares, or a reference, refused by the declared choice check; a mode that is not text, refused as a declared
 * field is; and a PostgreSQL seed's mode outside the three, refused with OPC UA's seed-only sentence.
 */
const OPCUA_RESENTENCED_SEEDS: Readonly<Record<string, (id: string) => string>> = {
  "plant-mode-unknown": (id) => undeclaredModeSentence(id),
  "plant-mode-reference": (id) => undeclaredModeSentence(id),
  "plant-mode-number": () => "Invalid input: expected string, received number",
  // PostgreSQL's seed in the words OPC UA's package states for its seed-only field, which PostgreSQL's does not declare.
  "pg-mode-unknown": (id) => seedOnlyFieldRefusal(id)({ path: "connections.0.securityMode" }).message,
};

/**
 * Holds today's answer for the corpus's seed entries `ids`, in the capture's order, to the base's: each entry's listed
 * connection without its creation time, or the issues the file was refused with. The variables the capture set are set
 * while it runs.
 */
function expectSeedCopiesOfTheBase(ids: readonly string[]): void {
  process.env[LISTENER_VARIABLE] = LISTENER_PORT;
  process.env[PIN_VARIABLE] = PIN_VALUE;
  process.env[THUMBPRINT_VARIABLE] = THUMBPRINT_VALUE;
  process.env[MODE_VARIABLE] = MODE_VALUE;
  process.env[SERVERS_VARIABLE] = SERVERS_VALUE;
  Object.assign(process.env, SINGLE_ENGINE_VARIABLES, KEY_PAIR_VARIABLES);
  try {
    const copies = CORPUS.seedCopies.filter(({ entry }) => ids.includes(entry.id as string));
    expect(copies.map(({ entry }) => entry.id)).toEqual([...ids]);
    for (const { entry: base, defaults, listed: baseListed, issues } of copies) {
      const id = base.id;
      // RabbitMQ's manifest requires a password, which the base's RabbitMQ seeds left out (the parity ledger's
      // rabbitmq/requiredCredentialsDialog answer change): the base entry is now refused by that rule alone, and the
      // entry with a generated password lists the base's copy beside it.
      const password = base.type === "rabbitmq" ? randomUUID() : undefined;
      if (password !== undefined) {
        const refused = SeedConfigSchema.safeParse({ version: "1", connections: [base] });
        expect({ id, paths: refused.error?.issues.map((issue) => issue.path.join(".")) }).toEqual({
          id,
          paths: ["connections.0.password"],
        });
      }
      const entry = password === undefined ? base : { ...base, password };
      const listed = password === undefined ? baseListed : { ...baseListed, password };
      const parsed = SeedConfigSchema.safeParse({
        version: "1",
        ...(defaults === undefined ? {} : { defaults }),
        connections: [entry],
      });
      if (issues !== undefined) {
        expect<unknown>({
          id,
          issues: parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        }).toEqual({ id, issues: issues.map(todaysRefusal(id as string, base.type as string)) });
        continue;
      }
      const resolved = (parsed.data?.connections ?? []).map((connection) =>
        resolveConnectionCredentials(connection, servedEngineRecord(connection.type).connection.resolvableFields),
      );
      const [managed] = filterByRoles(resolved, ["admin"]);
      const copy = Object.fromEntries(Object.entries(managed).filter(([key]) => key !== "createdAt"));
      expect({ id, copy: JSON.parse(JSON.stringify(copy)) }).toEqual({ id, copy: listed });
    }
  } finally {
    delete process.env[LISTENER_VARIABLE];
    delete process.env[PIN_VARIABLE];
    delete process.env[THUMBPRINT_VARIABLE];
    delete process.env[MODE_VARIABLE];
    delete process.env[SERVERS_VARIABLE];
    for (const name of [...Object.keys(SINGLE_ENGINE_VARIABLES), ...Object.keys(KEY_PAIR_VARIABLES)]) {
      delete process.env[name];
    }
  }
}

/** The corpus's seed entries that carry read roots, set them in `defaults`, or set `mcp` on OPC UA without them. */
const READ_ROOTS_SEED_IDS = [
  "plant-roots",
  "plant-roots-mcp",
  "plant-mcp-no-roots",
  "plant-roots-empty",
  "pg-roots",
  "pg-roots-and-api-key",
  "kafka-roots",
  "defaults-roots",
] as const;

/** The load's refusal of read roots on a seed of an engine whose grant reads none. */
const unreadRootsSentence = (id: string, type: string) =>
  `Seed connection "${id}": agentReadRoots is refused: agent mode and MCP read a ${type} connection beneath no read roots, so the roots would bound nothing. Remove agentReadRoots from this connection.`;

/**
 * The read roots seed entries whose refusal keeps the base's paths in today's issues, each listed in today's order with
 * its sentence: read roots on a PostgreSQL or a Kafka seed, refused by the grant's rule after every seed-only row's
 * issue, an empty root list on an OPC UA seed, refused by core's form rule, and read roots in a file's defaults,
 * refused in a sentence that names no engine.
 */
const READ_ROOTS_RESENTENCED_SEEDS: Readonly<
  Record<string, (id: string) => readonly { readonly path: string; readonly message: string }[]>
> = {
  // An empty root list on OPC UA's seed is refused by core's form rule of read roots, in its sentence, where the base
  // answered the legacy provider's own (the parity ledger's opcua/readRootLoadSentences row).
  "plant-roots-empty": (id) => [
    {
      path: "connections.0.agentReadRoots",
      message: `Seed connection "${id}": agentReadRoots is refused: read roots are a list of 1 to 64 texts, each of 1 to 1024 characters and not only white space, and it is an empty list.`,
    },
  ],
  "pg-roots": (id) => [{ path: "connections.0.agentReadRoots", message: unreadRootsSentence(id, "postgres") }],
  // The API key pair on PostgreSQL's seed is refused once, in the words Elasticsearch's package states for the pair.
  "pg-roots-and-api-key": (id) => [
    seedOnlyFieldRefusal(id)({ path: "connections.0.apiKeyId" }),
    { path: "connections.0.agentReadRoots", message: unreadRootsSentence(id, "postgres") },
  ],
  "kafka-roots": (id) => [{ path: "connections.0.agentReadRoots", message: unreadRootsSentence(id, "kafka") }],
  "defaults-roots": () => [
    {
      path: "defaults.agentReadRoots",
      message:
        "agentReadRoots is set per connection and never in defaults: add the read roots to each seed connection whose agent and MCP reads they bound.",
    },
  ],
};

/** The read roots seed with MCP on and no read roots, which loads now where the base refused it. */
const MCP_WITHOUT_ROOTS = "plant-mcp-no-roots";

/** The corpus record `id`. */
function corpusRecord(id: string): CorpusRecord {
  const record = CORPUS.records.find((candidate) => candidate.stored.id === id);
  if (record === undefined) throw new Error(`the corpus holds no record ${id}`);
  return record;
}

describe("the stored-record corpus of the base", () => {
  test.each([
    [
      "nothing installed",
      () => undefined,
      [
        ...MECHANISM_RECORDS,
        ...REGISTER_MAP_RECORDS,
        ...AMQP_PORT_RECORDS,
        ...HOST_KEY_PIN_RECORDS,
        ...DATA_SERVERS_RECORDS,
        ...OPCUA_RECORDS,
        ...CORPUS.records.filter(holdsOwnMovedField),
      ].map((record) => record.stored.id),
    ],
    ["the bundled packages admitted", installBundledPackages, []],
  ])(
    "every stored record of the base keeps its envelope digest, its sealed values open and its readable values read as on the base, with %s",
    (_state, install, unserved) => {
      install();
      const records = CORPUS.records.filter(
        (record) =>
          !holdsStrayMovedName(record) &&
          ![
            STRAY_ID,
            MECHANISM_ID,
            AMQP_PORT_ID,
            REGISTER_MAP_ID,
            HOST_KEY_PIN_ID,
            ...OPCUA_FIELD_RECORDS.map(([id]) => id),
            ...OPCUA_OPERATOR_ONLY_RECORDS.map(([id]) => id),
            DATA_SERVERS_ID,
            ...unserved,
          ].includes(record.stored.id as string),
      );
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
        const storedReadable = withoutSecretFields(
          record.stored as never,
          storedFieldClasses(record.stored.type)?.classes ?? null,
        );
        expect({ id, readable: answer.readable }).toEqual({ id, readable: storedReadable });
      }
    },
  );

  test("a stray text field on a served engine's record is sealed and its unsealed value is omitted as mixed, the one answer the corpus expects to change", () => {
    installBundledPackages();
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

  test("a Kafka record that holds its mechanism is kept exactly as stored while Kafka's package is not served, and opens again once it is", () => {
    expect(MECHANISM_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-kafka",
      "kafka-PLAIN",
      "kafka-SCRAM-SHA-256",
      "kafka-SCRAM-SHA-512",
      "seed:events",
    ]);
    for (const record of MECHANISM_RECORDS) {
      const id = record.stored.id;
      const read = decryptConnections(CORPUS.owner, [record.stored as never], "v1-retired", storedFieldClasses);
      // Nothing opens: the record comes back byte for byte, the mechanism named as a field only its engine classifies.
      expect({ id, connections: read.connections }).toEqual({ id, connections: [record.stored as never] });
      expect({ id, omitted: read.omitted }).toEqual({
        id,
        omitted: [{ id, path: "saslMechanism", reason: "engine-unserved" }],
      });
    }
    // Served again, each opens as on the base.
    installBundledPackages();
    for (const record of MECHANISM_RECORDS) {
      const answer = readBack(record);
      const id = record.stored.id;
      expect({ id, digest: answer.digest, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        digest: record.digest,
        omitted: [],
        opened: record.plaintextSha256,
      });
    }
  });

  test("a Modbus record that holds its register map is kept exactly as stored while Modbus's package is not served, and opens again once it is", () => {
    expect(REGISTER_MAP_RECORDS.map((record) => record.stored.id)).toEqual(["corpus-modbus", "modbus-map", "seed:plc"]);
    for (const record of REGISTER_MAP_RECORDS) {
      const id = record.stored.id;
      const read = decryptConnections(CORPUS.owner, [record.stored as never], "v1-retired", storedFieldClasses);
      // Nothing opens: the record comes back byte for byte, the map named as a field only its engine classifies.
      expect({ id, connections: read.connections }).toEqual({ id, connections: [record.stored as never] });
      expect({ id, omitted: read.omitted }).toEqual({
        id,
        omitted: [{ id, path: "registerMap", reason: "engine-unserved" }],
      });
    }
    // Served again, each opens as on the base.
    installBundledPackages();
    for (const record of REGISTER_MAP_RECORDS) {
      const answer = readBack(record);
      const id = record.stored.id;
      expect({ id, digest: answer.digest, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        digest: record.digest,
        omitted: [],
        opened: record.plaintextSha256,
      });
    }
  });

  test("a RabbitMQ record that holds its AMQP port is kept exactly as stored while RabbitMQ's package is not served, and opens again once it is", () => {
    expect(AMQP_PORT_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-rabbitmq",
      "rabbit-amqp",
      "rabbit-role",
      "seed:broker",
    ]);
    for (const record of AMQP_PORT_RECORDS) {
      const id = record.stored.id;
      const read = decryptConnections(CORPUS.owner, [record.stored as never], "v1-retired", storedFieldClasses);
      // Nothing opens: the record comes back byte for byte, the AMQP port named as a field only its engine classifies,
      // and so is each moved name the copy holding a sign-in method and a location carries, since core classifies
      // neither name any more (#3309).
      expect({ id, connections: read.connections }).toEqual({ id, connections: [record.stored as never] });
      expect({ id, omitted: read.omitted }).toEqual({
        id,
        omitted: ["amqpPort", ...movedNamesOf(record)].map((path) => ({ id, path, reason: "engine-unserved" })),
      });
    }
    // Served again, each opens as on the base; the copy holding a sign-in method and a location, names RabbitMQ does not
    // declare, is held by the answer the corpus expects to change for it.
    installBundledPackages();
    for (const record of AMQP_PORT_RECORDS.filter((stored) => !holdsStrayMovedName(stored))) {
      const answer = readBack(record);
      const id = record.stored.id;
      expect({ id, digest: answer.digest, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        digest: record.digest,
        omitted: [],
        opened: record.plaintextSha256,
      });
    }
  });

  test("an Oxia record that holds data servers is kept exactly as stored while Oxia's package is not served, and opens again once it is", () => {
    expect(DATA_SERVERS_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-oxia",
      "oxia-list",
      "oxia-list-consent",
      "oxia-empty",
      "oxia-tls",
      "seed:cluster",
    ]);
    for (const record of DATA_SERVERS_RECORDS) {
      const id = record.stored.id;
      const read = decryptConnections(CORPUS.owner, [record.stored as never], "v1-retired", storedFieldClasses);
      // Nothing opens: the record comes back byte for byte, the list named as a field only its engine classifies.
      expect({ id, connections: read.connections }).toEqual({ id, connections: [record.stored as never] });
      expect({ id, omitted: read.omitted }).toEqual({
        id,
        omitted: [{ id, path: "dataServers", reason: "engine-unserved" }],
      });
    }
    // Served again, each opens as on the base.
    installBundledPackages();
    for (const record of DATA_SERVERS_RECORDS) {
      const answer = readBack(record);
      const id = record.stored.id;
      expect({ id, digest: answer.digest, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        digest: record.digest,
        omitted: [],
        opened: record.plaintextSha256,
      });
    }
  });

  test("a record of another engine that holds a mechanism no longer opens its sealed values, the second answer the corpus expects to change", () => {
    const record = corpusRecord(MECHANISM_ID);
    // On the base the mechanism was a member of every record; the capture lists none outside the record type.
    expect(record.keysOutsideTheRecordType).toEqual([]);
    installBundledPackages();
    const answer = readBack(record);
    // The mechanism is a stray text key of a postgres record now, read as secret: out of the identity projection, so
    // the digest every sealed value was bound to moves and the password no longer opens.
    expect(answer.digest).not.toBe(record.digest);
    expect(JSON.parse(answer.identity)).toEqual(
      Object.fromEntries(Object.entries(JSON.parse(record.identity)).filter(([key]) => key !== "saslMechanism")),
    );
    expect(answer.omitted).toEqual([
      { id: MECHANISM_ID, path: "password", reason: "unopenable" },
      // Unsealed where a sealed value belongs, in a store that reads version 1 and unsealed values as retired.
      { id: MECHANISM_ID, path: "saslMechanism", reason: "retired" },
    ]);
    // Nothing sealed is sent in clear, and the unsealed mechanism is not read.
    expect(answer.openedSecrets).toEqual({});
    expect(Object.hasOwn(answer.readable, "password")).toBe(false);
    expect(Object.hasOwn(answer.readable, "saslMechanism")).toBe(false);
  });

  test("a record of another engine that holds an AMQP port no longer opens its sealed values, the third answer the corpus expects to change", () => {
    const record = corpusRecord(AMQP_PORT_ID);
    expect(record.keysOutsideTheRecordType).toEqual([]);
    installBundledPackages();
    const answer = readBack(record);
    // The port is a stray text key of a postgres record now, read as secret: out of the identity projection, so the
    // digest every sealed value was bound to moves and the password no longer opens.
    expect(answer.digest).not.toBe(record.digest);
    expect(JSON.parse(answer.identity)).toEqual(
      Object.fromEntries(Object.entries(JSON.parse(record.identity)).filter(([key]) => key !== "amqpPort")),
    );
    expect(answer.omitted).toEqual([
      { id: AMQP_PORT_ID, path: "password", reason: "unopenable" },
      { id: AMQP_PORT_ID, path: "amqpPort", reason: "retired" },
    ]);
    expect(answer.openedSecrets).toEqual({});
    expect(Object.hasOwn(answer.readable, "password")).toBe(false);
    expect(Object.hasOwn(answer.readable, "amqpPort")).toBe(false);
  });

  test("a record of another engine that holds a host key pin no longer opens its sealed values, the fifth answer the corpus expects to change", () => {
    const record = corpusRecord(HOST_KEY_PIN_ID);
    expect(record.keysOutsideTheRecordType).toEqual([]);
    installBundledPackages();
    const answer = readBack(record);
    // The pin is a stray text key of a postgres record now, read as secret: out of the identity projection, so the
    // digest every sealed value was bound to moves and the password no longer opens.
    expect(answer.digest).not.toBe(record.digest);
    expect(JSON.parse(answer.identity)).toEqual(
      Object.fromEntries(Object.entries(JSON.parse(record.identity)).filter(([key]) => key !== "hostKeyFingerprint")),
    );
    expect(answer.omitted).toEqual([
      { id: HOST_KEY_PIN_ID, path: "password", reason: "unopenable" },
      { id: HOST_KEY_PIN_ID, path: "hostKeyFingerprint", reason: "retired" },
    ]);
    expect(answer.openedSecrets).toEqual({});
    expect(Object.hasOwn(answer.readable, "password")).toBe(false);
    expect(Object.hasOwn(answer.readable, "hostKeyFingerprint")).toBe(false);
  });

  test("a record of another engine that holds a security mode or a server certificate pin no longer opens its sealed values, the sixth and seventh answers the corpus expects to change", () => {
    for (const [id, field] of OPCUA_FIELD_RECORDS) {
      const record = corpusRecord(id);
      expect({ id, outside: record.keysOutsideTheRecordType }).toEqual({ id, outside: [] });
      installBundledPackages();
      const answer = readBack(record);
      // The field is a stray text key of a postgres record now, read as secret: out of the identity projection, so
      // the digest every sealed value was bound to moves and the password no longer opens.
      expect({ id, moved: answer.digest !== record.digest }).toEqual({ id, moved: true });
      expect(JSON.parse(answer.identity)).toEqual(
        Object.fromEntries(Object.entries(JSON.parse(record.identity)).filter(([key]) => key !== field)),
      );
      expect(answer.omitted).toEqual([
        { id, path: "password", reason: "unopenable" },
        { id, path: field, reason: "retired" },
      ]);
      expect(answer.openedSecrets).toEqual({});
      expect(Object.hasOwn(answer.readable, "password")).toBe(false);
      expect(Object.hasOwn(answer.readable, field)).toBe(false);
      forgetServerCatalog();
    }
  });

  test("a record of another engine that holds a policy URI or a client identity path no longer opens its sealed values, the eighth to tenth answers the corpus expects to change", () => {
    for (const [id, field] of OPCUA_OPERATOR_ONLY_RECORDS) {
      const record = corpusRecord(id);
      expect({ id, outside: record.keysOutsideTheRecordType }).toEqual({ id, outside: [] });
      installBundledPackages();
      const answer = readBack(record);
      // The field is a stray text key of a postgres record now, read as secret: out of the identity projection, so
      // the digest every sealed value was bound to moves and the password no longer opens.
      expect({ id, moved: answer.digest !== record.digest }).toEqual({ id, moved: true });
      expect(JSON.parse(answer.identity)).toEqual(
        Object.fromEntries(Object.entries(JSON.parse(record.identity)).filter(([key]) => key !== field)),
      );
      expect(answer.omitted).toEqual([
        { id, path: "password", reason: "unopenable" },
        { id, path: field, reason: "retired" },
      ]);
      expect(answer.openedSecrets).toEqual({});
      expect(Object.hasOwn(answer.readable, "password")).toBe(false);
      expect(Object.hasOwn(answer.readable, field)).toBe(false);
      forgetServerCatalog();
    }
  });

  test("a record of another engine that holds data servers no longer opens its sealed values, the eleventh answer the corpus expects to change", () => {
    const record = corpusRecord(DATA_SERVERS_ID);
    expect(record.keysOutsideTheRecordType).toEqual([]);
    installBundledPackages();
    const answer = readBack(record);
    // The list is a stray text key of a postgres record now, read as secret: out of the identity projection, so the
    // digest every sealed value was bound to moves and the password no longer opens.
    expect(answer.digest).not.toBe(record.digest);
    expect(JSON.parse(answer.identity)).toEqual(
      Object.fromEntries(Object.entries(JSON.parse(record.identity)).filter(([key]) => key !== "dataServers")),
    );
    expect(answer.omitted).toEqual([
      { id: DATA_SERVERS_ID, path: "password", reason: "unopenable" },
      { id: DATA_SERVERS_ID, path: "dataServers", reason: "retired" },
    ]);
    expect(answer.openedSecrets).toEqual({});
    expect(Object.hasOwn(answer.readable, "password")).toBe(false);
    expect(Object.hasOwn(answer.readable, "dataServers")).toBe(false);
  });

  test("a record of another engine that holds a register map has it omitted, the fourth answer the corpus expects to change", () => {
    const record = corpusRecord(REGISTER_MAP_ID);
    expect(record.keysOutsideTheRecordType).toEqual([]);
    installBundledPackages();
    const answer = readBack(record);
    // The map was readable and never an identity field: the digest is the base's and the password opens, and the map,
    // a stray text key now, unsealed beside a sealed value, is omitted as mixed.
    expect([answer.identity, answer.digest]).toEqual([record.identity, record.digest]);
    expect(answer.omitted).toEqual([{ id: REGISTER_MAP_ID, path: "registerMap", reason: "mixed" }]);
    expect(answer.openedSecrets).toEqual(record.plaintextSha256);
    expect(Object.hasOwn(answer.readable, "registerMap")).toBe(false);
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
      expect({ id, ...(await frameRolesOf(opened)) }).toEqual({
        id,
        ...framesOf(record, "fingerprint", "agentIdentity"),
      });
      // A record with no mechanism keeps the base's key byte for byte; one with a mechanism frames it by name now.
      const key = await providerCacheKey(opened);
      const base = framesOf(record, "providerKey");
      if (MECHANISM_RECORDS.includes(record)) expect({ id, key }).not.toEqual({ id, key: base.providerKey });
      else expect({ id, key }).toEqual({ id, key: base.providerKey });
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

  test("each RabbitMQ and Modbus record's fingerprint, agent identity and provider cache key are the base's, byte for byte", async () => {
    const records = CORPUS.records.filter((record) => ["rabbitmq", "modbus"].includes(record.stored.type as string));
    expect(records.map((record) => record.stored.id)).toEqual([
      "corpus-modbus",
      "corpus-rabbitmq",
      "rabbit-amqp",
      "modbus-map",
      "rabbit-none",
      "rabbit-role",
      "seed:broker",
      "seed:plc",
    ]);
    // RabbitMQ and Modbus are served only by their packages, so their records frame with the bundled packages
    // admitted. The copy holding a sign-in method and a location, names RabbitMQ does not declare, is held by the answer
    // the corpus expects to change for it.
    installBundledPackages();
    for (const record of records.filter((stored) => !holdsStrayMovedName(stored))) {
      const { opened } = readBack(record);
      const id = record.stored.id;
      expect({ id, ...(await frameRolesOf(opened)), providerKey: await providerCacheKey(opened) }).toEqual({
        id,
        ...framesOf(record, "fingerprint", "agentIdentity", "providerKey"),
      });
    }
    forgetServerCatalog();
  });

  test("each NETCONF record's fingerprint and agent identity are the base's, and its provider cache key is the base's where it holds no pin and its own for each pin", async () => {
    expect(NETCONF_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-netconf",
      "netconf-pin",
      "netconf-none",
      "netconf-tunnel",
      "seed:router",
    ]);
    // NETCONF is served only by its package, so its records frame with the bundled packages admitted.
    installBundledPackages();
    for (const record of NETCONF_RECORDS) {
      const { opened } = readBack(record);
      const id = record.stored.id;
      expect({ id, ...(await frameRolesOf(opened)) }).toEqual({
        id,
        ...framesOf(record, "fingerprint", "agentIdentity"),
      });
      // NETCONF's declaration frames the pin in the key, so a record holding one answers a key of its own, a cached
      // provider opened under an earlier pin is never handed to it; a record without a pin keeps the base's key.
      const key = await providerCacheKey(opened);
      const base = framesOf(record, "providerKey");
      if (Object.hasOwn(record.stored, "hostKeyFingerprint"))
        expect({ id, key }).not.toEqual({ id, key: base.providerKey });
      else expect({ id, key }).toEqual({ id, key: base.providerKey });
    }
    forgetServerCatalog();
  });

  test("each OPC UA record's fingerprint and agent identity are the base's, and its provider cache key is the base's where it holds none of the fields OPC UA declares and its own for each", async () => {
    expect(OPCUA_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-opcua",
      "opcua-none",
      "opcua-default-explicit",
      "opcua-sign",
      "opcua-unsecured",
      "opcua-pin",
      "opcua-empty",
      "opcua-tunnel",
      "seed:plant",
      "opcua-policy",
      "opcua-client-pair",
      "opcua-secured",
      "opcua-three-empty",
      "opcua-certificate-alone",
      "seed:plant-identity",
      "opcua-roots",
    ]);
    // OPC UA is served by its package alone, so its records are read with the bundled packages admitted.
    installBundledPackages();
    for (const record of OPCUA_RECORDS) {
      const { opened } = readBack(record);
      const id = record.stored.id;
      expect({ id, ...(await frameRolesOf(opened)) }).toEqual({
        id,
        ...framesOf(record, "fingerprint", "agentIdentity"),
      });
      // OPC UA's declaration frames each field it declares in the key wherever one is set, so a record holding one
      // answers a key of its own and a cached provider opened under an earlier value is never handed to it; a record
      // holding none, or each as the empty text, keeps the base's key.
      const key = await providerCacheKey(opened);
      const base = framesOf(record, "providerKey");
      const holds = OPCUA_DECLARED_FIELDS.some(
        (field) => typeof record.stored[field] === "string" && record.stored[field] !== "",
      );
      if (holds) expect({ id, key }).not.toEqual({ id, key: base.providerKey });
      else expect({ id, key }).toEqual({ id, key: base.providerKey });
    }
  });

  test("each Oxia record's fingerprint is the base's, and its agent identity and provider cache key are the base's where it lists no data server and its own for each list", async () => {
    expect(OXIA_RECORDS.map((record) => record.stored.id)).toEqual([
      "corpus-oxia",
      "oxia-none",
      "oxia-list",
      "oxia-list-consent",
      "oxia-empty",
      "oxia-tls",
      "seed:cluster",
    ]);
    // Oxia is served only by its package, so its records frame with the bundled packages admitted.
    installBundledPackages();
    for (const record of OXIA_RECORDS) {
      const { opened } = readBack(record);
      const id = record.stored.id;
      const { fingerprint, agentIdentity } = await frameRolesOf(opened);
      const base = framesOf(record, "fingerprint", "agentIdentity", "providerKey");
      expect({ id, fingerprint }).toEqual({ id, fingerprint: base.fingerprint });
      // Oxia's declaration frames the list at the declared place of the agent identity and the provider cache key,
      // and the place core framed it at stays an empty part: a record listing data servers answers an identity and a
      // key of its own, and a record with no list, or the empty text, keeps the base's, byte for byte.
      const frames = { agentIdentity, providerKey: await providerCacheKey(opened) };
      const lists = typeof record.stored.dataServers === "string" && record.stored.dataServers !== "";
      if (lists) {
        expect({ id, agentIdentity }).not.toEqual({ id, agentIdentity: base.agentIdentity });
        expect({ id, providerKey: frames.providerKey }).not.toEqual({ id, providerKey: base.providerKey });
      } else {
        expect({ id, ...frames }).toEqual({ id, agentIdentity: base.agentIdentity, providerKey: base.providerKey });
      }
    }
    // Two connections that differ only in the list answer an identity and a key of their own.
    const { opened } = readBack(corpusRecord("oxia-list"));
    const other = { ...opened, dataServers: "oxia-2.internal:6648" } as DatabaseConnection;
    const fields = servedEngineRecord("oxia").connection.agentIdentityFields;
    expect(connectionIdentity(other, fields)).not.toBe(connectionIdentity(opened, fields));
    expect(await providerCacheKey(other)).not.toBe(await providerCacheKey(opened));
  });

  test("each seed copy of an Oxia seed is the base's, and each refusal keeps its path", () => {
    // A seed file is read once boot admission has installed the catalog, so Oxia's package is served here.
    installBundledPackages();
    expectSeedCopiesOfTheBase(OXIA_SEED_IDS);
  });

  test("a PostgreSQL seed carrying data servers is refused at the field, as text or as a number, where the base copied or refused them", () => {
    // A seed file is read once boot admission has installed the catalog, so PostgreSQL's package is served here (#3177).
    installBundledPackages();
    const copies = CORPUS.seedCopies.filter(({ entry }) =>
      DATA_SERVERS_STRIPPED_SEED_IDS.includes(entry.id as (typeof DATA_SERVERS_STRIPPED_SEED_IDS)[number]),
    );
    expect(copies.map(({ entry }) => entry.id)).toEqual([...DATA_SERVERS_STRIPPED_SEED_IDS]);
    // The base copied the text onto the listed connection, which no provider of the engine read, and refused the number
    // at the field.
    const [text, number] = copies;
    expect(text?.listed?.dataServers).toBe(text?.entry.dataServers);
    expect(number?.issues?.map(({ path }) => path)).toEqual(["connections.0.dataServers"]);
    // Today both are refused at the field, in the words of a field PostgreSQL's provider package does not declare (the
    // parity ledger's postgres/seedForeignFieldWords answer change): the text the base copied is refused too.
    for (const { entry } of copies) {
      const id = entry.id as string;
      const parsed = SeedConfigSchema.safeParse({ version: "1", connections: [entry] });
      expect({
        id,
        issues: parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      }).toEqual({ id, issues: [packageFieldRefusal(id)({ path: "connections.0.dataServers", message: "" })] });
    }
  });

  test("an OPC UA record's provider cache key under each root list is the base's, and no two root lists share one", async () => {
    const record = corpusRecord("opcua-roots");
    const variants = record.frames?.byRoots ?? [];
    const [a, b] = ["nsu=urn:corpus:plant;s=LineA", "nsu=urn:corpus:plant;s=LineB"];
    expect(variants.map((variant) => variant.roots)).toEqual([undefined, [], [a], [b], [a, b], [b, a], [`${a},${b}`]]);
    // OPC UA is served by its package alone, so its records are read with the bundled packages admitted.
    installBundledPackages();
    const { opened } = readBack(record);
    const keys: string[] = [];
    for (const { roots, ...base } of variants) {
      const { agentReadRoots: _roots, ...without } = opened;
      const variant: DatabaseConnection = roots === undefined ? without : { ...without, agentReadRoots: roots };
      const [providerKey, roles] = await Promise.all([providerCacheKey(variant), frameRolesOf(variant)]);
      keys.push(providerKey);
      // The roots change neither the server nor the agent principal, and frame the provider's key in their own place.
      expect({ roots, ...roles, providerKey }).toEqual({ roots, ...base });
      expect({ roots, ...roles }).toEqual({ roots, ...framesOf(record, "fingerprint", "agentIdentity") });
    }
    expect(new Set(keys).size).toBe(variants.length);
  });

  test("a record of another engine that holds read roots opens its sealed values as on the base", () => {
    const record = corpusRecord("postgres-roots");
    expect(record.keysOutsideTheRecordType).toEqual([]);
    installBundledPackages();
    const answer = readBack(record);
    // The roots are a public member of every record, out of the identity projection: the digest is the base's, the
    // password opens, and the roots read as stored.
    expect([answer.identity, answer.digest]).toEqual([record.identity, record.digest]);
    expect(answer.omitted).toEqual([]);
    expect(answer.openedSecrets).toEqual(record.plaintextSha256);
    expect(answer.readable.agentReadRoots).toEqual(record.stored.agentReadRoots as string[]);
  });

  test("each seed copy of a seed that carries read roots is the base's, and each refusal keeps its path", () => {
    // A seed file is read once boot admission has installed the catalog, so Kafka's package is served here, and
    // Elasticsearch's package states the API key pair one of these seeds carries on another engine.
    installBundledPackages();
    expectSeedCopiesOfTheBase(
      READ_ROOTS_SEED_IDS.filter((id) => !Object.hasOwn(READ_ROOTS_RESENTENCED_SEEDS, id) && id !== MCP_WITHOUT_ROOTS),
    );
    // OPC UA's seed with MCP on and no read roots, which the base refused at its mcp member, loads now: a package
    // engine's MCP opt-in is kept as written and refused by MCP itself when it lists or opens the connection
    // (`assertReadRootsWhereRequired` in src/lib/mcp/context.ts), the parity ledger's opcua/mcpRootsRefusal row.
    const [rootless] = CORPUS.seedCopies.filter(({ entry }) => entry.id === MCP_WITHOUT_ROOTS);
    expect(rootless?.issues?.map(({ path }) => path)).toEqual(["connections.0.mcp"]);
    expect(SeedConfigSchema.safeParse({ version: "1", connections: [rootless?.entry] }).error?.issues).toBeUndefined();
    const changed = CORPUS.seedCopies.filter(({ entry }) =>
      Object.hasOwn(READ_ROOTS_RESENTENCED_SEEDS, entry.id as string),
    );
    expect(changed.map(({ entry }) => entry.id)).toEqual(Object.keys(READ_ROOTS_RESENTENCED_SEEDS));
    for (const { entry, defaults, issues } of changed) {
      const id = entry.id as string;
      const parsed = SeedConfigSchema.safeParse({
        version: "1",
        ...(defaults === undefined ? {} : { defaults }),
        connections: [entry],
      });
      const today = parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
      // The base refused each at the same paths, and today's load does, in the sentence of the rule that refuses it.
      expect({ id, paths: today?.map(({ path }) => path).sort() }).toEqual({
        id,
        paths: issues?.map(({ path }) => path).sort(),
      });
      expect<unknown>({ id, issues: today }).toEqual({ id, issues: READ_ROOTS_RESENTENCED_SEEDS[id]?.(id) });
    }
  });

  test("each seed copy of a RabbitMQ or Modbus seed is the base's", () => {
    // A seed file is read once boot admission has installed the catalog, so Modbus's and RabbitMQ's packages are
    // served here.
    installBundledPackages();
    expectSeedCopiesOfTheBase(["broker-literal", "broker-resolved", "plc-map", "pg-map", "pg-map-opcua"]);
  });

  test("each seed copy of a NETCONF seed is the base's", () => {
    // A seed file is read once boot admission has installed the catalog, so NETCONF's package is served here, and
    // OPC UA's and Elasticsearch's packages state the seed-only fields two of these seeds carry on another engine.
    installBundledPackages();
    expectSeedCopiesOfTheBase(["router-literal", "router-reference", "router-none", "pg-pin"]);
  });

  test("the MySQL seed carrying a pin, an OPC UA mode and an API key id is refused at the base's paths, in the words of the package that states each field", () => {
    // MySQL's package serves the seed now, and its seed refuses a field another package states seed-only with that
    // package's sentence, as the base's legacy engine did, now under the connection's name.
    installBundledPackages();
    const id = "mysql-pin-mode-key";
    const [copy] = CORPUS.seedCopies.filter(({ entry }) => entry.id === id);
    if (copy === undefined) throw new Error(`the corpus holds no seed ${id}`);
    const fields = ["hostKeyFingerprint", "securityMode", "apiKeyId"];
    expect(copy.issues?.map(({ path }) => path)).toEqual(fields.map((field) => `connections.0.${field}`));
    process.env[PIN_VARIABLE] = PIN_VALUE;
    process.env[MODE_VARIABLE] = MODE_VALUE;
    try {
      const parsed = SeedConfigSchema.safeParse({ version: "1", connections: [copy.entry] });
      expect(parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))).toEqual(
        fields.map((field) => seedOnlyFieldRefusal(id)({ path: `connections.0.${field}` })),
      );
    } finally {
      delete process.env[PIN_VARIABLE];
      delete process.env[MODE_VARIABLE];
    }
  });

  test("a RabbitMQ seed that names no user and no password loads beside a set agent credential pair, and is refused without one", () => {
    // RabbitMQ's real manifest requires Username and Password and grants the agent credential pair, so its seed load
    // meets each required field with the pair (the parity ledger's rabbitmq/requiredCredentialsDialog row).
    installBundledPackages();
    const broker = { name: "Broker", type: "rabbitmq", host: "mq.internal", port: 15672, roles: ["*"] };
    const agentPair = { agentUser: "studio-reader", agentPassword: randomUUID() };
    const ordinary = { ...broker, id: "broker-own", user: "studio-wide-read", password: randomUUID() };
    const pathsOf = (connections: readonly unknown[]) =>
      SeedConfigSchema.safeParse({ version: "1", connections }).error?.issues.map((issue) => issue.path.join("."));

    // A blank owner pair beside a complete agent pair loads, and the ordinary entry beside it loads too.
    const loaded = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...broker, id: "broker-agent", ...agentPair }, ordinary],
    });
    expect(loaded.error?.issues).toBeUndefined();
    expect(loaded.data?.connections.map((connection) => connection.id)).toEqual(["broker-agent", "broker-own"]);
    // Without the pair the blank owner pair is refused, at the first required field it leaves blank.
    expect(pathsOf([{ ...broker, id: "broker-blank" }, ordinary])).toEqual(["connections.0.user"]);
    // A set password and no user, with no agent pair, is refused at the user as before.
    expect(pathsOf([ordinary, { ...broker, id: "broker-no-user", password: randomUUID() }])).toEqual([
      "connections.1.user",
    ]);
  });

  test("a provider package engine's seed that carries an OPC UA host path is refused in the sentence OPC UA's package states", () => {
    installBundledPackages();
    const parsed = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        {
          id: "events-path",
          name: "Events",
          type: "kafka",
          host: "broker.internal",
          port: 9092,
          clientCertificatePath: "/run/secrets/opcua/client.der",
          roles: ["*"],
        },
      ],
    });
    expect(parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))).toEqual([
      seedOnlyFieldRefusal("events-path")({ path: "connections.0.clientCertificatePath" }),
    ]);
  });

  test("each seed copy of an OPC UA seed is the base's, and each refusal keeps its path", () => {
    // A seed file is read once boot admission has installed the catalog, so OPC UA's package is served here.
    installBundledPackages();
    expectSeedCopiesOfTheBase(OPCUA_SEED_IDS);
    const changed = CORPUS.seedCopies.filter(({ entry }) => Object.hasOwn(OPCUA_RESENTENCED_SEEDS, entry.id as string));
    expect(changed.map(({ entry }) => entry.id)).toEqual(Object.keys(OPCUA_RESENTENCED_SEEDS));
    for (const { entry, issues } of changed) {
      const id = entry.id as string;
      const parsed = SeedConfigSchema.safeParse({ version: "1", connections: [entry] });
      // The base refused each at the field, and so does today's load, in the sentence of the check that refuses it.
      expect({ id, paths: issues?.map(({ path }) => path) }).toEqual({ id, paths: ["connections.0.securityMode"] });
      expect<unknown>({
        id,
        issues: parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      }).toEqual({ id, issues: [{ path: "connections.0.securityMode", message: OPCUA_RESENTENCED_SEEDS[id]?.(id) }] });
    }
  });
});

describe("the stored records of the eleven connection field names one engine states, held to the base before and after the names move (#3309)", () => {
  test("the corpus holds each engine's records and the records of another engine holding each name, in the capture's order", () => {
    const ids = CORPUS.records.map((record) => record.stored.id as string);
    expect(ids.filter((id) => SINGLE_ENGINE_RECORD_IDS.includes(id))).toEqual(SINGLE_ENGINE_RECORD_IDS);
    expect(ids.filter((id) => SINGLE_ENGINE_STRAY_IDS.includes(id))).toEqual(SINGLE_ENGINE_STRAY_IDS);
    for (const [type, fields] of Object.entries(SINGLE_ENGINE_FIELDS)) {
      const every = corpusRecord(`${type}-every`).stored;
      const none = corpusRecord(`${type}-none`).stored;
      const empty = corpusRecord(`${type}-empty`).stored;
      for (const field of fields) {
        expect({
          type,
          field,
          every: typeof every[field],
          none: Object.hasOwn(none, field),
          empty: empty[field],
        }).toEqual({ type, field, every: "string", none: false, empty: "" });
      }
    }
  });

  test("each record of the nine engines keeps its digest, opens its sealed values and reads its readable values as on the base, with nothing installed and with the bundled packages admitted", () => {
    for (const [install, served] of [
      [() => undefined, false],
      [installBundledPackages, true],
    ] as const) {
      install();
      // With nothing installed, a record of an engine that declares its field for itself and holds it is kept as
      // stored, held by the next test.
      for (const id of SINGLE_ENGINE_RECORD_IDS.filter((id) => served || !holdsOwnMovedField(corpusRecord(id)))) {
        const record = corpusRecord(id);
        const answer = readBack(record);
        expect({ id, digest: answer.digest, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
          id,
          digest: record.digest,
          omitted: [],
          opened: record.plaintextSha256,
        });
        const fields: readonly string[] = SINGLE_ENGINE_FIELDS[record.stored.type as SingleEngineType];
        for (const field of fields.filter((name) => Object.hasOwn(record.stored, name))) {
          // A readable field reads as stored; a sealed one opens to the plaintext the capture hashed.
          const value = (answer.opened as unknown as Record<string, unknown>)[field];
          if (Object.hasOwn(record.plaintextSha256, field)) {
            expect({ id, field, value: sha256Tagged(value as string) }).toEqual({
              id,
              field,
              value: record.plaintextSha256[field],
            });
          } else {
            expect({ id, field, value }).toEqual({ id, field, value: record.stored[field] });
          }
        }
      }
      forgetServerCatalog();
    }
  });

  test("a record of an engine that declares its field for itself and holds it is kept exactly as stored while its package is not served, and opens as on the base once it is", () => {
    const records = CORPUS.records.filter(holdsOwnMovedField);
    expect(records.map((record) => record.stored.id)).toEqual([
      "corpus-bigquery",
      "corpus-cassandra",
      "corpus-elasticsearch",
      "corpus-kubernetes",
      "corpus-mongodb",
      "corpus-mssql",
      "corpus-oracle",
      "corpus-s3",
      "corpus-snowflake",
      "snowflake-every",
      "snowflake-empty",
      "seed:snowflake",
      "bigquery-every",
      "bigquery-empty",
      "seed:bigquery",
      "s3-every",
      "s3-empty",
      "seed:s3",
      "kubernetes-every",
      "kubernetes-empty",
      "seed:kubernetes",
      "mongodb-every",
      "mongodb-empty",
      "seed:mongodb",
      "cassandra-every",
      "cassandra-empty",
      "seed:cassandra",
      "oracle-every",
      "oracle-empty",
      "seed:oracle",
      "mssql-every",
      "mssql-empty",
      "seed:mssql",
      "elasticsearch-every",
      "elasticsearch-empty",
      "seed:elasticsearch",
    ]);
    for (const record of records) {
      const id = record.stored.id;
      const read = decryptConnections(CORPUS.owner, [record.stored as never], "v1-retired", storedFieldClasses);
      // Nothing opens: the record comes back byte for byte, its field named as one only its engine classifies.
      expect({ id, connections: read.connections }).toEqual({ id, connections: [record.stored as never] });
      expect({ id, omitted: read.omitted }).toEqual({
        id,
        omitted: movedNamesOf(record).map((path) => ({ id, path, reason: "engine-unserved" })),
      });
    }
    // Served again, each keeps its digest, opens its sealed values and reads its field as stored, or opens it to the
    // plaintext the capture hashed where the field is sealed.
    installBundledPackages();
    for (const record of records) {
      const answer = readBack(record);
      const id = record.stored.id;
      expect({ id, digest: answer.digest, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        digest: record.digest,
        omitted: [],
        opened: record.plaintextSha256,
      });
      for (const field of movedNamesOf(record)) {
        const value = (answer.opened as unknown as Record<string, unknown>)[field];
        if (Object.hasOwn(record.plaintextSha256, field)) {
          expect({ id, field, value: sha256Tagged(value as string) }).toEqual({
            id,
            field,
            value: record.plaintextSha256[field],
          });
        } else {
          expect({ id, field, value }).toEqual({ id, field, value: record.stored[field] });
        }
      }
    }
  });

  test("each record of the nine engines has the base's fingerprint, agent identity and provider cache key, except where a moved field it holds is framed at its declared place", async () => {
    installBundledPackages();
    const fingerprintMoved: string[] = [];
    const keyMoved: string[] = [];
    const identityMoved: string[] = [];
    for (const id of SINGLE_ENGINE_RECORD_IDS) {
      const record = corpusRecord(id);
      const { opened } = readBack(record);
      const frames = { ...(await frameRolesOf(opened)), providerKey: await providerCacheKey(opened) };
      const base = framesOf(record, "fingerprint", "agentIdentity", "providerKey");
      if (frames.fingerprint === base.fingerprint) {
        expect({ id, fingerprint: frames.fingerprint }).toEqual({ id, fingerprint: base.fingerprint });
      } else fingerprintMoved.push(id);
      if (frames.providerKey === base.providerKey) {
        expect({ id, providerKey: frames.providerKey }).toEqual({ id, providerKey: base.providerKey });
      } else keyMoved.push(id);
      if (frames.agentIdentity === base.agentIdentity) {
        expect({ id, agentIdentity: frames.agentIdentity }).toEqual({ id, agentIdentity: base.agentIdentity });
      } else identityMoved.push(id);
    }
    // The server fingerprint frames Kubernetes' TLS server name tagged at the declared place, right after the API path,
    // where the base framed it, so a Kubernetes record keeps its digest; it framed Oracle's service name and SQL Server's
    // instance name at places of their own, now the empty text, so a record holding either answers a digest of its own
    // once, and one with the empty text keeps the base's (A4).
    expect(fingerprintMoved).toEqual(["oracle-every", "seed:oracle", "mssql-every", "seed:mssql"]);
    // The provider cache key frames a moved field at its engine's declared place, where the base framed it at a place
    // of its own, which stays as the empty text: a record holding the field answers a key of its own, one without it or
    // with the empty text keeps the base's key (A5). It frames the fingerprint, so it moves with it, and it never framed
    // Cassandra's local data center, which its package declares outside the key too.
    expect(keyMoved).toEqual([
      "snowflake-every",
      "seed:snowflake",
      "bigquery-every",
      "seed:bigquery",
      "s3-every",
      "seed:s3",
      "kubernetes-every",
      "seed:kubernetes",
      "mongodb-every",
      "seed:mongodb",
      "oracle-every",
      "seed:oracle",
      "mssql-every",
      "seed:mssql",
      "elasticsearch-every",
      "seed:elasticsearch",
    ]);
    // The agent identity frames the sign-in method and the location tagged at the declared place, before the role,
    // where the base framed both after it: a Snowflake record holding a role beside its sign-in method moves once, and a
    // BigQuery record with a location, which takes no role, keeps the base's identity (A3). The region and the namespace
    // list were never in it. The TLS server name leaves its place of its own, now the empty text, for the tagged
    // declared place, so a Kubernetes record holding one moves once, and one with the empty name keeps its identity; the
    // authentication database, the service name and the instance name do the same (A3). The local data center was
    // never in it. The API key id leaves its place of its own, which stays as the empty text, and is framed nowhere, so an
    // Elasticsearch record holding one moves once, and one with the empty id keeps its identity (A6).
    expect(identityMoved).toEqual([
      "snowflake-every",
      "seed:snowflake",
      "kubernetes-every",
      "seed:kubernetes",
      "mongodb-every",
      "seed:mongodb",
      "oracle-every",
      "seed:oracle",
      "mssql-every",
      "seed:mssql",
      "elasticsearch-every",
      "seed:elasticsearch",
    ]);
  });

  test("a record of another engine holding a sign-in method, a location, a region, a namespace list or a local data center keeps its digest and opens its password, and has the name omitted as a stray text key, an answer the corpus expects to change (A2)", async () => {
    const records = CORPUS.records.filter(
      (record) =>
        SINGLE_ENGINE_STRAY_IDS.includes(record.stored.id as string) &&
        holdsStrayMovedName(record) &&
        !holdsMovedIdentityName(record) &&
        !holdsMovedSecretName(record),
    );
    expect(records.map((record) => record.stored.id)).toEqual([
      "postgres-authMethod",
      "postgres-location",
      "postgres-region",
      "postgres-namespaces",
      "postgres-localDataCenter",
    ]);
    installBundledPackages();
    for (const record of records) {
      const id = record.stored.id;
      const [field] = movedNamesOf(record);
      const answer = readBack(record);
      // The name was public on the base, never bound into a sealed value: the digest is the base's and the password
      // opens, and the name, a stray text key now, unsealed beside a sealed value, is omitted as mixed.
      expect({ id, identity: answer.identity, digest: answer.digest }).toEqual({
        id,
        identity: record.identity,
        digest: record.digest,
      });
      expect({ id, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        omitted: [{ id, path: field, reason: "mixed" }],
        opened: record.plaintextSha256,
      });
      expect({ id, readable: Object.hasOwn(answer.readable, field as string) }).toEqual({ id, readable: false });
      // The fingerprint never framed the name. The provider cache key framed it at a place of its own, now the empty
      // text, so the key moves (A5), but for the local data center, which it never framed; the agent identity framed
      // the sign-in method and the location tagged, now nowhere, so it moves for those two and keeps the base's bytes
      // for the region, the namespace list and the local data center, which it never framed (A3).
      const frames = { ...(await frameRolesOf(answer.opened)), providerKey: await providerCacheKey(answer.opened) };
      const base = framesOf(record, "fingerprint", "agentIdentity", "providerKey");
      expect({ id, fingerprint: frames.fingerprint }).toEqual({ id, fingerprint: base.fingerprint });
      expect({ id, providerKeyMoved: frames.providerKey !== base.providerKey }).toEqual({
        id,
        providerKeyMoved: field !== "localDataCenter",
      });
      expect({ id, identityMoved: frames.agentIdentity !== base.agentIdentity }).toEqual({
        id,
        identityMoved: field === "authMethod" || field === "location",
      });
    }
  });

  test("a version 2 record of another engine holding an API key id or secret keeps its digest and opens both its password and the half, which its stored classes seal as a stray text key, an answer the corpus expects to change (A2)", async () => {
    const records = CORPUS.records.filter(
      (record) =>
        SINGLE_ENGINE_STRAY_IDS.includes(record.stored.id as string) &&
        holdsStrayMovedName(record) &&
        holdsMovedSecretName(record),
    );
    expect(records.map((record) => record.stored.id)).toEqual(["postgres-apiKeyId", "postgres-apiKeySecret"]);
    installBundledPackages();
    for (const record of records) {
      const id = record.stored.id;
      const [field] = movedNamesOf(record) as [string];
      const answer = readBack(record);
      // The base sealed the half as core's secret, never bound it into the identity: the digest is the base's. PostgreSQL
      // declares no such field, so the store seals it as any other text key of the record, under the same path, and it
      // opens to the plaintext the capture hashed beside the password, with nothing omitted.
      expect({ id, identity: answer.identity, digest: answer.digest }).toEqual({
        id,
        identity: record.identity,
        digest: record.digest,
      });
      expect({ id, omitted: answer.omitted, password: answer.openedSecrets.password }).toEqual({
        id,
        omitted: [],
        password: record.plaintextSha256.password,
      });
      const value = (answer.opened as unknown as Record<string, unknown>)[field];
      expect({ id, field, value: sha256Tagged(value as string) }).toEqual({
        id,
        field,
        value: record.plaintextSha256[field],
      });
      // The fingerprint never framed either half. The provider cache key framed both at places of their own, now the
      // empty text, so it moves (A5); the agent identity framed the key id at a place of its own, now the empty text, so
      // it moves for the id and keeps the base's bytes for the secret, which it never framed (A6).
      const frames = { ...(await frameRolesOf(answer.opened)), providerKey: await providerCacheKey(answer.opened) };
      const base = framesOf(record, "fingerprint", "agentIdentity", "providerKey");
      expect({
        id,
        fingerprintMoved: frames.fingerprint !== base.fingerprint,
        providerKeyMoved: frames.providerKey !== base.providerKey,
        identityMoved: frames.agentIdentity !== base.agentIdentity,
      }).toEqual({ id, fingerprintMoved: false, providerKeyMoved: true, identityMoved: field === "apiKeyId" });
    }
  });

  test("a version 2 record of another engine holding a TLS server name, an authentication database, a service name or an instance name, even the empty one, no longer matches the digest its password was sealed under, so the password does not open, an answer the corpus expects to change (A2)", async () => {
    const records = CORPUS.records.filter(
      (record) =>
        SINGLE_ENGINE_STRAY_IDS.includes(record.stored.id as string) &&
        holdsStrayMovedName(record) &&
        holdsMovedIdentityName(record),
    );
    expect(records.map((record) => record.stored.id)).toEqual([
      "postgres-tlsServerName",
      "postgres-tlsServerName-empty",
      "postgres-authSource",
      "postgres-authSource-empty",
      "postgres-serviceName",
      "postgres-serviceName-empty",
      "postgres-instanceName",
      "postgres-instanceName-empty",
    ]);
    installBundledPackages();
    for (const record of records) {
      const id = record.stored.id;
      const [field] = movedNamesOf(record) as [string];
      const answer = readBack(record);
      // The base bound the name into the record's identity as core's identity field; PostgreSQL declares no such
      // field, so the identity leaves it out and its digest is another one.
      expect({ id, inBase: Object.hasOwn(JSON.parse(record.identity), field) }).toEqual({ id, inBase: true });
      expect({ id, inIdentity: Object.hasOwn(JSON.parse(answer.identity), field) }).toEqual({
        id,
        inIdentity: false,
      });
      expect({ id, digestMoved: answer.digest !== record.digest }).toEqual({ id, digestMoved: true });
      // The password, sealed under the base's digest, does not open; a name that holds text, a stray text key unsealed,
      // is read as a plaintext value, which the retired version 1 state does not accept, so it is omitted too, and the
      // empty name is no value to omit (measured).
      const held = record.stored[field] !== "";
      expect({ id, omitted: answer.omitted, opened: answer.openedSecrets }).toEqual({
        id,
        omitted: [
          { id, path: "password", reason: "unopenable" },
          ...(held ? [{ id, path: field, reason: "retired" as const }] : []),
        ],
        opened: {},
      });
      // The fingerprint framed the TLS server name tagged and the service and instance names at places of their own,
      // and never the authentication database; the agent identity framed each at a place of its own, now the empty
      // text. So each frame that held the name moves for a name that holds a value and keeps the base's bytes for the
      // empty one (A3, A4). The provider cache key frames the fingerprint, so it moves with it.
      const frames = { ...(await frameRolesOf(answer.opened)), providerKey: await providerCacheKey(answer.opened) };
      const base = framesOf(record, "fingerprint", "agentIdentity", "providerKey");
      expect({
        id,
        fingerprintMoved: frames.fingerprint !== base.fingerprint,
        identityMoved: frames.agentIdentity !== base.agentIdentity,
      }).toEqual({ id, fingerprintMoved: held && field !== "authSource", identityMoved: held });
    }
  });

  test("an editable RabbitMQ seed copy holding a sign-in method and a location keeps its digest and opens its password, and has both names omitted as stray text keys, an answer the corpus expects to change (A2)", async () => {
    const record = corpusRecord("rabbit-role");
    expect(movedNamesOf(record)).toEqual(["authMethod", "location"]);
    installBundledPackages();
    const answer = readBack(record);
    expect([answer.identity, answer.digest]).toEqual([record.identity, record.digest]);
    expect(answer.omitted).toEqual([
      { id: "rabbit-role", path: "authMethod", reason: "mixed" },
      { id: "rabbit-role", path: "location", reason: "mixed" },
    ]);
    expect(answer.openedSecrets).toEqual(record.plaintextSha256);
    const frames = { ...(await frameRolesOf(answer.opened)), providerKey: await providerCacheKey(answer.opened) };
    const base = framesOf(record, "fingerprint", "agentIdentity", "providerKey");
    // Its fingerprint is the base's; its agent identity loses the two tagged parts and its provider cache key the two
    // values at their places of their own, now the empty text.
    expect(frames.fingerprint).toBe(base.fingerprint);
    expect(frames.agentIdentity).not.toBe(base.agentIdentity);
    expect(frames.providerKey).not.toBe(base.providerKey);
  });

  test("a record of another engine whose values are version 1 envelopes, holding each of the eleven names, opens its sealed values and reads each name with its value", () => {
    installBundledPackages();
    const password = randomUUID();
    const values = Object.fromEntries(SINGLE_ENGINE_NAMES.map((field) => [field, `${field}-${randomUUID()}`]));
    // The release before envelope version 2 sealed the two API key halves as it sealed a password.
    const stored = {
      id: "postgres-version-one",
      name: "Version one",
      type: "postgres",
      host: "db.internal",
      port: 5432,
      user: "app",
      createdAt: "2026-12-01T00:00:00.000Z",
      ...values,
      password: sealVersionOne(password),
      apiKeyId: sealVersionOne(values.apiKeyId as string),
      apiKeySecret: sealVersionOne(values.apiKeySecret as string),
    } as unknown as DatabaseConnection;
    const read = decryptConnections(CORPUS.owner, [stored], "v1-accepted", storedFieldClasses);
    // A version 1 envelope carries no identity digest, so every sealed value opens whatever moved, and nothing is
    // omitted: a moved name, a text key no class of this record's engine names now, is read back as stored (measured
    // on the moved tree; a version 2 record omits it as mixed, the A2 case above).
    expect(read.omitted).toEqual([]);
    const opened = read.connections[0] as unknown as Record<string, unknown>;
    expect(opened.password).toBe(password);
    for (const field of SINGLE_ENGINE_NAMES)
      expect({ field, value: opened[field] }).toEqual({ field, value: values[field] });
  });

  test("each seed copy of a seed of the nine engines is the base's, and each refusal of a Kafka seed carrying one of the eleven names keeps its path, and its sentence where no other package states the name seed-only", () => {
    // A seed file is read once boot admission has installed the catalog, so each engine's package is served here.
    installBundledPackages();
    expectSeedCopiesOfTheBase(SINGLE_ENGINE_SEED_IDS);
    expectSeedCopiesOfTheBase(SINGLE_ENGINE_KAFKA_SEED_IDS.filter((id) => !MOVED_NUMBER_SEED_IDS.includes(id)));
  });

  test("a Kafka seed carrying a moved name as a number is refused at the base's path, by name or in the sentence of the package that states it seed-only, where the base refused the number's type (A7)", () => {
    installBundledPackages();
    const copies = CORPUS.seedCopies.filter(({ entry }) => MOVED_NUMBER_SEED_IDS.includes(entry.id as string));
    expect(copies.map(({ entry }) => entry.id)).toEqual(MOVED_NUMBER_SEED_IDS);
    for (const { entry, issues } of copies) {
      const id = entry.id as string;
      const field = MOVED_NAMES.find((name) => id === `kafka-${name.toLowerCase()}-number`) as string;
      // The base refused the number as zod's type issue at the field's path.
      expect({ id, issues }).toEqual({
        id,
        issues: [{ path: `connections.0.${field}`, message: "Invalid input: expected string, received number" }],
      });
      const parsed = SeedConfigSchema.safeParse({ version: "1", connections: [entry] });
      expect({
        id,
        issues: parsed.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      }).toEqual({
        id,
        issues: [
          todaysRefusal(
            id,
            "kafka",
          )({
            path: `connections.0.${field}`,
            message: `Seed connection "${id}": ${field} is refused: the kafka engine's provider package declares no such connection field, so its provider would never read it. Remove ${field} from this connection.`,
          }),
        ],
      });
    }
  });
});
