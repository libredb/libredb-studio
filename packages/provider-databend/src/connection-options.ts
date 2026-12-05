/**
 * Maps an open's context to the options the Databend transport opens with (design 3.2, 3.5, 3.6, 3.12, 3.14, 6.3): the
 * origin dialled and the far end named, the latch key, the TLS material, the headers set once per connection, the
 * closed list of per-request header names, the egress lookup, the bounds and the secret forms. No socket opens here:
 * every refusal is a `DatabendError` of category `config` raised before any transport is built, and none repeats the
 * value it refuses.
 *
 * The facts come from the open's context: the connection's fields (`ctx.connection`), the SSL / TLS settings
 * (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the tunnel's route where a host hands
 * one (`ctx.tunnelRoute`), the version of Studio the call runs in (`ctx.studioVersion`) and the call's socket egress
 * service (`ctx.socketEgress`). A connection sent to Studio's API arrives as the caller wrote it, so every field read
 * is checked before it is used: a field that is not the type the dialog writes is refused, naming the field. A null
 * reads as absent, as does an empty string, which the dialog writes for a blank box. A statement's deadline is the
 * call's (`StatementRequest.timeoutMs`), never the connection's.
 *
 * Authorization is Basic on every request, with an empty password when none is set: Databend answers a request with
 * no Authorization header 401 with 5100 even for a `no_password` user (I10, UC1, UC2). The credential travels in
 * that one header and nowhere else. The user-agent names Studio and never a browser word, which Databend reads as
 * its worksheet mode; the client caps ask for the client session of design 3.4.
 *
 * Through an SSH tunnel the origin dialled is the local forward, while the endpoint a sentence names, the host the
 * plaintext rule judges, the identity a certificate is checked against and the latch key are the tunnel's far end
 * (X03). The latch key also frames the tunnel's route where the host hands one; Studio's host hands none
 * (`OpenContext.tunnelRoute`), so there the key is the far end's alone, and `sshTunnel` is never read.
 *
 * Every socket dials through the lookup the call's egress service answers for the origin's host (`egress.ts`), and an
 * open handed no service is refused by name before anything is built.
 *
 * The connection's fields are read as `config`, as the legacy provider named its parameter, so each rule reads as it
 * did there.
 */
import type { OpenContext } from "@libredb/provider-sdk/calls";
import {
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type TlsMaterial,
  validateHost,
  validatePort,
} from "@libredb/provider-sdk/net";
import { authLatchKey } from "./auth-latch";
import { egressLookup, requireEgress } from "./egress";
import { PLAINTEXT_REFUSAL, plaintextSecretRefusal } from "./plaintext";
import { secretForms } from "./server-text";
import { DatabendError } from "./transport";

/** What the options are read from: the open context's connection, TLS settings, tunnel, version and egress service. */
export type DatabendConnectionInput = Pick<
  OpenContext,
  "connection" | "tls" | "tunnelFarEnd" | "tunnelRoute" | "studioVersion" | "socketEgress"
>;

export interface DatabendConnectionOptions {
  /** What is dialled: the validated host and port, the local forward under a tunnel; `https` exactly when TLS is on. */
  readonly origin: HttpOrigin;
  /** The endpoint as configured (the far end under a tunnel), an IPv6 literal without brackets; what sentences name. */
  readonly endpoint: { readonly host: string; readonly port: number };
  /** The SSL / TLS settings as the transport takes them; null for plaintext. */
  readonly tls: TlsMaterial | null;
  /** The headers set once per connection (design 3.2). */
  readonly headers: Readonly<Record<string, string>>;
  /** The names a single request may add, the transport's closed `requestHeaderNames`. */
  readonly requestHeaderNames: readonly string[];
  /** The SQL user every request signs in as. */
  readonly user: string;
  /** A password is set; with none, Basic still goes, with an empty password. */
  readonly hasPassword: boolean;
  /** The connection's Database field, or undefined when it is blank. */
  readonly database: string | undefined;
  /**
   * The Warehouse field, or undefined when it is blank, which `headers` sends as `x-databend-warehouse` on every
   * request. A connected session also puts here, for its sentences only, the warehouse an older Databend Cloud host
   * names when the field is blank (the open, `provider.ts`); that one is never sent as a header.
   */
  readonly warehouse: string | undefined;
  /** The key of this sign-in in the process latch (design 3.5). */
  readonly latchKey: string;
  /** The transport's socket bound: two statements and a kill. */
  readonly maxSockets: number;
  /** The source of the lookup every socket dials through: the call's egress service, asked for the origin's host. */
  readonly lookup: LookupSource;
  /** The most bytes one answer may hold. */
  readonly responseCapBytes: number;
  /** The most bytes of answer text one statement may read across its pages. */
  readonly statementBytes: number;
  /** The most cells one result holds. */
  readonly cellBudget: number;
  /** The deadline of each kill, final, ROLLBACK and logout, off the statement's signal. */
  readonly closeTimeoutMs: number;
  /** `secretForms` of the password and of `user:password`, the value Basic encodes; empty with no password. */
  readonly secretForms: readonly string[];
}

