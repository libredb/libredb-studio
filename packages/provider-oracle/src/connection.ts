/**
 * The connection an open is handed, as node-oracledb takes it: the connect string read from the connection's fields,
 * the TLS attributes from its TLS mode and PEM material, the pool attributes from the open's settings, and the two
 * refusals made before any socket opens. The legacy provider's `getConnectString`, `buildTLSAttributes`,
 * `assertServerNameCheckable`, `sessionAttributes` and `validate` (src/lib/db/providers/sql/oracle/index.ts at
 * 06446c4c0), over the `OpenContext` in place of the connection object and the base provider's options.
 *
 * THE DRIVER DIALS ON ITS OWN. node-oracledb 26.0.0 in Thin mode resolves the host itself (`dnsPromises.lookup`) and
 * dials it with `net.connect`, and takes no lookup, connector or stream option, so the open's egress service is not
 * read: the session dials as the legacy provider dialled, which read no egress decision either.
 */
import type { ConnectionFieldValue, OpenContext, PoolSettings, TlsSettings } from "@libredb/provider-sdk/calls";
import type oracledb from "oracledb";
import { DatabaseConfigError } from "./errors";

/** Oracle's port where the connection names none. */
export const ORACLE_DEFAULT_PORT = 1521;

/** The service name where the connection names neither a service name nor a database. */
export const ORACLE_DEFAULT_SERVICE_NAME = "ORCL";

/**
 * The pool of a session whose open states none (`OpenContext.pool`): Studio's pool defaults, which the legacy
 * provider's base class took where its options named none (src/lib/db/types.ts at 06446c4c0, `DEFAULT_POOL_CONFIG`).
 */
export const ORACLE_DEFAULT_POOL: PoolSettings = { min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 };

/** The legacy provider's refusal of a connection that names neither a host nor a connection string. */
const HOST_REQUIRED = "Host is required for Oracle";

/**
 * Why a connection that holds a connection string is refused through an SSH tunnel: the string names the server's
 * address, which the driver would dial past the tunnel, while the tunnel forwards to Host and Port.
 */
const CONNECTION_STRING_BESIDE_TUNNEL =
  "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
  "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.";

/** The TLS modes that set `sslServerDNMatch`, so the driver checks the server's name as well as the chain. */
const CHECKS_SERVER_NAME: ReadonlySet<TlsSettings["mode"]> = new Set<TlsSettings["mode"]>([
  "verify-system",
  "verify-full",
]);

/** What an Oracle connection names, every field read and checked. */
export interface OracleEndpoint {
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  readonly database?: string;
  readonly serviceName?: string;
  /** A connect string the user pasted, handed to the driver as it is: an Easy Connect string or a TNS descriptor. */
  readonly connectionString?: string;
}

/** The text fields an Oracle connection reads. */
type TextField = "host" | "user" | "password" | "database" | "serviceName" | "connectionString";

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(connection: OpenContext["connection"], name: TextField): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DatabaseConfigError(`The Oracle connection's ${name} is not text`);
  return value;
}

/**
 * The fields the connection names. A connection string stands in for the host: a connection that names neither is
 * refused in the legacy provider's words, and a field of the wrong type by name.
 *
 * @throws {DatabaseConfigError} When the connection names neither a host nor a connection string, or a field holds a
 *   value of the wrong type.
 */
export function readEndpoint(connection: OpenContext["connection"]): OracleEndpoint {
  const port = connection.port;
  if (port !== undefined && typeof port !== "number") {
    throw new DatabaseConfigError("The Oracle connection's port is not a number");
  }
  const fields: Record<string, string | number> = {};
  for (const name of ["host", "user", "password", "database", "serviceName", "connectionString"] as const) {
    const value = textField(connection, name);
    if (value !== undefined) fields[name] = value;
  }
  if (port !== undefined) fields.port = port;
  const endpoint = fields as OracleEndpoint;
  if (!endpoint.connectionString && !endpoint.host) throw new DatabaseConfigError(HOST_REQUIRED);
  return endpoint;
}

/**
 * The connect string the driver dials: a pasted connection string as it is, else `host:port/service`, where the
 * service is the service name, else the database, else `ORCL`, and the port 1521 where the connection names none.
 *
 * TCPS is how the Thin driver is told to negotiate TLS at all: it calls `tls.connect` only when the resolved address
 * protocol is TCPS (audited in the installed package, `oracledb/lib/thin/sqlnet/ntTcp.js`), so `tcps://` is written
 * exactly when the open states a TLS mode other than `disable`. A pasted connect string returns unchanged, so its own
 * protocol, or its full TNS descriptor, decides for it; rewriting it would drop what only the user knows.
 *
 * @throws {DatabaseConfigError} When the endpoint names neither a connection string nor a host.
 */
