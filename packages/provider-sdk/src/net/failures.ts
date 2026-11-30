/**
 * How a request that did not complete is told apart: the runtime error codes of a TLS failure.
 */

/**
 * The names both runtimes give OpenSSL's certificate verification results, X509_V_ERR_* without the prefix, measured
 * on Node and on Bun 1.4.2.
 */
const CERTIFICATE_VERIFICATION_CODES: readonly string[] = Object.freeze([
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
 * Handshake, identity and key-material failures: OpenSSL's reasons (ERR_SSL_), Node's TLS layer (ERR_TLS_), OpenSSL 3's
 * decoders (ERR_OSSL_), and BoringSSL on Bun (ERR_BORINGSSL).
 */
const TLS_CODE_PREFIXES: readonly string[] = Object.freeze(["ERR_SSL_", "ERR_TLS_", "ERR_OSSL_", "ERR_BORINGSSL"]);

/**
 * Node names an OpenSSL record-layer failure, such as a TLS request answered by a plaintext server ("wrong version
 * number"), with the errno EPROTO and no TLS code, where Bun says ERR_SSL_WRONG_VERSION_NUMBER. Only a TLS socket
 * raises it, so it is a TLS failure on a TLS connection and a network failure on any other.
 */
function isTlsCode(code: string, overTls: boolean): boolean {
  return (
    (overTls && code === "EPROTO") ||
    CERTIFICATE_VERIFICATION_CODES.includes(code) ||
    TLS_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
  );
}

/** Whether a runtime error code is a TLS failure on a TLS connection; shared with `describeFetchFailure` (#1431). */
export function isTlsFailureCode(code: string): boolean {
  return isTlsCode(code, true);
}
