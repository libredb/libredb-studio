/**
 * The package's rule for a TLS failure: a code a TLS dial ends with on the TLS layer, told apart from one it ends with
 * on the network, which is what decides whether a sentence sends the user to the SSL / TLS panel or to the address.
 */
import { describe, expect, test } from "bun:test";
import { isTlsFailureCode } from "../../src/tls-failure";

describe("a TLS failure, by the runtime's code", () => {
  test.each([
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT"],
    ["CERT_HAS_EXPIRED"],
    ["ERR_TLS_CERT_ALTNAME_INVALID"],
    ["ERR_SSL_WRONG_VERSION_NUMBER"],
    ["ERR_OSSL_PEM_NO_START_LINE"],
    ["ERR_BORINGSSL"],
    ["EPROTO"],
  ])("%s is a TLS failure", (code) => {
    expect(isTlsFailureCode(code)).toBe(true);
  });

  test.each([["ECONNREFUSED"], ["ENOTFOUND"], ["ETIMEDOUT"], ["ECONNRESET"], ["CERT"], ["ERR_SOCKET_CLOSED"]])(
    "%s is a network failure, not a TLS one",
    (code) => {
      expect(isTlsFailureCode(code)).toBe(false);
    },
  );
});
