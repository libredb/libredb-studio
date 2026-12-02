import type { DatabaseConnection, SSHTunnelConfig, SSLConfig } from "@/lib/types";

/**
 * Which stored fields of a connection are credentials, and the one walk that visits them.
 *
 * Split out of connection-secrets.ts so that a reader that must split a connection into its
 * public fields and its secrets, and join them back, can do it without `./encryption`: the VS
 * Code extension host keeps the public fields in a setting and each secret in VS Code's secret
 * storage, and importing connection-secrets.ts would put `node:crypto` and
 * `@/lib/config/auth-env` in its bundle. connection-secrets.ts walks through this module, so the
 * server's encryption and the extension's split can never disagree about which fields they cover.
 *
 * This module's imports stay type-only and it re-exports nothing, so it pulls no runtime code into
 * whatever bundles it; tests/unit/lib/storage/secret-fields.test.ts holds both.
 *
 * A record may also hold connection fields its engine declares for itself (`connection.declaredFields` of its
 * declaration or manifest), which core's maps below do not name. Every walk here therefore takes the classes Studio
 * grants the record's engine (`DeclaredFieldClasses`, resolved by the caller through `storedFieldClasses` in
 * src/lib/db/stored-field-classes.ts), or null where the server serves no record of the record's type. A root key is
 * read as core's maps classify it, a key the engine declares at its granted class, and any other key is not walked,
 * as before declared fields existed: a connection in memory carries members no store holds (a governed connection's
 * `access`), which are no credential. The store reads a stored record more strictly (`storedRecordClasses`): there, any
 * other key holding text is `secret`, so a credential nobody classified is sealed rather than stored in the clear,
 * while a key holding a value that is not text is left as it is (no credential has that shape, and an editable seed
 * copy is stored with the managed payload's `roles` list and `mcp` flag). With null, `unclassifiedFields` names the
 * keys a stored record holds that only its engine could classify.
 */

/** One connection field a record's engine declares for itself, with the class Studio grants it. */
export interface DeclaredFieldClass {
  readonly field: string;
  readonly class: "secret" | "public" | "identity";
}

/** The class granted to each field a record's engine declares for itself, in declaration order. */
export type DeclaredFieldClasses = readonly DeclaredFieldClass[];

/**
 * A connection whose `createdAt` may be the ISO string a stored settings entry holds rather than a
 * `Date`: every function here is generic over this, so a caller passes either shape under `strict`.
 * Its `type` is read as text, since no walk here reads it: a connection of any engine the server
 * serves, a provider package's included, is one.
 */
export type SecretFieldRecord = Omit<DatabaseConnection, "createdAt" | "type"> & {
  createdAt: Date | string;
  type: string;
};

/**
 * The single answer to "which stored fields are credentials".
 *
 * Why these are `Record<keyof T, FieldClass>` maps and not a list of secret field names: lazy
 * migration only re-writes what it reads, so a credential-bearing field nobody remembered to add
 * to a list stays in the clear forever in every existing deployment. A list fails silently. These
 * maps fail at `bun run typecheck` - add a field to DatabaseConnection, SSLConfig or
 * SSHTunnelConfig and the object literal below stops satisfying its type until the new field is
 * classified. A field has to opt OUT of scrutiny, deliberately; there is no opt-in step to forget.
 *
 * `nested` marks a container whose own map carries the classification, so "I did not think about
 * it" and "it is a container" are different answers rather than the same silence.
 *
 * `identity` is readable like `public`, and is also bound into every sealed value of its record
 * (docs/STORAGE.md, "Where a sealed value opens"): a sealed credential opens only while the record
 * holds the identity fields it was sealed with. A readable field is `identity` when a writer of the
 * store could, by changing it alone, choose where a credential of the record is sent (endpoint,
 * route, address list, protocol), as whom it authenticates (principal name, client identity), or
 * how safely it travels (TLS and SSH verification, consent to plaintext, a mechanism that sends the
 * secret itself).
 *
 * These maps classify core's members: a field an engine declares for itself is classified by its declaration and Studio's
 * grant (`DeclaredFieldClasses`), and the SDK validator refuses a declared name that is one of these members.
 *
 * The identity set is part of the stored envelope format. Adding a NEW field as `identity` is safe
 * for upgrades: records written before it do not carry it, so their digest is unchanged. It is a
 * downgrade boundary, as a new envelope version is: an older version leaves the field out of the
 * digest, so it opens no sealed value of a record that carries it. Moving an EXISTING field
 * into or out of `identity`, or removing an identity field from the type, changes the digest of
 * every record that carries it, and every sealed value of those records then reads as
 * undecryptable. That is a new envelope version with its own re-seal, never an edit here;
 * tests/unit/lib/storage/connection-secrets.test.ts pins the twenty-nine identity paths. The one exception is a field
 * that leaves these maps for the declaration of the one engine that takes it, granted the class it had here: that
 * engine's records keep their digest, and a record of another engine that carries the field reads it as a stray text
 * key, sealed (tests/unit/lib/storage/stored-record-corpus.test.ts holds both).
 *
 * Server code that edits a stored connection must seal its credentials again from the plaintext it
 * opened (`encryptConnections` in ./connection-secrets.ts does), because a sealed value kept across
 * a change of an identity field no longer opens.
 */
