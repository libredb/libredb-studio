/**
 * The pure helpers of the upgrade rehearsal (tests/live/upgrade-from-release-live.ts), under unit test in
 * tests/unit/upgrade-from-release.test.ts.
 *
 * The seed is built from the released version's own field tables, so a field the released dialog saved is seeded
 * whether or not the candidate still knows it. A release whose payload carries a bundled providers directory (2.0.0 and
 * later) states them in the manifests of that directory's packages; an earlier one in its source text
 * (`git show <tag>:<path>`). Every secret value is a marker the caller mints at run time; the manifest keeps the
 * SHA-256 of each, never the value.
 */
import { createHash, createHmac } from "node:crypto";

/**
 * The released source files the seed reads its tables from: the field rows only for a release before 2.0.0, whose
 * payload has no bundled providers directory; the core secret classes for every release.
 */
export const RELEASED_FIELDS_SOURCE = "src/lib/db/connection-fields.ts";
export const RELEASED_SECRETS_SOURCE = "src/lib/storage/secret-fields.ts";

/** The lock of a payload's bundled providers directory, which lists each package placed there. */
export const PROVIDERS_LOCK = "providers.lock.json";

/** Each type's connection fields, in the order the released dialog draws them. */
export type FieldRows = Readonly<Record<string, readonly string[]>>;

/** The secret keys of a connection, of its TLS settings and of its SSH tunnel. */
export interface SecretClasses {
  readonly connection: readonly string[];
  readonly ssl: readonly string[];
  readonly sshTunnel: readonly string[];
}

/** A stored connection as the storage routes carry it: plain JSON. */
export type StoredConnection = { readonly id: string; readonly type?: string } & Record<string, unknown>;

/** One secret value the seed sent: where it is, and the SHA-256 of its plaintext. */
export interface ManifestEntry {
  readonly id: string;
  readonly path: string;
  readonly sha256: string;
}

/** Whether a value is a JSON object: neither null nor a list. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `value` read as a JSON object, or throws naming `what`. */
export function objectOf(value: unknown, what: string): Record<string, unknown> {
  if (!isObject(value)) throw new Error(`${what} is not an object`);
  return value;
}

/** `value` read as a string, or throws naming `what`. */
export function stringOf(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`${what} is not a string`);
  return value;
}

/** `value` read as a boolean, or throws naming `what`. */
export function booleanOf(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${what} is not a boolean`);
  return value;
}

/** A flag a store keeps as the integer 0 or 1 (SQLite and PostgreSQL `disabled`), read as a boolean, or throws naming `what`. */
export function flagOf(value: unknown, what: string): boolean {
  if (value !== 0 && value !== 1) throw new Error(`${what} is not a stored flag, 0 or 1`);
  return value === 1;
}

/** `value` read as a string or null, or throws naming `what`. */
export function nullableStringOf(value: unknown, what: string): string | null {
  return value === null ? null : stringOf(value, what);
}

/** `value` read as a list, or throws naming `what`. */
export function arrayOf(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`);
  return value;
}

/** `value` read as a list of strings, or throws naming the first item that is not one. */
export function stringListOf(value: unknown, what: string): string[] {
  return arrayOf(value, what).map((item, index) => stringOf(item, `${what}[${index}]`));
}

/** `value` read as a list of stored connections, each with a string id and, where it has one, a string type. */
export function storedConnectionsOf(value: unknown, what: string): StoredConnection[] {
  return arrayOf(value, what).map((item, index) => {
    const record = objectOf(item, `${what}[${index}]`);
    const id = stringOf(record.id, `${what}[${index}].id`);
    if (record.type !== undefined) stringOf(record.type, `${what}[${index}].type`);
    return Object.assign(record, { id });
  });
}

/** Capture group `index` of a regular expression's match, or throws naming the match when it took no part. */
export function groupOf(match: readonly (string | undefined)[], index: number): string {
  return stringOf(match[index], `group ${index} of ${match[0]}`);
}

/** The message of what a `catch` caught: an Error's message, else its text. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The text between the `{` that follows `marker` and its matching `}`, or throws naming `marker`. */
function braceBlock(source: string, marker: string): string {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`the released source holds no ${marker}`);
  const open = source.indexOf("{", start + marker.length);
  if (open < 0) throw new Error(`the released source holds no object after ${marker}`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  throw new Error(`the object after ${marker} is not closed`);
}

/** The quoted strings of a text, in order. */
function quoted(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"/g)].map((match) => groupOf(match, 1));
}

