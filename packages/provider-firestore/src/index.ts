/**
 * The package's entry: the provider record over Firestore's manifest, its implementation, which reads Firestore's REST
 * API over the SDK's text transport, every socket through the egress service the open hands it, and its function table
 * (`functions.ts`). Built once, so the implementation serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { FIRESTORE_FUNCTIONS } from "./functions";
import { firestoreProviderImpl } from "./provider";

export default defineProvider(manifest, firestoreProviderImpl(), FIRESTORE_FUNCTIONS);