export type FieldClass = "secret" | "public" | "identity" | "nested";

export const CONNECTION_FIELDS: Record<keyof DatabaseConnection, FieldClass> = {
  id: "public",
  name: "public",
  type: "identity",
  host: "identity",
  port: "identity",
  user: "identity",
  password: "secret",
  database: "identity",
  // Carries scheme://user:pass@host. The same shape src/lib/audit.ts redacts out of log lines.
  connectionString: "secret",
  createdAt: "public",
  color: "public",
  environment: "public",
  group: "public",
  ssl: "nested",
  sshTunnel: "nested",
  serviceName: "identity",
  instanceName: "identity",
  // A data-centre NAME (`datacenter1`), which the server publishes itself in
  // `system.local.data_center` and prints in the driver's own error message when it
  // is wrong. Nothing about it is a credential.
  localDataCenter: "public",
  // A DATABASE NAME (`admin`), not a credential. The password that authenticates
  // against it is the secret, and it is classified above. Identity: it is the database the
  // principal lives in, so another value names another principal.
  authSource: "identity",
  schema: "public",
  queryTimeout: "public",
  // A display preference: whether this browser reads the catalog when the connection
  // opens. It grants nothing and unlocks nothing.
  skipObjectScan: "public",
  // Whether the provider refuses writes on this connection (#1089). A mode, not a credential: it
  // grants nothing, and the browser reads it to draw the Read-only marker.
  readOnly: "public",
  // Db2's acceptance of a cleartext password (#786). A choice about the transport, not a credential.
  // Identity: it is the consent to send the credential without TLS.
  allowInsecureAuth: "identity",
  // Addresses, as `host` is. The token they receive is the secret, classified above. Identity: the
  // token is sent to them.
  dataServers: "identity",
  // The warehouse: a compute name, from Databend Cloud's DSN or a Snowflake account. It picks where a statement
  // runs and grants nothing; the password, token or key sent with it is the secret, classified above.
  warehouse: "public",
  location: "public",
  // Snowflake's sign-in method, `keypair` or `pat`: it says which credential is sent, not the credential itself.
  authMethod: "public",
  // A PEM key's contents, the key-pair credential itself.
  privateKey: "secret",
  // What decrypts that key: a secret for the reason the key is.
  privateKeyPassphrase: "secret",
  // Snowflake's role, a name Snowflake itself prints in its errors and its query history. It decides what the
  // statements may do once signed in and grants nothing on its own; the key or token that signs in is the secret.
  role: "public",
  // The S3 signing region: a region name such as us-east-1, which the server publishes in its own errors. It decides
  // how a request is signed and grants nothing; the secret access key that signs is classified above.
  region: "public",
  // Kubernetes: a server path prefix (also RabbitMQ's Path prefix), a list of namespace names and a certificate host
  // name. Each says where requests go or what the tree shows; the credential that authenticates them is classified
  // above or under ssl. The path and the certificate host name are identity: the path picks the cluster or broker
  // behind one host, and the name is what the server certificate is checked against.
  apiPath: "identity",
  namespaces: "public",
  tlsServerName: "identity",
  // An AMQP port: an address, as `port` is. It grants nothing. Identity, as `port` is.
  amqpPort: "identity",
  // Identity: the OPC UA channel protection the credential travels under.
  securityMode: "identity",
  // A thumbprint is the PUBLIC fingerprint of a public certificate: it identifies a server, it does not
  // authenticate anyone, and hiding it would stop an operator reading back what they pinned.
  // Identity: it is the pin of the server the credential is sent to.
  serverCertificateThumbprint: "identity",
  // Public key material, exactly as the tunnel's own fingerprint is: it names a key, it is not one,
  // and a reader has to be able to see it to compare it with what the device prints. Identity, as
  // the thumbprint is.
  hostKeyFingerprint: "identity",
  // A policy URI is published by the server, and the other two are PATHS and not keys: the private
  // key stays in the file the path names and never enters a connection record, which is the reason
  // this provider takes a path at all. Identity: the channel protection, and the client identity
  // presented.
  securityPolicyUri: "identity",
  clientCertificatePath: "identity",
  clientPrivateKeyPath: "identity",
  managed: "public",
  seedId: "public",
  agentUser: "identity",
  agentPassword: "secret",
  // Node ids an operator declared readable, not a credential and not an address.
  agentReadRoots: "public",
  // Not `user`'s twin. `user` is a name an operator chose and can re-type; this is one
  // generated, opaque half of a credential pair, so leaving it readable narrows what a
  // leak has to guess from two values to one. See the field's own doc in types.ts.
  apiKeyId: "secret",
  apiKeySecret: "secret",
  // Addresses on a device the user wrote down, not a credential: Modbus TCP defines no authentication at
  // all, so there is nothing here to leak. Storing it `secret` would also mask it in the dialog, and a
  // document nobody can read is a document nobody can correct.
  registerMap: "public",
};

