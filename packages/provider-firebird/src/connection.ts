/**
 * The connection's reading and the dial's address.
 *
 * THE OPTIONS. The driver is handed an options object built from a fixed key list (`FirebirdOptions` in ./driver) and
 * the connection's own fields alone: the server's address, its port, the database path or alias as the server knows
 * it, the user and password, the role where one is set, and the declared field `charset`, the connection's character
 * set, `UTF8` where it is empty, and otherwise one of the sets the driver declares it reads, in any case (the driver
 * sends the name in upper case), any other refused by name. Three facts are the package's: exact numerics as strings (`numericMode: "string"`),
 * since the driver's default reads a BIGINT or an INT128 past 2^53 inexactly; text BLOBs as text (`blobAsText`); and
 * SRP-256 as the authentication plugin, since the legacy plugin sends a weak hash of the password. No other member of
 * the connection reaches the driver, so a field named like a driver option that loads code or reads a local file
 * changes nothing.
 *
 * THE DIAL. The driver opens its socket with `net.createConnection` and takes no `lookup`, so the package asks the
 * call's socket egress service itself, as the SDK says a package whose driver takes none does
 * (`@libredb/provider-sdk/calls`, `SocketEgress`): it calls the lookup the service answers for the host, and hands the
 * driver the checked address in place of the name. Firebird's wire protocol needs no name for the address (Studio
 * offers no TLS mode for it: wire encryption is the server's setting). An open handed no service dials nothing and is
 * refused by name. A refusal of the service, of a literal address before any lookup or of a resolved one after it, is
 * Studio's own and passes on as the very object.
 */
import type { LookupAddress } from "node:dns";
import type { OpenContext, SocketEgress } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import type { FirebirdCharset, FirebirdOptions } from "./driver";
import { ConfigError, recordEgressRefusal } from "./errors";

/** The sentence of an open whose context carries no socket egress service. */
export const FIREBIRD_NO_EGRESS_SERVICE =
  "This connection was handed no socket egress service, so the Firebird server is not dialled: Studio's host passes the service on every call.";

/** The character set a connection that names none attaches with. */
export const DEFAULT_CHARSET: FirebirdCharset = "UTF8";

/**
 * Each character set the driver declares it reads, so the compiler holds this list to the driver's declaration: a set
 * the driver adds or drops fails the typecheck until the list follows it.
 */
const CHARSET_TABLE = {
  NONE: true,
  CP943C: true,
  DOS737: true,
  DOS775: true,
  DOS858: true,
  DOS862: true,
  DOS864: true,
  DOS866: true,
  DOS869: true,
  GB18030: true,
  GBK: true,
  ISO8859_1: true,
  ISO8859_2: true,
  ISO8859_3: true,
  ISO8859_4: true,
  ISO8859_5: true,
  ISO8859_6: true,
  ISO8859_7: true,
  ISO8859_8: true,
  ISO8859_9: true,
  ISO8859_13: true,
  KOI8R: true,
  KOI8U: true,
  TIS620: true,
  UTF8: true,
  WIN1251: true,
  WIN1252: true,
  WIN1253: true,
  WIN1254: true,
  WIN1255: true,
  WIN1256: true,
  WIN1257: true,
  WIN1258: true,
  WIN_1258: true,
} as const satisfies Record<FirebirdCharset, true>;

/** The character sets a connection may name, as the driver spells them. */
export const FIREBIRD_CHARSETS = Object.freeze(Object.keys(CHARSET_TABLE) as FirebirdCharset[]);

/**
 * The character set the connection names, as the driver spells it, or `UTF8` where it names none.
 *
 * @throws {ConfigError} For a set the driver does not declare, naming it and the sets it reads.
 */
function charsetOf(connection: OpenContext["connection"]): FirebirdCharset {
  const named = textField(connection, "charset");
  if (named === undefined) return DEFAULT_CHARSET;
  const spelled = FIREBIRD_CHARSETS.find((charset) => charset === named.toUpperCase());
  if (spelled === undefined) {
    throw new ConfigError(
      `The connection's character set ${named} is not one the Firebird driver reads: ${FIREBIRD_CHARSETS.join(", ")}.`,
    );
  }
  return spelled;
}

