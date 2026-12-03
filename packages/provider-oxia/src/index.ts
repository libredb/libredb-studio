/**
 * The package's entry: the provider record over Oxia's manifest and its implementation, which reads Oxia over the
 * SDK's gRPC channel, every channel through the egress service the call hands it. The entry holds the record, the
 * manifest and the function table Studio calls on its server (`functions.ts`); the gRPC client, `@grpc/grpc-js`,
 * `@grpc/proto-loader`, protobufjs and the generated descriptor load on a session's first open (`provider.ts`, the boot
 * budget rule of build-steps.mjs). Built once, so the implementation's limiter table serves every session of the
 * process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { OXIA_FUNCTIONS } from "./functions";
import { oxiaProviderImpl } from "./provider";

export default defineProvider(manifest, oxiaProviderImpl(), OXIA_FUNCTIONS);