export const SSL_FIELDS: Record<keyof SSLConfig, FieldClass> = {
  // Identity, all four readable ones: whether and against what the server is verified, and the client identity
  // presented with the key.
  mode: "identity",
  // Certificates are public by construction; encrypting them costs diagnosability and buys nothing.
  caCert: "identity",
  clientCert: "identity",
  clientKey: "secret",
  rejectUnauthorized: "identity",
};

export const SSH_TUNNEL_FIELDS: Record<keyof SSHTunnelConfig, FieldClass> = {
  // Identity: whether the route goes through the bastion, the bastion itself, and the principal on it.
  enabled: "identity",
  host: "identity",
  port: "identity",
  username: "identity",
  // Which of the record's own credentials goes to the same bound bastion: not identity.
  authMethod: "public",
  password: "secret",
  privateKey: "secret",
  // Encrypting the private key and leaving the passphrase that unlocks it readable protects nothing.
  passphrase: "secret",
  // A fingerprint of the bastion's PUBLIC host key - the same string `ssh-keygen -lf` prints and
  // `ssh-keyscan` hands out to anyone who asks. It authenticates the server TO us; it grants no
  // access and unlocks nothing, so there is nothing to seal. Sealing it would also cost the one
  // thing it exists for: the user has to be able to READ it to compare it against their own
  // known_hosts when a mismatch is reported. Identity: it is the bastion's pin.
  hostKeyFingerprint: "identity",
};