/** Reads `CONNECTION_FIELD_ROWS` of the released `connection-fields.ts`: each type's fields, in order. */
export function parseConnectionFieldRows(source: string): Record<string, string[]> {
  const block = braceBlock(source, "const CONNECTION_FIELD_ROWS");
  const rows: Record<string, string[]> = {};
  for (const match of block.matchAll(/(\w+):\s*\[([^\]]*)\]/g)) rows[groupOf(match, 1)] = quoted(groupOf(match, 2));
  if (Object.keys(rows).length === 0) throw new Error("CONNECTION_FIELD_ROWS holds no type");
  return rows;
}

/** Reads `SEED_ONLY_FIELDS` of the released `connection-fields.ts`: each engine's fields no dialog draws. */
export function parseSeedOnlyFields(source: string): Record<string, string[]> {
  const block = braceBlock(source, "export const SEED_ONLY_FIELDS");
  const result: Record<string, string[]> = {};
  for (const match of block.matchAll(/(\w+):\s*([A-Z_]+_SEED_ONLY_FIELDS)/g)) {
    const constant = groupOf(match, 2);
    const fields = braceBlock(source, `const ${constant}`);
    const list = /fields:\s*Object\.freeze\(\[([^\]]*)\]/.exec(fields);
    if (list === null) throw new Error(`${constant} holds no fields list`);
    result[groupOf(match, 1)] = quoted(groupOf(list, 1));
  }
  return result;
}

/** The keys a released class table marks `secret`. */
function secretKeys(source: string, table: string): string[] {
  const block = braceBlock(source, `export const ${table}`);
  return [...block.matchAll(/(\w+):\s*"secret"/g)].map((match) => groupOf(match, 1));
}

/** Reads the released `secret-fields.ts`: which keys of a connection, its TLS settings and its SSH tunnel are secret. */
export function parseSecretFieldClasses(source: string): SecretClasses {
  return {
    connection: secretKeys(source, "CONNECTION_FIELDS"),
    ssl: secretKeys(source, "SSL_FIELDS"),
    sshTunnel: secretKeys(source, "SSH_TUNNEL_FIELDS"),
  };
}

/** The version a payload's `package.json` states, which is the bare semver tag it was released under. */
export function payloadVersion(packageJson: string): string {
  const version = objectOf(JSON.parse(packageJson), "the payload's package.json").version;
  if (typeof version !== "string" || version === "") throw new Error("the payload's package.json states no version");
  return version;
}

/** The path, under the bundled providers directory, of the manifest of each package its lock lists. */
export function bundledManifestPaths(lock: string): string[] {
  const entries = objectOf(JSON.parse(lock), PROVIDERS_LOCK).entries;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error(`${PROVIDERS_LOCK} lists no entries`);
  return entries.map((entry, index) => {
    const record = objectOf(entry, `${PROVIDERS_LOCK} entries[${index}]`);
    const name = stringOf(record.name, `${PROVIDERS_LOCK} entries[${index}].name`);
    const version = stringOf(record.version, `${PROVIDERS_LOCK} entries[${index}].version`);
    return `${name}/${version}/libredb-provider.json`;
  });
}

/**
 * Reads the field tables of a release from the manifests of its bundled packages: each engine's `connection.fields` in
 * the order its dialog draws them, its `connection.seedOnly.fields`, and the core secret classes with each field an
 * engine declares `secret` added to the connection's.
 */
