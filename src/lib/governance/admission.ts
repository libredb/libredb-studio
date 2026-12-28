/**
 * Row admission under governance (docs/GOVERNANCE.md#row-admission-and-skip-codes): which rows of the governance
 * source's `connections_v1` become connections Studio serves.
 *
 * A control plane publishes each connection as a row of non-secret columns and sealed credentials. Studio checks every
 * row, in order, and leaves out with a skip code each row it cannot serve as written, instead of failing the whole
 * snapshot over one bad row:
 *
 * 1. `connection_id` has the published format, and no other row has the same id. Every row of a repeated id is
 *    skipped, because Studio cannot tell which one the control plane meant.
 * 2. The engine is one an admitted provider package serves (its engine record in the installed catalog, `serverEngine`
 *    in src/lib/db/server-catalog.ts), opens no file on Studio's host and keeps no single handle per file (its record's
 *    `grants.opensLocalFile` and `grants.singleWriterFile`), and `GOVERNANCE_ALLOWED_ENGINES` names it, skipped in that
 *    order as PROVIDER_UNKNOWN, ENGINE_UNSUPPORTED and ENGINE_NOT_ALLOWED. An engine only a refused package names is
 *    served by none, so it is PROVIDER_UNKNOWN. A single-writer engine is refused because its sessions are shared by
 *    every caller (`providerOwner` in src/lib/db/provider-cache-key.ts), so a per-user provider could not keep one
 *    governed user's session from another's.
 * 3. An engine whose provider reaches the whole server when its connection names no database (its engine record's
 *    `grants.serverLevelAtAdmission`) names one in the field that selects its database or in another that names one too
 *    (`namesDatabase` in src/lib/db/server-level.ts), skipped as SERVER_LEVEL_NOT_ALLOWED at the selecting field,
 *    because a server-level connection opens a session to every database its credential reaches. Where the record
 *    names no such field, its engine's request stating none while its row or the lack of one grants the level, no
 *    definition can be told scoped to one database, so every row of it is skipped, with no path.
 * 4. The definition holds only definition keys of the engine's entry in the governed engine catalog
 *    (`governedEngine` in engine-catalog.ts, docs/GOVERNANCE.md#engine-catalog), each with a value in its domain: the
 *    entry the manifest publishes, so a control plane that builds its connection form from it never writes a row Studio
 *    skips. A credential in the definition is told apart from any other key, because it belongs in an envelope: one of
 *    the contract's credential paths for every engine, or a credential key of the row's own engine. Its `host`,
 *    required while the engine's form shows it, is a host its engine's open takes, in the form the entry's host rule
 *    names (`hostFault`), so no governed row leaves the address to a package's own default or puts a user name, a path,
 *    a port, a query or a second host into the address a provider builds from it.
 * 5. The read envelope opens, its credential holding only the plaintext keys and the credential keys of the engine's
 *    entry, and the record merged from the row and its credentials
 *    (docs/GOVERNANCE.md#sealed-credentials-lsb1) passes `literalPackageSeedEntrySchema` of the row's engine record, the
 *    validation an operator's seed entry of that engine read in literal mode passes: the engine's own seed schema, which refuses by name each key its package
 *    declares no field for, and runs the package's field rules, declared choices and seed check over values as written.
 *    A seed check is package code run on Studio's server: it is handed the non-secret fields and only the names of the
 *    secrets that are set, and its sentence never reaches a skip, which carries the field and the code alone.
 * 6. A write envelope, when the row has one, opens and merges the same way; when it does not, the row is kept with read
 *    access only.
 *
 * A skip names the row, the credential level and the field it is about, and never a value. An item at the write level
 * keeps its row with read access only; every other item means the row was skipped. An admitted record carries the
 * server-only marker `literal: true`, so a `${NAME}` or Vault reference in a value the control plane set stays text and
 * is never resolved against Studio's environment or Vault.
 *
 * Nothing here reads the environment or a keyring: the caller passes the engines `GOVERNANCE_ALLOWED_ENGINES` names and
 * the function that opens an envelope, which is `openGovernedSecret` in the snapshot loader.
 */
