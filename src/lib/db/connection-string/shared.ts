import type { RawParam, TLSIntent } from "./types";

/** The modes a TLS table maps onto, named through `TLSIntent` so this leaf imports nothing but `./types`. */
type TLSMode = NonNullable<TLSIntent["sslMode"]>;

/**
 * Map a documented value case-insensitively, or hand back the parameter verbatim.
 *
 * `Object.hasOwn` rather than a bare lookup: the tables are object literals, so an
 * all-lowercase Object.prototype key reaches them. `?sslmode=constructor` resolved to the
 * Object constructor FUNCTION - truthy, so it was written into `sslMode` and set as the
 * form's SSLMode, smuggling a non-SSLMode value past the unmapped parameter this function
 * exists to hand back. Pinned by tests/unit/db/connection-string/shared.test.ts.
 */
export function mapTLSValue(param: RawParam, table: Readonly<Record<string, TLSMode>>): TLSIntent {
  const key = param.value.toLowerCase();
  return Object.hasOwn(table, key) ? { sslMode: table[key] } : { unmappedTLSParam: `${param.name}=${param.value}` };
}

/**
 * The boolean TLS spelling a JDBC-style or platform-issued URL's `ssl=true` writes; the other engines' boolean
 * spellings (an older connector's `useSSL`, a document engine's `tls`) were read here too until their provider
 * packages took them. A boolean has no opportunistic value, so unlike `sslmode` both ends of it are mappable.
 *
 * THE RULE (D26): a boolean TLS spelling is mapped onto the mode that matches what the
 * engine's OWN driver does with it, and never onto a weaker one. `true` therefore maps to
 * `verify-system`, because that is what the drivers do: each driver measured given its boolean
 * connects with Node's default `rejectUnauthorized: true`, or reads it as TLS with chain
 * verification. `false` maps to `disable`, which is the same rule read the other way.
 *
 * `require` used to be the answer for `true`, and was wrong in one direction while one
 * engine's refusal was wrong in the other: `require` is `rejectUnauthorized: false` in every provider
 * that has the knob, so a paste that asked for a verified connection got an unverified one,
 * and there was no mode to map onto that did not also demand a CA PEM the user does not have.
 * `verify-system` (src/lib/types.ts) is that mode, so the rule above no longer has to trade
 * security against completability.
 */
export function readBooleanTLS(param: RawParam): TLSIntent {
  const flag = param.value.toLowerCase();
  if (flag === "true" || flag === "1") return { sslMode: "verify-system" };
  if (flag === "false" || flag === "0") return { sslMode: "disable" };
  return { unmappedTLSParam: `${param.name}=${param.value}` };
}

/**
 * Percent-decode a component, keeping it verbatim when it is not a valid escape
 * sequence. A container name of some engines may legally contain a literal "%".
 */
export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