export function parseManifestFieldTables(
  manifests: readonly unknown[],
  core: SecretClasses,
): { fieldRows: Record<string, string[]>; seedOnly: Record<string, string[]>; secrets: SecretClasses } {
  const fieldRows: Record<string, string[]> = {};
  const seedOnly: Record<string, string[]> = {};
  const declaredSecrets: string[] = [];
  for (const manifest of manifests) {
    const engines = objectOf(manifest, "a bundled manifest").engines;
    if (!Array.isArray(engines)) throw new Error("a bundled manifest holds no engines");
    for (const engine of engines) {
      const record = objectOf(engine, "a bundled manifest's engine");
      const id = stringOf(record.id, "a bundled manifest's engine id");
      const connection = record.connection;
      if (!isObject(connection) || !Array.isArray(connection.fields)) {
        throw new Error(`the engine ${id} states no connection fields`);
      }
      if (id in fieldRows) throw new Error(`two bundled manifests declare the engine ${id}`);
      fieldRows[id] = stringListOf(connection.fields, `the engine ${id}'s connection.fields`);
      if (connection.seedOnly !== undefined) {
        const fields = objectOf(connection.seedOnly, `the engine ${id}'s connection.seedOnly`).fields;
        seedOnly[id] = stringListOf(fields, `the engine ${id}'s connection.seedOnly.fields`);
      }
      const declaredFields =
        connection.declaredFields === undefined
          ? []
          : arrayOf(connection.declaredFields, `the engine ${id}'s connection.declaredFields`);
      for (const [index, declared] of declaredFields.entries()) {
        const what = `the engine ${id}'s connection.declaredFields[${index}]`;
        const field = objectOf(declared, what);
        const name = stringOf(field.name, `${what}.name`);
        if (stringOf(field.class, `${what}.class`) === "secret" && !declaredSecrets.includes(name)) {
          declaredSecrets.push(name);
        }
      }
    }
  }
  return {
    fieldRows,
    seedOnly,
    secrets: {
      connection: [...core.connection, ...declaredSecrets.filter((name) => !core.connection.includes(name))],
      ssl: core.ssl,
      sshTunnel: core.sshTunnel,
    },
  };
}

