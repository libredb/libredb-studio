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
 * module, so both censuses see its first caller.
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
  "src/lib/provider-host/session-backed-provider.ts": ["sessionBackedProvider", "cachedSessionBackedProvider"],
  "src/lib/provider-host/library-admission.ts": [
    "libraryAdmission",
    "createDatabaseProvider",
    "getOrCreateProvider",
    "readObjectProfile",
    "readSchemaObjects",
    "withOneShotTunnel",
  ],
};
