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
 * - `createTextTransport`: the request itself, GET and POST to a URL on the connection's origin on an Agent of its
 *   own, every socket dialled through the lookup the caller's `lookup` source answers (a package passes its call's
 *   socket egress service), every refusal and failure built by the caller's `failures`, and an https origin's
 *   verification and identity stated in `tls`, never defaulted. A request carries a JSON body, form fields or a text
 *   body under the `text/*` content type it states, and the answer carries the response headers the caller named when
 *   it built the transport, and no other. Its measured rules are written in text-transport.ts.
 * - `tlsConnectOptions`: the stated TLS under node:tls's own names, for a plain `tls.connect` as well; its name half,
 *   `tlsIdentityOptions`, for a driver that takes its own trust and needs only the name the certificate is checked
 *   against.
 * - `IDLE_SOCKET_MS`: how long a pooled socket may sit idle before the transport closes it.
 *
 * The factory kit (kit.ts) follows: the pieces Studio's byte transport is built from, which a package needs none of.
 * Studio's SSL / TLS mode mapping is not exported here, so no package takes a mode's default verification by import.
 *
 * It opens sockets through node:http and node:https at run time, so no browser bundle imports it.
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
export {
  isTlsFailureCode,
  type RedirectDetail,
  type ResponseHeader,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "./failures";
export { describeFetchFailure, type NetworkFailureKind, networkFailureKind } from "./fetch-failure";
export type { RequestSigner, SigningInput } from "./headers";
export * from "./kit";
export {
  createTextTransport,
  type JsonContentType,
  type TextBody,
  type TextRequest,
  type TextResponse,
  type TextResponseWithHeaders,
  type TextTransport,
  type TextTransportOptions,
} from "./text-transport";
export { type TlsConnectOptions, type TlsMaterial, tlsConnectOptions, tlsIdentityOptions } from "./tls";
export { IDLE_SOCKET_MS, type LookupSource } from "./transport-core";
