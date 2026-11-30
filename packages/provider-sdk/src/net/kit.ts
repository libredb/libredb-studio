/**
 * The factory kit: the pieces a second transport factory is built from, which Studio's byte transport is today.
 *
 * Studio's core cannot reach a file of a workspace package that its entry does not export, so these are exported;
 * a provider package needs none of them, and `createTextTransport` is its request. The kit holds exactly the names
 * Studio's node transport imports (tests/unit/db/http/net-shared-implementations.test.ts), so it cannot grow ahead of a
 * consumer. Building a transport without `connectionOf` skips its scheme, TLS and lookup refusals.
 */
export { abortFailure, isPositiveInteger, optedIn, retryAfterOf, tooLarge } from "./failures";
export {
  checkedConnectionHeaders,
  checkedSigner,
  HEADER_NAME,
  perRequestHeaders,
  SIGNER_FAILED,
  signedHeaders,
} from "./headers";
export {
  admit,
  connectionOf,
  dispatch,
  INVALID_MAX_RESPONSE_BYTES,
  redirectRefusal,
  SWITCHED_PROTOCOLS,
  transportCore,
} from "./transport-core";
