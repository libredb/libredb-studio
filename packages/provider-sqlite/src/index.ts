/**
 * The package's entry: the provider record over SQLite's manifest, its implementation, which opens the file Studio
 * admitted through `node:sqlite` and runs a file's statements in a child process, and its function table, the agent
 * overlay functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { SQLITE_FUNCTIONS } from "./overlay";
import { sqliteProviderImpl } from "./provider";

export default defineProvider(manifest, sqliteProviderImpl(), SQLITE_FUNCTIONS);