/** Each field exactly one engine declares, with that engine. */
export function singleEngineFields(rows: FieldRows): Record<string, string> {
  const owners = new Map<string, string[]>();
  for (const [type, fields] of Object.entries(rows)) {
    for (const field of fields) owners.set(field, [...(owners.get(field) ?? []), type]);
  }
  const result: Record<string, string> = {};
  for (const [field, types] of owners) {
    const [only, ...others] = types;
    if (only !== undefined && others.length === 0) result[field] = only;
  }
  return result;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Each non-empty secret string of a connection, by its path (`password`, `ssl.clientKey`, `sshTunnel.password`). */
export function secretEntries(
  connection: Record<string, unknown>,
  secrets: SecretClasses,
): { path: string; value: string }[] {
  const entries: { path: string; value: string }[] = [];
  const walk = (target: unknown, keys: readonly string[], prefix: string): void => {
    if (!isObject(target)) return;
    for (const key of keys) {
      const value = target[key];
      if (typeof value === "string" && value !== "") entries.push({ path: `${prefix}${key}`, value });
    }
  };
  walk(connection, secrets.connection, "");
  walk(connection.ssl, secrets.ssl, "ssl.");
  walk(connection.sshTunnel, secrets.sshTunnel, "sshTunnel.");
  return entries;
}

/** The value at a dotted path of a connection, or undefined. */
function valueAt(connection: Record<string, unknown>, path: string): unknown {
  let target: unknown = connection;
  for (const part of path.split(".")) {
    if (!isObject(target)) return undefined;
    target = target[part];
  }
  return target;
}

/** A public value for a field, the same on every run: what a user could have typed, never a credential. */
const PUBLIC_VALUES: Readonly<Record<string, unknown>> = {
  port: 4000,
  user: "seed_user",
  database: "seed_db",
  schema: "seed_schema",
  saslMechanism: "SCRAM-SHA-256",
  allowInsecureAuth: true,
  authMethod: "keypair",
  amqpPort: "5672",
  securityMode: "SignAndEncrypt",
  serverCertificateThumbprint: "0123456789abcdef0123456789abcdef01234567",
  hostKeyFingerprint: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  registerMap: '{"points":[{"name":"t1","kind":"holding","address":0}]}',
  namespaces: "default,kube-system",
  dataServers: "oxia-0.upgrade.invalid:6648,oxia-1.upgrade.invalid:6648",
  apiPath: "/k8s/clusters/c-upgrade",
  agentReadRoots: ["Objects"],
  topology: "standalone",
};

/** The value the seed writes for `field` of a `type` record, minting a marker for each secret. */
function fieldValue(field: string, type: string, secrets: SecretClasses, mint: () => string): unknown {
  if (field === "connectionString") return `${type}://seed_user:${mint()}@${type}.upgrade.invalid:4000/seed_db`;
  if (secrets.connection.includes(field)) return mint();
  if (field === "host") return `${type}.upgrade.invalid`;
  return field in PUBLIC_VALUES ? PUBLIC_VALUES[field] : `${field}-${type}`;
}

export interface SeedInput {
  readonly fieldRows: FieldRows;
  readonly seedOnly: FieldRows;
  readonly secrets: SecretClasses;
  readonly mint: () => string;
  readonly createdAt: string;
  /** The database path of each file type's record, which opens with no server. */
  readonly files: Readonly<Record<string, string>>;
}

export interface Seed {
  readonly connections: StoredConnection[];
  readonly manifest: ManifestEntry[];
}

/**
 * One record per released type carrying every field it declares, then one record per stored credential kind, and one
 * PostgreSQL record carrying each field only another engine declares, seed-only fields included.
 */
export function buildSeedConnections(input: SeedInput): Seed {
  const { fieldRows, seedOnly, secrets, mint, createdAt, files } = input;
  const record = (id: string, type: string, fields: Record<string, unknown>): StoredConnection => ({
    id,
    name: id,
    type,
    createdAt,
    ...fields,
  });
  const connections: StoredConnection[] = Object.entries(fieldRows).map(([type, fields]) => {
    const values: Record<string, unknown> = {};
    for (const field of [...fields, ...(seedOnly[type] ?? [])]) {
      values[field] = fieldValue(field, type, secrets, mint);
    }
    if (files[type] !== undefined) values.database = files[type];
    return record(`upgrade-type-${type}`, type, values);
  });
  const login = { host: "postgres.upgrade.invalid", port: 5432, user: "seed_user", database: "seed_db" };
  const others: Record<string, unknown> = {};
  for (const [field, type] of Object.entries(singleEngineFields(fieldRows))) {
    if (type !== "postgres") others[field] = fieldValue(field, type, secrets, mint);
  }
  for (const [type, fields] of Object.entries(seedOnly)) {
    for (const field of fields)
      if (type !== "postgres" && !(field in others)) others[field] = fieldValue(field, type, secrets, mint);
  }
  connections.push(
    record("upgrade-kind-connection-string", "postgres", {
      connectionString: fieldValue("connectionString", "postgres", secrets, mint),
    }),
    record("upgrade-kind-ssl", "postgres", {
      ...login,
      password: mint(),
      ssl: {
        mode: "verify-full",
        caCert: "ca-certificate-text",
        clientCert: "client-certificate-text",
        clientKey: mint(),
      },
    }),
    record("upgrade-kind-ssh-password", "postgres", {
      ...login,
      password: mint(),
      sshTunnel: {
        enabled: true,
        host: "bastion.upgrade.invalid",
        port: 22,
        username: "tunnel",
        authMethod: "password",
        password: mint(),
      },
    }),
    record("upgrade-kind-ssh-key", "postgres", {
      ...login,
      password: mint(),
      sshTunnel: {
        enabled: true,
        host: "bastion.upgrade.invalid",
        port: 22,
        username: "tunnel",
        authMethod: "privateKey",
        privateKey: mint(),
        passphrase: mint(),
        hostKeyFingerprint: "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
      },
    }),
    record("upgrade-kind-agent", "postgres", {
      ...login,
      password: mint(),
      agentUser: "agent_reader",
      agentPassword: mint(),
    }),
    record("upgrade-kind-other-engines-fields", "postgres", { ...login, password: mint(), ...others }),
  );
  return { connections, manifest: manifestOf(connections, secrets) };
}

/** The manifest of a list of connections: each secret value's place and SHA-256. */
export function manifestOf(connections: readonly StoredConnection[], secrets: SecretClasses): ManifestEntry[] {
  return connections.flatMap((connection) =>
    secretEntries(connection, secrets).map((entry) => ({
      id: connection.id,
      path: entry.path,
      sha256: sha256Hex(entry.value),
    })),
  );
}

/** Each manifest entry whose value is missing from `connections` or does not hash to its digest, named without the value. */
export function secretHashProblems(
  connections: readonly Record<string, unknown>[],
  manifest: readonly ManifestEntry[],
): string[] {
  const problems: string[] = [];
  const missing = new Set<string>();
  for (const entry of manifest) {
    const connection = connections.find((each) => each.id === entry.id);
    if (connection === undefined) {
      if (!missing.has(entry.id)) problems.push(`connection ${entry.id} is missing`);
      missing.add(entry.id);
      continue;
    }
    const value = valueAt(connection, entry.path);
    if (typeof value !== "string") problems.push(`${entry.id} ${entry.path} is missing`);
    else if (sha256Hex(value) !== entry.sha256)
      problems.push(`${entry.id} ${entry.path} does not hash to the recorded digest`);
  }
  return problems;
}

/** The identity of a list item: its `id` when it has one, else its JSON text. */
function itemId(item: unknown): string {
  if (isObject(item) && typeof item.id === "string") return item.id;
  return typeof item === "string" ? item : JSON.stringify(item);
}

/** Each difference between two JSON values under `path`, with the values; secrets are compared by the manifest instead. */
function differences(expected: unknown, actual: unknown, path: string): string[] {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const byId = new Map(actual.map((item) => [itemId(item), item]));
    return expected.flatMap((item) => {
      const id = itemId(item);
      return byId.has(id) ? differences(item, byId.get(id), `${path}[${id}]`) : [];
    });
  }
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (isObject(expected) && isObject(actual)) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])];
    return keys.flatMap((key) => differences(expected[key], actual[key], `${path}.${key}`));
  }
  return JSON.stringify(expected) === JSON.stringify(actual)
    ? []
    : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}

