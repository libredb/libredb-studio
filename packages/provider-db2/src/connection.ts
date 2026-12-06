/**
 * Where a Db2 connection goes and how it gets there (#786), moved from Studio's tree
 * (src/lib/db/providers/sql/db2/connection.ts at 367669a4c) and read from the open's context (`OpenContext`) in place
 * of the legacy provider's connection: its fields, its TLS settings (`ctx.tls`), the SSH tunnel's far end
 * (`ctx.tunnelFarEnd`) and core's trust material (`ctx.trust`), which `db2Connection` gathers into one value.
 *
 * THE TRANSPORT FAILS CLOSED. Without TLS the password crosses the network in cleartext, or at
 * best DRDA-encrypted while every row stays in the clear, so a connection with no TLS is REFUSED
 * unless it carries `allowInsecureAuth: true`, an explicit acceptance of that risk; the form
 * shows it as a warning checkbox, and the refusal lives here so that a stored connection, a seed
 * or an embedding host meets the same rule as the form. db2-node 1.0.24 no longer downgrades to
 * the plaintext mechanism in silence (K11, fixed): it refuses unless asked by name, so the opt-in
 * is passed to it as `securityMechanism: "userPassword"`.
 *
 * A stored `db2://` URL and the structured fields are read into one target with one precedence:
 * the URL's fields win over the form's, except the dial address while an SSH tunnel is open,
 * which is always the tunnel's local end. The URL's TLS parameters and `config.ssl` must agree,
 * and a parameter this provider does not read is an error rather than something dropped.
 *
 * The CA certificate arrives as PEM text and db2-node wants a FILE PATH, so it is written to a
 * private temporary directory for the life of the connection and removed on disconnect and on a
 * failed connect.
 *
 * db2-node's TLS library, rustls, checks a chain against the operating system's trust store and
 * never reads Node.js's, so `NODE_EXTRA_CA_CERTS` does not reach it on its own. In the two modes
 * that verify against the system trust store, Verify (system trust) and Verify full without a CA
 * of its own, the CA file carries instead the operator's certificates core read from that
 * variable's file and hands every open of an engine whose manifest states `readsTrustMaterial` as its trust material
 * (`ctx.trust`, `caPemFor`). A connection with a CA of its own is handed none of them, as Node.js hands a `ca` none
 * of the variable's.
 *
 * Not read: the call's socket egress service. db2-node dials and resolves inside its own Rust code and takes no lookup
 * and no socket option (its `types.d.ts` names `host`, `port`, `ssl`, `caCert` and `sslClientHostnameValidation`
 * only), so the package dials as the legacy provider did.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenContext, TlsSettings, TrustMaterial, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import type { TlsMode } from "@libredb/provider-sdk/manifest";
import { type Db2Client, type Db2ClientOptions, type Db2Driver, describeDriverAbsence, loadDb2Driver } from "./driver";
import { ConnectionError, DatabaseConfigError } from "./errors";

/** A TLS mode, as the connection's TLS settings and a `db2://` URL's parameters name it. */
type SSLMode = TlsMode;

/** Db2 LUW's registered port, and the form's default. */
export const DB2_DEFAULT_PORT = 50000;

/** The query parameters a `db2://` URL may carry: its two TLS spellings, and nothing else. */
const URL_PARAMETERS = new Set(["ssl", "security"]);

/** Everything a connect needs, resolved from the connection and checked. */
export interface Db2Target {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  /** Absent when neither the URL nor `config.ssl` asked for TLS. */
  tls?: SSLMode;
  /** The CA certificate as PEM text, when one was given and the mode verifies a chain. */
  caPem?: string;
}

/**
 * The connection a session holds: the open's fields this provider reads, its TLS settings, and the far end of the SSH
 * tunnel core opened for it, present only when the session runs through one.
 */
export interface Db2Connection {
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  readonly user?: string;
  readonly password?: string;
  readonly connectionString?: string;
  readonly allowInsecureAuth?: boolean;
  readonly ssl?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
}

/** The text of a connection field, or undefined when the connection sets it to anything but a string. */
function textField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * The connection the open's context `ctx` describes: its text fields, its port (a number, or a decimal text, which a
 * stored connection may hold), its insecure opt-in, its TLS settings and the tunnel's far end.
 */
export function db2Connection(ctx: Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">): Db2Connection {
  const fields = ctx.connection;
  const port = typeof fields.port === "string" && /^\d+$/.test(fields.port) ? Number(fields.port) : fields.port;
  return {
    host: textField(fields.host),
    ...(typeof port === "number" ? { port } : {}),
    database: textField(fields.database),
    user: textField(fields.user),
    password: textField(fields.password),
    connectionString: textField(fields.connectionString),
    allowInsecureAuth: fields.allowInsecureAuth === true,
    ...(ctx.tls === undefined ? {} : { ssl: ctx.tls }),
    ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
  };
}

