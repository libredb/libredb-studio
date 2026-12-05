/**
 * The driver's side of the package's lazy boundary, the one module the record reaches it by: the record imports this
 * module by one literal relative `import("./wire")` when a session opens, so the package's entry holds the record and
 * the manifest, and the client, the gRPC client, the connection reader, the Arrow decoder, `@grpc/grpc-js`,
 * `@grpc/proto-loader`, protobufjs, apache-arrow and the generated descriptor load on the first open (the boot budget
 * rule, build-steps.mjs).
 *
 * No other module of the package value-imports client.ts, and none but the record imports this one, and only so; the
 * package's seam guard and the build's metafile checks hold both.
 */
export { SparkClient } from "./client";
