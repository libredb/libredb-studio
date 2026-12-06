/**
 * The package's entry: the provider record over etcd's manifest, its implementation, which reads and writes etcd over
 * the SDK's gRPC channel, every channel through the egress service the call hands it, and its function table
 * (`functions.ts`). The entry holds the record, the manifest and the function table; the gRPC client,
 * `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs and the generated descriptor load on a session's first open
 * (`provider.ts`, the boot budget rule of build-steps.mjs).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { ETCD_FUNCTIONS } from "./functions";
import { etcdProviderImpl } from "./provider";

export default defineProvider(manifest, etcdProviderImpl(), ETCD_FUNCTIONS);
