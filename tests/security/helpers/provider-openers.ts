/**
 * Every exported function under src/lib/db and src/lib/provider-host that opens a provider, or a provider package's
 * session, for a connection its caller hands it, by the repository path of the module that exports it: the factory's
 * session openers, its one-shot open and tunnel scopes and its catalog admission, the one open function and the
 * contract session open below it, and the published library's session-backed providers and the entry points over
 * them.
 *
 * Both caller censuses read this one list: tests/security/kubernetes-access-callers.test.ts (control 3.28) gates
 * each of them, and tests/security/custom-connections.test.ts (control 0.7) counts a call of each as a provider
 * build. A new exported function there that opens for a connection its caller hands it is added here, under its
 * module, so both censuses see its first caller. The Kubernetes census holds the list complete: every value a module
 * that can reach an open exports is here or in NOT_OPENERS below, and each name in either is exported by its module.
 */
export const PROVIDER_OPENERS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/db/factory.ts": [
    "withOneShotTunnel",
    "withEngineOneShotTunnel",
    "getOrCreateEditorSession",
    "getOrCreateMetadataSession",
    "getOrCreateServerSession",
    "getOrCreateCatalogSession",
    "admitCatalog",
    "getOrCreateReadOnlyStatementSession",
    "getOrCreateReadOnlyMetadataSession",
    "openEngineOnce",
  ],
  "src/lib/provider-host/open-engine.ts": ["openEngine"],
  "src/lib/provider-host/core/contract-session.ts": ["openContractSession"],
  "src/lib/provider-host/session-backed-provider.ts": [
    "sessionBackedProvider",
    "cachedSessionBackedProvider",
    "cachedSessionProfile",
  ],
  "src/lib/provider-host/library-admission.ts": [
    "libraryAdmission",
    "createDatabaseProvider",
    "getOrCreateProvider",
    "readObjectProfile",
    "readSchemaObjects",
    "withOneShotTunnel",
  ],
};

/**
 * Every other value the modules under src/lib/db and src/lib/provider-host that can reach an open export, by module,
 * each with the reason it opens nothing for a connection its caller hands it.
 */
export const NOT_OPENERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "src/lib/db/factory.ts": {
    enabledProviderTypes: "answers the engine types the operator enabled and reads no connection",
    logUnclaimedOpen: "logs an open that already failed, by its connection id and the error's kind and code",
    singleWriterFileHolder: "reads the file posture of a session the editor cache already holds, or answers null",
    IdleSweepTunnelError: "the error the idle sweep raises for a tunnel that did not close",
    logIdleSweepFailure: "logs what an idle sweep raised",
    evictIdleProviders: "closes the cached sessions that stayed idle",
    editorCacheKey: "frames the editor cache's key of a connection and opens nothing under it",
    findCachedEditorEntry: "looks up an editor session the cache already holds, or answers null",
    findCachedCatalogEntries: "looks up the catalog sessions the cache already holds, or answers none",
    findCachedMetadataEntry: "looks up a metadata session the cache already holds, or answers null",
    removeProvider: "closes a connection's cached sessions and its tunnel",
    clearProviderCache: "closes every cached session",
    getProviderCacheStats: "counts the sessions the editor cache holds and names their connections",
    getExecutionProfileCacheStats: "counts the sessions the execution profile cache holds and names their connections",
  },
  "src/lib/provider-host/core/contract-session.ts": {
    teardownContractSession: "closes a session that is already open",
  },
  "src/lib/provider-host/library-admission.ts": {
    VERDICT_READ_IN_BROWSER_SENTENCE: "a sentence, the text of a refusal",
    admitBundledProviders: "admits the bundled provider packages and takes no connection",
    writeObjectRequest: "calls the package's request writer for the connection's type and opens no session",
    writeEngineSql: "calls the package's SQL writer for the connection's type and opens no session",
    readStatementVerdict: "calls the package's confirmation reader for the connection's type and opens no session",
  },
};

/**
 * The src/lib/api helpers that open a session through an opener above for the connection a route hands them, or
 * resolve the request's own connection and open it, by module. Both censuses read this list too: the Kubernetes one
 * gates each helper, and the custom connections one counts a route's call of it as a provider build. A new helper that
 * opens is added here.
 */
export const ROUTE_HELPER_OPENERS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/api/editor-provider.ts": [
    "editorTarget",
    "metadataTreeTarget",
    "metadataMonitoringTarget",
    "editorMonitoringTarget",
    "editorCancelTargets",
    "editorSourceTarget",
    "editorMaintenanceOpening",
    "metadataMaintenanceOpening",
    "readOnlyStatementSession",
    "readOnlyMetadataSession",
  ],
  "src/lib/api/object-route.ts": ["handleObjectRequest"],
  "src/lib/api/maintenance-route.ts": ["handleMaintenanceRequest"],
  "src/lib/api/test-connection.ts": ["testConnection"],
};

/**
 * The src/lib/api helpers that only look up a session the cache already holds and open nothing. The Kubernetes census
 * gates them, since they hand a cached session's reads to their caller, and the custom connections census leaves them
 * out, since a call of one builds no provider.
 */
export const ROUTE_HELPER_LOOKUPS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/api/editor-provider.ts": ["cachedEditorConsoleTarget", "openMetadataMonitoringTarget"],
  "src/lib/api/session-run-controls.ts": ["cachedSessionRunControls"],
};
