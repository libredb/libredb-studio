/**
 * The package's entry: the provider record over Oxia's manifest and its implementation, which reads Oxia over the
 * SDK's gRPC channel, every channel through the egress service the call hands it. The entry holds the record and the
 * manifest; the gRPC client, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs and the generated descriptor load on a
 * session's first open (`provider.ts`, the boot budget rule of build-steps.mjs). Built once, so the implementation's
 * limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { oxiaProviderImpl } from "./provider";

export default defineProvider(manifest, oxiaProviderImpl());
