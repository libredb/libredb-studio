/**
 * The connection an open is handed, resolved into the endpoint the transport dials: its host, port, TLS, the name the
 * server's certificate is checked against and the credential, and the lookup every socket is opened through.
 *
 * Druid takes no connection string and no database: `INFORMATION_SCHEMA.SCHEMATA` reports exactly one catalog, always
 * named `druid`, so there is nothing to select, and a database the connection form sets is ignored.
 */
import type { ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import type { LookupSource } from "@libredb/provider-sdk/net";
import { DruidConfigError } from "./errors";
import type { DruidEndpoint } from "./transport";

/**
 * The Router's port. One default for both schemes on purpose: a TLS Druid serves on whatever `druid.tlsPort` the
 * deployment chose, so there is no well-known HTTPS port to fall back to, and inventing one would send credentials to a
 * port nothing is listening on. The connection form prefills this, so it is a floor rather than a guess.
 */
export const DEFAULT_PORT = 8888;

/** The refusal of a connection that names no host, the legacy provider's `validate()` sentence. */
export const HOST_REQUIRED = "Druid requires a host";

/** The refusal of an open handed no egress service: no request is sent without the lookup Studio's rule answers. */
export const DRUID_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the Druid cluster is not dialled: Studio's host hands one on every call.";

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(connection: OpenContext["connection"], name: "host" | "user" | "password"): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DruidConfigError(`The Druid connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new DruidConfigError("The Druid connection's port is not a number");
  return value;
}

/**
 * The name a certificate is checked against: an IPv6 literal without the brackets a host field may write it in, so it
 * is checked as the IP it is and not as a DNS name.
 */
function certificateIdentity(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * The endpoint the connection names.
 *
 * TLS is on for every TLS mode but `disable`, and an explicit `disable` turns it off as surely as a mode turns it on.
 * On HTTPS the server's certificate is verified against the runtime's trust store, as the legacy provider's `fetch`
 * verified it, and checked against the connection's host or, through an SSH tunnel, the far end the tunnel forwards
 * to, never the local forward the socket dials. Credentials are optional: a default install loads no security
 * extension, so sending none is the normal case, and a user named is for the `druid-basic-security` extension.
 *
 * @throws {DruidConfigError} For a connection that names no host, or a field of the wrong type, before anything is
 * built or sent.
 */
export function resolveConnection(ctx: Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">): DruidEndpoint {
  const { connection } = ctx;
  const host = textField(connection, "host");
  const port = portField(connection);
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  if (!host) throw new DruidConfigError(HOST_REQUIRED);
  return {
    host,
    port: port ?? DEFAULT_PORT,
    secure: ctx.tls !== undefined && ctx.tls.mode !== "disable",
    identity: certificateIdentity(ctx.tunnelFarEnd?.host ?? host),
    tunnelled: ctx.tunnelFarEnd !== undefined,
    ...(user ? { user } : {}),
    ...(password === undefined ? {} : { password }),
  };
}

/**
 * The lookup every socket of the session is opened through: the one the open's egress service answers.
 *
 * @throws {DruidConfigError} For an open handed no egress service, by name, before any transport is built.
 */
export function egressLookup(ctx: Pick<OpenContext, "socketEgress">): LookupSource {
  const egress = ctx.socketEgress;
  if (egress === undefined) throw new DruidConfigError(DRUID_NO_EGRESS_SERVICE);
  return (host) => egress.lookup(host);
}