import type { z } from "zod";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { connectionFieldShown, readHostName } from "@/lib/db/connection-field-rules";
import { DatabaseConfigError } from "@/lib/db/errors";
import { assertHostRule } from "@/lib/db/open-check";
import { type EngineRecord, serverEngine } from "@/lib/db/server-catalog";
import { namesDatabase } from "@/lib/db/server-level";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { literalPackageSeedEntrySchema, type ManagedConnection } from "@/lib/seed/types";
import { type DefinitionDomain, PLAINTEXT_KEYS, type SkippedItemSchema, type SNAPSHOT_READS } from "./contract";
import { governedEngine } from "./engine-catalog";
import type { EnvelopeCode } from "./hpke";
import { byCodeUnits } from "./jcs";
import { type OpenedSecret, SealedSecretError, type SecretBinding } from "./lsb1";

/** The columns the snapshot reads from `connections_v1` (docs/GOVERNANCE.md#snapshot-protocol). */
type ConnectionColumn = Extract<
  (typeof SNAPSHOT_READS)[number],
  { readonly object: "connections_v1" }
>["columns"][number];

/** A row of `connections_v1` as the governance source returned it: every column the snapshot reads, none trusted yet. */
export type ConnectionRow = Readonly<Record<ConnectionColumn, unknown>>;

/** One item of the heartbeat's `skipped` column, in the shape the manifest publishes. */
export type SkippedItem = z.infer<typeof SkippedItemSchema>;

type SkipCode = SkippedItem["code"];
type Level = SecretBinding["level"];

export interface AdmissionOptions {
  /** The connection type ids `GOVERNANCE_ALLOWED_ENGINES` names. */
  readonly allowedEngines: readonly string[];
  /**
   * Opens an envelope for its binding and returns the credential set it carries, admitting the credential keys of the
   * binding's engine beside the plaintext keys: `openGovernedSecret` in the loader.
   * A SealedSecretError leaves that level unopenable. Any other error is no row's fault, such as a keyring that does
   * not load, so admission throws it and the load fails instead of skipping every row.
   */
  readonly openSecret: (envelope: string, binding: SecretBinding, credentialKeys: readonly string[]) => OpenedSecret;
}

/** A connection Studio serves, with a record for each credential level admission could build. */
export interface AdmittedConnection {
  /** The row's `connection_id`. Its records carry it as `seed:<id>`, the namespace every connection route resolves. */
  readonly id: string;
  /** The record with the read credential. */
  readonly read: ManagedConnection;
  /** The record with the write credential, when the row has a write envelope that opened and merged. */
  readonly write?: ManagedConnection;
  /**
   * The envelope each record was opened from, as the governance source returned it. A reload that reads another one
   * for a level knows that the control plane sealed that credential again (docs/GOVERNANCE.md#snapshot-protocol), as it
   * must when the credential or the definition changes (docs/GOVERNANCE.md#sealed-credentials-lsb1), and tears down the
   * providers opened with the old one (`grant-diff.ts`). Sealed, so it reveals nothing, and like the records it is
   * never logged or reported.
   */
  readonly envelopes: { readonly read: string; readonly write?: string };
}

/** A row, or a row's write level, that admission left out. */
export interface AdmissionSkip {
  /** What the heartbeat and Studio's admin status report: ids, level, path and code, never a value. */
  readonly item: SkippedItem;
  /**
   * The code the envelope failed with, for READ_SECRET_UNOPENABLE and WRITE_SECRET_UNOPENABLE. The heartbeat item has no
   * field for it, so Studio's admin status and log line carry it instead.
   */
  readonly envelopeCode?: EnvelopeCode;
}

