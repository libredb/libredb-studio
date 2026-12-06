/**
 * The connection an open is handed, resolved into the endpoint the transport dials (`TrinoEndpoint`): its host, port,
 * TLS, the name the certificate is checked against, the user, the password, the catalog and the schema; and the lookup
 * every socket of the session dials through, which only the open's egress service answers.
 */
import type { CallContext, ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import type { LookupSource } from "@libredb/provider-sdk/net";
import { TrinoConfigError } from "./errors";
import { TRINO_DIALECT, type TrinoEndpoint } from "./transport";

/** The host a connection that names none dials, as the legacy provider dialled it. */
const DEFAULT_HOST = "localhost";

/** The refusal of an open handed no egress service: no request is sent without the lookup Studio's rule answers. */
export const TRINO_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the Trino coordinator is not dialled: Studio's host hands one on every call.";

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(
  connection: OpenContext["connection"],
  name: "host" | "user" | "password" | "database" | "schema",
): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TrinoConfigError(`The Trino connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new TrinoConfigError("The Trino connection's port is not a number");
  return value;
}

/** A host as a certificate is checked against it: an IPv6 literal without the brackets a URL authority needs. */
function certificateIdentity(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * The endpoint the connection names, every field resolved as the legacy provider resolved it: the host `localhost` and
 * the coordinator's port 8080 where the connection names none, HTTPS for every TLS mode but `disable` (an explicit
 * `disable` turns TLS off as an explicit mode turns it on), the connection's `database` as the catalog, and the
 * certificate checked against the host, or through an SSH tunnel against the far end it forwards to. A user or a
 * password the connection does not set is left out; an empty password is no password, which the transport reads.
 *
 * The host and the port are validated by the transport, which refuses one that is not a host or a port before any
 * socket.
 */
export function resolveEndpoint(ctx: Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">): TrinoEndpoint {
  const { connection } = ctx;
  const host = textField(connection, "host") ?? DEFAULT_HOST;
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  const catalog = textField(connection, "database");
  const schema = textField(connection, "schema");
  return {
    host,
    port: portField(connection) ?? TRINO_DIALECT.defaultPort,
    secure: ctx.tls !== undefined && ctx.tls.mode !== "disable",
    identity: certificateIdentity(ctx.tunnelFarEnd?.host ?? host),
    tunnelled: ctx.tunnelFarEnd !== undefined,
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(catalog === undefined ? {} : { catalog }),
    ...(schema === undefined ? {} : { schema }),
  };
}

/**
 * The lookup source every socket of the session dials through: the open's egress service, asked for the host the
 * transport dials.
 *
 * @throws {TrinoConfigError} {@link TRINO_NO_EGRESS_SERVICE}, for a call handed no egress service, before any transport
 * is built.
 */
export function egressLookup(ctx: Pick<CallContext, "socketEgress">): LookupSource {
  const egress = ctx.socketEgress;
  if (egress === undefined) throw new TrinoConfigError(TRINO_NO_EGRESS_SERVICE);
  return (host) => egress.lookup(host);
}