/**
 * Every classification map in this module, in one place, so a consumer that needs "which fields
 * does this product classify as credentials" imports one name instead of restating three.
 * (src/lib/agent/state-guard.ts derives its credential-key set from it.)
 *
 * Note what this is NOT: unlike the maps above, it carries no compile-time guarantee. The maps
 * fail `bun run typecheck` when a field goes unclassified; nothing makes a FOURTH map appear in
 * this array. Adding one is a manual step, and the direction that loses coverage silently is
 * ADDING a map without registering it - the storage layer would encrypt the new field while a
 * consumer deriving from this array never learns it exists. So the check that covers this lives in
 * tests/unit/lib/agent/state-guard.test.ts and is reflective, not a pinned list of names: it walks
 * the exports of src/lib/storage/connection-secrets.ts, which re-exports this module's maps, and
 * fails when one of them is a classification map this array omits. So a new map is exported here,
 * registered in this array AND re-exported from connection-secrets.ts; the leaf's own test
 * (tests/unit/lib/storage/secret-fields.test.ts) fails when the re-export is missing.
 *
 * That check sees EXPORTED maps only. A fourth map kept module-private and wired straight into
 * `walkSecretFields` is invisible to it, and would be sealed by connection-secrets.ts through this
 * walk while a consumer persisted it in the clear. Export any new classification map (all three
 * above are) and the check covers it.
 *
 * Deliberately NOT consumed by this module's own walk. The three maps are not
 * interchangeable there - each applies at a different level of a connection (root, `ssl`,
 * `sshTunnel`), which a flat array cannot express - so making `walkSecretFields` iterate it would
 * mean encoding those locations too, i.e. redesigning the walk rather than deduplicating a list.
 */
export const SECRET_FIELD_MAPS: readonly Record<string, FieldClass>[] = [
  CONNECTION_FIELDS,
  SSL_FIELDS,
  SSH_TUNNEL_FIELDS,
];

/** Derived, never written out twice: a second hand-maintained list is a second thing that drifts. */
function secretsOf(map: Record<string, FieldClass>): string[] {
  return Object.keys(map).filter((key) => map[key] === "secret");
}

const CONNECTION_SECRET_KEYS = secretsOf(CONNECTION_FIELDS);
const SSL_SECRET_KEYS = secretsOf(SSL_FIELDS);
const SSH_TUNNEL_SECRET_KEYS = secretsOf(SSH_TUNNEL_FIELDS);

/** The `identity` keys of a map, derived as the secret ones are. */
function identitiesOf(map: Record<string, FieldClass>): string[] {
  return Object.keys(map).filter((key) => map[key] === "identity");
}

const CONNECTION_IDENTITY_KEYS = identitiesOf(CONNECTION_FIELDS);
const IDENTITY_CONTAINERS: readonly (readonly ["ssl" | "sshTunnel", string[]])[] = [
  ["ssl", identitiesOf(SSL_FIELDS)],
  ["sshTunnel", identitiesOf(SSH_TUNNEL_FIELDS)],
];

/** Whether `key` is a member core's root map classifies. */
function isCoreField(key: string): boolean {
  return Object.hasOwn(CONNECTION_FIELDS, key);
}

/** The class `classes` grants `key`, a field the record's engine declares for itself, or undefined for any other key. */
function declaredClassOf(classes: DeclaredFieldClasses, key: string): DeclaredFieldClass["class"] | undefined {
  return classes.find((declared) => declared.field === key)?.class;
}

/**
 * The root keys of `record` read as secret under `classes`: core's secret keys, and with classes, every other key of the
 * record the engine declares as secret, in the record's own key order.
 */
function rootSecretKeys(record: Record<string, unknown>, classes: DeclaredFieldClasses | null): string[] {
  if (classes === null) return CONNECTION_SECRET_KEYS;
  const others = Object.keys(record).filter((key) => !isCoreField(key) && declaredClassOf(classes, key) === "secret");
  return [...CONNECTION_SECRET_KEYS, ...others];
}

/**
 * The classes a stored record is sealed, opened and re-sealed under (./connection-secrets.ts, ./envelope-binding.ts):
 * its engine's `classes`, and each other root key of the record core's maps do not name that holds text, as `secret`,
 * after them in the record's own key order. Null stays null: a record of an engine the server does not serve is read
 * by `unclassifiedFields`.
 */
export function storedRecordClasses<T extends SecretFieldRecord>(
  connection: T,
  classes: DeclaredFieldClasses | null,
): DeclaredFieldClasses | null {
  if (classes === null) return null;
  const record = connection as unknown as Record<string, unknown>;
  const undeclared = Object.keys(record).filter(
    (key) => !isCoreField(key) && declaredClassOf(classes, key) === undefined && typeof record[key] === "string",
  );
  return undeclared.length === 0
    ? classes
    : [...classes, ...undeclared.map((field) => ({ field, class: "secret" as const }))];
}