/** A URL's query parameter as written: its name and its value. */
interface RawParam {
  readonly name: string;
  readonly value: string;
}

/**
 * Db2's `security=` keyword: `SSL` is the one value that names a TLS transport. It maps to a VERIFYING mode, because
 * this provider fails closed on unverified transport: without TLS the password crosses the network in cleartext.
 */
const DB2_SECURITY: Readonly<Record<string, SSLMode>> = { ssl: "verify-system" };

/** Db2's boolean `ssl=`, both ends mappable, onto the mode `security=SSL` reads as. */
const DB2_SSL: Readonly<Record<string, SSLMode>> = {
  true: "verify-system",
  "1": "verify-system",
  false: "disable",
  "0": "disable",
};

/** The mode `param` names in `table`, or the parameter as written when it names none. */
function mapTlsValue(
  param: RawParam,
  table: Readonly<Record<string, SSLMode>>,
): { sslMode?: SSLMode; unmappedTLSParam?: string } {
  const key = param.value.toLowerCase();
  return Object.hasOwn(table, key) ? { sslMode: table[key] } : { unmappedTLSParam: `${param.name}=${param.value}` };
}

/** A percent-decoded path, or the path as written when an escape in it is broken. */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * A `db2://` URL read into its fields, or null when it is not one: the package's copy of the reading Studio applied
 * while it held Db2's connection string (`DB2_PASTE_READER` in src/lib/db/providers/sql/db2/connection-string.ts at
 * 367669a4c, over `parseGenericURL` and `mapTLSValue` in src/lib/db/connection-string/shared.ts and `pasteText` in
 * src/lib/connection-string-parser.ts). The text is trimmed and its scheme read in any letter case; a URL `new URL`
 * refuses, or one whose user or password holds a broken escape, is null. The host defaults to `localhost`, the port
 * to 50000, and the database is the decoded path. `security=SSL` and `ssl=` are read into a mode, `security` first;
 * a value neither names is kept as written. A parameter named twice is read at its last value. The package's paste
 * reader (`paste.ts`) reads a pasted URL through it too.
 */
export function parseDb2Url(input: string): {
  host: string;
  port: string;
  user?: string;
  password?: string;
  database?: string;
  sslMode?: SSLMode;
  unmappedTLSParam?: string;
} | null {
  const trimmed = input.trim();
  const schemeEnd = trimmed.indexOf("://");
  if (schemeEnd === -1 || trimmed.slice(0, schemeEnd).toLowerCase() !== "db2") return null;
  try {
    const url = new URL(`db2${trimmed.slice(schemeEnd)}`);
    const params = new Map<string, RawParam>();
    for (const [name, value] of url.searchParams) params.set(name.toLowerCase(), { name, value });
    const security = params.get("security");
    const ssl = params.get("ssl");
    const tls = security ? mapTlsValue(security, DB2_SECURITY) : ssl ? mapTlsValue(ssl, DB2_SSL) : {};
    return {
      host: url.hostname || "localhost",
      port: url.port || String(DB2_DEFAULT_PORT),
      user: url.username ? decodeURIComponent(url.username) : undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined,
      database: url.pathname.length > 1 ? safeDecodeURIComponent(url.pathname.slice(1)) : undefined,
      ...tls,
    };
  } catch {
    return null;
  }
}

/** The fields a `db2://` URL supplies, after its own checks. */
function readConnectionString(connectionString: string): {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  tls?: SSLMode;
} {
  const parsed = parseDb2Url(connectionString);
  if (!connectionString.trim().startsWith("db2://")) {
    throw new DatabaseConfigError("A Db2 connection string must start with db2://");
  }
  if (parsed === null) throw new DatabaseConfigError("The Db2 connection string is not a valid URL");
  const names = [...new URL(connectionString.trim()).searchParams.keys()].map((name) => name.toLowerCase());
  const unread = names.find((name) => !URL_PARAMETERS.has(name));
  if (unread !== undefined) {
    throw new DatabaseConfigError(
      `A Db2 connection string carries the parameter "${unread}", which this provider does not read; remove it, ` +
        "or set what it asks for in the connection's own fields.",
    );
  }
  if (names.includes("ssl") && names.includes("security")) {
    throw new DatabaseConfigError(
      "A Db2 connection string carries both ssl and security; keep the one that says what you mean.",
    );
  }
  if (parsed.unmappedTLSParam !== undefined) {
    throw new DatabaseConfigError(
      `The Db2 connection string's TLS parameter "${parsed.unmappedTLSParam}" names no mode this provider can ` +
        "honour; use ssl=true, ssl=false or security=SSL, or set the mode under SSL / TLS.",
    );
  }
  return {
    host: parsed.host,
    port: parsed.port === undefined ? undefined : Number(parsed.port),
    user: parsed.user,
    password: parsed.password,
    database: parsed.database,
    tls: parsed.sslMode,
  };
}

