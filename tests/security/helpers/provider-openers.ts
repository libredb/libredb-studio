/**
 * Every exported function under src/lib/db, src/lib/provider-host and src/lib/ssh that opens a provider, a provider
 * package's session or an SSH tunnel for a connection its caller hands it, by the repository path of the module that
 * exports it: the factory's session openers, its one-shot open and tunnel scopes and its catalog admission, the one
 * open function and the contract session open below it, the published library's session-backed providers and the
 * entry points over them, and the tunnel's own dial.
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
  "src/lib/ssh/tunnel.ts": ["createSSHTunnel"],
};

/**
 * Every other value the modules under src/lib/db, src/lib/provider-host and src/lib/ssh that can reach an open export,
 * by module, each with the reason it opens nothing for a connection its caller hands it.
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
  "src/lib/ssh/tunnel.ts": {
    tunnelProviderOpened: "counts a tunnel that is already open as serving a provider",
    releaseUnopenedTunnel: "releases a claim on a tunnel that is already open, and closes it when none is left",
    closeSSHTunnel: "closes a connection's pooled tunnels",
    hasTunnel: "answers whether a tunnel is pooled for a connection",
    getTunnelInfo: "looks up a tunnel the pool already holds, or answers undefined",
  },
};

/**
 * The src/lib/api helpers that open a session through an opener above for the connection their caller hands
 * them, or resolve the request's own connection and open it, by module. Both censuses read this list too: the
 * Kubernetes one gates each helper, and the custom connections one counts a route's call of it as a provider build.
 *
 * The Kubernetes census holds the three lists of helpers complete: every value a module under src/lib/api that can
 * reach an open exports is here, in ROUTE_HELPER_LOOKUPS or in ROUTE_HELPER_NOT_OPENERS, and it is here exactly when
 * its own code uses an opener.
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
  "src/lib/api/agent-container-session.ts": ["openAgentContainers"],
  "src/lib/api/agent-chosen-containers.ts": ["admitChosenContainers"],
  "src/lib/api/agent-container-lists.ts": ["answerContainerLists", "answerContainerCounts"],
  "src/lib/api/agent-database.ts": ["admitAgentDatabase"],
  "src/lib/api/object-route.ts": ["handleObjectRequest"],
  "src/lib/api/maintenance-route.ts": ["handleMaintenanceRequest"],
  "src/lib/api/one-shot-session.ts": ["withOneShotSession"],
  "src/lib/api/test-connection.ts": ["testConnection"],
  "src/lib/api/connection-containers.ts": ["connectionContainers"],
};

/**
 * The src/lib/api helpers that only look up a session the cache already holds and open nothing. The Kubernetes census
 * gates them, since they hand a cached session, or what it declares, to their caller, and the custom connections census leaves them
 * out, since a call of one builds no provider.
 */
export const ROUTE_HELPER_LOOKUPS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/api/editor-provider.ts": ["cachedEditorConsoleTarget", "openMetadataMonitoringTarget"],
  "src/lib/api/session-run-controls.ts": ["cachedSessionRunControls"],
};

const READS_THE_BODY = "reads or checks a member of the request body and opens nothing";
const CHECKS_AGAINST_THE_SESSION = "checks a request against what an open session or its object model declares";
const READ_BOUND = "a number, the bound of one inventory read";

/**
 * Every other value the modules under src/lib/api that can reach an open export, by module, each with the reason it
 * neither opens a session nor hands on a cached one.
 */
export const ROUTE_HELPER_NOT_OPENERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "src/lib/api/editor-provider.ts": {
    assertEditorFieldsOffered: "refuses a request field the engine's record does not offer, before any open",
  },
  "src/lib/api/agent-container-session.ts": {
    sessionContainer: "reads which of the containers already listed the session is in",
  },
  "src/lib/api/agent-database.ts": { requestedDatabase: READS_THE_BODY },
  "src/lib/api/agent-chosen-containers.ts": {
    requestedPaths: READS_THE_BODY,
    requestedContainers: READS_THE_BODY,
    containersRefusal: "checks a request against the engine's record, before any open",
  },
  "src/lib/api/object-route.ts": {
    objectRouteErrorBody: "writes the response body of a refusal",
    ObjectRouteError: "the error an object route raises for a request it refuses",
    readObjectRouteBody: READS_THE_BODY,
    requireStringArray: READS_THE_BODY,
    optionalStringArray: READS_THE_BODY,
    requireString: READS_THE_BODY,
    optionalDatabase: READS_THE_BODY,
    requireObjectPath: READS_THE_BODY,
    optionalContainerList: READS_THE_BODY,
    optionalBoolean: READS_THE_BODY,
    assertContainerDepth: CHECKS_AGAINST_THE_SESSION,
    assertContainerAddress: CHECKS_AGAINST_THE_SESSION,
    resolveKinds: CHECKS_AGAINST_THE_SESSION,
    requireSourceReader: CHECKS_AGAINST_THE_SESSION,
    requireContentReader: CHECKS_AGAINST_THE_SESSION,
    requireUploader: CHECKS_AGAINST_THE_SESSION,
    offeredSourceEdits: "answers which parts of a source document already read may be edited",
    INVENTORY_LIMIT: READ_BOUND,
    INVENTORY_PAIR_LIMIT: READ_BOUND,
  },
  "src/lib/api/object-upload-limits.ts": {
    OBJECT_UPLOAD_DEFAULT_MAX_BYTES: "a number, the most bytes an uploaded file holds where the operator sets no limit",
    UPLOAD_IDLE_MS: "a number, how long an upload no request names keeps its place among its account's",
    UPLOAD_BODY_BYTE_LIMIT: "a number, the most bytes of one upload request's body",
    uploadMaxBytes: "reads the operator's limit from the environment",
    requireUploadsOn: "refuses an upload where the operator turned uploads off",
    requireUploadSize: "refuses a file larger than a bound it is handed",
    takeUploadPlace: "counts the uploads one account runs, in a map of its own",
    freeUploadPlace: "counts the uploads one account runs, in a map of its own",
    carriesBytes: "reads one header of the request",
    holdUploadBody: "counts the requests with bytes one account runs, in a map of its own",
    readUploadBody: READS_THE_BODY,
  },
  "src/lib/api/object-download.ts": {
    OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES: "a number, the most bytes a download holds where the operator sets no limit",
    DOWNLOADS_PER_ACCOUNT: "a number, how many downloads one account runs at once",
    STALLED_DOWNLOAD_MS: "a number, how long a download nobody reads may stand",
    downloadMaxBytes: "reads the operator's limit from the environment",
    requireDownloadsOn: "refuses a download by the limit it is handed",
    takeDownloadSlot: "counts an account's running downloads in this process",
    downloadFileName: "answers the name a file takes on the person's computer",
    attachmentDisposition: "writes a header's value",
    startDownload: "reads the ranges of an object through the content facade its caller hands it",
  },
  "src/lib/api/one-shot-session.ts": {
    ONE_SHOT_STATEMENT_TIMEOUT_MS: "a number, the statement timeout of a session opened once",
  },
  "src/lib/api/test-connection.ts": {
    TEST_CONNECTION_STATEMENT_TIMEOUT_MS: "a number, the statement timeout of a connection test",
    packageCautions: "words the cautions the open of a session already open answered",
    packageCheckCautions: "runs the package's connection check on a session that is already open",
    studioCautionOnce: "drops a repeated caution from a list of cautions",
  },
  "src/lib/api/agent-run-access.ts": {
    accessAgentRun:
      "reads a run's status through the agent runtime for its owner, and takes a run id, never a connection",
  },
};