/**
 * The query node's HTTP handler port. 443 comes from a DSN or an `https://` paste, never from the host: choosing an SSL
 * mode by hand keeps Port at 8000.
 */
export const DATABEND_DEFAULT_PORT = 8000;
/** The limiter over every statement (design 2.3, 3.12): two per provider and two per engine, 64 queued [X04]. */
export const DATABEND_LIMITER_OPTIONS = { perProvider: 2, perEngine: 2, queueDepth: 64 } as const;
/** One socket more than the statements the limiter admits, so a kill always has one [X04]. */
export const DATABEND_MAX_SOCKETS = 3;
/** The transport's cap on one answer, past which the socket is destroyed: the Qdrant and InfluxDB value. */
export const DATABEND_RESPONSE_CAP_BYTES = 16 * 1024 * 1024;
/** The answer text one statement may read across its pages before its result is cut. */
export const DATABEND_STATEMENT_BYTES = 16 * 1024 * 1024;
/** The most cells one result holds before it is cut: the InfluxDB value. */
export const DATABEND_CELL_BUDGET = 250_000;
/** The longest a tree, monitoring or caution read may take, under the call's deadline. */
export const DATABEND_SURFACE_TIMEOUT_MS = 10_000;
/** The longest each kill, final, ROLLBACK or logout may take. */
export const DATABEND_CLOSE_TIMEOUT_MS = 5_000;
/** The headers one request may carry beside the connection's: the client session, the query id, and the routing pair. */
export const DATABEND_REQUEST_HEADER_NAMES = Object.freeze([
  "x-databend-session",
  "x-databend-query-id",
  "x-databend-route-hint",
  "x-databend-sticky-node",
] as const);

/** The product word of the user-agent, followed by `/<version>` when the build knows one (I15). */
const USER_AGENT_PRODUCT = "libredb-studio";
/** Asks for the client session, which carries the session in a header (design 3.4). */
const CLIENT_CAPS = "session_header";
/** A header-safe superset of Databend Cloud's warehouse names: letters, digits and hyphens, plus `_` (design 3.6). */
const WAREHOUSE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
/** U+0000 to U+001F, built from the code points so that no control character is written into this file. */
const C0_CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}]`);

/** Every fixed sentence this module throws. */
export const DATABEND_CONNECTION_SENTENCES = Object.freeze({
  userRequired:
    "User is required: Databend signs in every request as a SQL user, root on a fresh self-hosted node. Nothing was sent.",
  userColon: "User holds a colon, which Basic authentication cannot carry; check the user name. Nothing was sent.",
  control: (field: "User" | "Password"): string =>
    `${field} holds a control character, which Databend does not accept in a sign-in; re-enter it. Nothing was sent.`,
  malformed: (field: "User" | "Password"): string =>
    `${field} holds a broken character, a lone UTF-16 surrogate, which cannot be sent as UTF-8; re-enter it. Nothing was sent.`,
  warehouse:
    "Warehouse must be 1 to 63 letters, digits, hyphens or underscores, as the warehouse is named in Databend Cloud. Nothing was sent.",
  /** The plaintext rule's sentence (`plaintext.ts`), stated once there. */
  plaintext: PLAINTEXT_REFUSAL,
  wrongType: (field: string, expected: string): string =>
    `The connection's ${field} must be ${expected}; nothing was sent.`,
});

