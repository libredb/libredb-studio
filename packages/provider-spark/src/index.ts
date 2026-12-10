/**
 * The package's entry: the provider record over Apache Spark's manifest and its implementation, which runs Spark SQL
 * over Spark Connect, every channel through the egress service the call hands it, and its function table, the paste
 * reader, the export's typed literal and the plan's two functions its manifest names (./functions). The entry holds the
 * record, the manifest and the function table; the client, the gRPC client, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs, apache-arrow and
 * the generated descriptor load on a session's first open (`provider.ts`, the boot budget rule of build-steps.mjs).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { SPARK_FUNCTIONS } from "./functions";
import { sparkProviderImpl } from "./provider";

export default defineProvider(manifest, sparkProviderImpl(), SPARK_FUNCTIONS);
