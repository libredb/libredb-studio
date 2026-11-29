// src/exports/providers.ts
// Re-export database and LLM provider factories
// `withOneShotTunnel` is part of the surface on purpose: `createDatabaseProvider` alone
// does not open a connection's SSH tunnel (only the caching entry points do), so an
// embedder that builds a provider and connects it needs the scope to reach a tunnelled
// database at all. See its doc comment in ../lib/db/factory and issue #457.
// `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` are the factory's
// own behind the library's admission of the provider packages its build carries, and
// `admitBundledProviders` admits them on an explicit call (../lib/provider-host/library-admission).
// `LibraryProvidersLockError` is what the admission throws for a bundled lock refused as a
// whole, so a host catches it by class.
export {
  admitBundledProviders,
  createDatabaseProvider,
  getOrCreateProvider,
  LibraryProvidersLockError,
  type LibraryAdmissionSummary,
  withOneShotTunnel,
} from "../lib/provider-host/library-admission";
// `openSession` opens a session of any engine the library serves, a provider package's included, and reads its object
// tree through the host core the library installs on its first call (../lib/provider-host/library-sessions).
export {
  type LibrarySession,
  LibrarySessionClosedError,
  openSession,
} from "../lib/provider-host/library-sessions";
export { removeProvider, clearProviderCache, getProviderCacheStats } from "../lib/db/factory";
export { createLLMProvider, getDefaultProvider, resetDefaultProvider } from "../lib/llm/factory";