export interface AdmissionResult {
  /** The admitted connections, in row order. */
  readonly admitted: readonly AdmittedConnection[];
  /** The skips, in row order, at most one for each row. */
  readonly skipped: readonly AdmissionSkip[];
}

/** The format of `connection_id`, the rule the contract publishes for the column (docs/GOVERNANCE.md#row-semantics). */
const CONNECTION_ID = /^[a-z0-9-]{1,64}$/;

/**
 * A definition path by its segments, as a lookup key. A key that holds a dot is one segment, so a top-level key named
 * `ssl.mode` never passes for the `mode` of the `ssl` object.
 */
const pathKey = (segments: readonly string[]): string => JSON.stringify(segments);

/**
 * The definition paths that hold a credential for every engine: the plaintext keys of
 * docs/GOVERNANCE.md#sealed-credentials-lsb1, the agent's credential pair, an SSH tunnel and a TLS client key. A
 * credential belongs in an envelope, so one in a definition is DEFINITION_HAS_SECRET, which tells the operator more
 * than an unknown key would.
 */
const SECRET_PATHS: readonly string[] = [...PLAINTEXT_KEYS, "agentUser", "agentPassword", "sshTunnel", "ssl.clientKey"];

/** What step 4 reads of one engine's catalog entry, by path key. */
interface DefinitionTables {
  /** Each definition key of the engine with the domain of its values. */
  readonly domains: ReadonlyMap<string, DefinitionDomain>;
  /** The objects a definition key or a credential path reaches into, such as `ssl` for `ssl.mode`. */
  readonly nested: ReadonlySet<string>;
  /** The contract's credential paths and the engine's own credential keys. */
  readonly secrets: ReadonlySet<string>;
  /** The engine's credential keys, which its envelopes may carry beside the plaintext keys. */
  readonly credentialKeys: readonly string[];
}

const TABLES = new WeakMap<EngineRecord, DefinitionTables>();

/** The prefixes of a dotted path that are objects: `ssl` for `ssl.mode`, none for `host`. */
const prefixesOf = (path: string): string[] => {
  const segments = path.split(".");
  return segments.slice(1).map((_, index) => pathKey(segments.slice(0, index + 1)));
};

/** Step 4's tables of `record`'s engine, built once per record. */
function tablesOf(record: EngineRecord): DefinitionTables {
  const known = TABLES.get(record);
  if (known !== undefined) return known;
  const { definition, credentials } = governedEngine(record);
  const credentialKeys = credentials.map(({ key }) => key);
  const secretPaths = [...SECRET_PATHS, ...credentialKeys];
  const tables: DefinitionTables = {
    domains: new Map(definition.map(({ path, domain }) => [pathKey(path.split(".")), domain])),
    nested: new Set([...definition.map(({ path }) => path), ...secretPaths].flatMap(prefixesOf)),
    secrets: new Set(secretPaths.map((path) => pathKey(path.split(".")))),
    credentialKeys,
  };
  TABLES.set(record, tables);
  return tables;
}

const UNOPENABLE: Readonly<Record<Level, SkipCode>> = {
  read: "READ_SECRET_UNOPENABLE",
  write: "WRITE_SECRET_UNOPENABLE",
};

/** A JSON object as `JSON.parse` builds it, which is how the driver hands over a `jsonb` object. */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function inDomain(domain: DefinitionDomain, value: unknown): boolean {
  switch (domain.type) {
    case "string":
      return typeof value === "string" && (domain.enum === undefined || domain.enum.includes(value));
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && value >= domain.minimum && value <= domain.maximum;
    case "boolean":
      return typeof value === "boolean";
  }
}

interface Leaf {
  readonly segments: readonly string[];
  readonly value: unknown;
}

/**
 * The leaves of a definition, keys in code unit order so that the first fault does not depend on the order the
 * governance source stored them in. An object a path of `nested` reaches into is descended into; anything else is a
 * leaf, so `ssl` holding a string is a leaf that no domain admits.
 */