/** Per collection: a missing collection, a count change, each id dropped or added, and each field that differs. */
export function collectionProblems(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [collection, expected] of Object.entries(before)) {
    if (!(collection in after)) {
      problems.push(`${collection}: missing`);
      continue;
    }
    const actual = after[collection];
    if (Array.isArray(expected) && Array.isArray(actual)) {
      if (expected.length !== actual.length) {
        problems.push(`${collection}: ${expected.length} item(s) before, ${actual.length} after`);
      }
      const afterIds = new Set(actual.map(itemId));
      const beforeIds = new Set(expected.map(itemId));
      for (const id of beforeIds) if (!afterIds.has(id)) problems.push(`${collection}: id ${id} is missing`);
      for (const id of afterIds) if (!beforeIds.has(id)) problems.push(`${collection}: id ${id} was added`);
    }
    problems.push(...differences(expected, actual, collection));
  }
  return problems;
}

/** What the candidate's masking policy changed or lost of the released rules; it may hold built-in rules beside them. */
export function maskingPolicyProblems(
  released: { readonly patterns: readonly { readonly id: string }[] },
  policy: Record<string, unknown>,
): string[] {
  const ids = new Set(arrayOf(policy.patterns, "the patterns of the masking policy").map(itemId));
  return [
    ...released.patterns.filter(({ id }) => !ids.has(id)).map(({ id }) => `masking policy: rule ${id} is missing`),
    ...differences(released, policy, "masking policy"),
  ];
}

/** How many strings anywhere in `value` are a version 1 and a version 2 envelope. */
export function envelopeCounts(value: unknown): { v1: number; v2: number } {
  const counts = { v1: 0, v2: 0 };
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      if (node.startsWith("v1:")) counts.v1 += 1;
      else if (node.startsWith("v2:")) counts.v2 += 1;
    } else if (Array.isArray(node)) node.forEach(walk);
    else if (typeof node === "object" && node !== null) Object.values(node).forEach(walk);
  };
  walk(value);
  return counts;
}

/** The dotted path of each envelope among a connection's fields and nested objects; lists are not walked. */
export function sealedPaths(connection: Record<string, unknown>): string[] {
  const paths: string[] = [];
  const walk = (target: Record<string, unknown>, prefix: string): void => {
    for (const [key, value] of Object.entries(target)) {
      if (typeof value === "string" && (value.startsWith("v1:") || value.startsWith("v2:")))
        paths.push(`${prefix}${key}`);
      else if (isObject(value)) walk(value, `${prefix}${key}.`);
    }
  };
  walk(connection, "");
  return paths;
}

/** Each envelope of a list of stored connections whose place the manifest does not name, as `<id> <path>`. */
export function sealedBeyondManifest(
  connections: readonly StoredConnection[],
  manifest: readonly ManifestEntry[],
): string[] {
  const named = new Set(manifest.map((entry) => `${entry.id} ${entry.path}`));
  return connections
    .flatMap((connection) => sealedPaths(connection).map((place) => `${connection.id} ${place}`))
    .filter((place) => !named.has(place));
}

/** The envelope state a store records: its `storage_meta` row `credential_envelope`, absent while version 1 is read. */
export type EnvelopeState = "v1-accepted" | "v1-retired";

/** The envelope state of a store's `storage_meta` rows, null when the table does not exist. */
export function storeEnvelopeState(meta: Readonly<Record<string, string>> | null): EnvelopeState {
  const recorded = meta?.credential_envelope;
  if (recorded === undefined) return "v1-accepted";
  if (recorded === "v2") return "v1-retired";
  throw new Error(`storage_meta credential_envelope is ${JSON.stringify(recorded)}, neither absent nor "v2"`);
}

