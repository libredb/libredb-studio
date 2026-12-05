/**
 * The TLS an open's SSL mode yields (`ctx.tls`), as the session's text transport takes it: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader, with its
 * refusals in that reader's words. `require` encrypts without checking, because a self-hosted server ordinarily
 * presents a self-signed certificate; every `verify-` mode verifies, since Node checks the identity whenever it
 * verifies.
 *
 * The identity a certificate is checked against is the caller's: the TLS server name when the connection sets one,
 * else the tunnel's far end when an SSH tunnel carries the connection, else the endpoint host, so it is never the local
 * forward the socket dials (connection-options.ts). A mode that checks no certificate is refused there unless the
 * operator allows it. A copy of the S3 package's mapping, itself the Qdrant package's.
 */
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import type { TlsMaterial } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "./failures";

/** Whether each SSL mode verifies the server's certificate, null for plaintext. */
const VERIFY_BY_MODE: Readonly<Record<string, boolean | null>> = Object.freeze({
  disable: null,
  require: false,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

const INVALID_SSL_MODE = "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full";
const CLIENT_PAIR = "Invalid ssl.clientCert and ssl.clientKey: give both or neither";

/**
 * The TLS the mode yields, or null for plaintext: no settings, or the mode `disable`. `identity` is the name the
 * certificate is checked against, an IPv6 literal without its brackets.
 *
 * @throws {DatabaseConfigError} For a mode Studio does not offer, or half a client pair, never naming the material.
 */
export function tlsMaterial(settings: TlsSettings | undefined, identity: string): TlsMaterial | null {
  if (settings === undefined) return null;
  if (!Object.hasOwn(VERIFY_BY_MODE, settings.mode)) throw new DatabaseConfigError(INVALID_SSL_MODE);
  const verify = VERIFY_BY_MODE[settings.mode];
  if (verify === null || verify === undefined) return null;
  const ca = pem(settings.caCert);
  const cert = pem(settings.clientCert);
  const key = pem(settings.clientKey);
  if ((cert === undefined) !== (key === undefined)) throw new DatabaseConfigError(CLIENT_PAIR);
  return {
    rejectUnauthorized: settings.rejectUnauthorized ?? verify,
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
    identity,
  };
}

/** A PEM field as bytes; an empty or absent field is left out, because a cleared form field is not a certificate. */
function pem(value: string | undefined): Buffer | undefined {
  return value === undefined || value === "" ? undefined : Buffer.from(value, "utf8");
}
