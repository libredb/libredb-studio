/**
 * Maps an open's context to the options the InfluxDB client opens its transport with (InfluxDB spec 6.2), for both
 * type-ids: the endpoint, the one Authorization header of I6, the TLS mapping, the plaintext rule of I7 with its
 * consent, the database field, the read-only seed stage of R23 and the bounds of 5.5. No socket opens here: every
 * refusal is a DatabaseConfigError raised before any client is built, and none repeats the value it refuses.
 *
 * The facts come from the call's context: the engine the open is for (`ctx.engine`), the connection's fields
 * (`ctx.connection`), the SSL / TLS settings (`ctx.tls`), the far end of an SSH tunnel Studio opened
 * (`ctx.tunnelFarEnd`), the seed the connection came from (`ctx.seedId`) and whether its read-only mode refuses writes
 * (`ctx.policy.refuseWrites`). A connection sent to Studio's API arrives as the caller wrote it, so every field read
 * is checked before it is used, and a field of another type is refused, naming the field. A null reads as absent, as
 * does an empty string in a text field, which the dialog writes for a blank box.
 *
 * The credential travels as one `authorization` header, set once per connection, and nowhere else: never in a URL,
 * a query string or a body (E14). `AUTHORIZATION_BY_TYPE` is the whole rule: `influxdb` sends Basic with a user and
 * a password and `Token` with a password alone, which a 1.x server reads as a user's password and a 2.x or 3.x
 * server as a token; `influxdb3` sends `Bearer` and has no user name, which Studio refuses before the package is
 * called (the manifest's `connection.refused`).
 *
 * Through an SSH tunnel the origin dialled is the local forward, while the endpoint a sentence names, the host the
 * plaintext rule judges and the identity a certificate is checked against are the tunnel's far end.
 *
 * The address literal is checked by the call's egress service when the transport is built (`client.ts`), and the
 * read-only mode's and the seed id's types and the query timeout are Studio's, which hands every call its deadline
 * (`time.ts`), so none of them is read here. Both types are read-only whatever the connection's mode says, so the mode
 * only selects the seed stage (R23).
 *
 * The connection's fields are read as `config`, as the legacy provider named its parameter, so each rule reads as it
 * did there.
 */
