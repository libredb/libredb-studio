// src/exports/providers.ts
// Re-export database and LLM provider factories
// `withOneShotTunnel` is part of the surface on purpose: `createDatabaseProvider` alone
// does not open a connection's SSH tunnel (only the caching entry points do), so an
// embedder that builds a provider and connects it needs the scope to reach a tunnelled
// database at all. See its doc comment in ../lib/db/factory and issue #457.
// `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` sit behind the library's
// admission of the provider packages its build carries, and `admitBundledProviders` admits them on
// an explicit call (../lib/provider-host/library-admission). `createDatabaseProvider` answers, for a
// provider package's engine, a provider over a session of its own
// (../lib/provider-host/session-backed-provider); `getOrCreateProvider` answers, for a provider
// package's engine, a provider of the same shape over the factory's cached session of the
// connection, which `removeProvider`, `clearProviderCache` and `getProviderCacheStats` act on. The
// packages are the ones the library's build composed into
// it, so a host that bundles the library carries them with no providers directory beside it.
// `readSchemaObjects` answers, on a host's server, the schema objects the embedded workspace's `onSchemaFetch` asks its
// host for, each with its columns, read from the connection's cached provider as Studio's own schema reading reads them
// (../lib/provider-host/schema-objects), after the same admission.
// `readObjectProfile` answers, on a host's server, the data profile of one object the embedded workspace asks its host for
// through `WorkspaceObjectReader.readObjectProfile`, read on the connection's cached session as Studio's own profile
// route reads it (../lib/api/object-profile), after the same admission; `ObjectProfileOptions` names its last argument.
// `writeObjectRequest` answers, on a host's server, the request a provider package engine's own
// function writes for an object or a row action, which the embedded workspace asks its host for through
// `WorkspaceObjectReader.writeObjectRequest` (../workspace/types), after the same admission.
// `writeEngineSql` answers, on a host's server, the SQL Studio's server writes with a provider package engine's own
// SQL writing and migration functions (the result export's SQL forms, the migration, one row's inline edit bound
// values), which the embedded workspace asks its host for through `WorkspaceObjectReader.writeEngineSql`, after the same
// admission.
// `readStatementVerdict` answers, on a host's server, the verdict on a statement of a provider package engine that reads
// its own confirmation, the one Studio's run gate reads, which the embedded workspace asks its host for before it asks
// the person anything, after the same admission.
export {
  admitBundledProviders,
  createDatabaseProvider,
  getOrCreateProvider,
  type LibraryAdmissionSummary,
  type ObjectProfileOptions,
  readObjectProfile,
  readSchemaObjects,
  readStatementVerdict,
  withOneShotTunnel,
  writeEngineSql,
  writeObjectRequest,
} from "../lib/provider-host/library-admission";
// `isProviderPackageOpenFailure` answers whether a failed `connect()` of a provider package's engine, or of its
// cached acquisition, was refused by the package's own open rather than by Studio
// (../lib/provider-host/package-open-failures).
export { isProviderPackageOpenFailure } from "../lib/provider-host/package-open-failures";
export { removeProvider, clearProviderCache, getProviderCacheStats } from "../lib/db/factory";
export { createLLMProvider, getDefaultProvider, resetDefaultProvider } from "../lib/llm/factory";
// `describeSchema` answers, on a host's server, the AI description the embedded workspace asks its host for through
// `StudioWorkspaceProps.onDescribeSchema` (../workspace/types), as Studio's own description route answers it
// (../lib/ai/describe-schema): the same checks, prompts and fence, on the model the `LLM_*` variables configure. It opens
// no connection and admits no package; `SchemaDescriptionOptions` names its last argument.
export { describeSchema, type SchemaDescriptionOptions } from "../lib/ai/describe-schema";