/** Throws a `DatabendError` of category `config` for every refusal of design 6.3; never echoes a value. */
export function buildDatabendConnectionOptions(input: DatabendConnectionInput): DatabendConnectionOptions {
  const { connection: config, tunnelFarEnd: farEnd } = input;
  // validateHost and validatePort on the host that is dialled; the address literal is the egress service's.
  const dialled = httpOrigin("http", config.host, config.port ?? DATABEND_DEFAULT_PORT, refuse);
  const endpoint =
    farEnd === undefined
      ? { host: unbracketed(dialled.host), port: dialled.port }
      : { host: unbracketed(validateHost(farEnd.host, refuse)), port: validatePort(farEnd.port, refuse) };
  const user = userField(config.user);
  const password = optionalText(config.password, "password") ?? "";
  if (C0_CONTROL.test(password)) throw refuse(DATABEND_CONNECTION_SENTENCES.control("Password"));
  if (!password.isWellFormed()) throw refuse(DATABEND_CONNECTION_SENTENCES.malformed("Password"));
  const warehouse = warehouseField(config.warehouse);
  const database = optionalText(config.database, "database");
  const tls = tlsMaterial(input.tls, endpoint.host);
  const plaintext = plaintextSecretRefusal({
    host: endpoint.host,
    tunnelled: farEnd !== undefined,
    tls: tls !== null,
    hasSecret: password !== "",
  });
  // The consent lifts the refusal for this connection only; with a TLS mode on there is nothing to lift.
  if (plaintext !== undefined && config.allowInsecureAuth !== true) throw refuse(plaintext);
  const egress = requireEgress(input.socketEgress);
  const scheme = tls === null ? "http" : "https";
  const version = input.studioVersion;
  return {
    origin: { scheme, host: dialled.host, port: dialled.port },
    endpoint,
    tls,
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`,
      accept: "application/json",
      "user-agent": version === undefined ? USER_AGENT_PRODUCT : `${USER_AGENT_PRODUCT}/${version}`,
      "x-databend-client-caps": CLIENT_CAPS,
      ...(warehouse === undefined ? {} : { "x-databend-warehouse": warehouse }),
    },
    requestHeaderNames: DATABEND_REQUEST_HEADER_NAMES,
    user,
    hasPassword: password !== "",
    database,
    warehouse,
    latchKey: authLatchKey({
      scheme,
      host: endpoint.host,
      port: endpoint.port,
      // The route frames the key only where a host hands one; Studio's host never does (`OpenContext.tunnelRoute`).
      route: farEnd === undefined ? "" : (input.tunnelRoute ?? ""),
      user,
      password,
    }),
    maxSockets: DATABEND_MAX_SOCKETS,
    lookup: (host) => egressLookup(egress, host),
    responseCapBytes: DATABEND_RESPONSE_CAP_BYTES,
    statementBytes: DATABEND_STATEMENT_BYTES,
    cellBudget: DATABEND_CELL_BUDGET,
    closeTimeoutMs: DATABEND_CLOSE_TIMEOUT_MS,
    // What the error mapping must never repeat: the password and `user:password`, because the Basic header's
    // `base64(user:password)` does not contain `base64(password)`.
    secretForms: password === "" ? [] : secretForms([password, `${user}:${password}`]),
  };
}

/**
 * User is required (design 3.5), and holds neither a colon, which Basic cannot carry, nor a C0 control [05 C5], nor a
 * lone surrogate, which UTF-8 would carry as U+FFFD, another user.
 */
function userField(value: unknown): string {
  const user = optionalText(value, "user");
  if (user === undefined) throw refuse(DATABEND_CONNECTION_SENTENCES.userRequired);
  if (C0_CONTROL.test(user)) throw refuse(DATABEND_CONNECTION_SENTENCES.control("User"));
  if (!user.isWellFormed()) throw refuse(DATABEND_CONNECTION_SENTENCES.malformed("User"));
  if (user.includes(":")) throw refuse(DATABEND_CONNECTION_SENTENCES.userColon);
  return user;
}

function warehouseField(value: unknown): string | undefined {
  const warehouse = optionalText(value, "warehouse");
  if (warehouse !== undefined && !WAREHOUSE_NAME.test(warehouse)) {
    throw refuse(DATABEND_CONNECTION_SENTENCES.warehouse);
  }
  return warehouse;
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * Whether each SSL mode verifies the server's certificate, null for plaintext: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader
 * (`nodeTlsMaterial`), copied as the InfluxDB package copies it. `require` encrypts without checking, because a
 * self-hosted server ordinarily presents a self-signed certificate; every `verify-` mode verifies, since Node checks the
 * identity whenever it verifies.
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
  if (typeof settings !== "object" || Array.isArray(settings)) throw refuse(INVALID_SSL);
  const panel = settings as { readonly [member: string]: unknown };
  const mode = panel.mode ?? "verify-full";
  if (typeof mode !== "string" || !Object.hasOwn(VERIFY_BY_MODE, mode)) throw refuse(INVALID_SSL_MODE);
  const verify = VERIFY_BY_MODE[mode];
  if (verify === null || verify === undefined) return null;
  const rejectUnauthorized = panel.rejectUnauthorized ?? verify;
  if (typeof rejectUnauthorized !== "boolean") throw refuse(INVALID_REJECT_UNAUTHORIZED);
  const ca = pem(panel.caCert, "ssl.caCert");
  const cert = pem(panel.clientCert, "ssl.clientCert");
  const key = pem(panel.clientKey, "ssl.clientKey");
  if ((cert === undefined) !== (key === undefined)) throw refuse(CLIENT_PAIR);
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
  if (typeof value !== "string") throw refuse(`Invalid ${member}: expected PEM text`);
  return Buffer.from(value, "utf8");
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

function wrongType(field: string, expected: string): DatabendError {
  return refuse(DATABEND_CONNECTION_SENTENCES.wrongType(field, expected));
}

function refuse(message: string): DatabendError {
  return new DatabendError("config", message);
}