import type {
  ConnectionFieldValues,
  Warning as QueryWarning,
  TlsSettings,
  TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { type HttpOrigin, httpOrigin, type TlsMaterial, validateHost, validatePort } from "@libredb/provider-sdk/net";
import manifest from "../libredb-provider.json" with { type: "json" };
import { DatabaseConfigError } from "./kinds";
import { PLAINTEXT_REFUSAL, plaintextSecretRefusal } from "./plaintext";
import { secretForms } from "./server-text";

/** The two engines this package serves. */
export type InfluxType = "influxdb" | "influxdb3";

/** What the options are read from: the open context's engine, connection, TLS settings, tunnel, seed and mode. */
export interface InfluxConnectionInput {
  readonly engine: InfluxType;
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly seedId?: string;
  /** The connection's read-only mode (`ctx.policy.refuseWrites`). */
  readonly refuseWrites: boolean;
}

export interface InfluxConnectionOptions {
  readonly type: InfluxType;
  /** What is dialled: the validated host and port, the local forward under a tunnel; `https` exactly when TLS is on. */
  readonly origin: HttpOrigin;
  /** The endpoint as configured (the far end under a tunnel), an IPv6 literal without brackets; what sentences name. */
  readonly endpoint: { readonly host: string; readonly port: number };
  /** The SSL / TLS settings as the transport takes them; null for plaintext. */
  readonly tls: TlsMaterial | null;
  /** The headers set once per connection: the one `authorization` header, or none. */
  readonly headers: Readonly<Record<string, string>>;
  /** The connection's Database field: 1 to 255 characters with no C0 control, or undefined when it is blank. */
  readonly database: string | undefined;
  /** The provider's in-flight bound, which is the transport's socket bound. */
  readonly maxSockets: number;
  /** The most bytes one response may hold. */
  readonly responseCapBytes: number;
  /** A user name is configured, which only `influxdb` accepts. */
  readonly hasUser: boolean;
  /** A password or token is configured. */
  readonly hasSecret: boolean;
  /** R23: true when the connection is a read-only seed (its mode refuses writes and it carries a seed id), which ran the seed stage. */
  readonly readOnlySeed: boolean;
  /** `secretForms` of the password and, with a user, of `user:password`, the value Basic encodes; empty with no password. */
  readonly secretForms: readonly string[];
}

/** The HTTP API port of InfluxDB 1.x and 2.x. */
export const INFLUXDB_DEFAULT_PORT = 8086;
/** The HTTP API port of InfluxDB 3. */
export const INFLUXDB3_DEFAULT_PORT = 8181;
/** The calls in flight for one provider, and so the sockets of its one Agent. */
export const INFLUX_MAX_IN_FLIGHT = 2;
/**
 * The limiter of each type-id: one provider's calls, the whole engine's, and the queue behind them (K3, R45, R49).
 * The two type-ids' engines add up in one process, so the worst case is four calls at the response cap at once.
 */
export const INFLUX_LIMITER_OPTIONS = { perProvider: INFLUX_MAX_IN_FLIGHT, perEngine: 2, queueDepth: 64 } as const;
/**
 * The transport's cap on one response, past which the socket is destroyed (K3, R49). Measured in the image runtime
 * under its heap flag and the chart's 512Mi limit, the worst case the limiter admits (both engines kept full at the
 * cap) peaks at about 270 MiB here and over 512 MiB at 32 MiB. The row cut keeps 10,000 rows of a smaller answer.
 */
export const INFLUX_RESPONSE_CAP_BYTES = 16 * 1024 * 1024;
/** The longest a tree, connect or monitoring read may take, under the call's deadline (`time.ts`). */
export const INFLUX_SURFACE_TIMEOUT_MS = 10_000;
/** The most rows one result holds before it is cut (K3). Here because both results modules read it. */
export const INFLUX_ROW_CUT = 10_000;
/** The most cells one result holds before it is cut (K3). */
export const INFLUX_CELL_BUDGET = 250_000;

/** The bounds a results module shapes one answer under. Here because both results modules take it (seam rule 2). */
export interface InfluxShapeLimits {
  /** `INFLUX_ROW_CUT`. */
  readonly rowCut: number;
  /** `INFLUX_CELL_BUDGET`: rows times columns. */
  readonly cellBudget: number;
}

/** One shaped answer of either results module. */
export interface ShapedResult {
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  /** True when the row cut or the cell budget dropped rows; the record reports the cut with the result. */
  readonly cut: boolean;
  /**
   * Engine notices only (R26): on `/query` the server's `messages` and the last document's `partial` marker; a jsonl
   * answer carries none.
   */
  readonly warnings: readonly QueryWarning[];
}

/** The most names one tree listing holds. Here because the SQL objects module may not import an InfluxQL one. */
export const INFLUX_LIST_CAP = 2000;

/** The label the dialog gives each field a sentence names. */
type CredentialField = "User" | "Password or token" | "Token";

/** Every fixed sentence this module throws. */
export const INFLUX_CONNECTION_SENTENCES = Object.freeze({
  /** The plaintext rule's sentence (`plaintext.ts`), stated once there. */
  plaintext: PLAINTEXT_REFUSAL,
  userWithoutPassword: "A user without a password sends nothing InfluxDB reads; fill Password or token, or clear User.",
  userColon: "User holds a colon, which Basic authentication cannot carry; check the user name.",
  malformed: (field: CredentialField): string =>
    `${field} holds a character outside printable ASCII, which an HTTP header cannot carry; re-enter it.`,
  databaseControl: "The connection's database holds a control character.",
});

/** Printable ASCII: what an `authorization` header carries unchanged. A line break, a NUL, a tab or a non-ASCII character is refused. */
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;
/** U+0000 to U+001F, built from the code points so that no control character is written into this file. */
const C0_CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}]`);
const MAX_DATABASE_LENGTH = 255;

const DATABASE_TOO_LONG = "The connection's database is longer than 255 characters.";
const SEED_REFUSED =
  "This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.";
/** How Studio frames a credential warning's message in a sentence. */
const CREDENTIAL_WARNING_FRAME = "Credential warning: ";

/** The port each type dials when the connection names none: the port each engine's manifest states. */
const DEFAULT_PORT_BY_TYPE: Readonly<Record<InfluxType, number>> = {
  influxdb: INFLUXDB_DEFAULT_PORT,
  influxdb3: INFLUXDB3_DEFAULT_PORT,
};

/**
 * Each engine's `no-secret` credential warning: the one text both the dialog and the seed stage show, stated once per
 * engine in libredb-provider.json.
 */
const NO_SECRET_WARNING: Readonly<Record<InfluxType, string>> = (() => {
  const warning = (type: InfluxType): string => {
    const engine = manifest.engines.find((candidate) => candidate.id === type);
    const entry = engine?.connection.credentialWarnings.find((candidate) => candidate.kind === "no-secret");
    if (entry === undefined)
      throw new TypeError(`The InfluxDB manifest states no no-secret credential warning for ${type}`);
    return entry.message;
  };
  return Object.freeze({ influxdb: warning("influxdb"), influxdb3: warning("influxdb3") });
})();

/**
 * The Authorization header value each type sends for a credential, or undefined for none (I6). An empty user or
 * password reads as absent. A credential the type cannot send is refused with a DatabaseConfigError naming the
 * field and never the value: a character outside printable ASCII (C13), a Basic user holding a colon and a user with
 * no password on `influxdb`. A user on `influxdb3` never arrives: Studio refuses it before the package is called.
 * `Bearer` is never sent on `influxdb`.
 */
export const AUTHORIZATION_BY_TYPE: Readonly<
  Record<InfluxType, (credential: { readonly user?: string; readonly password?: string }) => string | undefined>
> = Object.freeze({
  influxdb: (credential) => {
    const user = headerText(credential.user, "User");
    const password = headerText(credential.password, "Password or token");
    if (user === undefined) return password === undefined ? undefined : `Token ${password}`;
    if (user.includes(":")) throw new DatabaseConfigError(INFLUX_CONNECTION_SENTENCES.userColon);
    if (password === undefined) throw new DatabaseConfigError(INFLUX_CONNECTION_SENTENCES.userWithoutPassword);
    return `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
  },
  // InfluxDB 3 has no user name: Studio refuses a connection that sets one before the package is called (the
  // manifest's `connection.refused` for influxdb3), so only the token is read.
  influxdb3: (credential) => {
    const token = headerText(credential.password, "Token");
    return token === undefined ? undefined : `Bearer ${token}`;
  },
});