/** The start of the line a store that accepts version 1 logs at initialize, and of the line one that retired it logs. */
const V1_ACCEPTED_LINE = "Stored credentials still accept the version 1 envelope";
const RETIRED_IN_STORE_LINE =
  "This store refuses version 1 envelopes and unsealed values because its storage_meta row credential_envelope records version 1 as retired";

/** How many times a log holds each of the two envelope lines a server logs once per process at initialize. */
export function envelopeWarnings(log: string): { v1Accepted: number; retiredInStore: number } {
  const lines = log.split("\n");
  return {
    v1Accepted: lines.filter((line) => line.includes(V1_ACCEPTED_LINE)).length,
    retiredInStore: lines.filter((line) => line.includes(RETIRED_IN_STORE_LINE)).length,
  };
}

/** The prefix of the candidate's line for a stored secret it could not read. */
const UNDECRYPTABLE_PREFIX = "Stored connection secrets could not be decrypted";
const REFUSAL_REASONS = ["engine-unserved", "mixed", "not-text", "unbindable", "retired", "unopenable"];

/** Each log line that reports a stored secret not read, or names one of the read's refusal reasons. */
export function logProblems(log: string): string[] {
  return log
    .split("\n")
    .filter(
      (line) => line.includes(UNDECRYPTABLE_PREFIX) || REFUSAL_REASONS.some((reason) => line.includes(`(${reason})`)),
    );
}

export interface ResealReport {
  readonly backup: string;
  readonly resealed: number;
  readonly kept: number;
  /** Each "left N value(s)" or "left N row(s)" line, which the oracle expects none of. */
  readonly leftLines: string[];
}

const RESEAL_LINE =
  /STORAGE_ENCRYPTION_RESEAL: backed up the store to (.+?), re-sealed (\d+) value\(s\) and kept (\d+) already sealed for their place; version 1 is retired\./;

/** The re-sealing start's report line, read, or null when the log holds none. */
export function resealReport(log: string): ResealReport | null {
  const match = RESEAL_LINE.exec(log);
  if (match === null) return null;
  return {
    backup: groupOf(match, 1),
    resealed: Number(groupOf(match, 2)),
    kept: Number(groupOf(match, 3)),
    leftLines: log
      .split("\n")
      .filter((line) => line.includes("STORAGE_ENCRYPTION_RESEAL: left "))
      .map((line) => line.trim()),
  };
}

/** Whether the log holds the line of a re-seal asked of a store that had retired version 1 already. */
export function resealAlreadyRetired(log: string): boolean {
  return log.includes("STORAGE_ENCRYPTION_RESEAL: this store retired version 1 already");
}

/** Decodes RFC 4648 base32, without padding. */
function base32Bytes(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text.replace(/=+$/, "").toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error("the TOTP secret is not base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** The six-digit RFC 6238 code (SHA-1, 30 second steps) of a base32 secret at a Unix time in seconds. */
export function totpCode(secret: string, unixSeconds: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(unixSeconds / 30)));
  const digest = createHmac("sha1", base32Bytes(secret)).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

/** The files whose digest changed, was added or was removed between two path-to-digest maps. */
export function treeDiff(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): { changed: string[]; added: string[]; removed: string[] } {
  return {
    changed: [...before].filter(([file, digest]) => after.has(file) && after.get(file) !== digest).map(([f]) => f),
    added: [...after.keys()].filter((file) => !before.has(file)),
    removed: [...before.keys()].filter((file) => !after.has(file)),
  };
}

/** `text` with every occurrence of each non-empty value replaced, the longest first so no part of one survives. */
export function redact(text: string, values: readonly string[]): string {
  return [...values]
    .filter((value) => value !== "")
    .sort((a, b) => b.length - a.length)
    .reduce((result, value) => result.split(value).join("<redacted>"), text);
}

/** The assignments of a YunoHost `conf/env`, each `__NAME__` filled from `values`; an unknown one throws by name. */
export function yunohostEnvironment(envFile: string, values: Readonly<Record<string, string>>): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const line of envFile.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const equals = trimmed.indexOf("=");
    if (equals < 0) throw new Error(`conf/env line is not an assignment: ${trimmed}`);
    environment[trimmed.slice(0, equals)] = trimmed
      .slice(equals + 1)
      .replace(/__([A-Z_]+?)__/g, (whole: string, name: string) => {
        const value = values[name];
        if (value === undefined) throw new Error(`conf/env names ${whole}, which the rehearsal does not fill`);
        return value;
      });
  }
  return environment;
}