export function connectString(ctx: Pick<OpenContext, "tls">, endpoint: OracleEndpoint): string {
  if (endpoint.connectionString) {
    return endpoint.connectionString;
  }
  // `readEndpoint` refuses an endpoint that names neither, so this answers only an endpoint built some other way.
  if (!endpoint.host) throw new DatabaseConfigError(HOST_REQUIRED);

  const port = endpoint.port || ORACLE_DEFAULT_PORT;
  const serviceName = endpoint.serviceName || endpoint.database || ORACLE_DEFAULT_SERVICE_NAME;
  const scheme = ctx.tls !== undefined && ctx.tls.mode !== "disable" ? "tcps://" : "";

  return `${scheme}${endpoint.host}:${port}/${serviceName}`;
}

/**
 * Oracle has no `rejectUnauthorized` equivalent: Thin mode calls `tls.connect` with
 * `rejectUnauthorized: true` unconditionally, so the chain is checked in every TCPS
 * connection and a self-signed server is reachable only by supplying its CA here.
 * What IS optional is the DN/hostname check, which `verify-full` asks for and
 * `require`/`verify-ca` do not, so those two map to `sslServerDNMatch: false`
 * rather than to a weaker chain check, which no knob offers.
 *
 * `walletContent` is the driver's single-PEM channel: it hands the same string to
 * `tls.createSecureContext()` as `cert`, `key` AND `ca`, so the form's three fields
 * are concatenated into one blob instead of mapped to three options.
 *
 * NOT exercised against a TLS listener (the probe instance speaks TCP), so this is
 * the audited shape of the driver's own attributes and no claim about a verified path.
 */
export function tlsAttributes(tls: OpenContext["tls"]): { sslServerDNMatch?: boolean; walletContent?: string } {
  if (tls === undefined || tls.mode === "disable") return {};

  const wallet = [tls.caCert, tls.clientCert, tls.clientKey].filter(Boolean).join("\n");

  return {
    // `verify-system` asks for the same server-name match as `verify-full`; what it does
    // NOT ask for is a wallet, so with no PEM pasted `tls.connect` falls back to Node's
    // bundled roots for the chain - which is exactly what the mode means (D26).
    sslServerDNMatch: CHECKS_SERVER_NAME.has(tls.mode),
    ...(wallet ? { walletContent: wallet } : {}),
  };
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * The two refusals made before any socket opens, in the legacy provider's order.
 *
 * Through an SSH tunnel (`ctx.tunnelFarEnd`), a mode that checks the server's name is refused. The Thin driver checks
 * the name against the address it dials (`dnMatch` in `oracledb/lib/thin/sqlnet/ntTcp.js`) and offers no option that
 * names another host, so through a tunnel it would check the tunnel's local forward rather than the server the tunnel
 * forwards to. verify-ca and require check no name, so they dial the tunnel as before, and a direct connection checks
 * the host it dials, which is the right name. The driver's version is written into the sentence, and a test fails when
 * the installed one differs, so an upgrade revisits this refusal.
 *
 * Beside an SSH tunnel, a connection string is refused: oracledb dials the address a connect string names, so it would
 * reach the server past the tunnel. Studio hands the far end only when it opened the tunnel.
 *
 * @throws {DatabaseConfigError} For either refusal, and when the tunnel's far end names no host, so there is no name
 *   to check the server's certificate against.
 */
export function assertDialable(ctx: Pick<OpenContext, "tls" | "tunnelFarEnd">, endpoint: OracleEndpoint): void {
  const farEnd = ctx.tunnelFarEnd;
  const mode = ctx.tls?.mode;
  if (farEnd !== undefined && mode !== undefined && CHECKS_SERVER_NAME.has(mode)) {
    if (farEnd.host === "") {
      throw new DatabaseConfigError(
        "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
      );
    }
    throw new DatabaseConfigError(
      `TLS mode "${mode}" checks the server's name, and through an SSH tunnel node-oracledb 26.0.0 can only check ` +
        `the tunnel's local address rather than ${unbracketed(farEnd.host)}. Use verify-ca with the server's CA ` +
        "certificate through a tunnel, or connect without the tunnel.",
    );
  }
  if (endpoint.connectionString && farEnd !== undefined) {
    throw new DatabaseConfigError(CONNECTION_STRING_BESIDE_TUNNEL);
  }
}

/** What a session signs in with, pooled or standalone: the user, the password, the connect string and TLS. */
export function sessionAttributes(ctx: Pick<OpenContext, "tls">, endpoint: OracleEndpoint): oracledb.PoolAttributes {
  return {
    user: endpoint.user,
    password: endpoint.password,
    connectString: connectString(ctx, endpoint),
    ...tlsAttributes(ctx.tls),
  };
}

/**
 * The pool the session opens: the session's attributes, and the open's pool settings, or Studio's defaults where the
 * open states none. The idle timeout is handed in whole seconds, as the driver's `poolTimeout` takes it.
 */
export function poolAttributes(
  ctx: Pick<OpenContext, "tls" | "pool">,
  endpoint: OracleEndpoint,
): oracledb.PoolAttributes {
  const pool = ctx.pool ?? ORACLE_DEFAULT_POOL;
  return {
    ...sessionAttributes(ctx, endpoint),
    poolMin: pool.min,
    poolMax: pool.max,
    poolTimeout: Math.floor(pool.idleTimeout / 1000),
  };
}
