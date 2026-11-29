/**
 * Whether the runtime's code for the error that ended a dial is a TLS failure: a certificate the connection does not
 * trust, a name it does not carry, or a handshake that failed. The record's and the agent's sentences tell such a
 * failure from an address that answered nothing, because what the user changes differs: the SSL / TLS panel, not the
 * address.
 *
 * The package's own rule, written from the one Studio's HTTP transport applies, since a package imports nothing of
 * Studio's: every dial here is a TLS dial when the code is asked about, so a record-layer failure (`EPROTO`, where Node
 * names an OpenSSL failure with no TLS code) counts too.
 */

/**
 * The names both runtimes give OpenSSL's certificate verification results, `X509_V_ERR_*` without the prefix, as Node
 * and Bun report them.
 */
const CERTIFICATE_VERIFICATION_CODES: ReadonlySet<string> = new Set([
  "CERT_CHAIN_TOO_LONG",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REJECTED",
  "CERT_REVOKED",
  "CERT_SIGNATURE_FAILURE",
  "CERT_UNTRUSTED",
  "CRL_HAS_EXPIRED",
  "CRL_NOT_YET_VALID",
  "CRL_SIGNATURE_FAILURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CRL_LAST_UPDATE_FIELD",
  "ERROR_IN_CRL_NEXT_UPDATE_FIELD",
  "HOSTNAME_MISMATCH",
  "INVALID_CA",
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECRYPT_CRL_SIGNATURE",
  "UNABLE_TO_GET_CRL",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/**
 * Handshake, identity and key-material failures: OpenSSL's reasons (`ERR_SSL_`), Node's TLS layer (`ERR_TLS_`),
 * OpenSSL 3's decoders (`ERR_OSSL_`), and BoringSSL on Bun (`ERR_BORINGSSL`).
 */
const TLS_CODE_PREFIXES: readonly string[] = ["ERR_SSL_", "ERR_TLS_", "ERR_OSSL_", "ERR_BORINGSSL"];

/** Whether a runtime error code ended a TLS dial on the TLS layer rather than on the network. */
export function isTlsFailureCode(code: string): boolean {
  return (
    code === "EPROTO" ||
    CERTIFICATE_VERIFICATION_CODES.has(code) ||
    TLS_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
  );
}
