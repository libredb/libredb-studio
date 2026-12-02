/**
 * `@libredb/provider-sdk/grpc`: the channel a gRPC provider dials with, its credentials and its TLS reader, under the
 * rules Studio's own gRPC engines dial under.
 *
 * - `openGrpcChannel`: one channel, with unary, bidirectional and server-streaming calls. Every call states its own
 *   deadline, a `Date`, and its own AbortSignal; a package derives both from its call context. The channel sends
 *   nothing and dials nothing until a call, and `close()` cancels every open stream first, then ends every socket its
 *   credentials still hold. The channel takes its caller's lookup source, as `/net`'s transports do, and dials only
 *   addresses that lookup answered (resolver.ts).
 * - `grpcChannelOptions`: the option set, exactly. No service config from DNS, so a `grpc_config=` TXT record installs
 *   no retry policy and no balancer; the receive cap the caller passes, so no answer past it is read; no proxy from the
 *   environment (`grpc_proxy`, `https_proxy`, `http_proxy`), so the endpoint itself is dialled; the retry stance the
 *   caller passes, "none" setting `grpc.enable_retries` 0 and "transparent" leaving the key out; an HTTP/2 ping every
 *   10 s while a call is open, and the connection dropped when one is unanswered for 6 s; and, with TLS, the TLS name
 *   override, so the TLS identity is the override in every TLS mode, never the dialled address. Never set:
 *   `grpc.default_authority`, `grpc.max_send_message_length`, `grpc.default_compression_algorithm`. channel.ts states
 *   why each holds.
 * - `grpcChannelCredentials` and `ClosingCredentials`: the channel credentials of the stated TLS material, with the
 *   IP-identity rule, and the wrapper that lets nothing of a channel outlive its close.
 * - `readGrpcTlsPanel`, `grpcTlsIdentity`, `grpcTarget`, `grpcEndpointHost`: the connection's TLS settings (a package
 *   passes `ctx.tls`) checked whole and answered as stated material, the identity of one dialled host, the dial target
 *   and the endpoint host rule. Every refusal is built by the caller's own functions and never repeats the value it
 *   refuses. The reader maps each TLS mode to whether it verifies; the channel takes that material and defaults no
 *   verification, since `verify` is required. The identity is the host the caller passes: the tunnel's far end when a
 *   tunnel carries the connection, else the host.
 *
 * grpc-js is an optional peer dependency of the SDK, pinned at exactly 1.14.7: the TLS rule for an IP identity depends
 * on grpc-js internals (the dial target is sent as the TLS server name unless `grpc.ssl_target_name_override` is set,
 * and Node 25 and later and Bun refuse an IP address there), so bumping it is a provider change, measured again with
 * this entry's suites under Bun and Node.
 * This entry imports grpc-js when it is imported, the package root does not carry it, and a package imports it from the
 * module its `open` loads, so its entry loads no driver.
 *
 * Every address a channel dials is one its caller's lookup answered: the lookup source is asked once when the channel
 * opens, with the target's bare host, and throws its refusal, answers the lookup, or answers null for the runtime's
 * own resolver. A package passes its call's socket egress service, `(host) => ctx.socketEgress.lookup(host)`, so the
 * host's egress rule holds every gRPC dial. grpc-js is handed IP literals only, never a name, a reconnect asks the
 * lookup again, and a call that never got a transport while the lookup's latest answer is a refusal rejects with that
 * refusal, the very object. channel.ts and resolver.ts state the mechanism and what it does not cover.
 *
 * Nothing here knows about an engine. Server-only.
 */
export {
  type GrpcBidiStream,
  type GrpcCall,
  type GrpcChannel,
  type GrpcChannelConfig,
  type GrpcServerStream,
  type GrpcServerStreamLimits,
  grpcChannelOptions,
  openGrpcChannel,
} from "./channel";
export { ClosingCredentials, grpcChannelCredentials } from "./credentials";
export {
  type GrpcConfigWords,
  type GrpcTlsMaterial,
  type GrpcTlsOptions,
  grpcEndpointHost,
  grpcTarget,
  grpcTlsIdentity,
  readGrpcTlsPanel,
} from "./tls";
