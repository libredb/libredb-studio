/**
 * `@libredb/provider-sdk/net`: the requests a provider dials HTTP with, text and bytes, under the rules Studio's own
 * HTTP providers dial under.
 *
 * - The origin builder and the endpoint joiner (`httpOrigin`, `validateHost`, `validatePort`, `endpointUrl`,
 *   `originHost`): a host and a port validated before any URL exists, and a URL checked against them before it is
 *   handed back, every refusal built by the caller's own `refusal` and never repeating the value.
 * - `onOrigin` and `expandIPv6`: whether a URL sits on an origin, one IPv6 address in any spelling.
 * - `readHostEndpoint` and `hostEndpointAt`: the endpoint URL a connection's host holds where its engine states one
 *   (`connection.hostEndpoint`), read by the one reader Studio's open check reads it with, and the same URL at another
 *   host and port, such as an SSH tunnel's local end.
 * - `redirectSentence`: the refusal of a 3xx answer, naming only the target's origin.
 * - The failure wording (`describeFetchFailure`, `networkFailureKind`, `isTlsFailureCode`): why a request never got an
 *   answer, read from the runtime's own error.
 * - `createTextTransport`: the request itself, GET, POST and DELETE to a URL on the connection's origin on an Agent of
 *   its own, every socket dialled through the lookup the caller's `lookup` source answers (a package passes its call's
 *   socket egress service), every refusal and failure built by the caller's `failures`, and an https origin's
 *   verification and identity stated in `tls`, never defaulted. A request carries a JSON body, form fields or a text
 *   body under the `text/*` content type it states, and the answer carries the response headers the caller named when
 *   it built the transport, and no other. Its measured rules are written in text-transport.ts.
 * - `createByteTransport`: the byte request, GET and HEAD to an exact request target on the connection's origin, under
 *   the same lookup, failures and TLS options, for a provider that reads stored objects. A Range is one of the request
 *   headers the transport was built with, the answer's bytes are counted to `maxResponseBytes` or cut at `truncateAt`,
 *   a signer is called once per request at send time with the Host it sends, and the answer carries the response
 *   headers its selection names. Its measured rules are written in byte-transport.ts.
 * - `tlsConnectOptions`: the stated TLS under node:tls's own names, for a plain `tls.connect` as well; its name half,
 *   `tlsIdentityOptions`, for a driver that takes its own trust and needs only the name the certificate is checked
 *   against.
 * - `IDLE_SOCKET_MS`: how long a pooled socket may sit idle before the transport closes it.
 * - `TransportConnectionOptions`: what every transport of a connection is built with, which both transports' options
 *   extend, so a package can name it.
 *
 * The kit (kit.ts) follows: the two names Studio's node transport binds beside the transports, which a package needs
 * neither of.
 * Studio's SSL / TLS mode mapping is not exported here, so no package takes a mode's default verification by import.
 *
 * It opens sockets through node:http and node:https at run time, so no browser bundle imports it.
 */
export {
  type ByteRequest,
  type ByteRequestTarget,
  type ByteResponse,
  type ByteTransport,
  type ByteTransportOptions,
  createByteTransport,
  type ResponseHeaderSelection,
} from "./byte-transport";
export {
  endpointUrl,
  expandIPv6,
  type HostEndpoint,
  type HttpOrigin,
  type HttpScheme,
  hostEndpointAt,
  httpOrigin,
  onOrigin,
  originHost,
  readHostEndpoint,
  redirectSentence,
  validateHost,
  validatePort,
} from "./endpoint";
// The manifest's own type of one scheme a host endpoint lists, which `readHostEndpoint` takes.
export type { HostEndpointScheme } from "../manifest/manifest-types.generated";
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
export { IDLE_SOCKET_MS, type LookupSource, type TransportConnectionOptions } from "./transport-core";