function leavesOf(
  object: Readonly<Record<string, unknown>>,
  parent: readonly string[],
  nested: ReadonlySet<string>,
): Leaf[] {
  return Object.keys(object)
    .sort(byCodeUnits)
    .flatMap((key) => {
      const segments = [...parent, key];
      const value = object[key];
      return nested.has(pathKey(segments)) && isPlainObject(value)
        ? leavesOf(value, segments, nested)
        : [{ segments, value }];
    });
}

interface Fault {
  readonly path?: string;
  readonly code: SkipCode;
}

/**
 * The first fault of a definition under its engine's tables: a credential before any key outside the engine's
 * definition keys or value outside its domain.
 */
function definitionFault(definition: Readonly<Record<string, unknown>>, tables: DefinitionTables): Fault | undefined {
  const leaves = leavesOf(definition, [], tables.nested);
  const secret = leaves.find((leaf) => tables.secrets.has(pathKey(leaf.segments)));
  if (secret !== undefined) return { path: secret.segments.join("."), code: "DEFINITION_HAS_SECRET" };
  const invalid = leaves.find((leaf) => {
    const domain = tables.domains.get(pathKey(leaf.segments));
    return domain === undefined || !inDomain(domain, leaf.value);
  });
  return invalid === undefined ? undefined : { path: invalid.segments.join("."), code: "DEFINITION_INVALID" };
}

const HOST_FAULT: Fault = Object.freeze({ path: "host", code: "DEFINITION_INVALID" });

/**
 * The fault of a definition's `host`, which step 4 has held to text, or nothing where its engine takes none or its open
 * takes it. A definition that names none while its engine's form shows the host is a fault, because a package may fall
 * back to a host of its own, such as the machine Studio runs on; one whose other fields hide the host, as a topology
 * that names its nodes does, needs none. The open takes a host by the open check's host rule (`assertHostRule` in
 * src/lib/db/open-check.ts), a bare host name or address, an endpoint URL of a scheme the record lists, or a name of
 * the engine's own. Of the last, a text none of the record's forms reads (`readHostName`) is a fault too: the open
 * hands it to the package, whose own open refuses it, so a row of it would be served and never open.
 */
function hostFault(
  record: EngineRecord,
  definition: Readonly<Record<string, unknown>>,
  tables: DefinitionTables,
): Fault | undefined {
  if (!Object.hasOwn(definition, "host")) {
    const named = tables.domains.has(pathKey(["host"]));
    return named && connectionFieldShown(record.fieldRules, "host", definition) ? HOST_FAULT : undefined;
  }
  const host = definition.host as string;
  const reading = record.connection.hostReading;
  if (reading !== null && readHostName(reading, host) === null) return HOST_FAULT;
  try {
    assertHostRule(record, host);
  } catch (error) {
    if (!(error instanceof DatabaseConfigError)) throw error;
    return HOST_FAULT;
  }
  return undefined;
}

/** What admission knows of a row once its id, engine and definition are admitted, with its engine record's grants. */
interface RowContext {
  readonly row: ConnectionRow;
  readonly id: string;
  /** The id of the engine record admission read, which is the row's `engine`. */
  readonly engine: string;
  /** The engine record admission read, whose seed schema each merged record is parsed by. */
  readonly record: EngineRecord;
  readonly grants: EngineGrants;
  readonly definition: Readonly<Record<string, unknown>>;
  /** The credential keys of the engine's catalog entry, which its envelopes may carry beside the plaintext keys. */
  readonly credentialKeys: readonly string[];
}

/** A column's value under `key`, or nothing for NULL, which the seed schema refuses in an optional field. */
const present = (key: string, value: unknown): Readonly<Record<string, unknown>> =>
  value === null || value === undefined ? {} : { [key]: value };

/**
 * The record merged from a row and one credential set (docs/GOVERNANCE.md#sealed-credentials-lsb1): the row's columns,
 * the definition and the credential, whose TLS client key and certificate join the definition's `ssl` object.
 */
