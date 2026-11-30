/**
 * `@libredb/provider-sdk/net`: the request a provider dials HTTP with, under the rules Studio's own HTTP providers
 * dial under.
 *
 * - The origin builder and the endpoint joiner (`httpOrigin`, `validateHost`, `validatePort`, `endpointUrl`,
 *   `originHost`): a host and a port validated before any URL exists, and a URL checked against them before it is
 *   handed back, every refusal built by the caller's own `refusal` and never repeating the value.
 * - `onOrigin` and `expandIPv6`: whether a URL sits on an origin, one IPv6 address in any spelling.
 * - `redirectSentence`: the refusal of a 3xx answer, naming only the target's origin.
 * - The failure wording (`describeFetchFailure`, `networkFailureKind`, `isTlsFailureCode`): why a request never got an
 *   answer, read from the runtime's own error.
 *
 * It imports node:net at run time, so no browser bundle imports it.
 */
export {
  endpointUrl,
  expandIPv6,
  type HttpOrigin,
  type HttpScheme,
  httpOrigin,
  onOrigin,
  originHost,
  redirectSentence,
  validateHost,
  validatePort,
} from "./endpoint";
export { isTlsFailureCode } from "./failures";
export { describeFetchFailure, type NetworkFailureKind, networkFailureKind } from "./fetch-failure";