/** The root keys bound into a record's sealed values under `classes`: core's identity keys and the granted ones. */
function rootIdentityKeys(classes: DeclaredFieldClasses | null): string[] {
  if (classes === null) return CONNECTION_IDENTITY_KEYS;
  const granted = classes.filter((declared) => declared.class === "identity" && !isCoreField(declared.field));
  return [...CONNECTION_IDENTITY_KEYS, ...granted.map(({ field }) => field)];
}

/** Sets `key` of `target` to `value` as an own data property, so a key such as `__proto__` stays a plain member. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

/**
 * The members an editable seed copy is stored with beyond `DatabaseConnection`: the managed payload's `roles` list and
 * `mcp` flag (`ManagedConnection` in src/lib/seed/types.ts). Core reads them itself, no engine declares a field under
 * either name (the SDK's `connectionRecordMember`), and neither is ever bound into a sealed value.
 */
const STORED_RECORD_MEMBERS: ReadonlySet<string> = new Set(["roles", "mcp"]);

/**
 * The root keys of `connection` no walk can classify under `classes`: with null, every key core's map does not name
 * except the stored record members core reads itself (`roles`, `mcp`), whatever its value's type, since only the
 * record's engine could classify it (a field it declares, a number or a flag a typed save stored as such, or a stray
 * value); none with classes. The store keeps a record that holds one exactly as stored (./connection-secrets.ts), since
 * its sealed values are bound to an identity projection that may include it.
 */
export function unclassifiedFields<T extends SecretFieldRecord>(
  connection: T,
  classes: DeclaredFieldClasses | null,
): string[] {
  if (classes !== null) return [];
  return Object.keys(connection).filter((key) => !isCoreField(key) && !STORED_RECORD_MEMBERS.has(key));
}

/**
 * Applies `transform` to each named field of `target` in place, passing the field's path (`prefix`
 * plus its name). A transform returning `undefined` DELETES the field rather than storing
 * undefined, and is counted. Returns the number deleted.
 *
 * An empty string is skipped: there is nothing to protect, and enveloping it would turn "no
 * password set" into a value the UI renders as a filled-in field.
 */
function mapSecretFields(
  target: Record<string, unknown>,
  keys: string[],
  prefix: string,
  transform: (value: string, path: string) => string | undefined,
): number {
  let dropped = 0;
  for (const key of keys) {
    if (!Object.hasOwn(target, key)) continue;
    const value = target[key];
    if (typeof value !== "string" || value.length === 0) continue;
    const next = transform(value, `${prefix}${key}`);
    if (next === undefined) {
      delete target[key];
      dropped += 1;
    } else {
      setOwn(target, key, next);
    }
  }
  return dropped;
}

/**
 * Walks one connection's three field groups. Both directions share this so the encrypt and decrypt
 * paths can never disagree about WHICH fields they cover - the classic way a round trip loses a
 * field is two walkers with two opinions.
 *
 * `path` is what a secret is stored under outside a connection: the field name at the root,
 * `ssl.<field>` or `sshTunnel.<field>` below it. `classes` are the record engine's granted classes, or null (see the
 * module's docblock).
 */
export function walkSecretFields<T extends SecretFieldRecord>(
  connection: T,
  transform: (value: string, path: string) => string | undefined,
  classes: DeclaredFieldClasses | null,
): { connection: T; dropped: number } {
  const copy: Record<string, unknown> = { ...connection };
  let dropped = mapSecretFields(copy, rootSecretKeys(copy, classes), "", transform);

  if (copy.ssl) {
    const ssl = { ...(copy.ssl as Record<string, unknown>) };
    dropped += mapSecretFields(ssl, SSL_SECRET_KEYS, "ssl.", transform);
    copy.ssl = ssl;
  }
  if (copy.sshTunnel) {
    const tunnel = { ...(copy.sshTunnel as Record<string, unknown>) };
    dropped += mapSecretFields(tunnel, SSH_TUNNEL_SECRET_KEYS, "sshTunnel.", transform);
    copy.sshTunnel = tunnel;
  }

  return { connection: copy as unknown as T, dropped };
}

