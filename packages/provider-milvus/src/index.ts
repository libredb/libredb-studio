/**
 * The package's entry: the provider record over Milvus's manifest, its implementation, which reads Milvus over the
 * SDK's gRPC channel, every channel through the egress service the call hands it, and its function table
 * (`functions.ts`): the reader of milvusrpc's requests. The entry holds the record, the manifest and the function
 * table; the gRPC client, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs and the generated descriptor load on a
 * session's first open (`provider.ts`, the boot budget rule of build-steps.mjs). Built once, so the implementation's
 * limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MILVUS_FUNCTIONS } from "./functions";
import { milvusProviderImpl } from "./provider";

export default defineProvider(manifest, milvusProviderImpl(), MILVUS_FUNCTIONS);
