/**
 * The channel credentials of the TLS settings and the closing wrapper, for the legacy gRPC engines. The code is the
 * SDK's gRPC entry (`@libredb/provider-sdk/grpc`, packages/provider-sdk/src/grpc/credentials.ts), re-exported here
 * until each engine moves into its package. Server-only.
 */
export { ClosingCredentials, grpcChannelCredentials } from "@libredb/provider-sdk/grpc";
