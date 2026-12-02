/**
 * The gRPC channel and its option set, for the legacy gRPC engines. The code is the SDK's gRPC entry
 * (`@libredb/provider-sdk/grpc`, packages/provider-sdk/src/grpc/channel.ts), re-exported here under the names each
 * engine imports until it moves into its package. Server-only.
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
} from "@libredb/provider-sdk/grpc";