/**
 * The connection read into one target, refusing what this provider cannot honour.
 *
 * Sync and socket-free, so `validate()` can run it at construction. The transport rules that
 * depend on HOW the connection is reached (TLS present, tunnel open) are `assertTransport`'s,
 * run at connect, because a provider is also constructed with no intent to connect, to read
 * its capabilities.
 */
export function resolveTarget(config: Db2Connection): Db2Target {
  const ssl = config.ssl;
  if (ssl?.clientCert || ssl?.clientKey) {
    throw new DatabaseConfigError(
      "db2-node 1.0.25 has no client-certificate authentication; remove the client certificate and key from this " +
        "Db2 connection.",
    );
  }

  const url = config.connectionString ? readConnectionString(config.connectionString) : {};
  const tunnelled = config.tunnelFarEnd !== undefined;
  // Through a tunnel the dial address is the tunnel's local end, which core wrote into
  // `host` and `port`. Re-reading the URL's own address there would dial the far end directly,
  // around the tunnel, with a cleartext-capable driver.
  const host = tunnelled ? config.host : (url.host ?? config.host);
  const port = tunnelled ? config.port : (url.port ?? config.port);
  const database = url.database ?? config.database;
  if (!host) throw new DatabaseConfigError("Host is required for Db2");
  if (!database) throw new DatabaseConfigError("Database name is required for Db2");
  const user = url.user ?? config.user;
  if (!user) throw new DatabaseConfigError("User is required for Db2");

  const structured = ssl?.mode;
  if (structured !== undefined && url.tls !== undefined && structured !== url.tls) {
    throw new DatabaseConfigError(
      `This Db2 connection asks for TLS mode "${structured}" under SSL / TLS and "${url.tls}" in its connection ` +
        "string; make the two agree.",
    );
  }
  const tls = structured ?? url.tls;
  const verifiesChain = tls === "verify-ca" || tls === "verify-full";
  // verify-ca sends `sslClientHostnameValidation: "OFF"`, so with no CA of its own it would take
  // any certificate the system trust store chains, issued for any name, and hand it the password.
  if (tls === "verify-ca" && !ssl?.caCert) {
    throw new DatabaseConfigError(
      'TLS mode "verify-ca" checks the certificate against a CA and not the server\'s name, so it needs the ' +
        "server's CA certificate under SSL / TLS; without one, use verify-full or verify-system.",
    );
  }

  return {
    host,
    port: port ?? DB2_DEFAULT_PORT,
    database,
    user,
    password: url.password ?? config.password ?? "",
    ...(tls === undefined ? {} : { tls }),
    ...(verifiesChain && ssl?.caCert ? { caPem: ssl.caCert } : {}),
  };
}

/** The modes whose check compares the certificate with the name the driver dials. */
const CHECKS_HOST_NAME = new Set<SSLMode>(["verify-system", "verify-full"]);

/**
 * The transport rules, checked before any socket opens.
 *
 * No TLS without the explicit opt-in. A tunnel that is on and was not opened never reaches here: core
 * refuses it before the provider is built. And through a tunnel, a mode that checks the server's NAME is refused:
 * db2-node 1.0.25 has no option for the name to check, so it checks the certificate against the
 * address it dials, which is the tunnel's local end and not the server's own name.
 */
export function assertTransport(config: Db2Connection, target: Db2Target): void {
  if ((target.tls === undefined || target.tls === "disable") && config.allowInsecureAuth !== true) {
    throw new DatabaseConfigError(
      "This Db2 connection has no TLS, and without TLS the password is sent to the server in cleartext. Turn TLS " +
        'on under SSL / TLS, or tick "Send the ' +
        'password without TLS" to accept that risk for this connection.',
    );
  }
  // The far end alone says a tunnel carries the connection: core sets it only when it opened the tunnel, and refuses a
  // tunnel that is on and was not opened before any package is opened.
  const farEnd = config.tunnelFarEnd;
  if (farEnd !== undefined && target.tls !== undefined && CHECKS_HOST_NAME.has(target.tls)) {
    throw new DatabaseConfigError(
      `TLS mode "${target.tls}" checks the server's name, and through an SSH tunnel db2-node 1.0.25 can only check ` +
        `the tunnel's local address rather than ${farEnd.host}. Use verify-ca with the server's CA certificate ` +
        "through a tunnel.",
    );
  }
}

/** The modes in which db2-node checks the chain against the system trust store: no CA of the connection's own. */
const VERIFIES_AGAINST_SYSTEM_STORE = new Set<SSLMode>(["verify-system", "verify-full"]);