function mergedRecord(
  { row, id, engine, grants, definition }: RowContext,
  secret: OpenedSecret,
): Record<string, unknown> {
  const { sslClientKey, sslClientCert, ...credential } = secret;
  const clientTls = { ...present("clientKey", sslClientKey), ...present("clientCert", sslClientCert) };
  const tls = definition.ssl as Readonly<Record<string, unknown>> | undefined;
  return {
    id,
    name: row.name,
    type: engine,
    ...present("environment", row.environment),
    ...present("group", row.group_name),
    ...present("color", row.color),
    managed: true,
    roles: ["*"],
    // Only where the product offers the engine to MCP clients (#246): elsewhere the seed schema refuses the opt-in.
    // An engine MCP reads only under a seed agent credential, or only beneath read roots a seed declares, is left off
    // too, since a governed record carries neither.
    ...(grants.exposable && !grants.agentCredentialRequired && !grants.readRootsRequired
      ? { mcp: row.mcp_enabled }
      : {}),
    ...definition,
    ...credential,
    ...(Object.keys(clientTls).length === 0 ? {} : { ssl: { ...tls, ...clientTls } }),
  };
}

/**
 * The credential set `envelope` carries, with the envelope it opened, or the code it fails with. A column that holds no
 * text holds no envelope.
 */
function openEnvelope(
  options: AdmissionOptions,
  envelope: unknown,
  binding: SecretBinding,
  credentialKeys: readonly string[],
): { readonly secret: OpenedSecret; readonly envelope: string } | { readonly envelopeCode: EnvelopeCode } {
  if (typeof envelope !== "string") return { envelopeCode: "FORMAT" };
  try {
    return { secret: options.openSecret(envelope, binding, credentialKeys), envelope };
  } catch (error) {
    if (error instanceof SealedSecretError) return { envelopeCode: error.code };
    throw error;
  }
}

/**
 * Where a validation issue is, as a skip path: the field it names. The seed schema reports a key its engine declares
 * no field for at the key itself.
 */
function pathOf(issue: z.core.$ZodIssue): { readonly path?: string } {
  const path = issue.path.map(String).join(".");
  return path === "" ? {} : { path };
}

/**
 * The record of one credential level, marked literal, with the envelope it was opened from, or the skip of that level.
 * The envelope is opened for this row's own binding, with the definition exactly as the governance source returned it,
 * so an envelope moved from another row or sealed for a changed definition fails AUTH_FAILED.
 */
function levelRecord(
  context: RowContext,
  level: Level,
  envelope: unknown,
  options: AdmissionOptions,
): { readonly record: ManagedConnection; readonly envelope: string } | { readonly skip: AdmissionSkip } {
  const { id, engine, record: served, definition, credentialKeys } = context;
  const opening = openEnvelope(options, envelope, { connectionId: id, level, engine, definition }, credentialKeys);
  if ("envelopeCode" in opening) {
    const item: SkippedItem = { kind: "connection", id, level, code: UNOPENABLE[level] };
    return { skip: { item, envelopeCode: opening.envelopeCode } };
  }
  const parsed = literalPackageSeedEntrySchema(served).safeParse(mergedRecord(context, opening.secret));
  if (!parsed.success) {
    return {
      skip: { item: { kind: "connection", id, level, ...pathOf(parsed.error.issues[0]), code: "DEFINITION_INVALID" } },
    };
  }
  const [record] = filterByRoles([parsed.data], ["*"]);
  return { record: Object.assign(record, { literal: true as const }), envelope: opening.envelope };
}

/** How a skip names a row whose id is malformed: as written, or by its JSON text when that is not a non-empty string. */
function rowName(id: unknown): string {
  if (typeof id === "string" && id !== "") return id;
  return JSON.stringify(id) ?? String(id);
}