/**
 * A copy with every secret field removed, for a reader that may use a connection but must not
 * hold its credentials: the browser, for a managed seed it opens by id
 * (GET /api/connections/managed). The same maps and walker as encryption, so a field classified
 * secret tomorrow is withheld here without a second list to remember. An empty value stays, as it
 * does in the walker: there is nothing in it to withhold.
 */
export function withoutSecretFields<T extends SecretFieldRecord>(
  connection: T,
  classes: DeclaredFieldClasses | null,
): T {
  return walkSecretFields(connection, () => undefined, classes).connection;
}

/**
 * Every non-empty secret of a connection, keyed by its path (`password`, `ssl.clientKey`,
 * `sshTunnel.passphrase`, ...). The same walk as encryption, so a field classified secret tomorrow
 * is collected here without a second list to remember. The input is not changed.
 */
export function secretFieldValues<T extends SecretFieldRecord>(
  connection: T,
  classes: DeclaredFieldClasses | null,
): Record<string, string> {
  const values: Record<string, string> = {};
  walkSecretFields(
    connection,
    (value, path) => {
      setOwn(values, path, value);
      return value;
    },
    classes,
  );
  return values;
}

/**
 * The identity projection of a connection: the fields classified `identity` that the record holds, core's and those its
 * engine is granted under `classes`, which every sealed value of the record is bound to (./envelope-binding.ts).
 *
 * Taken from the record as the store holds it, so the seal side (the record as written) and the open side (the record
 * as read back) project the same value for every shape the store can hold: the record is first shaped by
 * `walkSecretFields`, as every write is, and passed through JSON, as the store keeps it. Then every root key classified
 * identity that is present is kept, and for `ssl` and `sshTunnel` the identity keys of the container when it is a plain
 * object, or the container value itself (null, a string, a number) when it is not.
 */
export function identityFields<T extends SecretFieldRecord>(
  record: T,
  classes: DeclaredFieldClasses | null,
): Record<string, unknown> {
  const shaped = walkSecretFields(record, (value) => value, classes).connection;
  const stored = JSON.parse(JSON.stringify(shaped)) as Record<string, unknown>;
  return projectIdentity(stored, classes);
}

/**
 * The same projection as `identityFields`, of `record` as it is given and without passing it through JSON, for a check
 * that must not serialize the record (`connectionBindingProblem` in ./envelope-binding.ts). A record reaches the store
 * from `JSON.parse` of a request body or of a stored row, so what it holds as given is what the store holds.
 */
export function identityFieldsAsGiven<T extends SecretFieldRecord>(
  record: T,
  classes: DeclaredFieldClasses | null,
): Record<string, unknown> {
  return projectIdentity(record as unknown as Record<string, unknown>, classes);
}

/** The identity keys `stored` holds under `classes`, and the identity keys of its `ssl` and `sshTunnel` containers. */
function projectIdentity(
  stored: Record<string, unknown>,
  classes: DeclaredFieldClasses | null,
): Record<string, unknown> {
  const identity: Record<string, unknown> = {};
  for (const key of rootIdentityKeys(classes)) {
    if (Object.hasOwn(stored, key)) setOwn(identity, key, stored[key]);
  }
  for (const [container, keys] of IDENTITY_CONTAINERS) {
    if (!Object.hasOwn(stored, container)) continue;
    const value = stored[container];
    if (!isPlainObject(value)) {
      identity[container] = value;
      continue;
    }
    const kept: Record<string, unknown> = {};
    for (const key of keys) {
      if (Object.hasOwn(value, key)) kept[key] = value[key];
    }
    identity[container] = kept;
  }
  return identity;
}

/** Every path of core's maps `walkSecretFields` can visit; a root key the record's engine classifies adds its own. */
const SECRET_PATHS = new Map<string, { container?: "ssl" | "sshTunnel"; key: string }>([
  ...CONNECTION_SECRET_KEYS.map((key) => [key, { key }] as const),
  ...SSL_SECRET_KEYS.map((key) => [`ssl.${key}`, { container: "ssl", key }] as const),
  ...SSH_TUNNEL_SECRET_KEYS.map((key) => [`sshTunnel.${key}`, { container: "sshTunnel", key }] as const),
]);

