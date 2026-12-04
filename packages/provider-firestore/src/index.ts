/**
 * The package's entry: the provider record over Firestore's manifest and its implementation, which reads Firestore's
 * REST API over the SDK's text transport, every socket through the egress service the open hands it. Built once, so
 * the implementation serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { firestoreProviderImpl } from "./provider";

export default defineProvider(manifest, firestoreProviderImpl());
