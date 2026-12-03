/**
 * The driver's side of the package's lazy boundary, the one module the record reaches it by: the record imports this
 * module by one literal relative `import("./wire")` when a session opens, so the package's entry holds the record, the
 * manifest and the function table, and the gRPC client, the connection reader, `@grpc/grpc-js`, `@grpc/proto-loader`,
 * protobufjs and the generated descriptor load on the first open (the boot budget rule, build-steps.mjs).
 *
 * No other module of the package value-imports grpc-client.ts or connection-options.ts (grpc-client.ts' own import of
 * connection-options.ts is on this side), and none but the record imports this one, and only so; the package's
 * tests/unit/seam-guard.test.ts and the build's metafile checks hold both.
 */
export { buildOxiaConnectionOptions, oxiaEndpointText, oxiaErrorConnection } from "./connection-options";
export { createGrpcOxiaClient } from "./grpc-client";