/** A container a path can be written into: an object, and not an array. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The secret paths of `connection` under `classes` that hold a value which is neither text nor null: a number, a
 * boolean, a list or an object, at a path of core's maps or at a root key its engine declares as secret. No credential
 * has that shape, and `walkSecretFields` visits text only, so such a value would pass every seal and every open
 * unexamined; the server store refuses it by path (./connection-secrets.ts). An undeclared key holding such a value is
 * not secret, so it is not named.
 */
export function nonTextSecretPaths<T extends SecretFieldRecord>(
  connection: T,
  classes: DeclaredFieldClasses | null,
): string[] {
  const record = connection as unknown as Record<string, unknown>;
  const declaredSecrets = (classes ?? []).filter(
    (declared) => declared.class === "secret" && !isCoreField(declared.field),
  );
  const paths: string[] = [];
  const targets: [string, { container?: "ssl" | "sshTunnel"; key: string }][] = [
    ...SECRET_PATHS,
    ...declaredSecrets.map(({ field }) => [field, { key: field }] as [string, { key: string }]),
  ];
  for (const [path, { container, key }] of targets) {
    const holder = container ? record[container] : record;
    if (!isPlainObject(holder) || !Object.hasOwn(holder, key)) continue;
    const value = holder[key];
    if (value !== undefined && value !== null && typeof value !== "string") paths.push(path);
  }
  return paths;
}

/** Where `path` is written: a path of core's maps, or a root key of the record, named by the path itself. */
function pathTarget(path: string): { container?: "ssl" | "sshTunnel"; key: string } {
  return SECRET_PATHS.get(path) ?? { key: path };
}

/**
 * A copy of `connection` without the values at `paths`, each a path `nonTextSecretPaths` names. The input is not
 * changed.
 */
export function withoutSecretPaths<T extends SecretFieldRecord>(connection: T, paths: readonly string[]): T {
  const copy: Record<string, unknown> = { ...connection };
  for (const path of paths) {
    const { container, key } = pathTarget(path);
    if (container) {
      const holder = { ...(copy[container] as Record<string, unknown>) };
      delete holder[key];
      copy[container] = holder;
    } else {
      delete copy[key];
    }
  }
  return copy as unknown as T;
}

/**
 * A copy of `connection` with each value of `values` written at its path, the inverse of
 * `secretFieldValues` under the same `classes`. The call throws on a path the classification does not call secret (a
 * public field, a container, `__proto__`, a field the engine declares readable or does not declare) or on one whose
 * container the connection does not have as an object, which a hand-edited settings entry can hold as a string or a
 * boolean: writing anything else would let a stored secret overwrite a field nobody stored as one. With classes, a root
 * path core's maps do not name is written where the engine declares it secret. The thrown message names the path,
 * never the value. The input is not changed; the record and each container written to are
 * copies, and a container no path writes into is left as it was.
 */
export function withSecretFieldValues<T extends SecretFieldRecord>(
  connection: T,
  values: Readonly<Record<string, string>>,
  classes: DeclaredFieldClasses | null,
): T {
  const copy: Record<string, unknown> = { ...connection };
  const copied = new Set<string>();
  for (const path of Object.keys(values)) {
    const engineSecret =
      classes !== null && !SECRET_PATHS.has(path) && !isCoreField(path) && declaredClassOf(classes, path) === "secret";
    const target: { container?: "ssl" | "sshTunnel"; key: string } | undefined = engineSecret
      ? { key: path }
      : SECRET_PATHS.get(path);
    if (!target) throw new Error(`"${path}" is not a secret field of a connection.`);
    let record = copy;
    if (target.container) {
      const container = copy[target.container];
      if (!isPlainObject(container)) {
        throw new Error(
          `"${path}" belongs in the connection's ${target.container} object, which this connection does not have.`,
        );
      }
      if (!copied.has(target.container)) {
        copy[target.container] = { ...container };
        copied.add(target.container);
      }
      record = copy[target.container] as Record<string, unknown>;
    }
    setOwn(record, target.key, values[path]);
  }
  return copy as unknown as T;
}
