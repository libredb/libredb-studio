/**
 * The connection an open is handed, resolved into what the transport dials (`SearchEndpoint` in `transport.ts`): the
 * host, its port, the credential and the API key pair, the SSL / TLS panel, and the far end of an SSH tunnel.
 *
 * A host is the only requirement. No database is read, even when the connection carries one: a cluster has no
 * namespace above its indices (measured: Elasticsearch's `SHOW TABLES` reports only a `catalog` that is the cluster
 * name and is not addressable in a statement, OpenSearch's answers `TABLE_SCHEM` null), so there is nothing to select
 * into. No connection string is accepted either: the manifest states none (`connection.connectionString.accepted`).
 * The API key pair is read as the connection holds it; the transport sends it where the product accepts one, and
 * Studio refuses an OpenSearch connection that sets either half before the open (the manifest's `seedOnly` refusal).
 */
import type { ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import { SearchConfigError } from "./errors";
import type { SearchProduct } from "./products";
import type { SearchEndpoint } from "./transport";

/** The text fields an open reads. */
type TextField = "host" | "user" | "password" | "apiKeyId" | "apiKeySecret";

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(product: SearchProduct, connection: OpenContext["connection"], name: TextField): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new SearchConfigError(`The ${product.label} connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(product: SearchProduct, connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new SearchConfigError(`The ${product.label} connection's port is not a number`);
  return value;
}

/**
 * The connection as `product`'s transport dials it.
 *
 * @throws {SearchConfigError} For a connection that names no host, and a field of the wrong type, before anything is
 * sent; the host refusal is the legacy provider's sentence.
 */
export function resolveConnection(
  product: SearchProduct,
  ctx: Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">,
): SearchEndpoint {
  const { connection } = ctx;
  const host = textField(product, connection, "host");
  if (!host) throw new SearchConfigError(`${product.label} requires a host`);
  const port = portField(product, connection);
  const user = textField(product, connection, "user");
  const password = textField(product, connection, "password");
  const apiKeyId = textField(product, connection, "apiKeyId");
  const apiKeySecret = textField(product, connection, "apiKeySecret");
  return {
    host,
    ...(port === undefined ? {} : { port }),
    ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
    ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: { host: ctx.tunnelFarEnd.host } }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(apiKeyId === undefined ? {} : { apiKeyId }),
    ...(apiKeySecret === undefined ? {} : { apiKeySecret }),
  };
}
