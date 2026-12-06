/**
 * The package's entry: the provider record over Kubernetes' manifest and its implementation, which reads one cluster's
 * API server over the SDK's text transport, every socket through the egress service the call hands it, and the
 * function table Studio calls on its server (`functions.ts`). Built once, so every session of the process is served by
 * the one implementation.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { KUBERNETES_FUNCTIONS } from "./functions";
import { kubernetesProviderImpl } from "./provider";

export default defineProvider(manifest, kubernetesProviderImpl(), KUBERNETES_FUNCTIONS);