/** The port the manifest's connection defaults state, Firebird's registered port. */
const DEFAULT_PORT: number = manifest.engines[0].connection.defaults.port;

/** A text field of the connection, trimmed, or undefined where it is absent or empty. */
function textField(connection: OpenContext["connection"], name: string): string | undefined {
  const value = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ConfigError(`The connection's ${name} is not text.`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** A required text field of the connection, refused by name where it is absent or empty. */
function requiredField(connection: OpenContext["connection"], name: string, label: string): string {
  const value = textField(connection, name);
  if (value === undefined) throw new ConfigError(`A Firebird connection needs ${label}.`);
  return value;
}

/** The port the connection names, or the manifest's default where it names none. */
function portOf(connection: OpenContext["connection"]): number {
  const value = connection.port;
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError("The connection's port is not a port number from 1 to 65535.");
  }
  return port;
}

/** What the options are built from: the host to dial and the rest of the connection. */
export interface ConnectionTarget {
  readonly host: string;
  readonly options: Omit<FirebirdOptions, "host">;
}

/**
 * The host the connection dials and the driver's options but the host, read from the connection's fields alone.
 *
 * @throws {ConfigError} For a missing host, database or user, a port out of range, or a field that is not text.
 */
export function connectionTarget(connection: OpenContext["connection"]): ConnectionTarget {
  const host = requiredField(connection, "host", "a host");
  const database = requiredField(connection, "database", "a database path or alias");
  const user = requiredField(connection, "user", "a user");
  const passwordValue = connection.password;
  if (passwordValue !== undefined && typeof passwordValue !== "string") {
    throw new ConfigError("The connection's password is not text.");
  }
  const role = textField(connection, "role");
  return {
    host,
    options: {
      port: portOf(connection),
      database,
      user,
      password: passwordValue ?? "",
      ...(role === undefined ? {} : { role }),
      encoding: charsetOf(connection),
      numericMode: "string",
      blobAsText: true,
      pluginName: "Srp256",
    },
  };
}

/**
 * The call's egress service, refused by name when the context carries none, before anything is dialled.
 *
 * @throws {ConfigError} When the open carries no egress service.
 */
export function requireEgress(service: SocketEgress | undefined): SocketEgress {
  if (service === undefined) throw new ConfigError(FIREBIRD_NO_EGRESS_SERVICE);
  return service;
}

/**
 * The address the service's lookup answers for `host`, which the driver is handed in place of the name.
 *
 * @throws The service's refusal of a literal address, or of the address its lookup resolved, as the very object; the
 *   resolver's own failure for a name no resolver answers, which the session reads as a connection failure.
 */
export function resolveAddress(service: SocketEgress, host: string): Promise<string> {
  let lookup: ReturnType<SocketEgress["lookup"]>;
  try {
    lookup = service.lookup(host);
  } catch (refusal) {
    recordEgressRefusal(refusal);
    throw refusal;
  }
  return new Promise((resolve, reject) => {
    lookup(host, {}, (error: NodeJS.ErrnoException | null, address: string | LookupAddress[]) => {
      if (error) {
        if ((error as { syscall?: unknown }).syscall !== "getaddrinfo") recordEgressRefusal(error);
        reject(error);
        return;
      }
      if (typeof address !== "string") {
        reject(new Error("The egress service's lookup answered a list where one address was asked for."));
        return;
      }
      resolve(address);
    });
  });
}

/**
 * The driver's options for `ctx`'s connection, its host the address the egress service checked.
 *
 * @throws {ConfigError} For a connection `connectionTarget` refuses or an open handed no egress service, before any
 *   lookup.
 * @throws The egress service's refusal, as the very object.
 */
export async function driverOptions(ctx: Pick<OpenContext, "connection" | "socketEgress">): Promise<FirebirdOptions> {
  const target = connectionTarget(ctx.connection);
  const service = requireEgress(ctx.socketEgress);
  const host = await resolveAddress(service, target.host);
  return { host, ...target.options };
}