/** A credential field as a header carries it: undefined when blank, refused when it holds what a header cannot. */
function headerText(value: string | undefined, field: CredentialField): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (!PRINTABLE_ASCII.test(value)) throw new DatabaseConfigError(INFLUX_CONNECTION_SENTENCES.malformed(field));
  return value;
}

/** Throws DatabaseConfigError for every refusal of spec 6.2 the package holds; never echoes a value. */
export function buildInfluxConnectionOptions(input: InfluxConnectionInput): InfluxConnectionOptions {
  const { engine: type, connection: config } = input;
  const farEnd = input.tunnelFarEnd;
  // validateHost and validatePort on the host that is dialled; the address literal is the egress service's.
  const dialled = httpOrigin("http", config.host, config.port ?? DEFAULT_PORT_BY_TYPE[type], configError);
  const endpoint =
    farEnd === undefined
      ? { host: unbracketed(dialled.host), port: dialled.port }
      : {
          host: unbracketed(validateHost(farEnd.host, configError)),
          port: validatePort(farEnd.port, configError),
        };
  const user = optionalText(config.user, "user");
  const password = optionalText(config.password, "password");
  const authorization = AUTHORIZATION_BY_TYPE[type]({ user, password });
  const tls = tlsMaterial(input.tls, endpoint.host);
  const plaintext = plaintextSecretRefusal({
    host: endpoint.host,
    tunnelled: farEnd !== undefined,
    tls: tls !== null,
    hasSecret: password !== undefined,
  });
  // I7: the consent lifts the refusal for this connection only. With a TLS mode on there is nothing to lift, so the
  // flag is accepted and ignored.
  if (plaintext !== undefined && config.allowInsecureAuth !== true) throw new DatabaseConfigError(plaintext);
  const database = databaseField(config);
  const readOnlySeed = input.refuseWrites && input.seedId !== undefined;
  if (readOnlySeed) seedStage(type, password);
  return {
    type,
    origin: { scheme: tls === null ? "http" : "https", host: dialled.host, port: dialled.port },
    endpoint,
    tls,
    headers: authorization === undefined ? {} : { authorization },
    database,
    maxSockets: INFLUX_MAX_IN_FLIGHT,
    responseCapBytes: INFLUX_RESPONSE_CAP_BYTES,
    hasUser: user !== undefined,
    hasSecret: password !== undefined,
    readOnlySeed,
    secretForms: secretForms(credentialSecrets(user, password)),
  };
}