/**
 * The PEM the CA file carries for one target, or none.
 *
 * A connection's own CA (`target.caPem`, Verify CA and Verify full) is taken alone. In a mode that
 * verifies against the system trust store, Verify (system trust) and Verify full without a CA of its
 * own, the operator's certificates are taken, joined in order: the trust material the open was handed
 * (`ctx.trust`). With no certificate in it (`NODE_EXTRA_CA_CERTS` unset) there is no CA file, and the
 * driver checks against the system trust store alone. Require and no TLS take none.
 */
export function caPemFor(target: Db2Target, trust: TrustMaterial): string | undefined {
  if (target.caPem !== undefined) return target.caPem;
  if (target.tls === undefined || !VERIFIES_AGAINST_SYSTEM_STORE.has(target.tls)) return undefined;
  const { certificates } = trust;
  return certificates.length === 0 ? undefined : certificates.join("\n");
}

/**
 * The driver options for one target, per the TLS table in `docs/providers/db2.md`. Neither
 * `queryTimeout` nor `currentSchema` is ever set (M6, M4). Without TLS, which `assertTransport`
 * lets through only behind the insecure opt-in, the plaintext mechanism is named, because
 * db2-node 1.0.24 and later refuse it otherwise; over TLS the driver's encrypted default is kept.
 */
export function clientOptions(target: Db2Target, caFile?: string): Db2ClientOptions {
  const base = {
    host: target.host,
    port: target.port,
    database: target.database,
    user: target.user,
    password: target.password,
  };
  const ca = caFile === undefined ? {} : { caCert: caFile };
  switch (target.tls) {
    case undefined:
    case "disable":
      return { ...base, ssl: false, securityMechanism: "userPassword" };
    case "require":
      return { ...base, ssl: true, rejectUnauthorized: false };
    case "verify-system":
      // The host check is named although it equals the driver's measured default, so it does not rest on a default in
      // a mode that may now carry a CA file.
      return { ...base, ssl: true, rejectUnauthorized: true, sslClientHostnameValidation: "Basic", ...ca };
    case "verify-ca":
      return { ...base, ssl: true, rejectUnauthorized: true, sslClientHostnameValidation: "OFF", ...ca };
    case "verify-full":
      return { ...base, ssl: true, rejectUnauthorized: true, sslClientHostnameValidation: "Basic", ...ca };
  }
}

/** The three file operations the CA file needs, injectable so a test can reach every line. */
export interface CaFileSystem {
  mkdtemp(prefix: string): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
}

export const NODE_CA_FILE_SYSTEM: CaFileSystem = { mkdtemp, writeFile, rm };

/**
 * The PEM written to `ca.pem` in a fresh private directory (mkdtemp creates it 0700), the file
 * itself 0600. On Windows the mode bits do not apply and the per-user ACL on the temp directory
 * keeps it private. A failed write removes the directory before the error goes on.
 */
export async function writeCaFile(
  pem: string,
  fs: CaFileSystem = NODE_CA_FILE_SYSTEM,
): Promise<{ dir: string; file: string }> {
  const dir = await fs.mkdtemp(join(tmpdir(), "libredb-db2-"));
  const file = join(dir, "ca.pem");
  try {
    await fs.writeFile(file, pem, { mode: 0o600 });
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { dir, file };
}

/** One open client and the directory to remove when it closes. */
export interface OpenedClient {
  client: Db2Client;
  caDir?: string;
}

/**
 * The driver loaded, the client built and connected.
 *
 * `trust` is the trust material the open was handed (`caPemFor`), read after the transport rules
 * and before the driver is loaded. A failed connect removes the CA directory and answers
 * `Failed to connect to Db2: <reason>`, except the driver's own absence, which keeps its message: it
 * names the remedy.
 */
export async function openClient(
  config: Db2Connection,
  trust: TrustMaterial,
  load: () => Promise<Db2Driver> = loadDb2Driver,
  fs: CaFileSystem = NODE_CA_FILE_SYSTEM,
): Promise<OpenedClient> {
  const target = resolveTarget(config);
  assertTransport(config, target);
  const pem = caPemFor(target, trust);
  const driver = await load();
  const ca = pem === undefined ? undefined : await writeCaFile(pem, fs);
  try {
    const client = new driver.Client(clientOptions(target, ca?.file));
    await client.connect();
    return { client, ...(ca === undefined ? {} : { caDir: ca.dir }) };
  } catch (error) {
    if (ca !== undefined) await fs.rm(ca.dir, { recursive: true, force: true });
    const absence = describeDriverAbsence(error);
    if (absence) throw absence;
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConnectionError(`Failed to connect to Db2: ${reason}`);
  }
}