interface RowOutcome {
  readonly connection?: AdmittedConnection;
  readonly skip?: AdmissionSkip;
}

const skipOf = (id: string, fault: Fault): RowOutcome => ({ skip: { item: { kind: "connection", id, ...fault } } });

/**
 * The outcome of one row, by the rules of the module docblock in order. The engine's record is read once, from the
 * server's catalog (`serverEngine` in src/lib/db/server-catalog.ts): a row whose engine is not text, names no engine,
 * or names one only refused packages name is PROVIDER_UNKNOWN, and every rule after it reads that one record, so an
 * engine of any admitted package, the distribution's or an operator's, is admitted by its record's grants alone.
 */
function admitRow(row: ConnectionRow, repeated: ReadonlySet<unknown>, options: AdmissionOptions): RowOutcome {
  const id = row.connection_id;
  if (typeof id !== "string" || !CONNECTION_ID.test(id) || repeated.has(id)) {
    return skipOf(rowName(id), { path: "connection_id", code: "DEFINITION_INVALID" });
  }
  const served = serverEngine(row.engine);
  if (served.kind !== "served") return skipOf(id, { code: "PROVIDER_UNKNOWN" });
  const { id: engine, grants } = served.engine;
  const record = served.engine;
  if (grants.opensLocalFile || grants.singleWriterFile) return skipOf(id, { code: "ENGINE_UNSUPPORTED" });
  if (!options.allowedEngines.includes(engine)) return skipOf(id, { code: "ENGINE_NOT_ALLOWED" });
  const definition = row.definition;
  if (!isPlainObject(definition)) return skipOf(id, { path: "definition", code: "DEFINITION_INVALID" });
  // A definition that names no database at the engine's server level reaches the whole server.
  const serverLevel = grants.serverLevelAtAdmission;
  if (serverLevel !== null) {
    if (serverLevel.field === null) return skipOf(id, { code: "SERVER_LEVEL_NOT_ALLOWED" });
    if (!namesDatabase(serverLevel, definition)) {
      return skipOf(id, { path: serverLevel.field, code: "SERVER_LEVEL_NOT_ALLOWED" });
    }
  }
  const tables = tablesOf(record);
  const fault = definitionFault(definition, tables) ?? hostFault(record, definition, tables);
  if (fault !== undefined) return skipOf(id, fault);

  const context: RowContext = { row, id, engine, record, grants, definition, credentialKeys: tables.credentialKeys };
  const read = levelRecord(context, "read", row.read_secret, options);
  if ("skip" in read) return read;
  const readOnly: AdmittedConnection = { id, read: read.record, envelopes: { read: read.envelope } };
  if (row.write_secret === null || row.write_secret === undefined) return { connection: readOnly };
  const write = levelRecord(context, "write", row.write_secret, options);
  if ("skip" in write) return { connection: readOnly, skip: write.skip };
  const envelopes = { read: read.envelope, write: write.envelope };
  return { connection: { id, read: read.record, write: write.record, envelopes } };
}

/**
 * Admits the rows of `connections_v1` by the rules of docs/GOVERNANCE.md#row-admission-and-skip-codes, in order, and
 * returns the connections Studio serves together with a skip for every row, or write level of a row, it left out.
 *
 * It throws only what `options.openSecret` throws other than a SealedSecretError: a fault of the process, not of a row.
 */
export function admitConnectionRows(rows: readonly ConnectionRow[], options: AdmissionOptions): AdmissionResult {
  const seen = new Set<unknown>();
  const repeated = new Set<unknown>();
  for (const { connection_id: id } of rows) (seen.has(id) ? repeated : seen).add(id);

  const admitted: AdmittedConnection[] = [];
  const skipped: AdmissionSkip[] = [];
  for (const row of rows) {
    const { connection, skip } = admitRow(row, repeated, options);
    if (connection !== undefined) admitted.push(connection);
    if (skip !== undefined) skipped.push(skip);
  }
  return { admitted, skipped };
}
