/**
 * Maps the open context's connection fields and TLS settings to the client's options (spec 6.1), after the checks of
 * spec 3.6 K1 and K3. Pure: no socket opens here.
 *
 * Every field read here is checked before it is used, because the client checks none of it: its SCRAM step reads the
 * user as a string inside its socket handler, where a number throws past every caller and ends a Node process that
 * handles no uncaught exception, and its PLAIN step joins the credential into text, so `["reader"]` would authenticate
 * as `reader`. The mechanism goes through its list, and every other field is refused, naming the field and never its
 * value, when it is not the type the field holds. A null reads as absent in every TLS member, as a JSON body writes an
 * absent field; only an absent mechanism means none, so a null or empty one is refused as a name its list does not hold.
 *
 * The form of the host and the port is not checked here: Studio checks the declared host and port before every open
 * (lead decision of M6, item m6-06), so this module reads them as the string and the number they are. An IPv6 literal
 * written in brackets, the URL form, is passed without them, because the client takes a host and a port apart.
 *
 * The TLS rule `rejectUnauthorized = tls.rejectUnauthorized ?? tls.mode !== "require"` is the Couchbase mapping,
 * written again here rather than imported, because a provider imports no other provider.
 */
import type { ConnectionFieldValues, TlsSettings } from "@libredb/provider-sdk/calls";
import { KafkaError } from "./client";

export type KafkaSaslMechanism = "PLAIN" | "SCRAM-SHA-256" | "SCRAM-SHA-512";

const KAFKA_SASL_MECHANISMS: readonly KafkaSaslMechanism[] = Object.freeze(["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"]);

/** Every mode `TlsSettings` names: a record, so a mode added there fails the typecheck here until this mapping answers for it. */
const KAFKA_TLS_MODES: Readonly<Record<TlsSettings["mode"], true>> = Object.freeze({
  disable: true,
  require: true,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

export const KAFKA_DEFAULT_PORT = 9092;

const CLIENT_ID = "libredb-studio";

/** CR, LF and NUL cannot travel in a SASL exchange, and trimming them silently would send a different secret. */
const FORBIDDEN_IN_CREDENTIAL = /[\r\n\0]/;

export interface KafkaTlsOptions {
  readonly ca?: string;
  readonly cert?: string;
  readonly key?: string;
  readonly rejectUnauthorized: boolean;
}

export interface KafkaSaslOptions {
  readonly mechanism: KafkaSaslMechanism;
  readonly username: string;
  readonly password: string;
}

export interface KafkaConnectionOptions {
  readonly clientId: string;
  readonly broker: { readonly host: string; readonly port: number };
  readonly tls?: KafkaTlsOptions;
  readonly sasl?: KafkaSaslOptions;
  readonly timeoutMs: number;
}

/** What the options are read from: the open context's connection fields and its TLS settings. */
export interface KafkaConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
}

export function kafkaConnectionOptions(input: KafkaConnectionInput, timeoutMs: number): KafkaConnectionOptions {
  // No SSH tunnel is read here: Kafka's declaration offers none, so core refuses a Kafka connection whose tunnel is on
  // before the provider is called.
  const host = requiredString(input.connection.host, "host").replace(/^\[(.*)\]$/, "$1");
  const port = optionalNumber(input.connection.port, "port") ?? KAFKA_DEFAULT_PORT;
  const tls = tlsOptions(input.tls);
  const sasl = saslOptions(input.connection, tls !== undefined);
  return {
    clientId: CLIENT_ID,
    broker: { host, port },
    ...(tls === undefined ? {} : { tls }),
    ...(sasl === undefined ? {} : { sasl }),
    timeoutMs,
  };
}

function tlsOptions(settings: TlsSettings | undefined): KafkaTlsOptions | undefined {
  // The whole panel is checked, whatever its mode, before any of it is read.
  const panel = optionalObject<keyof TlsSettings>(settings, "ssl");
  if (panel === undefined) return undefined;
  const mode = panel.mode;
  // A panel with no mode reads as a verifying one, as every provider with the Couchbase rule reads it.
  if (mode !== undefined && mode !== null && !(typeof mode === "string" && Object.hasOwn(KAFKA_TLS_MODES, mode))) {
    throw wrongType("ssl.mode", "disable, require, verify-system, verify-ca or verify-full");
  }
  const ca = optionalString(panel.caCert, "ssl.caCert");
  const cert = optionalString(panel.clientCert, "ssl.clientCert");
  const key = optionalString(panel.clientKey, "ssl.clientKey");
  const rejectUnauthorized = optionalBoolean(panel.rejectUnauthorized, "ssl.rejectUnauthorized");
  if (mode === "disable") return undefined;
  return {
    ...(ca ? { ca } : {}),
    ...(cert ? { cert } : {}),
    ...(key ? { key } : {}),
    rejectUnauthorized: rejectUnauthorized ?? mode !== "require",
  };
}

function saslOptions(connection: ConnectionFieldValues, tlsOn: boolean): KafkaSaslOptions | undefined {
  const mechanism = connection.saslMechanism;
  const username = optionalString(connection.user, "user") ?? "";
  const password = optionalString(connection.password, "password") ?? "";
  if (mechanism === undefined) {
    if (username !== "" || password !== "") {
      throw new KafkaError(
        "invalid-config",
        "A Kafka user or password needs a SASL mechanism: choose PLAIN or SCRAM, or clear both fields",
      );
    }
    return undefined;
  }
  if (!(typeof mechanism === "string" && (KAFKA_SASL_MECHANISMS as readonly string[]).includes(mechanism))) {
    throw new KafkaError("invalid-config", "The SASL mechanism must be PLAIN, SCRAM-SHA-256 or SCRAM-SHA-512");
  }
  if (!tlsOn) {
    throw new KafkaError(
      "invalid-config",
      `${mechanism} requires TLS: without it the credential or the session travels in the clear. Turn TLS on for this connection`,
    );
  }
  for (const [field, value] of [
    ["user", username],
    ["password", password],
  ] as const) {
    if (FORBIDDEN_IN_CREDENTIAL.test(value)) {
      throw new KafkaError(
        "invalid-config",
        `The ${field} contains a line break or NUL, which SASL cannot carry; nothing was sent`,
      );
    }
  }
  return { mechanism: mechanism as KafkaSaslMechanism, username, password };
}

/** A field that holds an object when it is present, never an array; null reads as absent (the file header). */
function optionalObject<Key extends string>(value: unknown, field: string): Partial<Record<Key, unknown>> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw wrongType(field, "an object");
  return value as Partial<Record<Key, unknown>>;
}

/** A field that holds a string, refused when absent: the host, which the declaration requires. */
function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

/** A field that holds a number when it is present; null reads as absent (the file header). */
function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number") throw wrongType(field, "a number");
  return value;
}

/** A field that holds a string when it is present; null reads as absent (the file header). */
function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

/** A field that holds a boolean when it is present; null reads as absent (the file header). */
function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw wrongType(field, "true or false");
  return value;
}

/** Names the field and what it must be, never the value it holds, which can be a credential. */
function wrongType(field: string, expected: string): KafkaError {
  return new KafkaError("invalid-config", `The connection's ${field} must be ${expected}; nothing was sent`);
}
