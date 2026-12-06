/**
 * The SSL / TLS panel reader, the TLS identity of one dialled host, the dial target and the endpoint host rule, for
 * core. The code is the SDK's gRPC entry (`@libredb/provider-sdk/grpc`,
 * packages/provider-sdk/src/grpc/tls.ts), re-exported here; each caller
 * passes its own error factories, so its refusals stay its DatabaseConfigError. Server-only.
 */
export {
  type GrpcConfigWords,
  type GrpcTlsMaterial,
  type GrpcTlsOptions,
  grpcEndpointHost,
  grpcTarget,
  grpcTlsIdentity,
  readGrpcTlsPanel,
} from "@libredb/provider-sdk/grpc";
