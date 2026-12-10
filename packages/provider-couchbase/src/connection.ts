/**
 * The connection an open is handed, resolved into what the transport dials: the management host, its port, the
 * credential and the bucket every statement pins, with a hand-typed connection string's host and bucket lifted out.
 *
 * The port is deliberately NOT taken from the URL: a `couchbase://` URL carries the key-value port, not the management
 * port this provider talks to, and the query port is discovered from the cluster (decision 3).
 */
import type { ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import { CouchbaseConfigError } from "./errors";

/** The refusal of a connection that names neither a host nor a connection string. */
const HOST_REQUIRED = "Couchbase requires a host or a connection string";

/** The refusal of a connection that names no bucket, in the URL's path or the database field. */
const BUCKET_REQUIRED = 'Couchbase requires a bucket (use the URL path or the "database" field)';

/** The two schemes whose URL path names the bucket. */
const BUCKET_SCHEMES: readonly string[] = ["couchbase:", "couchbases:"];

/** What the transport needs of a connection. */
export interface ResolvedConnection {
  /** The management host: the field's, else the connection string's; absent for the transport's own default. */
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  /** The bucket every statement's query context pins and every bucket read names: never empty. */
  readonly bucket: string;
}

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(
  connection: OpenContext["connection"],
  name: "host" | "user" | "password" | "database" | "connectionString",
): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new CouchbaseConfigError(`The Couchbase connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new CouchbaseConfigError("The Couchbase connection's port is not a number");
  return value;
}

/**
 * Percent-decode a component, keeping it verbatim when it is not a valid escape sequence: a Couchbase bucket name may
 * legally contain a literal "%", so `couchbase://host/100%` names the bucket `100%`.
 */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return value;
  }
}

/** The connection string as a URL, or null for a string that is not one. */
function parsedUrl(text: string | undefined): URL | null {
  if (text === undefined) return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** The hostname a connection string names, or undefined where it names none or is no URL. */
function hostFromConnectionString(connectionString: string | undefined): string | undefined {
  const hostname = parsedUrl(connectionString)?.hostname;
  return hostname === undefined || hostname === "" ? undefined : hostname;
}

/**
 * The bucket a `couchbase://` or `couchbases://` URL's path names: its first segment, percent-decoded, or the empty
 * text for any other URL, a path with no segment, and a string that is no URL.
 */
function bucketFromConnectionString(connectionString: string | undefined): string {
  const url = parsedUrl(connectionString);
  if (url === null || !BUCKET_SCHEMES.includes(url.protocol)) return "";
  return safeDecodeURIComponent(url.pathname.split("/")[1] ?? "");
}

/**
 * The connection as the transport dials it. The database field names the bucket where it is set and not empty, the
 * connection string's path otherwise; the host field names the host, the connection string's hostname otherwise.
 *
 * @throws {CouchbaseConfigError} For a connection that names neither a host nor a connection string, one that names no
 * bucket, and a field of the wrong type, before anything is sent.
 */
export function resolveConnection(ctx: Pick<OpenContext, "connection">): ResolvedConnection {
  const { connection } = ctx;
  const host = textField(connection, "host");
  const connectionString = textField(connection, "connectionString");
  const port = portField(connection);
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  const database = textField(connection, "database");
  if (!host && !connectionString) throw new CouchbaseConfigError(HOST_REQUIRED);
  const bucket = database || bucketFromConnectionString(connectionString);
  if (!bucket) throw new CouchbaseConfigError(BUCKET_REQUIRED);
  const resolvedHost = host || hostFromConnectionString(connectionString);
  return {
    bucket,
    ...(resolvedHost === undefined ? {} : { host: resolvedHost }),
    ...(port === undefined ? {} : { port }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
  };
}