/**
 * What the error mapping must never repeat: the password and, with a user, `user:password`, because the Basic
 * header's `base64(user:password)` does not contain `base64(password)` (R28 SR1 F7).
 */
function credentialSecrets(user: string | undefined, password: string | undefined): readonly string[] {
  if (password === undefined) return [];
  return user === undefined ? [password] : [password, `${user}:${password}`];
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * Whether each SSL mode verifies the server's certificate, null for plaintext: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader.
 * `require` encrypts without checking, because a self-hosted server ordinarily presents a self-signed certificate;
 * every `verify-` mode verifies, since Node checks the identity whenever it verifies.
 */
const VERIFY_BY_MODE: Readonly<Record<string, boolean | null>> = Object.freeze({
  disable: null,
  require: false,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

const INVALID_SSL = "Invalid ssl: expected an object";
const INVALID_SSL_MODE = "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full";
const INVALID_REJECT_UNAUTHORIZED = "Invalid ssl.rejectUnauthorized: expected true or false";
const CLIENT_PAIR = "Invalid ssl.clientCert and ssl.clientKey: give both or neither";

/**
 * The TLS the settings yield, or null for plaintext: no settings, or the mode `disable`. Settings with no mode verify,
 * as `verify-full` does. A member of the wrong kind is refused by name, never read as plaintext or as "do not verify",
 * and never repeated: Studio's panel reader's rules, which the legacy provider read. `identity` is the name the
 * certificate is checked against: the endpoint host, the tunnel's far end when a tunnel carries the connection, so it
 * is never the local forward.
 */
function tlsMaterial(settings: unknown, identity: string): TlsMaterial | null {
  if (settings === undefined || settings === null) return null;
  // `false` or "disable" for the whole settings is not settings: refused, never read as settings with no mode.
  if (typeof settings !== "object" || Array.isArray(settings)) throw configError(INVALID_SSL);
  const panel = settings as { readonly [member in keyof TlsSettings]?: unknown };
  const mode = panel.mode ?? "verify-full";
  if (typeof mode !== "string" || !Object.hasOwn(VERIFY_BY_MODE, mode)) throw configError(INVALID_SSL_MODE);
  const verify = VERIFY_BY_MODE[mode];
  if (verify === null) return null;
  const rejectUnauthorized = panel.rejectUnauthorized ?? verify;
  if (typeof rejectUnauthorized !== "boolean") throw configError(INVALID_REJECT_UNAUTHORIZED);
  const ca = pem(panel.caCert, "ssl.caCert");
  const cert = pem(panel.clientCert, "ssl.clientCert");
  const key = pem(panel.clientKey, "ssl.clientKey");
  if ((cert === undefined) !== (key === undefined)) throw configError(CLIENT_PAIR);
  return {
    rejectUnauthorized,
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
    identity,
  };
}

/** A PEM member as bytes; an empty or absent one is left out, because a cleared form field is not a certificate. */
function pem(value: unknown, member: string): Buffer | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw configError(`Invalid ${member}: expected PEM text`);
  return Buffer.from(value, "utf8");
}

/** The Database field as written: optional, 1 to 255 characters, and no C0 control, which no database name holds. */
function databaseField(config: ConnectionFieldValues): string | undefined {
  const database = optionalText(config.database, "database");
  if (database === undefined) return undefined;
  if (database.length > MAX_DATABASE_LENGTH) throw new DatabaseConfigError(DATABASE_TOO_LONG);
  if (C0_CONTROL.test(database)) throw new DatabaseConfigError(INFLUX_CONNECTION_SENTENCES.databaseControl);
  return database;
}

/** A read-only seed whose resolved credential the engine's record declares unsafe: no secret at all (E12). */
function seedStage(type: InfluxType, password: string | undefined): void {
  if (password === undefined) {
    throw new DatabaseConfigError(`${CREDENTIAL_WARNING_FRAME}${NO_SECRET_WARNING[type]} ${SEED_REFUSED}`);
  }
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw configError(`The connection's ${field} must be a string; nothing was sent.`);
  return value;
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
