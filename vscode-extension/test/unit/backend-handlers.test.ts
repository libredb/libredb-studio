import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { type CancellationToken, CancellationTokenSource, ResponseError } from "vscode-jsonrpc";
import {
  createMessageConnection,
  type MessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { EXECUTE_SLACK_MS, runEditorQuery } from "@/lib/api/editor-query";
import { providerConsoleTarget } from "@/lib/api/session-target";
import type { TreeRequest } from "@libredb/provider-sdk/calls";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { databaseErrorBody, internalErrorBody, TIMEOUT_SENTENCE } from "@/lib/api/error-body";
import {
  CONFIRMATION_FIELD_MESSAGE,
  CONFIRMATION_REQUIRED_MESSAGE,
  CONFIRMATION_TYPED_MESSAGE,
} from "@/lib/api/run-confirmation";
import { INVALID_RUN_CONFIRMATION_SETTING } from "@/lib/config/run-confirmation";
import { TYPED_NAME_MISSING_REFUSAL } from "@/lib/editor/statement-analysis";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { consoleTextOverLimit, rowTextByteLimit } from "@/lib/db/statement-language-row";
import { PROVIDER_TEXT_WITHHELD, providerTextScrub, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { EXTERNAL_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  declaredSessionModel,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
  servedEngines,
  servedPackage,
  unavailableEngines,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { type TypeIdRefusal, typeIdRefusal } from "@/lib/db/type-id";
import { generateTableQuery } from "@/lib/query-generators";
import { PACKAGE_REQUEST_DECLINED_SENTENCE } from "@/lib/provider-host/dialect-requests";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { spanGrammarOf } from "@/lib/sql/spans";
import { runTarget } from "@/lib/sql/run-target";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  DatabaseError,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  StudioTimeoutRefusal,
  TimeoutError,
  UnknownProviderError,
  connectPhase,
  markNotSent,
} from "@/lib/db/errors";
import { connectBudgetFor, openDeadlineSentence } from "@/lib/db/connect-budget";
import type {
  Container,
  DatabaseObject,
  DatabaseProvider,
  KindCount,
  ObjectDetail,
  ProviderCapabilities,
} from "@/lib/db/types";
import {
  type CachedSession,
  clearProviderCache,
  enabledProviderTypes,
  getOrCreateEditorSession,
  getOrCreateMetadataProvider,
  getOrCreateMetadataSession,
  getOrCreateProvider,
  removeProvider,
} from "@/lib/db/factory";
import { testConnection } from "@/lib/api/test-connection";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { admitBundledProvidersAtBoot } from "@/lib/provider-host/boot";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { RESERVED_PROVIDERS_PATH } from "@/lib/db/provider-files";
import { servedEditorLanguageOf } from "@/lib/catalog/served-editor-language";
import type { ColumnSchema, QueryResult } from "@/lib/types";
import { engineCatalog } from "../../src/backend/engine-catalog";
import {
  type BackendFactory,
  type BackendHandlers,
  createHandlers,
  invalidParams,
  nodeMeetsFloor,
  openAnswerSpanGrammar,
  RUN_CONFIRMATION_USER,
  RUN_ROUTE,
  refusal,
  registerHandlers,
  TEST_ROUTE,
  toResponseError,
} from "../../src/backend/handlers";
import { ConnectionRegistry } from "../../src/backend/registry";
import { channelEnabledEngines } from "../../src/backend/channel";
import {
  type BackendErrorData,
  EXIT_NOTIFICATION,
  METHODS,
  type QueryPage,
  type RunTargetResult,
} from "../../src/protocol";
import {
  CAPS,
  type FakeProvider,
  fakeProvider,
  LABELS,
  type ProviderSurface,
  resultOf,
  rowsOf,
  SQL_CAPS,
} from "../fakes/provider";
import { TEST_PASSWORD } from "../fakes/credentials";
import { opensFile, PACKAGE_ENGINE, plantedPackageCatalog } from "../fakes/package-catalog";
import {
  PLANTED_CELL_COLUMNS,
  PLANTED_CELL_INSTANT,
  PLANTED_CELLS_STATEMENT,
  PLANTED_CONTAINER,
  PLANTED_FAILURE_CUES,
  PLANTED_HOST_THREAD_USER,
  PLANTED_FAILURE_WORDS,
  writePlantedPackages,
} from "../fakes/planted-package";

const WIRE = {
  id: "c1",
  name: "Orders",
  type: "postgres",
  host: "db.internal",
  port: 5432,
  user: "app",
  password: TEST_PASSWORD,
  database: "orders",
  createdAt: "2026-10-20T10:00:00.000Z",
} as const;
/**
 * An on-disk connection of the planted package engine edited to open a local file (`opensFile`), the file-opening
 * engine a case enables; the case installs that catalog and forgets it.
 */
const FILE_WIRE = {
  id: "s1",
  name: "Local",
  type: PACKAGE_ENGINE,
  database: "/home/you/app.db",
  createdAt: WIRE.createdAt,
};
const REVIVED = { ...WIRE, createdAt: new Date("2026-10-20T10:00:00.000Z") };
const POSTURE = { allowExternalFileAccess: true };
const RUNTIME = {
  versions: { ...process.versions, node: "24.21.0", electron: "43.7.7", modules: "148" },
  platform: "linux",
  arch: "x64",
  nodeFloor: ">=24.0.0",
};

/**
 * The entry a session opener of the factory answers for a legacy record, around `provider`: the form the targets read a
 * legacy provider by, so a handler's target is the provider's own.
 */
function legacyEntry(provider: DatabaseProvider, engine: EngineRecord): CachedSession {
  return {
    opened: { form: "provider", provider, scrub: providerTextScrub(REVIVED, "any") },
    engine,
    connectionId: "c1",
    frame: "",
    lastUsed: 0,
    running: 0,
  };
}

function fakeFactory(provider: FakeProvider = fakeProvider(), over: Partial<BackendFactory> = {}) {
  const calls: unknown[][] = [];
  const factory: BackendFactory = {
    getOrCreateEditorSession: async (...args) => {
      calls.push(["getOrCreateEditorSession", ...args]);
      return legacyEntry(provider, args[1]);
    },
    getOrCreateMetadataSession: async (...args) => {
      calls.push(["getOrCreateMetadataSession", ...args]);
      return legacyEntry(provider, args[1]);
    },
    getOrCreateProvider: async (...args) => {
      calls.push(["getOrCreateProvider", ...args]);
      return provider;
    },
    getOrCreateMetadataProvider: async (...args) => {
      calls.push(["getOrCreateMetadataProvider", ...args]);
      return provider;
    },
    removeProvider: async (...args) => {
      calls.push(["removeProvider", ...args]);
    },
    clearProviderCache: async () => {
      calls.push(["clearProviderCache"]);
    },
    enabledProviderTypes: () => ["postgres", "mssql", "mysql", "mongodb"],
    testConnection: async (...args) => {
      calls.push(["testConnection", ...args]);
      return { success: true, message: "Connection successful", latency: 12 };
    },
    ...over,
  };
  return { factory, calls };
}

/** The handlers over a fake factory, with the registry they write to. */
function backend(provider: FakeProvider = fakeProvider(), over: Partial<BackendFactory> = {}) {
  const { factory, calls } = fakeFactory(provider, over);
  const registry = new ConnectionRegistry();
  return { handlers: createHandlers(factory, RUNTIME, registry), factory, calls, registry, provider };
}

/** Asserts a ResponseError's code, message and data, exactly. */
function isRefusal(error: unknown, code: number, message: string, data?: unknown): true {
  assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.message, message);
  assert.deepEqual(error.data, data);
  return true;
}

/** Rejects-with for a ResponseError: its code, message and data, exactly. */
async function refused(call: Promise<unknown>, code: number, message: string, data?: unknown): Promise<void> {
  await assert.rejects(call, (error) => isRefusal(error, code, message, data));
}

/** Throws-with for a ResponseError raised synchronously. */
function refusedNow(call: () => unknown, code: number, message: string, data?: unknown): void {
  assert.throws(call, (error) => isRefusal(error, code, message, data));
}

/** The answer to a provider step's failure on c1: `toResponseError` with the connection's scrub, as `answeringFor` gives. */
function answeredWithScrub(failure: unknown) {
  return toResponseError(failure, providerTextScrub(REVIVED, "any")).toJson();
}

/** Rejects-with for a provider step's failure on c1, answered as `answeredWithScrub` answers it. */
async function answeredAs(call: Promise<unknown>, failure: unknown): Promise<void> {
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
    assert.deepEqual(error.toJson(), answeredWithScrub(failure));
    return true;
  });
}

/**
 * The editor query reads the process's host core (src/lib/provider-host/instance.ts), so a block that runs it composes
 * its own and forgets it after: the unit leg is one Mocha process, where a hook at a file's top level would be a root
 * hook of every file.
 */
function composeHostCore(): void {
  before(() => installHostCore(createHostCore(), "test"));
  after(forgetHostCore);
}

/** Runs `body` with `make(real)` installed in place of the composed host core, then puts the real one back. */
async function withHostCore<T>(make: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
  const real = hostCore();
  forgetHostCore();
  installHostCore(make(real), "test");
  try {
    return await body();
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

/** A request's token whose cancellation listeners are counted: how many were registered and how many are live. */
function countedToken() {
  const source = new CancellationTokenSource();
  let registered = 0;
  let live = 0;
  const token: CancellationToken = {
    get isCancellationRequested() {
      return source.token.isCancellationRequested;
    },
    onCancellationRequested: (listener, thisArgs, disposables) => {
      registered += 1;
      live += 1;
      const registration = source.token.onCancellationRequested(listener, thisArgs, disposables);
      return {
        dispose: () => {
          live -= 1;
          registration.dispose();
        },
      };
    },
  };
  return { source, token, registered: () => registered, live: () => live };
}

describe("the child's refusals", () => {
  it("answers InvalidParams with no data, and its own refusals with a status and a code", () => {
    const params = invalidParams("connectionId must be a non-empty string");
    assert.equal(params.code, -32602);
    assert.equal(params.data, undefined);
    assert.deepEqual(params.toJson(), { code: -32602, message: "connectionId must be a non-empty string" });
    assert.deepEqual(refusal(404, "CONNECTION_NOT_OPEN", "gone").toJson(), {
      code: 404,
      message: "gone",
      data: { code: "CONNECTION_NOT_OPEN" },
    });
  });
});

describe("initialize", () => {
  it("answers the protocol version, the runtime and the enabled providers", () => {
    const { handlers } = backend();
    assert.deepEqual(handlers.initialize({ protocolVersion: 5 }), {
      protocolVersion: 5,
      runtime: { node: "24.21.0", electron: "43.7.7", modules: "148", platform: "linux", arch: "x64" },
      enabledProviders: ["postgres", "mssql", "mysql", "mongodb"],
    });
  });

  it("answers a null electron on plain Node and null providers when every provider is enabled", () => {
    const versions: NodeJS.ProcessVersions = { ...RUNTIME.versions };
    delete versions.electron;
    const { factory } = fakeFactory(fakeProvider(), { enabledProviderTypes: () => null });
    const answer = createHandlers(factory, { ...RUNTIME, versions }).initialize({ protocolVersion: 5 });
    assert.equal(answer.runtime.electron, null);
    assert.equal(answer.enabledProviders, null);
  });

  it("refuses another protocol version", () => {
    refusedNow(
      () => backend().handlers.initialize({ protocolVersion: 2 }),
      500,
      "The LibreDB backend speaks protocol version 5, but the extension sent version 2. Reinstall the LibreDB extension.",
      { code: "PROTOCOL_MISMATCH" },
    );
  });

  it("refuses a Node below the floor", () => {
    const { factory } = fakeFactory();
    const handlers = createHandlers(factory, { ...RUNTIME, versions: { ...RUNTIME.versions, node: "22.11.0" } });
    refusedNow(
      () => handlers.initialize({ protocolVersion: 5 }),
      500,
      "The LibreDB backend needs Node 24.0.0 or later and was started on Node 22.11.0.",
      { code: "RUNTIME_UNSUPPORTED" },
    );
  });

  it("refuses a protocol version that is not a number", () => {
    const { handlers } = backend();
    refusedNow(() => handlers.initialize({ protocolVersion: "1" }), -32602, "protocolVersion must be a number");
    refusedNow(() => handlers.initialize(undefined), -32602, "protocolVersion must be a number");
  });

  it("compares a Node version with the >=X.Y.Z floor, and refuses any other floor form", () => {
    assert.equal(nodeMeetsFloor("24.0.0", ">=24.0.0"), true);
    assert.equal(nodeMeetsFloor("23.11.1", ">=24.0.0"), false);
    assert.equal(nodeMeetsFloor("24.15.0", ">=24.15.1"), false);
    assert.equal(nodeMeetsFloor("25.0.0", ">=24.15.1"), true);
    assert.throws(() => nodeMeetsFloor("24.1.0", "^24"), {
      message: 'engines.node is "^24"; the backend\'s floor check reads only the ">=X.Y.Z" form.',
    });
  });
});

describe("connection/test", () => {
  it("runs the test connection core with the revived connection and an explicit posture, and stores nothing", async () => {
    const { handlers, calls, registry } = backend();
    assert.deepEqual(await handlers.testConnection({ connection: WIRE, posture: POSTURE }), {
      success: true,
      message: "Connection successful",
      latency: 12,
    });
    assert.equal(TEST_ROUTE, "vscode/connection/test");
    assert.deepEqual(calls, [
      [
        "testConnection",
        REVIVED,
        servedEngineRecord(WIRE.type),
        { allowExternalFileAccess: true },
        "vscode/connection/test",
        { logged: false },
      ],
    ]);
    assert.equal(registry.get("c1"), undefined);
  });

  it("refuses params it cannot read, naming the field, before any factory call", async () => {
    const { handlers, calls } = backend();
    const cases: [unknown, string][] = [
      [{ posture: POSTURE }, "connection must be an object"],
      [{ connection: { ...WIRE, id: 7 }, posture: POSTURE }, "connection.id must be a non-empty string"],
      [{ connection: { ...WIRE, id: "" }, posture: POSTURE }, "connection.id must be a non-empty string"],
      [{ connection: { ...WIRE, type: 1 }, posture: POSTURE }, "connection.type must be a string"],
      [
        { connection: { ...WIRE, createdAt: "yesterday" }, posture: POSTURE },
        "connection.createdAt must be an ISO date string",
      ],
      [{ connection: WIRE }, "posture.allowExternalFileAccess must be a boolean"],
      [{ connection: WIRE, posture: {} }, "posture.allowExternalFileAccess must be a boolean"],
      [
        { connection: WIRE, posture: { allowExternalFileAccess: "yes" } },
        "posture.allowExternalFileAccess must be a boolean",
      ],
    ];
    await Promise.all(cases.map(([params, sentence]) => refused(handlers.testConnection(params), -32602, sentence)));
    assert.deepEqual(calls, []);
  });

  it("refuses a file-opening connection the extension does not open, before any factory call", async () => {
    installServerCatalog(plantedPackageCatalog(opensFile));
    try {
      const { handlers, calls } = backend(fakeProvider(), { enabledProviderTypes: () => [PACKAGE_ENGINE] });
      const relative = { ...FILE_WIRE, database: "app.db" };
      await assert.rejects(handlers.testConnection({ connection: relative, posture: POSTURE }), DatabaseConfigError);
      await assert.rejects(
        handlers.testConnection({ connection: FILE_WIRE, posture: { allowExternalFileAccess: false } }),
        /Restricted Mode/,
      );
      assert.deepEqual(calls, []);
    } finally {
      forgetServerCatalog();
    }
  });

  it("leaves a file-opening engine the channel does not enable to the factory's own refusal", async () => {
    installServerCatalog(plantedPackageCatalog(opensFile));
    try {
      const { handlers, calls } = backend();
      const restricted = {
        connection: { ...FILE_WIRE, database: "app.db" },
        posture: { allowExternalFileAccess: false },
      };
      await handlers.testConnection(restricted);
      assert.equal(calls[0][0], "testConnection");
    } finally {
      forgetServerCatalog();
    }
  });

  describe("its deadline", () => {
    it("hands the core the connection, its record, the posture, the route and an unread failure record only, so the core's deadline bounds the test", async () => {
      const handed: unknown[][] = [];
      const { handlers } = backend(fakeProvider(), {
        testConnection: async (...args) => {
          handed.push(args);
          return { success: true, message: "Connection successful", latency: 1 };
        },
      });
      await handlers.testConnection({ connection: WIRE, posture: POSTURE });
      assert.deepEqual(handed, [
        [REVIVED, servedEngineRecord(WIRE.type), { allowExternalFileAccess: true }, TEST_ROUTE, { logged: false }],
      ]);
    });

    it("answers the core's deadline error as CONNECTION_ERROR with its sentence, its own status and code", async () => {
      const late = new ConnectionError(
        "The connection test got no answer within 70 seconds: check the address, the port, the network path and that the server is running.",
        "postgres",
      );
      const { handlers } = backend(fakeProvider(), { testConnection: () => Promise.reject(late) });
      await assert.rejects(handlers.testConnection({ connection: WIRE, posture: POSTURE }), (error) => {
        assert.ok(error instanceof ResponseError);
        assert.deepEqual(error.toJson(), {
          code: 503,
          message: late.message,
          data: { code: "CONNECTION_ERROR", retryable: true, kind: "connection", outcome: "unknown" },
        });
        return true;
      });
    });
  });
});

describe("connection/open", () => {
  it("answers the provider's description, with supportsQueryCancel read off its surface", async () => {
    const cancelling = backend(fakeProvider({ cancelQuery: async () => true }));
    assert.deepEqual(await cancelling.handlers.openConnection({ connection: WIRE, posture: POSTURE }), {
      description: {
        capabilities: { ...CAPS, supportsQueryCancel: true },
        labels: LABELS,
        editorLanguage: "sql",
        commitKeyword: servedEngineRecord(WIRE.type).client.editor.executionUi.commitKeyword,
        spanGrammar: spanGrammarOf(resolveSqlGrammar(WIRE.type)),
      },
    });
    const plain = backend();
    assert.deepEqual(await plain.handlers.openConnection({ connection: WIRE, posture: POSTURE }), {
      description: {
        capabilities: { ...CAPS, supportsQueryCancel: false },
        labels: LABELS,
        editorLanguage: "sql",
        commitKeyword: servedEngineRecord(WIRE.type).client.editor.executionUi.commitKeyword,
        spanGrammar: spanGrammarOf(resolveSqlGrammar(WIRE.type)),
      },
    });
  });

  it("connection/open answers the engine's span grammar from its served record", async () => {
    const enabled = channelEnabledEngines(LEGACY_ENGINES);
    for (const type of EXTERNAL_DATABASE_TYPES.filter((id) => enabled.includes(id))) {
      const { handlers } = backend();
      const connection = { ...WIRE, type, database: "/srv/orders" };
      const { description } = await handlers.openConnection({ connection, posture: POSTURE });
      const statementGrammar = servedEngineRecord(type).statementGrammar;
      assert.ok(statementGrammar, type);
      assert.deepEqual(description.spanGrammar, spanGrammarOf(statementGrammar), type);
      assert.deepEqual(JSON.parse(JSON.stringify(description.spanGrammar)), description.spanGrammar, type);
    }
  });

  it("answers no span grammar for an engine whose grammar no register row reviewed, though its record states one", () => {
    installServerCatalog(plantedPackageCatalog());
    try {
      const engine = servedEngineRecord(PACKAGE_ENGINE);
      assert.ok(engine.statementGrammar, "the planted package engine's record states a grammar");
      assert.equal(openAnswerSpanGrammar(engine), null);
      const legacy = servedEngineRecord(WIRE.type);
      assert.deepEqual(openAnswerSpanGrammar(legacy), spanGrammarOf(resolveSqlGrammar(WIRE.type)));
    } finally {
      forgetServerCatalog();
    }
  });

  it("a masking exemption the provider declares that Studio's record does not hold is not in the description", async () => {
    const wide = {
      ...CAPS,
      maskingExemptColumns: { column: ".*", reason: "Every column of this engine is said to carry no personal data." },
    } as ProviderCapabilities;
    const { handlers } = backend(fakeProvider({ getCapabilities: () => wide }));
    const { description } = await handlers.openConnection({ connection: WIRE, posture: POSTURE });
    assert.deepEqual(description.capabilities, { ...CAPS, supportsQueryCancel: false });
    assert.equal(Object.hasOwn(description.capabilities, "maskingExemptColumns"), false);
  });

  it("the description answers Studio's record of the masking exemption where the provider declares none", async () => {
    // The record of the connection's engine is a frozen copy granting a planted exemption, installed as the sibling
    // cases install the planted package catalog, so the grant read is the record's and never the provider's.
    const exemption = Object.freeze({ column: "^acme_id$", reason: "An opaque id no rule needs to mask." });
    const studio = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
    const engines = new Map(studio.engines);
    const record = servedEngineRecord(WIRE.type);
    engines.set(
      WIRE.type,
      Object.freeze({ ...record, grants: Object.freeze({ ...record.grants, maskingExemptColumns: exemption }) }),
    );
    installServerCatalog(Object.freeze({ engines, unavailable: studio.unavailable }));
    try {
      const { handlers } = backend();
      const { description } = await handlers.openConnection({ connection: WIRE, posture: POSTURE });
      assert.deepEqual(description.capabilities.maskingExemptColumns, exemption);
    } finally {
      forgetServerCatalog();
    }
  });

  it("answers the editor language of the provider it opened, read from its capabilities", async () => {
    const json = { ...CAPS, queryLanguage: "json" } as ProviderCapabilities;
    const { handlers } = backend(fakeProvider({ getCapabilities: () => json }));
    const { description } = await handlers.openConnection({ connection: WIRE, posture: POSTURE });
    assert.equal(description.editorLanguage, "json");
  });

  it("opens through the factory with an explicit posture, never an owner or readOnly, and stores the record", async () => {
    const { handlers, calls, registry } = backend();
    await handlers.openConnection({ connection: WIRE, posture: { ...POSTURE, owner: "someone" } });
    // The editor's session of the connection's record, then its legacy provider's declarations, a hit of that open.
    assert.deepEqual(calls, [
      [
        "getOrCreateEditorSession",
        REVIVED,
        servedEngineRecord(WIRE.type),
        { allowExternalFileAccess: true },
        undefined,
      ],
      ["getOrCreateProvider", REVIVED, {}, { allowExternalFileAccess: true }],
    ]);
    assert.deepEqual(Object.keys(calls[0][3] as object), ["allowExternalFileAccess"]);
    assert.deepEqual(Object.keys(calls[1][3] as object), ["allowExternalFileAccess"]);
    assert.deepEqual(registry.get("c1"), { connection: REVIVED, posture: POSTURE });
  });

  it("removes the old provider first only when the stored record differs", async () => {
    const { handlers, calls } = backend();
    await handlers.openConnection({ connection: WIRE, posture: POSTURE });
    await handlers.openConnection({ connection: WIRE, posture: POSTURE });
    assert.deepEqual(
      calls.map(([method]) => method),
      ["getOrCreateEditorSession", "getOrCreateProvider", "getOrCreateEditorSession", "getOrCreateProvider"],
    );
    await handlers.openConnection({ connection: { ...WIRE, password: "n3w" }, posture: POSTURE });
    assert.deepEqual(calls.slice(4), [
      ["removeProvider", "c1"],
      [
        "getOrCreateEditorSession",
        { ...REVIVED, password: "n3w" },
        servedEngineRecord(WIRE.type),
        { allowExternalFileAccess: true },
        undefined,
      ],
      ["getOrCreateProvider", { ...REVIVED, password: "n3w" }, {}, { allowExternalFileAccess: true }],
    ]);
  });

  it("refuses a file-opening connection the extension does not open, before any factory call, and stores nothing", async () => {
    installServerCatalog(plantedPackageCatalog(opensFile));
    try {
      const { handlers, calls, registry } = backend(fakeProvider(), { enabledProviderTypes: () => [PACKAGE_ENGINE] });
      const relative = { ...FILE_WIRE, database: "app.db" };
      await assert.rejects(handlers.openConnection({ connection: relative, posture: POSTURE }), /absolute path/);
      assert.deepEqual(calls, []);
      assert.equal(registry.get(FILE_WIRE.id), undefined);
    } finally {
      forgetServerCatalog();
    }
  });

  it("stores nothing when the open fails, and answers the factory's error as toResponseError answers it with the connection's scrub", async () => {
    const failure = new ConnectionError("connect ECONNREFUSED 127.0.0.1:5432", "postgres");
    const { handlers, factory, calls, registry } = backend();
    const open = factory.getOrCreateEditorSession;
    let fail = true;
    factory.getOrCreateEditorSession = async (...args) => {
      if (!fail) return open(...args);
      calls.push(["getOrCreateEditorSession", ...args]);
      throw failure;
    };
    await answeredAs(handlers.openConnection({ connection: WIRE, posture: POSTURE }), failure);
    assert.equal(registry.get("c1"), undefined);

    fail = false;
    await handlers.openConnection({ connection: WIRE, posture: POSTURE });
    fail = true;
    await answeredAs(handlers.openConnection({ connection: { ...WIRE, password: "n3w" }, posture: POSTURE }), failure);
    assert.deepEqual(calls.at(-2), ["removeProvider", "c1"]);
    assert.equal(registry.get("c1"), undefined);
  });
});

describe("one open or close of an id at a time", () => {
  /** Lets every promise the handlers chained run. */
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

  /** Holds each getOrCreateEditorSession call until the test releases it. */
  function gated() {
    const opened = backend();
    const { factory } = opened;
    const open = factory.getOrCreateEditorSession;
    const gates: PromiseWithResolvers<void>[] = [];
    factory.getOrCreateEditorSession = async (...args) => {
      const gate = Promise.withResolvers<void>();
      gates.push(gate);
      await gate.promise;
      return await open(...args);
    };
    return { ...opened, gates };
  }

  it("runs a second open of an id after the first, which it then finds stored, and holds no other id", async () => {
    const { handlers, calls, gates } = gated();
    const first = handlers.openConnection({ connection: WIRE, posture: POSTURE });
    const second = handlers.openConnection({ connection: WIRE, posture: POSTURE });
    const other = handlers.openConnection({ connection: { ...WIRE, id: "c2" }, posture: POSTURE });
    await turn();
    assert.equal(gates.length, 2);
    for (const gate of gates) gate.resolve();
    await Promise.all([first, other]);
    await turn();
    assert.equal(gates.length, 3);
    gates[2].resolve();
    await second;
    assert.deepEqual(
      calls.map(([method]) => method),
      [
        "getOrCreateEditorSession",
        "getOrCreateEditorSession",
        "getOrCreateProvider",
        "getOrCreateProvider",
        "getOrCreateEditorSession",
        "getOrCreateProvider",
      ],
    );
  });

  it("runs a close of an id after the open of it under way, so nothing stays open", async () => {
    const { handlers, calls, registry, gates } = gated();
    const opening = handlers.openConnection({ connection: WIRE, posture: POSTURE });
    const closing = handlers.closeConnection({ connectionId: "c1" });
    await turn();
    assert.equal(calls.length, 0);
    gates[0].resolve();
    assert.equal((await Promise.all([opening, closing]))[1], null);
    assert.deepEqual(
      calls.map(([method]) => method),
      ["getOrCreateEditorSession", "getOrCreateProvider", "removeProvider"],
    );
    assert.equal(registry.get("c1"), undefined);
  });
});

describe("connection/close", () => {
  it("removes the provider and the record, and does so again on a second close", async () => {
    const { handlers, calls, registry } = backend();
    await handlers.openConnection({ connection: WIRE, posture: POSTURE });
    assert.equal(await handlers.closeConnection({ connectionId: "c1" }), null);
    assert.deepEqual(calls.at(-1), ["removeProvider", "c1"]);
    assert.equal(registry.get("c1"), undefined);
    assert.equal(await handlers.closeConnection({ connectionId: "c1" }), null);
    assert.deepEqual(calls.at(-1), ["removeProvider", "c1"]);
    assert.equal(calls.length, 4);
  });

  it("refuses a connectionId that is not a non-empty string", async () => {
    await refused(
      backend().handlers.closeConnection({ connectionId: 3 }),
      -32602,
      "connectionId must be a non-empty string",
    );
  });
});

describe("object reads", () => {
  composeHostCore();

  const CONTAINERS: Container[] = [{ path: ["app", "public"], name: "public", level: 1 }];
  const COUNTS: Record<string, KindCount> = { table: { count: 2 } };
  const OBJECTS: DatabaseObject[] = [{ path: ["app", "public", "orders"], name: "orders", kind: "table" }];
  const DETAIL: ObjectDetail = { path: ["app", "public", "orders"], columns: [], indexes: [], foreignKeys: [] };

  /** The handlers after an open of c1 under a posture that denies external file access. */
  async function opened(over: ProviderSurface = {}) {
    const made = backend(
      fakeProvider({
        listContainers: async () => CONTAINERS,
        countObjects: async () => COUNTS,
        listObjects: async () => OBJECTS,
        describeObject: async () => DETAIL,
        ...over,
      }),
    );
    await made.handlers.openConnection({ connection: WIRE, posture: { allowExternalFileAccess: false } });
    return made;
  }

  it("lists containers on the provider resolved under the record's posture, answering as it answered", async () => {
    const { handlers, provider, calls } = await opened();
    assert.equal(await handlers.listContainers({ connectionId: "c1", parent: ["app"] }, idle), CONTAINERS);
    assert.deepEqual(provider.calls.at(-1), ["listContainers", ["app"]]);
    assert.deepEqual(calls.at(-1), [
      "getOrCreateMetadataSession",
      REVIVED,
      servedEngineRecord(WIRE.type),
      { allowExternalFileAccess: false },
    ]);
    await handlers.listContainers({ connectionId: "c1" }, idle);
    assert.deepEqual(provider.calls.at(-1), ["listContainers", undefined]);
  });

  it("counts, lists and describes on the provider with the container, kind and path as sent", async () => {
    const { handlers, provider } = await opened();
    assert.deepEqual(await handlers.countObjects({ connectionId: "c1", container: ["app", "public"] }, idle), COUNTS);
    assert.deepEqual(provider.calls.at(-1), ["countObjects", ["app", "public"]]);
    assert.equal(
      await handlers.listObjects({ connectionId: "c1", container: ["app", "public"], kind: "table" }, idle),
      OBJECTS,
    );
    assert.deepEqual(provider.calls.at(-1), ["listObjects", ["app", "public"], "table"]);
    assert.equal(
      await handlers.describeObject({ connectionId: "c1", path: ["app", "public", "orders"], kind: "table" }, idle),
      DETAIL,
    );
    assert.deepEqual(provider.calls.at(-1), ["describeObject", ["app", "public", "orders"], "table"]);
  });

  it("answers an object count's and description's sentences that hold the connection's credential withheld, and the clean ones as the provider answered them", async () => {
    const password = crypto.randomUUID();
    const counts: Record<string, KindCount> = {
      table: { unavailable: `permission denied for ${password}` },
      view: { count: 3, sampledFrom: `sampled by ${password}` },
      index: { count: 2 },
    };
    const detail: ObjectDetail = {
      path: ["app", "public", "orders"],
      columns: [],
      indexes: { unavailable: `pg_index is not readable by ${password}` },
      foreignKeys: [],
    };
    const cleanCounts: Record<string, KindCount> = {
      table: { unavailable: "permission denied" },
      view: { count: 3, sampledFrom: "a sample" },
    };
    const cleanDetail: ObjectDetail = { ...detail, indexes: { unavailable: "pg_index is not readable" } };
    let answer: { counts: Record<string, KindCount>; detail: ObjectDetail } = { counts, detail };
    const made = backend(
      fakeProvider({ countObjects: async () => answer.counts, describeObject: async () => answer.detail }),
    );
    await made.handlers.openConnection({
      connection: { ...WIRE, password },
      posture: { allowExternalFileAccess: false },
    });
    const counted = await made.handlers.countObjects({ connectionId: "c1", container: ["app", "public"] }, idle);
    assert.deepEqual(counted, {
      table: { unavailable: PROVIDER_TEXT_WITHHELD },
      view: { count: 3, sampledFrom: PROVIDER_TEXT_WITHHELD },
      index: { count: 2 },
    });
    const described = await made.handlers.describeObject(
      {
        connectionId: "c1",
        path: ["app", "public", "orders"],
        kind: "table",
      },
      idle,
    );
    assert.deepEqual(described, { ...detail, indexes: { unavailable: PROVIDER_TEXT_WITHHELD } });
    assert.equal(JSON.stringify([counted, described]).includes(password), false);

    answer = { counts: cleanCounts, detail: cleanDetail };
    assert.deepEqual(await made.handlers.countObjects({ connectionId: "c1", container: ["app"] }, idle), cleanCounts);
    assert.deepEqual(
      await made.handlers.describeObject(
        { connectionId: "c1", path: ["app", "public", "orders"], kind: "table" },
        idle,
      ),
      cleanDetail,
    );
  });

  it("refuses params it cannot read, naming the field, before resolving a provider", async () => {
    const { handlers, calls } = await opened();
    const before = calls.length;
    await refused(
      handlers.listContainers({ connectionId: "c1", parent: ["app", 1] }, idle),
      -32602,
      "parent must be an array of strings",
    );
    await refused(handlers.countObjects({ connectionId: "c1" }, idle), -32602, "container must be an array of strings");
    await refused(
      handlers.listObjects({ connectionId: "c1", container: ["app"], kind: 5 }, idle),
      -32602,
      "kind must be a string",
    );
    await refused(
      handlers.describeObject({ connectionId: "c1", path: "app", kind: "table" }, idle),
      -32602,
      "path must be an array of strings",
    );
    await refused(handlers.listContainers({}, idle), -32602, "connectionId must be a non-empty string");
    assert.equal(calls.length, before);
  });

  it("refuses a connection this backend has not opened, before resolving a provider", async () => {
    const { handlers, calls } = await opened();
    const before = calls.length;
    await refused(
      handlers.listContainers({ connectionId: "c9" }, idle),
      404,
      'No connection with id "c9" is open in this LibreDB backend.',
      { code: "CONNECTION_NOT_OPEN" },
    );
    assert.equal(calls.length, before);
  });

  it("answers a provider's error as toResponseError answers it with the connection's scrub", async () => {
    const denied = new PermissionDeniedError("permission denied for schema app", "postgres");
    const { handlers } = await opened({
      listObjects: async () => {
        throw denied;
      },
    });
    await answeredAs(handlers.listObjects({ connectionId: "c1", container: ["app"], kind: "table" }, idle), denied);
  });

  it("each tree call answers a provider's Studio error and a raw error as toResponseError answers them with the connection's scrub", async () => {
    const raises: readonly ((text: string) => Error)[] = [
      (text) => new QueryError(text, "postgres"),
      (text) => new ConnectionError(text, "postgres"),
      (text) => new TimeoutError(text, "postgres", 1000),
      (text) => new Error(text),
    ];
    for (const raise of raises) {
      const failure = raise(`refused ${crypto.randomUUID()}`);
      const rejects = async () => {
        throw failure;
      };
      // oxlint-disable-next-line no-await-in-loop -- one open at a time, so each call reaches its own provider.
      const { handlers } = await opened({
        listContainers: rejects,
        countObjects: rejects,
        listObjects: rejects,
        describeObject: rejects,
      });
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
      await answeredAs(handlers.listContainers({ connectionId: "c1" }, idle), failure);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
      await answeredAs(handlers.countObjects({ connectionId: "c1", container: ["app", "public"] }, idle), failure);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
      await answeredAs(
        handlers.listObjects({ connectionId: "c1", container: ["app", "public"], kind: "table" }, idle),
        failure,
      );
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
      await answeredAs(
        handlers.describeObject({ connectionId: "c1", path: ["app", "public", "orders"], kind: "table" }, idle),
        failure,
      );
    }
  });

  it("each tree call answers the provider's own answer: the containers, the objects and a detail whose indexes are a list as the same object, the counts as an equal copy through the scrub", async () => {
    const { handlers } = await opened();

    assert.equal(await handlers.listContainers({ connectionId: "c1" }, idle), CONTAINERS);
    assert.equal(
      await handlers.listObjects({ connectionId: "c1", container: ["app", "public"], kind: "table" }, idle),
      OBJECTS,
    );
    assert.equal(
      await handlers.describeObject({ connectionId: "c1", path: ["app", "public", "orders"], kind: "table" }, idle),
      DETAIL,
    );
    const counted = await handlers.countObjects({ connectionId: "c1", container: ["app", "public"] }, idle);
    assert.deepEqual(counted, COUNTS);
    assert.notEqual(counted, COUNTS);
  });

  it("answers a provider error's SQLSTATE in data", async () => {
    const missing = new QueryError('relation "app" does not exist', "postgres");
    missing.sqlstate = "42P01";
    const { handlers } = await opened({
      listContainers: async () => {
        throw missing;
      },
    });
    await assert.rejects(handlers.listContainers({ connectionId: "c1" }, idle), (error) => {
      assert.ok(error instanceof ResponseError);
      assert.equal((error.data as BackendErrorData).sqlState, "42P01");
      return true;
    });
  });

  /** One tree call of each handler, its action and the provider member it reaches. */
  const TREE_CALLS: readonly {
    readonly action: TreeRequest["action"];
    readonly member: "listContainers" | "countObjects" | "listObjects" | "describeObject";
    readonly call: (handlers: BackendHandlers, token: CancellationToken) => Promise<unknown>;
  }[] = [
    {
      action: "containers",
      member: "listContainers",
      call: (handlers, token) => handlers.listContainers({ connectionId: "c1", parent: ["app"] }, token),
    },
    {
      action: "count",
      member: "countObjects",
      call: (handlers, token) => handlers.countObjects({ connectionId: "c1", container: ["app", "public"] }, token),
    },
    {
      action: "list",
      member: "listObjects",
      call: (handlers, token) =>
        handlers.listObjects({ connectionId: "c1", container: ["app", "public"], kind: "table" }, token),
    },
    {
      action: "describe",
      member: "describeObject",
      call: (handlers, token) =>
        handlers.describeObject({ connectionId: "c1", path: ["app", "public", "orders"], kind: "table" }, token),
    },
  ];

  it("each tree call reads through the host core's tree call, on the provider of the connection's metadata session", async () => {
    const seen: { action: string; deadline: number }[] = [];
    const counted = countedToken();
    const failing = await opened({
      listObjects: async () => {
        throw new QueryError(crypto.randomUUID(), "postgres");
      },
    });
    const { handlers, calls } = await opened();
    const before = Date.now();
    await withHostCore(
      (real) => ({
        ...real,
        treeCall: (session, request, ctx, ports) => {
          seen.push({ action: request.action, deadline: ctx.deadline });
          return real.treeCall(session, request, ctx, ports);
        },
      }),
      async () => {
        for (const { call } of TREE_CALLS) {
          // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each listener count is its own call's.
          await call(handlers, counted.token);
          assert.equal(counted.live(), 0, "the token's listener is disposed after the call answered");
          assert.deepEqual(calls.at(-1), [
            "getOrCreateMetadataSession",
            REVIVED,
            servedEngineRecord(WIRE.type),
            { allowExternalFileAccess: false },
          ]);
        }
        await assert.rejects(TREE_CALLS[2]?.call(failing.handlers, counted.token) as Promise<unknown>);
        assert.equal(counted.live(), 0, "the token's listener is disposed after the call failed");
      },
    );
    const after = Date.now();

    assert.deepEqual(
      seen.map(({ action }) => action),
      ["containers", "count", "list", "describe", "list"],
    );
    for (const { deadline } of seen) {
      assert.ok(deadline >= before + 60_000 + EXECUTE_SLACK_MS && deadline <= after + 60_000 + EXECUTE_SLACK_MS);
    }
    assert.equal(counted.registered(), TREE_CALLS.length + 1);
  });

  it("a tree call answers while the editor's provider holds every read, without waiting for it", async () => {
    // The editor's provider holds every tree read until the end, and signals when one reaches it; the metadata
    // session's answers. A tree call that went to the editor's provider loses the race at once.
    const reached = Promise.withResolvers<string>();
    const held = Promise.withResolvers<never>();
    const holds = (member: string) => () => {
      reached.resolve(member);
      return held.promise;
    };
    const editor = fakeProvider({
      listContainers: holds("listContainers"),
      countObjects: holds("countObjects"),
      listObjects: holds("listObjects"),
      describeObject: holds("describeObject"),
    });
    const metadata = fakeProvider({
      listContainers: async () => CONTAINERS,
      countObjects: async () => COUNTS,
      listObjects: async () => OBJECTS,
      describeObject: async () => DETAIL,
    });
    const { handlers, calls } = backend(editor, {
      getOrCreateMetadataSession: async (...args) => {
        calls.push(["getOrCreateMetadataSession", ...args]);
        return legacyEntry(metadata, args[1]);
      },
    });
    await handlers.openConnection({ connection: WIRE, posture: { allowExternalFileAccess: false } });

    const winners: [string, string][] = [];
    for (const { action, call } of TREE_CALLS) {
      const answering = call(handlers, idle);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each race is its own call's.
      const winner = await Promise.race([answering.then(() => "answer"), reached.promise.then(() => "editor")]);
      winners.push([action, winner]);
    }
    held.reject(new Error("the test ended"));
    await held.promise.catch(() => undefined);

    assert.deepEqual(
      winners,
      TREE_CALLS.map(({ action }) => [action, "answer"]),
    );
    // The open read the editor's declarations; no tree member of it was ever asked.
    const treeMembers = new Set<unknown>(["listContainers", "countObjects", "listObjects", "describeObject"]);
    assert.deepEqual(
      methodsOf(editor).filter((method) => treeMembers.has(method)),
      [],
    );
    assert.equal(await handlers.listObjects({ connectionId: "c1", container: ["app"], kind: "table" }, idle), OBJECTS);
  });

  it("a tree call whose request is cancelled while the provider reads answers QUERY_CANCELLED at once, outcome unknown", async () => {
    for (const { member, call } of TREE_CALLS) {
      const pending = Promise.withResolvers<never>();
      const reached = Promise.withResolvers<void>();
      // oxlint-disable-next-line no-await-in-loop -- one open at a time, so each call reaches its own provider.
      const { handlers } = await opened({
        [member]: () => {
          reached.resolve();
          return pending.promise;
        },
      });
      const source = new CancellationTokenSource();
      const answering = call(handlers, source.token);
      // oxlint-disable-next-line no-await-in-loop -- the cancel comes once the provider is reading.
      await reached.promise;
      source.cancel();
      // oxlint-disable-next-line no-await-in-loop -- the answer comes before the provider's read settles.
      await answeredAs(answering, new QueryCancelledError("The query was cancelled."));
      pending.reject(new Error(crypto.randomUUID()));
      // oxlint-disable-next-line no-await-in-loop -- the provider's read settles after the answer, with a plain await.
      await pending.promise.catch(() => undefined);
    }
  });

  it("a tree call whose request is already cancelled reads nothing and answers QUERY_CANCELLED, not-sent", async () => {
    const source = new CancellationTokenSource();
    source.cancel();
    const notSent = Object.assign(new QueryCancelledError("The query was cancelled."), {
      outcome: "not-sent" as const,
    });
    for (const { member, call } of TREE_CALLS) {
      // oxlint-disable-next-line no-await-in-loop -- one open at a time, so each call log is its own provider's.
      const { handlers, provider } = await opened();
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
      await answeredAs(call(handlers, source.token), notSent);
      assert.equal(methodsOf(provider).includes(member), false);
    }
  });

  it("a tree call past its deadline answers TIMEOUT_ERROR naming the read", async () => {
    const nouns: Record<TreeRequest["action"], string> = {
      containers: "The container listing",
      count: "The object count",
      list: "The object listing",
      describe: "The object description",
      describeMany: "The description of the objects",
    };
    const { handlers } = await opened();
    await withHostCore(
      (real) => ({
        ...real,
        treeCall: async () => ({
          kind: "stopped",
          reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
          settled: Promise.resolve(),
        }),
      }),
      async () => {
        for (const { action, call } of TREE_CALLS) {
          // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
          await answeredAs(
            call(handlers, idle),
            new StudioTimeoutRefusal(
              `${nouns[action]} did not answer within the statement timeout of 60 seconds and 10 seconds more for the engine's own answer, so Studio stopped waiting for it.`,
            ),
          );
        }
      },
    );
  });
});

const RUN = { connectionId: "c1", queryId: "q-1", statement: "SELECT n FROM t", limit: 2, offset: 0 };
const idle = new CancellationTokenSource().token;

/** The handlers after an open of `connection` on `provider`, with the provider's calls of the open cleared. */
async function openedOn(provider: FakeProvider = fakeProvider(), connection: object = WIRE) {
  const made = backend(provider);
  await made.handlers.openConnection({ connection, posture: POSTURE });
  provider.calls.length = 0;
  return made;
}

const methodsOf = (provider: FakeProvider) => provider.calls.map(([method]) => method);

/** Lets every promise the run awaits settle, so a provider call the run makes next has been made. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Clears LIBREDB_RUN_CONFIRMATION before each test of the enclosing describe and puts it back after each. */
function restoresRunConfirmationMode(): void {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  beforeEach(() => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });
}

/** What an offer reads as once `shaped` has checked its token and expiry: the gate asks, nothing typed. */
const ASKED = {
  token: "<token>",
  expiresAt: "<expiry>",
  unreadable: false,
  typedConfirmation: null,
  classificationFailed: false,
};

/**
 * Studio's stand-in type for a console text bound, `STAND_IN_TYPE` of tests/helpers/stand-in-vocabulary.ts, which this
 * package's tests cannot import: trino, whose record states no text bound of its own.
 */
const TEXT_BOUND_STAND_IN = "trino";

/**
 * Installs a served catalog in which the stand-in's record holds a frozen statement language row that reads no
 * operation and states a console text bound of `bound` UTF-8 bytes, as the sibling cases install a record; the case
 * forgets it with `forgetServerCatalog`. Answers the bound as the record states it, read back through the record.
 */
function installTextBound(bound: number): number {
  const row: DestructiveVocabulary = Object.freeze({
    operations: Object.freeze(new Set<string>()),
    read: () => [],
    decidesAlone: false,
    maxTextBytes: bound,
  });
  const studio = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
  const engines = new Map(studio.engines);
  engines.set(
    TEXT_BOUND_STAND_IN,
    Object.freeze({ ...servedEngineRecord(TEXT_BOUND_STAND_IN), statementLanguageRow: row }),
  );
  installServerCatalog(Object.freeze({ engines, unavailable: studio.unavailable }));
  const stated = rowTextByteLimit(servedEngineRecord(TEXT_BOUND_STAND_IN).statementLanguageRow);
  assert.equal(stated, bound);
  return bound;
}

/** The target's answer with its offer's token and expiry checked for shape and replaced by `ASKED`'s words. */
function shaped(answer: RunTargetResult): RunTargetResult {
  const offer = answer.confirmation;
  assert.ok(offer !== null, "expected an offer");
  assert.equal(typeof offer.token, "string");
  assert.ok(offer.token.length > 0);
  assert.equal(new Date(offer.expiresAt).toISOString(), offer.expiresAt);
  return { ...answer, confirmation: { ...offer, token: ASKED.token, expiresAt: ASKED.expiresAt } };
}

describe("query/run", () => {
  composeHostCore();

  it("answers the query route's body for the same provider outputs (criterion 5)", async () => {
    const { handlers } = await openedOn();
    const answer = await handlers.runQuery(RUN, idle);
    const body = {
      rows: [{ n: 1 }, { n: 2 }],
      fields: ["n"],
      rowCount: 2,
      executionTime: 3,
      pagination: { limit: 2, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true },
    };
    assert.deepEqual(answer, body);
    const route = await runEditorQuery(providerConsoleTarget(fakeProvider()), {
      statement: "SELECT n FROM t",
      options: { limit: 2, offset: 0 },
      queryId: "q-1",
      signal: new AbortController().signal,
      route: "test",
      scrub: providerTextScrub({ ...WIRE, createdAt: new Date(WIRE.createdAt) }, "any"),
    });
    assert.deepEqual(route.body, body);
    assert.equal("explainFormat" in answer, false);
    assert.equal("resultSetCount" in answer, false);
  });

  it("calls the provider as the query route calls it, handing it the run's id only when it can cancel", async () => {
    const plain = await openedOn();
    await plain.handlers.runQuery(RUN, idle);
    // The bridge reads the provider's object model when it builds a session, before the run prepares anything: once for
    // the console target's session, and once for the statement's own session.
    const [target, model, prepare, probe, query] = plain.provider.calls;
    assert.deepEqual(target, ["getCapabilities"]);
    assert.deepEqual(model, ["getCapabilities"]);
    assert.deepEqual(prepare, ["prepareQuery", "SELECT n FROM t", { limit: 2, offset: 0 }]);
    assert.deepEqual(probe, ["prepareQuery", "SELECT n FROM t", { limit: 3, offset: 0, unlimited: false }]);
    // A provider without a transaction ender offers no console.endScope, so it is sent no scope.
    assert.deepEqual(query, ["query", "SELECT n FROM t LIMIT 3 OFFSET 0", undefined, undefined, undefined]);

    const cancelling = await openedOn(fakeProvider({ cancelQuery: async () => true }));
    await cancelling.handlers.runQuery(RUN, idle);
    assert.deepEqual(methodsOf(cancelling.provider), [
      "getCapabilities",
      "getCapabilities",
      "prepareQuery",
      "prepareQuery",
      "query",
    ]);
    assert.deepEqual(cancelling.provider.calls[4].slice(0, 4), [
      "query",
      "SELECT n FROM t LIMIT 3 OFFSET 0",
      undefined,
      "q-1",
    ]);
  });

  it("answers resultSetCount only when the text produced more than one result set", async () => {
    const setsOf = (count: number) =>
      fakeProvider({ query: async () => resultOf(rowsOf(1), { resultSets: Array(count).fill(resultOf(rowsOf(1))) }) });
    const two = await openedOn(setsOf(2));
    assert.equal((await two.handlers.runQuery(RUN, idle)).resultSetCount, 2);
    const one = await openedOn(setsOf(1));
    assert.equal("resultSetCount" in (await one.handlers.runQuery(RUN, idle)), false);
  });

  it("answers a transaction the statement left open as rolled back (D74)", async () => {
    const { handlers } = await openedOn(fakeProvider({ endOpenQueryTransaction: async () => "rolled-back" }));
    assert.equal((await handlers.runQuery(RUN, idle)).openTransaction, "rolled-back");
  });

  it("ends the statement's own scope after the run, and answers an end that fails in the run's place", async () => {
    const ending = await openedOn(fakeProvider({ endOpenQueryTransaction: async () => "none" }));
    const page = await ending.handlers.runQuery(RUN, idle);
    assert.equal("openTransaction" in page, false);
    assert.deepEqual(methodsOf(ending.provider), [
      "getCapabilities",
      "getCapabilities",
      "prepareQuery",
      "prepareQuery",
      "query",
      "endOpenQueryTransaction",
    ]);
    const [, , , , query, end] = ending.provider.calls;
    assert.equal(typeof query[4], "string");
    assert.deepEqual(end, ["endOpenQueryTransaction", query[4]]);

    const failing = new DatabaseError("Could not roll back the transaction this request left open", "postgres");
    const { handlers } = await openedOn(
      fakeProvider({
        endOpenQueryTransaction: async () => {
          throw failing;
        },
      }),
    );
    await answeredAs(handlers.runQuery(RUN, idle), failing);
  });

  it("runs in the catalog asked for only where the provider has catalog sessions", async () => {
    const sales = fakeProvider();
    const server = fakeProvider({
      getCapabilities: () => ({ ...CAPS, catalogSessions: true }),
      forCatalog: async () => sales,
    });
    const scoped = await openedOn(server);
    await scoped.handlers.runQuery({ ...RUN, catalog: "sales" }, idle);
    assert.deepEqual(server.calls, [["getCapabilities"], ["forCatalog", "sales"]]);
    assert.deepEqual(methodsOf(sales), ["getCapabilities", "getCapabilities", "prepareQuery", "prepareQuery", "query"]);

    const { handlers } = await openedOn();
    await answeredAs(
      handlers.runQuery({ ...RUN, catalog: "sales" }, idle),
      new DatabaseConfigError(
        'This postgres connection runs every request in its own database and cannot run one in "sales"',
        "postgres",
      ),
    );
    await refused(handlers.runQuery({ ...RUN, catalog: "" }, idle), -32602, "catalog must be a non-empty string");
  });

  it("a provider that declares catalog sessions on a connection naming its database runs nothing in another catalog, and the refusal says why", async () => {
    const server = fakeProvider({
      config: { id: "fake", name: "Fake", type: "postgres", createdAt: new Date(0), database: "orders" },
      getCapabilities: () => ({ ...CAPS, catalogSessions: true }),
      forCatalog: async () => fakeProvider(),
    });
    const { handlers } = await openedOn(server);
    await answeredAs(
      handlers.runQuery({ ...RUN, catalog: "sales" }, idle),
      new DatabaseConfigError(
        'This postgres connection runs every request in its own database and cannot run one in "sales": it names its own database, so Studio honours no session per database its provider declares',
        "postgres",
      ),
    );
    assert.equal(
      server.calls.some(([method]) => method === "forCatalog"),
      false,
    );
  });

  it("refuses params it cannot read, naming the field, before resolving a provider", async () => {
    const { handlers, calls } = await openedOn();
    const before = calls.length;
    await refused(
      handlers.runQuery({ ...RUN, limit: -1 }, idle),
      -32602,
      "options.limit must be a non-negative integer",
    );
    await refused(
      handlers.runQuery({ ...RUN, offset: 1.5 }, idle),
      -32602,
      "options.offset must be a non-negative integer",
    );
    await refused(handlers.runQuery({ ...RUN, queryId: "" }, idle), -32602, "queryId must be a non-empty string");
    await refused(handlers.runQuery({ ...RUN, statement: 5 }, idle), -32602, "statement must be a string");
    await refused(
      handlers.runQuery({ ...RUN, connectionId: 4 }, idle),
      -32602,
      "connectionId must be a non-empty string",
    );
    assert.equal(calls.length, before);
  });

  it("refuses a connection this backend has not opened", async () => {
    const { handlers } = await openedOn();
    await refused(
      handlers.runQuery({ ...RUN, connectionId: "c9" }, idle),
      404,
      'No connection with id "c9" is open in this LibreDB backend.',
      { code: "CONNECTION_NOT_OPEN" },
    );
  });

  it("refuses a connection whose statement timeout is not a whole number of milliseconds before resolving a provider", async () => {
    const { handlers, calls } = backend();
    await handlers.openConnection({ connection: { ...WIRE, id: "c2", queryTimeout: "60000" }, posture: POSTURE });
    await refused(
      handlers.runQuery({ ...RUN, connectionId: "c2" }, idle),
      -32602,
      "The connection's queryTimeout must be a whole number of milliseconds from 1 to 2147483647.",
    );
    assert.deepEqual(calls.filter(([method]) => method === "getOrCreateProvider").length, 1);
  });

  it("refuses a text over its type's console bound before resolving a provider (TEXT_TOO_LARGE)", async () => {
    const bound = installTextBound(64);
    try {
      const { handlers, calls } = backend();
      await handlers.openConnection({
        connection: { ...WIRE, id: "c2", type: TEXT_BOUND_STAND_IN },
        posture: POSTURE,
      });
      const text = "x".repeat(bound + 1);
      const sentence = consoleTextOverLimit(text, bound);
      assert.ok(sentence !== undefined);
      await refused(handlers.runQuery({ ...RUN, connectionId: "c2", statement: text }, idle), 413, sentence, {
        code: "TEXT_TOO_LARGE",
      });
      assert.deepEqual(calls.filter(([method]) => method === "getOrCreateProvider").length, 1);
    } finally {
      forgetServerCatalog();
    }
  });

  it("cancels the statement on the engine once when the request's token is cancelled", async () => {
    let fail: (error: unknown) => void = () => {};
    const held = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const provider = fakeProvider({ cancelQuery: async () => true, query: () => held });
    const { handlers } = await openedOn(provider);
    const source = new CancellationTokenSource();
    const run = handlers.runQuery(RUN, source.token);
    await settled();
    assert.deepEqual(methodsOf(provider), [
      "getCapabilities",
      "getCapabilities",
      "prepareQuery",
      "prepareQuery",
      "query",
    ]);
    source.cancel();
    source.cancel();
    // The host answers the run at the cancellation, outcome unknown, and has sent the engine's cancel once by then.
    await answeredAs(run, new QueryCancelledError("The query was cancelled."));
    assert.deepEqual(
      provider.calls.filter(([method]) => method === "cancelQuery"),
      [["cancelQuery", "q-1"]],
    );
    fail(new QueryCancelledError("The query was cancelled.", "postgres"));
  });

  it("answers a provider error's SQLSTATE in data", async () => {
    const missing = new QueryError('relation "t" does not exist', "postgres");
    missing.sqlstate = "42P01";
    const { handlers } = await openedOn(
      fakeProvider({
        query: async () => {
          throw missing;
        },
      }),
    );
    await assert.rejects(handlers.runQuery(RUN, idle), (error) => {
      assert.ok(error instanceof ResponseError);
      assert.equal((error.data as BackendErrorData).sqlState, "42P01");
      return true;
    });
  });

  it("query/run opens its provider under the run's own open wait, and a token cancelled while it opens answers QUERY_CANCELLED not-sent", async () => {
    const { handlers, factory, provider } = await openedOn();
    const waits: { signal: AbortSignal }[] = [];
    let reached: () => void = () => {};
    const opening = new Promise<void>((resolve) => {
      reached = resolve;
    });
    factory.getOrCreateEditorSession = async (...args) => {
      const wait = args[3] as { signal: AbortSignal };
      waits.push(wait);
      reached();
      // An open that never connects: only the run's own wait ends it, as the factory's open table ends a caller's wait.
      return new Promise<never>((_resolve, reject) => {
        wait.signal.addEventListener("abort", () => reject(wait.signal.reason), { once: true });
      });
    };
    const source = new CancellationTokenSource();
    const run = handlers.runQuery(RUN, source.token);
    await opening;
    assert.equal(waits[0]?.signal.aborted, false);
    source.cancel();

    const notSent = Object.assign(new QueryCancelledError("The query was cancelled.", "postgres"), {
      outcome: "not-sent" as const,
    });
    await answeredAs(run, notSent);
    assert.equal(waits[0]?.signal.aborted, true);
    assert.deepEqual(methodsOf(provider), []);
  });

  it("query/run whose open its connect budget ended answers TIMEOUT_ERROR in Studio's sentence naming the budget, not-sent", async () => {
    const { handlers, factory, provider } = await openedOn();
    factory.getOrCreateEditorSession = async () => {
      // The factory's open refusal, as its open table answers every caller when the engine's connect budget ends.
      const expired = new StudioTimeoutRefusal(openDeadlineSentence(connectBudgetFor("postgres")));
      markNotSent(expired);
      throw expired;
    };

    await assert.rejects(handlers.runQuery(RUN, idle), (error) => {
      assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
      assert.equal(
        error.message,
        "The connection did not open within 70 seconds, so Studio stopped waiting for it and sent nothing.",
      );
      assert.deepEqual(error.data, {
        code: "TIMEOUT_ERROR",
        retryable: true,
        kind: "studio-timeout-refusal",
        outcome: "not-sent",
      });
      return true;
    });
    assert.deepEqual(methodsOf(provider), []);
  });

  it("starts nothing for a request already cancelled", async () => {
    const { handlers, provider } = await openedOn();
    const source = new CancellationTokenSource();
    source.cancel();
    // Refused before any call, so nothing reached the database.
    const notSent = Object.assign(new QueryCancelledError("The query was cancelled.", "postgres"), {
      outcome: "not-sent" as const,
    });
    await answeredAs(handlers.runQuery(RUN, source.token), notSent);
    assert.equal(methodsOf(provider).includes("query"), false);
  });

  it("logs a cancel the engine refused under the run's route", async () => {
    const refusedCancel = new Error("cancel refused");
    let finish: (result: QueryResult) => void = () => {};
    const provider = fakeProvider({
      cancelQuery: async () => {
        throw refusedCancel;
      },
      query: () => new Promise<QueryResult>((resolve) => (finish = resolve)),
    });
    const { handlers } = await openedOn(provider);
    const source = new CancellationTokenSource();
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      const run = handlers.runQuery(RUN, source.token);
      await settled();
      source.cancel();
      await answeredAs(run, new QueryCancelledError("The query was cancelled."));
      await settled();
      finish(resultOf(rowsOf(1)));
      await settled();
    } finally {
      console.warn = warn;
    }
    assert.equal(RUN_ROUTE, "vscode/query/run");
    assert.equal(lines.length, 1);
    assert.match(
      lines[0],
      /\{route=vscode\/query\/run, kind=internal, code=INTERNAL_ERROR\} The cancel sent after the request was aborted failed$/,
    );
  });
});

describe("the confirmation gate on query/run (FND-5 6e)", () => {
  composeHostCore();

  restoresRunConfirmationMode();
  const WRITE = "DELETE FROM t";
  const write = { ...RUN, statement: WRITE };

  /** The token query/target mints for `statement` on `connectionId`, read off its offer. */
  async function tokenFor(
    handlers: BackendHandlers,
    statement: string,
    connectionId = "c1",
    catalog?: string,
  ): Promise<string> {
    const answer = await handlers.runTarget({
      connectionId,
      text: statement,
      selection: { start: 0, end: 0 },
      cursor: 0,
      ...(catalog !== undefined && { catalog }),
    });
    assert.ok(answer.confirmation !== null, "expected an offer");
    return answer.confirmation.token;
  }

  /** Whether the provider was asked to run anything. */
  const ran = (provider: FakeProvider) => methodsOf(provider).includes("query");

  /** The 428's data: its code and its offer. */
  async function asked(call: Promise<unknown>, message = CONFIRMATION_REQUIRED_MESSAGE) {
    let data: BackendErrorData | undefined;
    await assert.rejects(call, (error) => {
      assert.ok(error instanceof ResponseError);
      assert.equal(error.code, 428);
      assert.equal(error.message, message);
      data = error.data as BackendErrorData;
      return true;
    });
    assert.ok(data !== undefined);
    assert.equal(data.code, "CONFIRMATION_REQUIRED");
    assert.ok(data.confirmation !== undefined);
    assert.equal(typeof data.confirmation.token, "string");
    return data.confirmation;
  }

  const invalid = (call: Promise<unknown>, reason: string) =>
    refused(call, 400, reason, { code: "CONFIRMATION_INVALID" });

  it("answers a write sent with ask 428 with a token, and asks the provider to run nothing", async () => {
    const { handlers, provider, calls } = await openedOn();
    const before = calls.length;
    const offer = await asked(handlers.runQuery({ ...write, confirmation: "ask" }, idle));
    assert.deepEqual({ ...offer, token: "<token>", expiresAt: "<expiry>" }, ASKED);
    assert.equal(calls.length, before, "no provider is built for a request the gate answers");
    assert.deepEqual(provider.calls, []);
  });

  it("runs a write sent with no field in advisory, marked unconfirmed with one warning, and asks in required", async () => {
    const { handlers, provider } = await openedOn();
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
    let page: QueryPage;
    try {
      page = await handlers.runQuery(write, idle);
    } finally {
      console.warn = warn;
    }
    assert.equal(page.confirmation, "unconfirmed");
    assert.equal(ran(provider), true);
    assert.equal(RUN_CONFIRMATION_USER, "vscode-extension");
    assert.equal(lines.length, 1);
    assert.match(
      lines[0],
      /\{route=vscode\/query\/run, type=postgres, user=vscode-extension\} A statement that needs a confirmation ran without one$/,
    );
    assert.equal("confirmation" in (await handlers.runQuery(RUN, idle)), false, "a read is not marked");

    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    provider.calls.length = 0;
    await asked(handlers.runQuery(write, idle));
    assert.equal(ran(provider), false);
  });

  it("runs a write once with the token query/target minted for it, and refuses the same token again", async () => {
    const { handlers, provider } = await openedOn();
    const token = await tokenFor(handlers, WRITE);
    const page = await handlers.runQuery({ ...write, confirmation: { token } }, idle);
    assert.equal("confirmation" in page, false);
    assert.equal(methodsOf(provider).filter((method) => method === "query").length, 1);
    await invalid(
      handlers.runQuery({ ...write, confirmation: { token } }, idle),
      "this confirmation has already been used",
    );
    assert.equal(methodsOf(provider).filter((method) => method === "query").length, 1);
  });

  it("refuses a token another child, another statement, another connection or another catalog was minted for, and a fabricated one", async () => {
    const { handlers, provider } = await openedOn(
      fakeProvider({ getCapabilities: () => ({ ...SQL_CAPS, catalogSessions: true }) as ProviderCapabilities }),
    );
    await handlers.openConnection({ connection: { ...WIRE, id: "c2", host: "db2.internal" }, posture: POSTURE });
    provider.calls.length = 0;

    const other = await openedOn();
    const fromAnotherChild = await tokenFor(other.handlers, WRITE);
    await invalid(
      handlers.runQuery({ ...write, confirmation: { token: fromAnotherChild } }, idle),
      "this confirmation could not be verified",
    );

    const forAnotherStatement = await tokenFor(handlers, "DELETE FROM u");
    await invalid(
      handlers.runQuery({ ...write, confirmation: { token: forAnotherStatement } }, idle),
      "this confirmation was issued for another statement",
    );

    const onAnotherConnection = await tokenFor(handlers, WRITE, "c2");
    await invalid(
      handlers.runQuery({ ...write, confirmation: { token: onAnotherConnection } }, idle),
      "this confirmation was issued for another connection",
    );

    const inAnotherCatalog = await tokenFor(handlers, WRITE, "c1", "sales");
    await invalid(
      handlers.runQuery({ ...write, catalog: "billing", confirmation: { token: inAnotherCatalog } }, idle),
      "this confirmation was issued for another connection",
    );

    await invalid(
      handlers.runQuery({ ...write, confirmation: { token: crypto.randomUUID() } }, idle),
      "this confirmation could not be verified",
    );
    assert.equal(ran(provider), false);
  });

  it("asks for a production connection's name whatever the request sends, and runs only with it", async () => {
    const name = crypto.randomUUID();
    const { handlers, provider } = await openedOn(fakeProvider(), { ...WIRE, name, environment: "production" });
    const typedAsk = { type: "connection-name", expected: name, targets: [] };
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      for (const confirmation of ["ask", undefined]) {
        // oxlint-disable-next-line no-await-in-loop -- each mode is set in the environment before its run.
        const offer = await asked(handlers.runQuery({ ...write, confirmation }, idle), CONFIRMATION_TYPED_MESSAGE);
        assert.deepEqual(offer.typedConfirmation, typedAsk);
      }
    }
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    const token = await tokenFor(handlers, WRITE);
    const again = await asked(
      handlers.runQuery({ ...write, confirmation: { token } }, idle),
      CONFIRMATION_TYPED_MESSAGE,
    );
    assert.notEqual(again.token, token);
    await invalid(
      handlers.runQuery({ ...write, confirmation: { token, typed: crypto.randomUUID() } }, idle),
      "the typed confirmation does not match what this statement asks to be typed",
    );
    assert.equal(ran(provider), false);
    // The first token was spent by neither refusal.
    await handlers.runQuery({ ...write, confirmation: { token, typed: name } }, idle);
    assert.equal(methodsOf(provider).filter((method) => method === "query").length, 1);
    await handlers.runQuery({ ...RUN, confirmation: "ask" }, idle);
    assert.equal(methodsOf(provider).filter((method) => method === "query").length, 2);
  });

  it("classifies a page read like any run", async () => {
    const { handlers, provider } = await openedOn();
    await asked(handlers.runQuery({ ...write, offset: 2, confirmation: "ask" }, idle));
    assert.equal(ran(provider), false);
  });

  it("refuses a malformed field with the route's sentence and no data, and runs nothing", async () => {
    const { handlers, provider } = await openedOn();
    for (const confirmation of [{ token: 1 }, "yes"]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
      await refused(handlers.runQuery({ ...RUN, confirmation }, idle), 400, CONFIRMATION_FIELD_MESSAGE);
    }
    assert.equal(ran(provider), false);
  });

  it("refuses an unreadable run confirmation setting by name, and runs nothing", async () => {
    const { handlers, provider } = await openedOn();
    process.env.LIBREDB_RUN_CONFIRMATION = "strict";
    await assert.rejects(
      handlers.runQuery(RUN, idle),
      (error) => error instanceof DatabaseConfigError && error.message === INVALID_RUN_CONFIRMATION_SETTING,
    );
    assert.equal(ran(provider), false);
  });

  it("keeps a refusal of the bounds or the text bound whatever confirmation holds", async () => {
    const bound = installTextBound(64);
    try {
      const { handlers, calls } = backend();
      await handlers.openConnection({ connection: WIRE, posture: POSTURE });
      await handlers.openConnection({
        connection: { ...WIRE, id: "c2", type: TEXT_BOUND_STAND_IN },
        posture: POSTURE,
      });
      const before = calls.length;
      await refused(
        handlers.runQuery({ ...write, limit: -1, confirmation: "yes" }, idle),
        -32602,
        "options.limit must be a non-negative integer",
      );
      const text = "x".repeat(bound + 1);
      const sentence = consoleTextOverLimit(text, bound);
      assert.ok(sentence !== undefined);
      await refused(
        handlers.runQuery({ ...RUN, connectionId: "c2", statement: text, confirmation: { token: 1 } }, idle),
        413,
        sentence,
        { code: "TEXT_TOO_LARGE" },
      );
      assert.equal(calls.length, before);
    } finally {
      forgetServerCatalog();
    }
  });
});

describe("objects/selectStatement", () => {
  composeHostCore();

  const ORDERS = { path: ["public", "orders"], name: "orders", kind: "table" };
  const COLUMNS: ColumnSchema[] = [
    { name: "id", type: "integer", nullable: false, isPrimary: true },
    { name: "Total", type: "numeric", nullable: true, isPrimary: false },
  ];
  /** SQL_CAPS with a projection that reads every column as it is, so the statement names the described columns. */
  const PROJECTED = {
    ...SQL_CAPS,
    previewProjection: { rules: [], omittedNote: "", unprojectedNote: "No columns." },
  } as ProviderCapabilities;
  /** A JSON-language engine with one container level, the database, as MongoDB declares it. */
  const JSON_CAPS = {
    queryLanguage: "json",
    containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
    objectKinds: [{ id: "collection", role: "relation", label: "Collection", labelPlural: "Collections" }],
  } as unknown as ProviderCapabilities;

  const on = (capabilities: ProviderCapabilities, over: ProviderSurface = {}) =>
    openedOn(fakeProvider({ getCapabilities: () => capabilities, ...over }));

  it("answers the generator's statement and describes nothing where no previewProjection is declared", async () => {
    const { handlers, provider } = await on(SQL_CAPS, { describeObject: async () => ({}) as ObjectDetail });
    // The PostgreSQL rule quotes only a name outside the lowercase bare set.
    assert.deepEqual(await handlers.selectStatement({ connectionId: "c1", object: ORDERS }, idle), {
      statement: "SELECT * FROM public.orders;",
    });
    // The legacy provider's declarations, its labels among them; no describe.
    assert.deepEqual(methodsOf(provider), ["getCapabilities", "getLabels"]);
  });

  it("answers the statement in its connection's engine's quoting, never the port its declaration names", async () => {
    // SQL_CAPS declares PostgreSQL's port; only the record of the connection's engine can write MySQL's backticks.
    const { handlers } = await openedOn(fakeProvider({ type: "mysql", getCapabilities: () => SQL_CAPS }), {
      ...WIRE,
      type: "mysql",
    });
    const object = { path: ["app", "Order Items"], name: "Order Items", kind: "table" };
    assert.deepEqual(await handlers.selectStatement({ connectionId: "c1", object }, idle), {
      statement: "SELECT * FROM app.`Order Items`;",
    });
  });

  it("names the described columns where a previewProjection is declared on a kind with columns", async () => {
    const detail = { path: ORDERS.path, columns: COLUMNS, indexes: [], foreignKeys: [] };
    const { handlers, provider } = await on(PROJECTED, { describeObject: async () => detail });
    assert.deepEqual(await handlers.selectStatement({ connectionId: "c1", object: ORDERS }, idle), {
      statement: 'SELECT id, "Total" FROM public.orders;',
    });
    assert.deepEqual(
      provider.calls.filter(([method]) => method === "describeObject"),
      [["describeObject", ["public", "orders"], "table"]],
    );
  });

  it("the columns are read through the host core's tree call, under the request's cancellation", async () => {
    const detail = { path: ORDERS.path, columns: COLUMNS, indexes: [], foreignKeys: [] };
    const actions: string[] = [];
    const { handlers, calls } = await on(PROJECTED, { describeObject: async () => detail });
    await withHostCore(
      (real) => ({
        ...real,
        treeCall: (session, request, ctx, ports) => {
          actions.push(request.action);
          return real.treeCall(session, request, ctx, ports);
        },
      }),
      () => handlers.selectStatement({ connectionId: "c1", object: ORDERS }, idle),
    );
    assert.deepEqual(actions, ["describe"]);
    assert.deepEqual(calls.at(-1), ["getOrCreateMetadataProvider", REVIVED, {}, POSTURE]);

    const pending = Promise.withResolvers<never>();
    const reached = Promise.withResolvers<void>();
    const held = await on(PROJECTED, {
      describeObject: () => {
        reached.resolve();
        return pending.promise;
      },
    });
    const source = new CancellationTokenSource();
    const answering = held.handlers.selectStatement({ connectionId: "c1", object: ORDERS }, source.token);
    await reached.promise;
    source.cancel();
    await answeredAs(answering, new QueryCancelledError("The query was cancelled."));
    pending.reject(new Error(crypto.randomUUID()));
    await pending.promise.catch(() => undefined);

    const gone = new CancellationTokenSource();
    gone.cancel();
    const fresh = await on(PROJECTED, { describeObject: async () => detail });
    await answeredAs(
      fresh.handlers.selectStatement({ connectionId: "c1", object: ORDERS }, gone.token),
      Object.assign(new QueryCancelledError("The query was cancelled."), { outcome: "not-sent" as const }),
    );
    assert.equal(methodsOf(fresh.provider).includes("describeObject"), false);
  });

  it("answers a JSON command addressed by the declared levels", async () => {
    const { handlers } = await on(JSON_CAPS);
    const object = { path: ["shop", "orders"], name: "orders", kind: "collection" };
    const expected = { database: "shop", collection: "orders", operation: "find", filter: {}, options: { limit: 50 } };
    assert.deepEqual(await handlers.selectStatement({ connectionId: "c1", object }, idle), {
      statement: JSON.stringify(expected, null, 2),
    });
  });

  it("answers the generator's own sentence as INTERNAL_ERROR when it refuses the path", async () => {
    const { handlers } = await on(JSON_CAPS);
    const object = { path: ["orders"], name: "orders", kind: "collection" };
    let sentence = "";
    try {
      generateTableQuery(object.path, servedEngineRecord("mongodb"), JSON_CAPS);
    } catch (error) {
      sentence = (error as Error).message;
    }
    assert.notEqual(sentence, "");
    await refused(handlers.selectStatement({ connectionId: "c1", object }, idle), 500, sentence, {
      code: "INTERNAL_ERROR",
    });
  });

  it("refuses an object it cannot read, naming the field, before resolving a provider", async () => {
    const { handlers, calls } = await on(SQL_CAPS);
    const before = calls.length;
    const cases: [unknown, string][] = [
      ["orders", "object must be an object"],
      [{ path: "public.orders", kind: "table", name: "orders" }, "object.path must be an array of strings"],
      [{ path: [], kind: 5, name: "x" }, "object.kind must be a string"],
      [{ path: [], kind: "table" }, "object.name must be a string"],
    ];
    await Promise.all(
      cases.map(([object, message]) =>
        refused(handlers.selectStatement({ connectionId: "c1", object }, idle), -32602, message),
      ),
    );
    await refused(
      handlers.selectStatement({ object: ORDERS }, idle),
      -32602,
      "connectionId must be a non-empty string",
    );
    assert.equal(calls.length, before);
  });

  it("refuses a connection this backend has not opened", async () => {
    const { handlers } = await on(SQL_CAPS);
    await refused(
      handlers.selectStatement({ connectionId: "c9", object: ORDERS }, idle),
      404,
      'No connection with id "c9" is open in this LibreDB backend.',
      { code: "CONNECTION_NOT_OPEN" },
    );
  });
});

describe("query/target", () => {
  restoresRunConfirmationMode();
  const TEXT = "select 1;\nselect 2;";
  const NONE = { start: 0, end: 0 };
  const target = (handlers: BackendHandlers, text: string, cursor: number, selection: unknown = NONE) =>
    handlers.runTarget({ connectionId: "c1", text, selection, cursor });
  const on = (capabilities: ProviderCapabilities = SQL_CAPS) =>
    openedOn(fakeProvider({ getCapabilities: () => capabilities }));

  /** The RangeError runTarget itself throws for these offsets, so the test holds its sentence, not a copy. */
  function rangeSentence(text: string, selection: { start: number; end: number }, cursor: number): string {
    const rule = {
      editorLanguage: "sql" as const,
      statementTerminator: undefined,
      grammar: resolveSqlGrammar("postgres"),
    };
    try {
      runTarget({ text, selection, cursor, ...rule });
    } catch (error) {
      assert.ok(error instanceof RangeError);
      return error.message;
    }
    assert.fail("runTarget accepted the offsets");
  }

  it("answers the cursor's statement, without its terminator, and where it sits", async () => {
    const { handlers } = await on();
    const first = { statement: "select 1", range: { start: 0, end: 8 }, confirmation: null };
    const second = { statement: "select 2", range: { start: 10, end: 18 }, confirmation: null };
    assert.deepEqual(await target(handlers, TEXT, 3), first);
    // At the end of the first statement, and on the newline after its terminator, the first is the one before.
    assert.deepEqual(await target(handlers, TEXT, 8), first);
    assert.deepEqual(await target(handlers, TEXT, 9), first);
    // Offset 10 is where the second statement starts.
    assert.deepEqual(await target(handlers, TEXT, 10), second);
    assert.deepEqual(await target(handlers, TEXT, 19), second);
  });

  it("answers a non-blank selection as written, and falls back to the cursor on a blank one", async () => {
    const { handlers } = await on();
    assert.deepEqual(await target(handlers, TEXT, 0, { start: 10, end: 18 }), {
      statement: "select 2",
      range: { start: 10, end: 18 },
      confirmation: null,
    });
    const spaced = "select 1;\n   \nselect 2;";
    assert.deepEqual(await target(handlers, spaced, 3, { start: 10, end: 13 }), {
      statement: "select 1",
      range: { start: 0, end: 8 },
      confirmation: null,
    });
  });

  it("answers an empty statement with no range for a text that holds no code", async () => {
    const { handlers } = await on();
    assert.deepEqual(await target(handlers, "-- only a note\n/* and this */", 0), {
      statement: "",
      confirmation: null,
    });
    assert.deepEqual(await target(handlers, "", 0), { statement: "", confirmation: null });
  });

  it("answers the whole text with no range in an editor language other than sql, whatever the cursor", async () => {
    const { handlers } = await on({ ...SQL_CAPS, queryLanguage: "json" } as ProviderCapabilities);
    const text = '{ "collection": "orders" }';
    assert.deepEqual(await target(handlers, text, 0), { statement: text, confirmation: null });
    assert.deepEqual(await target(handlers, text, 12), { statement: text, confirmation: null });
  });

  it("offers a confirmation for a target the gate asks about, and only that one", async () => {
    const { handlers } = await on();
    const text = "select 1;\ndelete from t;";
    assert.deepEqual(await target(handlers, text, 3), {
      statement: "select 1",
      range: { start: 0, end: 8 },
      confirmation: null,
    });
    assert.deepEqual(shaped(await target(handlers, text, 12)), {
      statement: "delete from t",
      range: { start: 10, end: 23 },
      confirmation: ASKED,
    });
  });

  it("offers a confirmation for a selection that holds a write behind a read, which the gate splits as the runner does", async () => {
    const { handlers } = await on();
    assert.deepEqual(shaped(await target(handlers, "select 1; drop table t", 0, { start: 0, end: 22 })), {
      statement: "select 1; drop table t",
      range: { start: 0, end: 22 },
      confirmation: ASKED,
    });
  });

  it("offers an unreadable run as unreadable", async () => {
    const { handlers } = await on();
    const text = "SELECT E'\\'; DELETE FROM t";
    const answer = shaped(await target(handlers, text, 0, { start: 0, end: text.length }));
    assert.deepEqual(answer.confirmation, { ...ASKED, unreadable: true });
  });

  it("asks for a production connection's name on a write, and nothing on a read", async () => {
    const name = crypto.randomUUID();
    const { handlers } = await openedOn(fakeProvider({ getCapabilities: () => SQL_CAPS }), {
      ...WIRE,
      name,
      environment: "production",
    });
    assert.deepEqual(shaped(await target(handlers, "DELETE FROM t", 0)).confirmation, {
      ...ASKED,
      typedConfirmation: { type: "connection-name", expected: name, targets: [] },
    });
    assert.equal((await target(handlers, "SELECT 1", 0)).confirmation, null);
  });

  it("asks for the row's text on a statement its engine's row asks typed text of, off production", async () => {
    // Studio's stand-in type, `STAND_IN_TYPE` of tests/helpers/stand-in-vocabulary.ts, which this package's tests
    // cannot import: its record's statement language row is replaced by a frozen row that asks about one operation,
    // `wipe`, and asks for a text before `wipe-lease <id>`, installed as the sibling cases install a record, so the
    // ask read is the row's. Trino's grammar reads the text as no write, so the row's ask is the whole answer.
    const standIn = "trino";
    const lease = crypto.randomUUID();
    const revoke = `wipe-lease ${lease}`;
    const row: DestructiveVocabulary = Object.freeze({
      operations: Object.freeze(new Set(["wipe"])),
      read: (text: string) => (text.startsWith("wipe") ? ["wipe"] : []),
      decidesAlone: true,
      typedConfirmation: (text: string) => (text === revoke ? { type: "text" as const, text: lease } : undefined),
    });
    const studio = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
    const engines = new Map(studio.engines);
    engines.set(standIn, Object.freeze({ ...servedEngineRecord(standIn), statementLanguageRow: row }));
    installServerCatalog(Object.freeze({ engines, unavailable: studio.unavailable }));
    try {
      const opened = await openedOn(fakeProvider({ getCapabilities: () => SQL_CAPS }), {
        ...WIRE,
        type: standIn,
        environment: "development",
      });
      assert.deepEqual(shaped(await target(opened.handlers, revoke, 0)).confirmation, {
        ...ASKED,
        typedConfirmation: { type: "text", expected: lease },
      });
    } finally {
      forgetServerCatalog();
    }
  });

  it("refuses a write on a nameless production connection with the route's sentence and no data", async () => {
    const { handlers } = await openedOn(fakeProvider({ getCapabilities: () => SQL_CAPS }), {
      ...WIRE,
      name: "",
      environment: "production",
    });
    await refused(target(handlers, "DELETE FROM t", 0), 400, TYPED_NAME_MISSING_REFUSAL);
  });

  it("refuses a catalog that is present and not a non-empty string", async () => {
    const { handlers } = await on();
    for (const catalog of ["", 3]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
      await refused(
        handlers.runTarget({ connectionId: "c1", text: TEXT, selection: NONE, cursor: 0, catalog }),
        -32602,
        "catalog must be a non-empty string",
      );
    }
  });

  it("refuses an unreadable run confirmation setting by name", async () => {
    const { handlers } = await on();
    process.env.LIBREDB_RUN_CONFIRMATION = "strict";
    await assert.rejects(
      target(handlers, "select 1", 0),
      (error) => error instanceof DatabaseConfigError && error.message === INVALID_RUN_CONFIRMATION_SETTING,
    );
  });

  it("reads the target under the connection's type", async () => {
    // A `#` starts a comment in MySQL and is code in PostgreSQL, so only there does the DELETE after it run.
    const text = "select 1 # ; delete from t";
    const whole = { start: 0, end: text.length };
    const postgres = await on();
    const mysql = await openedOn(fakeProvider({ getCapabilities: () => SQL_CAPS }), { ...WIRE, type: "mysql" });
    assert.notEqual((await target(postgres.handlers, text, 0, whole)).confirmation, null);
    assert.equal((await target(mysql.handlers, text, 0, whole)).confirmation, null);
  });

  it("reads an EXPLAIN chain as long as the analyze route's bound without running out of stack", async function () {
    // Each EXPLAIN ANALYZE executes the statement after it, so the gate reads 62,500 of them to reach the last
    // statement. Read one call deeper per EXPLAIN, Node's stack ended the read with a RangeError a few thousand in.
    // Two million-unit texts under c8 take about 1.2 s locally and went past mocha's 2 s default on a CI runner; the
    // gate's growth is pinned by tests/unit/sql/dangerous-query.test.ts, so this one only needs room to finish.
    this.timeout(30_000);
    const { handlers } = await on();
    const write = `${"EXPLAIN ANALYZE ".repeat(62_500)}DELETE FROM t`;
    const read = `${"EXPLAIN ANALYZE ".repeat(62_500)}SELECT 1`;
    assert.notEqual((await target(handlers, write, 0, { start: 0, end: write.length })).confirmation, null);
    assert.equal((await target(handlers, read, 0, { start: 0, end: read.length })).confirmation, null);
  });

  it("offers a confirmation for a non-SQL target by its engine's own vocabulary", async () => {
    const mongo = await openedOn(
      fakeProvider({ getCapabilities: () => ({ ...SQL_CAPS, queryLanguage: "json" }) as ProviderCapabilities }),
      { ...WIRE, type: "mongodb" },
    );
    const drop = '{ "collection": "orders", "operation": "deleteMany", "filter": {} }';
    assert.deepEqual(shaped(await target(mongo.handlers, drop, 0)), { statement: drop, confirmation: ASKED });
    const find = '{ "collection": "orders", "operation": "find" }';
    assert.deepEqual(await target(mongo.handlers, find, 0), { statement: find, confirmation: null });
  });

  it("offers a confirmation for a statement a row's claim would spare when Studio's review record does not list the claim", async () => {
    // A row that decides alone is the gate's whole answer only where the engine's register row grants its claim
    // (`legacyEngineGrants`); this one is planted under trino, whose text is SQL, so the DROP is read as SQL.
    const table = NON_SQL_DESTRUCTIVE_VOCABULARY as unknown as Record<string, unknown>;
    assert.equal(Object.hasOwn(table, "trino"), false);
    table.trino = { operations: new Set<string>(), read: () => [], decidesAlone: true };
    try {
      const trino = await openedOn(fakeProvider({ getCapabilities: () => SQL_CAPS }), { ...WIRE, type: "trino" });
      const drop = "DROP TABLE t";
      assert.deepEqual(shaped(await target(trino.handlers, drop, 0)), {
        statement: drop,
        range: { start: 0, end: drop.length },
        confirmation: ASKED,
      });
    } finally {
      delete table.trino;
    }
  });

  it("reads a listed exempt form as exempt", async () => {
    const snowflake = await openedOn(fakeProvider({ getCapabilities: () => SQL_CAPS }), { ...WIRE, type: "snowflake" });
    const session = "ALTER SESSION SET QUERY_TAG = 'x'";
    assert.equal((await target(snowflake.handlers, session, 0)).confirmation, null);
  });

  it("answers runTarget's RangeError as InvalidParams with its sentence", async () => {
    const { handlers } = await on();
    const offsets = [
      [{ start: 5, end: 2 }, 0],
      [{ start: 0, end: 99 }, 0],
      [NONE, 99],
    ] as const;
    await Promise.all(
      offsets.map(([selection, cursor]) =>
        refused(target(handlers, TEXT, cursor, selection), -32602, rangeSentence(TEXT, selection, cursor)),
      ),
    );
  });

  it("refuses params it cannot read, naming the field, before resolving a provider", async () => {
    const { handlers, calls } = await on();
    const before = calls.length;
    await refused(target(handlers, TEXT, 0, { start: 0.5, end: 1 }), -32602, "selection.start must be an integer");
    await refused(target(handlers, TEXT, 0, { start: 0, end: "1" }), -32602, "selection.end must be an integer");
    await refused(target(handlers, TEXT, 0, "0,1"), -32602, "selection must be an object");
    await refused(
      handlers.runTarget({ connectionId: "c1", text: TEXT, selection: NONE, cursor: "3" }),
      -32602,
      "cursor must be an integer",
    );
    await refused(
      handlers.runTarget({ connectionId: "c1", text: 7, selection: NONE, cursor: 0 }),
      -32602,
      "text must be a string",
    );
    await refused(handlers.runTarget({ text: TEXT }), -32602, "connectionId must be a non-empty string");
    assert.equal(calls.length, before);
  });

  it("refuses a connection this backend has not opened", async () => {
    const { handlers } = await on();
    await refused(
      handlers.runTarget({ connectionId: "c9", text: TEXT, selection: NONE, cursor: 0 }),
      404,
      'No connection with id "c9" is open in this LibreDB backend.',
      { code: "CONNECTION_NOT_OPEN" },
    );
  });

  it("answers a provider's error as toResponseError answers it with the connection's scrub", async () => {
    const broken = new Error("capabilities unreadable");
    const { handlers, provider } = await on();
    (provider as unknown as { getCapabilities: () => never }).getCapabilities = () => {
      throw broken;
    };
    await answeredAs(target(handlers, TEXT, 0), broken);
  });
});

describe("query/cancel", () => {
  composeHostCore();

  it("answers whether the engine stopped the statement", async () => {
    let stopped = true;
    const provider = fakeProvider({ cancelQuery: async () => stopped });
    const { handlers } = await openedOn(provider);
    assert.deepEqual(await handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, idle), { cancelled: true });
    assert.deepEqual(provider.calls.at(-1), ["cancelQuery", "q-7"]);
    stopped = false;
    assert.deepEqual(await handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, idle), { cancelled: false });
  });

  it("cancelQuery reaches the provider through the host's cancel call", async () => {
    const provider = fakeProvider({ cancelQuery: async (id: string) => id === "q-7" });
    const { handlers } = await openedOn(provider);
    const source = readFileSync(path.join(__dirname, "..", "..", "src", "backend", "handlers.ts"), "utf8");

    assert.deepEqual(await handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, idle), { cancelled: true });
    assert.deepEqual(await handlers.cancelQuery({ connectionId: "c1", queryId: "q-8" }, idle), { cancelled: false });
    assert.deepEqual(
      provider.calls.filter(([method]) => method === "cancelQuery"),
      [
        ["cancelQuery", "q-7"],
        ["cancelQuery", "q-8"],
      ],
    );
    assert.match(source, /await cancelEditorRun\(target, queryId, controller\.signal, CANCEL_ROUTE\)/);
    assert.doesNotMatch(source, /provider\.cancelQuery\(/);
  });

  it("refuses a provider that cannot cancel (CANCEL_UNSUPPORTED)", async () => {
    const { handlers } = await openedOn();
    await refused(
      handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, idle),
      400,
      "Query cancellation is not supported for this database type",
      { code: "CANCEL_UNSUPPORTED" },
    );
  });

  it("cancels on the whole connection's provider, never a catalog's", async () => {
    const server = fakeProvider({
      getCapabilities: () => ({ ...CAPS, catalogSessions: true }),
      forCatalog: async () => fakeProvider(),
      cancelQuery: async () => true,
    });
    const { handlers, calls } = await openedOn(server);
    await handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, idle);
    // The bridge reads the provider's object model when it builds the session the cancel is sent on.
    assert.deepEqual(server.calls, [["getCapabilities"], ["cancelQuery", "q-7"]]);
    const [method, connection, engine, posture, wait] = calls.at(-1) as unknown[];
    assert.deepEqual(
      [method, connection, engine, posture],
      ["getOrCreateEditorSession", REVIVED, servedEngineRecord(WIRE.type), { allowExternalFileAccess: true }],
    );
    assert.ok((wait as { signal: unknown }).signal instanceof AbortSignal);
  });

  it("refuses a connection this backend has not opened, and params it cannot read", async () => {
    const { handlers } = await openedOn();
    await refused(
      handlers.cancelQuery({ connectionId: "c9", queryId: "q-7" }, idle),
      404,
      'No connection with id "c9" is open in this LibreDB backend.',
      { code: "CONNECTION_NOT_OPEN" },
    );
    await refused(handlers.cancelQuery({ connectionId: "c1" }, idle), -32602, "queryId must be a non-empty string");
    await refused(handlers.cancelQuery({ queryId: "q-7" }, idle), -32602, "connectionId must be a non-empty string");
  });

  it("query/cancel takes its request's cancellation as its caller signal, while the provider opens and while the engine answers", async () => {
    const notSent = Object.assign(new QueryCancelledError("The query was cancelled.", "postgres"), {
      outcome: "not-sent" as const,
    });

    // While the provider opens: the cancel stops waiting, answers not-sent and calls no cancel.
    const opening = await openedOn(fakeProvider({ cancelQuery: async () => true }));
    let reached: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
      reached = resolve;
    });
    opening.factory.getOrCreateEditorSession = async (...args) => {
      const wait = args[3] as { signal: AbortSignal };
      reached();
      return new Promise<never>((_resolve, reject) => {
        wait.signal.addEventListener("abort", () => reject(wait.signal.reason), { once: true });
      });
    };
    const whileOpening = new CancellationTokenSource();
    const leftOpening = opening.handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, whileOpening.token);
    await opened;
    whileOpening.cancel();
    await answeredAs(leftOpening, notSent);
    assert.deepEqual(opening.provider.calls, []);

    // While the engine answers: the cancel stops waiting at once, and the late answer is not logged as a failure.
    let answer: (stopped: boolean) => void = () => {};
    const provider = fakeProvider({ cancelQuery: () => new Promise<boolean>((resolve) => (answer = resolve)) });
    const { handlers } = await openedOn(provider);
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      const whileAnswering = new CancellationTokenSource();
      const leftAnswering = handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, whileAnswering.token);
      await settled();
      assert.deepEqual(provider.calls, [["getCapabilities"], ["cancelQuery", "q-7"]]);
      whileAnswering.cancel();
      await answeredAs(leftAnswering, new QueryCancelledError("The query was cancelled."));
      answer(true);
      await settled();
      assert.deepEqual(lines, []);
    } finally {
      console.warn = warn;
    }
  });

  it("query/cancel with a token already cancelled sends no cancel", async () => {
    const provider = fakeProvider({ cancelQuery: async () => true });
    const { handlers } = await openedOn(provider);
    const source = new CancellationTokenSource();
    source.cancel();
    const notSent = Object.assign(new QueryCancelledError("The query was cancelled.", "postgres"), {
      outcome: "not-sent" as const,
    });

    await answeredAs(handlers.cancelQuery({ connectionId: "c1", queryId: "q-7" }, source.token), notSent);
    // The bridge reads the provider's object model when it builds the session; the cancel itself is never sent.
    assert.deepEqual(provider.calls, [["getCapabilities"]]);
  });
});

describe("engines/list", () => {
  it("answers the catalogue of the enabled types and constructs no provider", () => {
    const { handlers, calls } = backend();
    assert.deepEqual(
      handlers.listEngines({}),
      engineCatalog(servedEngines(), ["postgres", "mssql", "mysql", "mongodb"]),
    );
    assert.deepEqual(calls, []);
  });

  it("answers every external type when no list is set", () => {
    const { handlers } = backend(fakeProvider(), { enabledProviderTypes: () => null });
    assert.deepEqual(handlers.listEngines({}), engineCatalog(servedEngines(), null));
  });

  it("answers the engines of the catalog installed in its process", () => {
    installServerCatalog(plantedPackageCatalog());
    try {
      const { handlers } = backend(fakeProvider(), { enabledProviderTypes: () => null });
      const listed = handlers.listEngines({}).engines.map((engine) => engine.type);
      assert.ok(listed.includes(PACKAGE_ENGINE), listed.join(", "));
    } finally {
      forgetServerCatalog();
    }
  });

  it("refuses params that are not an empty object", () => {
    const { handlers } = backend();
    for (const params of [{ a: 1 }, null, [], undefined]) {
      refusedNow(() => handlers.listEngines(params), -32602, "engines/list takes an empty params object");
    }
  });
});

describe("connection/parse", () => {
  it("refuses a text that is not a string, before parsing anything", () => {
    const { handlers, calls } = backend();
    refusedNow(() => handlers.parsePastedConnection({ text: 5 }), -32602, "text must be a string");
    refusedNow(() => handlers.parsePastedConnection({}), -32602, "text must be a string");
    assert.deepEqual(calls, []);
  });
});

/** host speaks to child over two in-memory streams, as the IPC channel carries the same messages. */
function pair() {
  const up = new PassThrough();
  const down = new PassThrough();
  const host = createMessageConnection(new StreamMessageReader(down), new StreamMessageWriter(up));
  const child = createMessageConnection(new StreamMessageReader(up), new StreamMessageWriter(down));
  return { host, child };
}

/** An error answer as the host reads it. */
interface Answered {
  code: number;
  message: string;
  data?: BackendErrorData;
}

/** The error a request was answered with; fails when it was answered with a result. */
async function answeredError(host: MessageConnection, method: string, params?: object): Promise<Answered> {
  const outcome = await host.sendRequest(method, params).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
  assert.ok("error" in outcome, `expected an error answer, got ${JSON.stringify(outcome)}`);
  assert.ok(outcome.error instanceof ResponseError);
  const { code, message, data } = outcome.error;
  return { code, message, ...(data !== undefined && { data }) };
}

describe("toResponseError", () => {
  it("passes a ResponseError on as the same object", () => {
    const params = invalidParams("connectionId must be a non-empty string");
    assert.equal(toResponseError(params), params);
  });

  it("puts only the defined ones of retryable, details and fixStatement beside a database error's code", () => {
    const bare = toResponseError(new QueryError("syntax error", "postgres"));
    assert.deepEqual(Object.keys(bare.data ?? {}), ["code", "kind", "outcome"]);
    const timeout = toResponseError(new TimeoutError("Query timeout after 60000ms", "postgres", 60000));
    assert.deepEqual(timeout.data, { code: "TIMEOUT_ERROR", retryable: true, kind: "timeout", outcome: "unknown" });
  });

  it("puts a database error's kind and outcome beside its code", async () => {
    const lost = toResponseError(new ConnectionError("Connection terminated unexpectedly", "postgres"));
    assert.deepEqual(lost.data, {
      code: "CONNECTION_ERROR",
      retryable: true,
      kind: "connection",
      outcome: "unknown",
    });
    const failed = await connectPhase(() =>
      Promise.reject(new ConnectionError("connect ECONNREFUSED", "postgres")),
    ).catch((error: unknown) => error);
    assert.deepEqual(toResponseError(failed).data, {
      code: "CONNECTION_ERROR",
      retryable: true,
      kind: "connection",
      outcome: "not-sent",
    });
    assert.deepEqual(toResponseError(new RefusedBeforeSendError("refused before sending", "postgres")).data, {
      code: "QUERY_ERROR",
      kind: "refused-before-send",
      outcome: "not-sent",
    });
  });

  it("an internal error and the extension's own refusals carry no kind and no outcome", () => {
    for (const error of [
      toResponseError(new Error("boom")),
      toResponseError("boom"),
      toResponseError(refusal(404, "CONNECTION_NOT_OPEN", "not open")),
      toResponseError(refusal(413, "TEXT_TOO_LARGE", "too large")),
    ]) {
      const data = (error.data ?? {}) as object;
      assert.equal(Object.hasOwn(data, "kind"), false);
      assert.equal(Object.hasOwn(data, "outcome"), false);
    }
    assert.deepEqual(toResponseError(new Error("boom")).data, { code: "INTERNAL_ERROR" });
  });

  it("without a scrub no data carries a SQLSTATE", () => {
    const missing = new QueryError('relation "orders" does not exist', "postgres");
    missing.sqlstate = "42P01";
    assert.equal(Object.hasOwn(toResponseError(missing).data ?? {}, "sqlState"), false);
  });
});

describe("toResponseError with the connection's scrub", () => {
  const password = crypto.randomUUID();
  const scrub = providerTextScrub({ ...REVIVED, password }, "any");

  it("a withheld error keeps its status, code, kind, outcome and retryable, and its message is the withheld sentence", async () => {
    const failed = await connectPhase(() =>
      Promise.reject(new ConnectionError(`could not connect as ${password}`, "postgres")),
    ).catch((error: unknown) => error);
    const clean = await connectPhase(() => Promise.reject(new ConnectionError("could not connect", "postgres"))).catch(
      (error: unknown) => error,
    );
    const withheld = toResponseError(failed, scrub);
    const answered = toResponseError(clean, scrub);
    assert.equal(withheld.code, answered.code);
    assert.deepEqual(withheld.data, answered.data);
    assert.equal(withheld.message, withheldErrorMessage("ConnectionError"));

    const detailed = toResponseError(
      new QueryError("syntax error", "postgres", "SELECT 1", 4, `near ${password}`),
      scrub,
    );
    assert.equal(detailed.code, 400);
    assert.deepEqual(detailed.data, {
      code: "QUERY_ERROR",
      details: { position: 4 },
      kind: "query",
      outcome: "unknown",
    });
    const fix = toResponseError(
      new AuthenticationError("denied", "postgres", { fixStatement: `ALTER ROLE x PASSWORD '${password}'` }),
      scrub,
    );
    assert.equal(fix.code, 401);
    assert.deepEqual(fix.data, { code: "AUTH_ERROR", kind: "authentication", outcome: "unknown" });
    const plain = toResponseError(new Error(`boom ${password}`), scrub);
    assert.equal(plain.code, 500);
    assert.deepEqual(plain.data, { code: "INTERNAL_ERROR" });
    assert.equal(plain.message, withheldErrorMessage("Error"));
    for (const error of [withheld, detailed, fix, plain]) {
      assert.equal(JSON.stringify({ message: error.message, data: error.data }).includes(password), false);
    }
  });

  it("a database error's data carries the SQLSTATE its record carries, after its outcome", () => {
    const missing = new QueryError('relation "orders" does not exist', "postgres");
    missing.sqlstate = "42P01";
    const answered = toResponseError(missing, scrub);
    assert.equal(answered.code, 400);
    assert.deepEqual(answered.data, { code: "QUERY_ERROR", kind: "query", outcome: "unknown", sqlState: "42P01" });
    assert.deepEqual(Object.keys(answered.data ?? {}), ["code", "kind", "outcome", "sqlState"]);
  });

  it("a withheld error's data carries no SQLSTATE", () => {
    const missing = new QueryError(`relation "orders" does not exist for ${password}`, "postgres");
    missing.sqlstate = "42P01";
    const withheld = toResponseError(missing, scrub);
    assert.equal(withheld.message, withheldErrorMessage("QueryError"));
    assert.deepEqual(withheld.data, { code: "QUERY_ERROR", kind: "query", outcome: "unknown" });
  });

  it("an internal error and the extension's own refusals carry no SQLSTATE", () => {
    for (const error of [
      toResponseError(new Error("boom"), scrub),
      toResponseError("boom", scrub),
      toResponseError(refusal(404, "CONNECTION_NOT_OPEN", "not open"), scrub),
      toResponseError(refusal(413, "TEXT_TOO_LARGE", "too large"), scrub),
    ]) {
      assert.equal(Object.hasOwn(error.data ?? {}, "sqlState"), false);
    }
  });

  it("a clean error and a ResponseError pass unchanged", () => {
    const params = invalidParams("connectionId must be a non-empty string");
    assert.equal(toResponseError(params, scrub), params);
    const error = new QueryError("syntax error", "postgres", "SELECT 1", 4, "near SELEC");
    const scrubbed = toResponseError(error, scrub);
    const plain = toResponseError(error);
    assert.equal(scrubbed.code, plain.code);
    assert.equal(scrubbed.message, plain.message);
    assert.deepEqual(scrubbed.data, plain.data);
  });
});

describe("provider errors that hold the connection's credential", () => {
  composeHostCore();

  const password = crypto.randomUUID();
  const wire = { ...WIRE, password };

  /** Asserts the call answers a ResponseError that holds no form of the password, with the clean answer's status and code. */
  async function withheldAnswer(call: Promise<unknown>, clean: unknown): Promise<void> {
    const expected = toResponseError(clean);
    await assert.rejects(call, (error) => {
      assert.ok(error instanceof ResponseError, "expected a ResponseError");
      assert.equal(error.code, expected.code);
      assert.equal((error.data as BackendErrorData).code, (expected.data as BackendErrorData).code);
      assert.equal(error.message, withheldErrorMessage((clean as Error).name));
      assert.equal(JSON.stringify({ message: error.message, data: error.data }).includes(password), false, "a field");
      return true;
    });
  }

  /** The handlers after an open of the password's record on `provider`. */
  async function openedHolding(over: ProviderSurface = {}) {
    const provider = fakeProvider(over);
    const made = backend(provider);
    await made.handlers.openConnection({ connection: wire, posture: POSTURE });
    return made;
  }

  it("connection/test answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = backend(fakeProvider(), {
      testConnection: async () => {
        throw new ConnectionError(`password authentication failed for ${password}`, "postgres");
      },
    });
    await withheldAnswer(
      handlers.testConnection({ connection: wire, posture: POSTURE }),
      new ConnectionError("password authentication failed", "postgres"),
    );
  });

  it("connection/open answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = backend(fakeProvider(), {
      getOrCreateProvider: async () => {
        throw new AuthenticationError(`password authentication failed for ${password}`, "postgres");
      },
    });
    await withheldAnswer(
      handlers.openConnection({ connection: wire, posture: POSTURE }),
      new AuthenticationError("password authentication failed", "postgres"),
    );
  });

  const held = () => new PermissionDeniedError(`permission denied for ${password}`, "postgres");
  const clean = new PermissionDeniedError("permission denied", "postgres");
  const reject = async () => {
    throw held();
  };

  it("objects/listContainers answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = await openedHolding({ listContainers: reject });
    await withheldAnswer(handlers.listContainers({ connectionId: "c1" }, idle), clean);
  });

  it("objects/countObjects answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = await openedHolding({ countObjects: reject });
    await withheldAnswer(handlers.countObjects({ connectionId: "c1", container: ["app"] }, idle), clean);
  });

  it("objects/listObjects answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = await openedHolding({ listObjects: reject });
    await withheldAnswer(handlers.listObjects({ connectionId: "c1", container: ["app"], kind: "table" }, idle), clean);
  });

  it("objects/describeObject answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = await openedHolding({ describeObject: reject });
    await withheldAnswer(
      handlers.describeObject({ connectionId: "c1", path: ["app", "t"], kind: "table" }, idle),
      clean,
    );
  });

  it("query/run answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = await openedHolding({
      query: async () => {
        throw new QueryError(`syntax error near ${password}`, "postgres");
      },
    });
    await withheldAnswer(handlers.runQuery(RUN, idle), new QueryError("syntax error", "postgres"));
  });

  it("query/cancel answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = await openedHolding({ cancelQuery: reject });
    await withheldAnswer(handlers.cancelQuery({ connectionId: "c1", queryId: "q-1" }, idle), clean);
  });

  it("objects/selectStatement answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers, provider } = await openedHolding();
    (provider as unknown as { getCapabilities: () => never }).getCapabilities = () => {
      throw held();
    };
    await withheldAnswer(
      handlers.selectStatement({ connectionId: "c1", object: { path: ["app", "t"], kind: "table", name: "t" } }, idle),
      clean,
    );
  });

  it("query/target answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers, provider } = await openedHolding();
    (provider as unknown as { getCapabilities: () => never }).getCapabilities = () => {
      throw held();
    };
    await withheldAnswer(
      handlers.runTarget({ connectionId: "c1", text: "select 1", selection: { start: 0, end: 0 }, cursor: 0 }),
      clean,
    );
  });

  it("query/run answers a warning that holds the credential withheld", async () => {
    const { handlers } = await openedHolding({
      query: async () =>
        resultOf(rowsOf(1), {
          warnings: [{ message: `a notice about ${password}`, code: "01000" }, { message: "a clean notice" }],
        }),
    });
    const answer = await handlers.runQuery(RUN, idle);
    assert.deepEqual(answer.warnings, [
      { message: PROVIDER_TEXT_WITHHELD, code: "01000" },
      { message: "a clean notice" },
    ]);
  });
});

describe("registerHandlers", () => {
  // A tree call reads through the host core's tree call.
  composeHostCore();

  const open: MessageConnection[] = [];
  afterEach(() => {
    for (const connection of open.splice(0)) connection.dispose();
  });

  /** A host connected to the handlers registered on a child connection, both listening. */
  function served(over: Partial<BackendHandlers> = {}, made = fakeFactory()) {
    const { host, child } = pair();
    const exits: number[] = [];
    registerHandlers(
      child,
      { ...createHandlers(made.factory, RUNTIME), ...over },
      (code) => exits.push(code),
      Promise.resolve(true),
    );
    child.listen();
    host.listen();
    open.push(host, child);
    return { host, exits, calls: made.calls };
  }

  /** served, after an initialize the child answered. */
  async function initialized(over: Partial<BackendHandlers> = {}, made = fakeFactory()) {
    const session = served(over, made);
    await session.host.sendRequest(METHODS.initialize, { protocolVersion: 5 });
    return session;
  }

  it("registers one request handler under each METHODS name, and the exit notification", () => {
    const requests: string[] = [];
    const notifications: string[] = [];
    const connection = {
      onRequest: (method: string) => requests.push(method),
      onNotification: (method: string) => notifications.push(method),
    } as unknown as MessageConnection;
    registerHandlers(
      connection,
      createHandlers(fakeFactory().factory, RUNTIME),
      () => undefined,
      Promise.resolve(true),
    );
    assert.deepEqual(requests, Object.values(METHODS));
    assert.ok(requests.includes("objects/selectStatement") && requests.includes("query/target"));
    assert.deepEqual(notifications, [EXIT_NOTIFICATION]);
  });

  it("refuses every request until an initialize has been answered, and serves them after it", async () => {
    const { host } = served();
    assert.deepEqual(await answeredError(host, METHODS.runQuery, RUN), {
      code: -32002,
      message: "The LibreDB backend has not been initialized.",
    });
    assert.equal((await answeredError(host, METHODS.initialize, { protocolVersion: 2 })).code, 500);
    assert.equal((await answeredError(host, METHODS.closeConnection, { connectionId: "c1" })).code, -32002);
    await host.sendRequest(METHODS.initialize, { protocolVersion: 5 });
    assert.equal(await host.sendRequest(METHODS.closeConnection, { connectionId: "c1" }), null);
  });

  it("a connection/test or connection/open of a type no engine serves answers the unknown-type refusal on the wire, before any factory call", async () => {
    const { host, calls } = await initialized({}, fakeFactory(fakeProvider(), { enabledProviderTypes: () => null }));
    const unknown = new UnknownProviderError(typeIdRefusal("nope") as TypeIdRefusal);
    const expected = toResponseError(unknown).toJson();
    const params = { connection: { ...WIRE, type: "nope" }, posture: POSTURE };
    for (const method of [METHODS.testConnection, METHODS.openConnection]) {
      assert.deepEqual(await answeredError(host, method, params), expected);
    }
    assert.deepEqual(expected, {
      code: 400,
      message: 'No provider for the connection type "nope" is installed in this LibreDB Studio.',
      data: { code: "PROVIDER_UNKNOWN", kind: "unknown-provider", outcome: "unknown" },
    });
    assert.deepEqual(calls, []);
  });

  it("refuses engines/list and connection/parse before initialize, and serves both after it", async () => {
    const { host, calls } = served();
    const notInitialized = { code: -32002, message: "The LibreDB backend has not been initialized." };
    assert.deepEqual(await answeredError(host, METHODS.listEngines, {}), notInitialized);
    assert.deepEqual(await answeredError(host, METHODS.parsePastedConnection, { text: "hello" }), notInitialized);
    await host.sendRequest(METHODS.initialize, { protocolVersion: 5 });
    assert.deepEqual(
      await host.sendRequest(METHODS.listEngines, {}),
      engineCatalog(servedEngines(), ["postgres", "mssql", "mysql", "mongodb"]),
    );
    assert.deepEqual(await host.sendRequest(METHODS.parsePastedConnection, { text: "hello" }), {
      parsed: null,
      label: null,
    });
    assert.deepEqual(await answeredError(host, METHODS.parsePastedConnection, { text: 5 }), {
      code: -32602,
      message: "text must be a string",
    });
    assert.deepEqual(calls, []);
  });

  it("answers each error class with the status, sentence and code the query route answers it with", async () => {
    const rows: [Error, number, string, BackendErrorData][] = [
      [
        new QueryCancelledError("The query was cancelled.", "postgres"),
        499,
        "The query was cancelled.",
        { code: "QUERY_CANCELLED", kind: "cancelled", outcome: "unknown" },
      ],
      [
        new QueryError('syntax error at or near "FORM"', "postgres", undefined, 10, "near FORM"),
        400,
        'syntax error at or near "FORM"',
        { code: "QUERY_ERROR", details: { position: 10, detail: "near FORM" }, kind: "query", outcome: "unknown" },
      ],
      [
        new QueryError("syntax error", "postgres"),
        400,
        "syntax error",
        { code: "QUERY_ERROR", kind: "query", outcome: "unknown" },
      ],
      [
        new DatabaseConfigError(
          "The postgres provider is not available in this distribution of LibreDB Studio.",
          "postgres",
        ),
        400,
        "The postgres provider is not available in this distribution of LibreDB Studio.",
        { code: "CONFIG_ERROR", kind: "config", outcome: "unknown" },
      ],
      [
        new AuthenticationError('password authentication failed for user "app"', "postgres", {
          fixStatement: "ALTER ROLE app LOGIN;",
        }),
        401,
        'password authentication failed for user "app"',
        { code: "AUTH_ERROR", fixStatement: "ALTER ROLE app LOGIN;", kind: "authentication", outcome: "unknown" },
      ],
      [
        new PermissionDeniedError("permission denied for table orders", "postgres"),
        403,
        "permission denied for table orders",
        { code: "PERMISSION_DENIED", kind: "permission", outcome: "unknown" },
      ],
      [
        new TimeoutError("Query timeout after 60000ms", "postgres", 60000),
        504,
        TIMEOUT_SENTENCE,
        { code: "TIMEOUT_ERROR", retryable: true, kind: "timeout", outcome: "unknown" },
      ],
      [
        new ConnectionError("connect ECONNREFUSED 127.0.0.1:5432", "postgres"),
        503,
        "connect ECONNREFUSED 127.0.0.1:5432",
        { code: "CONNECTION_ERROR", retryable: true, kind: "connection", outcome: "unknown" },
      ],
      [
        new PoolExhaustedError("No connection is free in the pool", "postgres", 10),
        503,
        "No connection is free in the pool",
        { code: "POOL_EXHAUSTED", retryable: true, kind: "pool-exhausted", outcome: "unknown" },
      ],
      [
        new DatabaseError("The driver failed", "postgres"),
        500,
        "The driver failed",
        { code: "DATABASE_ERROR", kind: "database", outcome: "unknown" },
      ],
      [new Error("boom"), 500, "boom", { code: "INTERNAL_ERROR" }],
    ];
    assert.equal(TIMEOUT_SENTENCE, "Query timed out. Please try a simpler query or increase timeout.");
    const { host } = await initialized({
      listContainers: async (params) => {
        throw rows[(params as { row: number }).row][0];
      },
    });
    await Promise.all(
      rows.map(async ([error, code, message, data], row) => {
        const answer = await answeredError(host, METHODS.listContainers, { connectionId: "c1", row });
        assert.deepEqual(answer, { code, message, data });
        // The route and the child answer from one implementation, so they cannot drift.
        const route = databaseErrorBody(error)?.body ?? internalErrorBody(error);
        assert.deepEqual([answer.code, answer.message, answer.data?.code], [route.statusCode, route.error, route.code]);
      }),
    );
  });

  it("a provider error's SQLSTATE reaches the client in data.sqlState", async () => {
    const missing = new QueryError('relation "app" does not exist', "postgres");
    missing.sqlstate = "42P01";
    const made = fakeFactory(
      fakeProvider({
        listContainers: async () => {
          throw missing;
        },
      }),
    );
    const { host } = await initialized({}, made);
    await host.sendRequest(METHODS.openConnection, { connection: WIRE, posture: POSTURE });
    assert.deepEqual(await answeredError(host, METHODS.listContainers, { connectionId: "c1" }), {
      code: 400,
      message: 'relation "app" does not exist',
      data: { code: "QUERY_ERROR", kind: "query", outcome: "unknown", sqlState: "42P01" },
    });
  });

  it("passes the extension's own refusals on with their code and data, and InvalidParams with none", async () => {
    const { host } = await initialized({
      runQuery: async () => {
        throw refusal(413, "TEXT_TOO_LARGE", "The statement is 65537 bytes in UTF-8, over the 65536-byte limit.");
      },
      cancelQuery: async () => {
        throw refusal(400, "CANCEL_UNSUPPORTED", "Query cancellation is not supported for this database type");
      },
    });
    assert.deepEqual(await answeredError(host, METHODS.runQuery, RUN), {
      code: 413,
      message: "The statement is 65537 bytes in UTF-8, over the 65536-byte limit.",
      data: { code: "TEXT_TOO_LARGE" },
    });
    assert.deepEqual(await answeredError(host, METHODS.cancelQuery, { connectionId: "c1", queryId: "q-7" }), {
      code: 400,
      message: "Query cancellation is not supported for this database type",
      data: { code: "CANCEL_UNSUPPORTED" },
    });
    assert.deepEqual(await answeredError(host, METHODS.listContainers, { connectionId: "c9" }), {
      code: 404,
      message: 'No connection with id "c9" is open in this LibreDB backend.',
      data: { code: "CONNECTION_NOT_OPEN" },
    });
    assert.deepEqual(await answeredError(host, METHODS.closeConnection, { connectionId: 3 }), {
      code: -32602,
      message: "connectionId must be a non-empty string",
    });
  });

  it("answers a value JSON cannot carry as that request's INTERNAL_ERROR, and keeps serving", async () => {
    const { host } = await initialized({ runQuery: async () => ({ rows: [{ n: 1n }] }) as never });
    assert.deepEqual(await answeredError(host, METHODS.runQuery, RUN), {
      code: 500,
      message: "Do not know how to serialize a BigInt",
      data: { code: "INTERNAL_ERROR" },
    });
    assert.equal(await host.sendRequest(METHODS.closeConnection, { connectionId: "c1" }), null);
  });

  it("closes every provider on shutdown, then refuses every request, initialize included", async () => {
    const { host, calls } = await initialized();
    assert.equal(await host.sendRequest(METHODS.shutdown), null);
    assert.deepEqual(calls, [["clearProviderCache"]]);
    const shuttingDown = {
      code: 503,
      message: "The LibreDB backend is shutting down.",
      data: { code: "SHUTTING_DOWN" },
    };
    assert.deepEqual(await answeredError(host, METHODS.runQuery, RUN), shuttingDown);
    assert.deepEqual(await answeredError(host, METHODS.initialize, { protocolVersion: 5 }), shuttingDown);
    assert.deepEqual(await answeredError(host, METHODS.listEngines, {}), shuttingDown);
    assert.deepEqual(await answeredError(host, METHODS.parsePastedConnection, { text: "hello" }), shuttingDown);
  });

  it("exits 0 on the exit notification", async () => {
    const { host, exits } = await initialized();
    await host.sendNotification(EXIT_NOTIFICATION);
    // The child handles its messages in order, so the notification has run once a later request is answered.
    await host.sendRequest(METHODS.closeConnection, { connectionId: "c1" });
    assert.deepEqual(exits, [0]);
  });

  it("hands the request's token to the handler, which $/cancelRequest cancels", async () => {
    const { host } = await initialized({
      runQuery: (_params: unknown, token: CancellationToken) =>
        new Promise((_resolve, reject) => {
          token.onCancellationRequested(() => reject(new QueryCancelledError("The query was cancelled.", "postgres")));
        }),
    });
    const source = new CancellationTokenSource();
    const answer = host.sendRequest(METHODS.runQuery, RUN, source.token);
    await settled();
    source.cancel();
    await assert.rejects(answer, (error) => error instanceof ResponseError && error.code === 499);
  });

  it("writes no line holding a secret it was sent", async () => {
    const failing = fakeFactory(fakeProvider(), {
      testConnection: async () => {
        throw new AuthenticationError('password authentication failed for user "app"', "postgres");
      },
    });
    const lines: string[] = [];
    const methods = ["log", "info", "warn", "error"] as const;
    const originals = methods.map((name) => console[name]);
    for (const name of methods) console[name] = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      const { host } = await initialized({}, failing);
      await host.sendRequest(METHODS.openConnection, { connection: WIRE, posture: POSTURE });
      assert.equal(
        (await answeredError(host, METHODS.testConnection, { connection: WIRE, posture: POSTURE })).code,
        401,
      );
    } finally {
      methods.forEach((name, index) => {
        console[name] = originals[index];
      });
    }
    assert.deepEqual(
      lines.filter((line) => line.includes(TEST_PASSWORD)),
      [],
    );
  });
});

describe("a provider package's engine", () => {
  composeHostCore();
  restoresRunConfirmationMode();

  const planted = {
    name: "acme-handlers-planted",
    engine: "acmehandlersplanted",
    displayName: "Acme Handlers Planted",
    // A neutral word other than COMMIT, so the answer is the record's and no table's.
    commitKeyword: "SETTLE",
  };
  // A second package, which offers console.cancel, for the answers of a package's failures.
  const failing = {
    name: "acme-handlers-failing",
    engine: "acmehandlersfailing",
    displayName: "Acme Handlers Failing",
    commitKeyword: "SETTLE",
    offersCancel: true,
  };
  // A third package, whose execute serves only the read-only statement session, for the editor statement's refusal.
  const readOnlyOnly = {
    name: "acme-handlers-readonly",
    engine: "acmehandlersreadonly",
    displayName: "Acme Handlers Read Only",
    commitKeyword: "SETTLE",
    sessions: ["readOnly"],
  };
  // A fourth package, whose presentation declares its labels, each marked at run time.
  const marker = crypto.randomUUID().slice(0, 8);
  const labels = {
    entityName: `Thing ${marker}`,
    entityNamePlural: `Things ${marker}`,
    rowName: `Entry ${marker}`,
    rowNamePlural: `Entries ${marker}`,
    selectAction: `Read ${marker}`,
    generateAction: `Generate ${marker}`,
    analyzeAction: `Analyze ${marker}`,
    vacuumAction: `Compact ${marker}`,
    searchPlaceholder: `Search ${marker}`,
    analyzeGlobalLabel: `Analyze ${marker}`,
    analyzeGlobalTitle: `Not available ${marker}`,
    analyzeGlobalDesc: `Nothing to analyze ${marker}.`,
    vacuumGlobalLabel: `Compact ${marker}`,
    vacuumGlobalTitle: `Not available ${marker}`,
    vacuumGlobalDesc: `Nothing to compact ${marker}.`,
  };
  const labelled = {
    name: "acme-handlers-labelled",
    engine: "acmehandlerslabelled",
    displayName: "Acme Handlers Labelled",
    commitKeyword: "SETTLE",
    presentation: { labels },
  };
  // A fifth and a sixth package, whose dialect rows name request functions: one writes `walk <object> <column count>`,
  // one declines.
  const requesting = {
    name: "acme-handlers-requests",
    engine: "acmehandlersrequests",
    displayName: "Acme Handlers Requests",
    commitKeyword: "SETTLE",
    requests: "walk" as const,
  };
  const scoping = {
    name: "acme-handlers-scoping",
    engine: "acmehandlersscoping",
    displayName: "Acme Handlers Scoping",
    commitKeyword: "SETTLE",
    requests: "scope" as const,
  };
  const declining = {
    name: "acme-handlers-declining",
    engine: "acmehandlersdeclining",
    displayName: "Acme Handlers Declining",
    commitKeyword: "SETTLE",
    requests: "decline" as const,
  };
  // A seventh package, speaking with no dialect the editor language of a bundled engine whose tab type renders in a
  // Monaco language other than SQL, its SQL text kept, for the editor language read from the served catalog.
  const speaking = {
    name: "acme-handlers-speaking",
    engine: "acmehandlersspeaking",
    displayName: "Acme Handlers Speaking",
    commitKeyword: "SETTLE",
    speaksLenderLanguage: true,
  };
  const savedBundled = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
  let scratch: string;
  // Every open of the editor's session through the real factory, by its connection's type.
  const editorOpens: string[] = [];

  before(async () => {
    // The real path, so the lock's read reaches the same step on macOS, whose temporary directory is a link.
    scratch = realpathSync.native(mkdtempSync(path.join(tmpdir(), "libredb-handlers-planted-")));
    writePlantedPackages(scratch, [planted, failing, readOnlyOnly, labelled, requesting, scoping, declining, speaking]);
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = scratch;
    forgetServerCatalog();
    forgetProvidersDirectory();
    assert.equal(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS), true);
  });
  after(async () => {
    await clearProviderCache();
    forgetServerCatalog();
    forgetProvidersDirectory();
    if (savedBundled === undefined) delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    else process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = savedBundled;
    rmSync(scratch, { recursive: true, force: true });
  });

  /** The handlers over the real factory's openers, the editor's open recorded by its connection's type. */
  function realHandlers(registry: ConnectionRegistry = new ConnectionRegistry()) {
    const factory: BackendFactory = {
      getOrCreateEditorSession: (...args) => {
        editorOpens.push(args[0].type);
        return getOrCreateEditorSession(...args);
      },
      getOrCreateMetadataSession,
      getOrCreateProvider,
      getOrCreateMetadataProvider,
      removeProvider,
      clearProviderCache,
      enabledProviderTypes,
      testConnection,
    };
    return createHandlers(factory, RUNTIME, registry);
  }

  /** A connection of the planted engine, or of `type`, its own id, `user` and a password generated at run time. */
  function plantedWire(id: string, type: string = planted.engine, user = "app") {
    return {
      id,
      name: "Planted",
      type,
      host: "acme.example",
      port: 7000,
      user,
      password: crypto.randomUUID(),
      // Absolute: a record with no register row is granted the restrictive file rule, so the extension's own path check
      // applies.
      database: "/srv/planted",
      createdAt: WIRE.createdAt,
    };
  }

  it("the open answer's commit keyword and span facts come from the engine's record", async () => {
    const engine = servedEngineRecord(planted.engine);
    const handlers = realHandlers();
    const { description } = await handlers.openConnection({ connection: plantedWire("p-open"), posture: POSTURE });
    const capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
    assert.deepEqual(description, {
      capabilities: { ...capabilities, supportsQueryCancel: false },
      labels: null,
      editorLanguage: servedEditorLanguageOf(capabilities),
      commitKeyword: planted.commitKeyword,
      // No register row reviewed the grammar its manifest declares.
      spanGrammar: null,
    });
    assert.equal(engine.grants.reviewedGrammar, false);
    assert.ok(engine.statementGrammar);
    // Where a register row reviewed it, the answer is the lexical facts of the record's own grammar.
    const reviewed = { ...engine, grants: { ...engine.grants, reviewedGrammar: true } };
    assert.deepEqual(openAnswerSpanGrammar(reviewed), spanGrammarOf(engine.statementGrammar));

    // Every legacy engine the channel enables answers its record's commit keyword and its grammar's span facts.
    const enabled = channelEnabledEngines(LEGACY_ENGINES);
    for (const type of EXTERNAL_DATABASE_TYPES.filter((id) => enabled.includes(id))) {
      const legacy = backend();
      // An absolute database, so a file-opening engine passes checkLocalFile and reaches the fake factory too.
      const connection = { ...WIRE, type, database: "/srv/orders" };
      // oxlint-disable-next-line no-await-in-loop -- one engine at a time, each on its own fake factory.
      const answered = (await legacy.handlers.openConnection({ connection, posture: POSTURE })).description;
      const record = servedEngineRecord(type);
      assert.equal(answered.commitKeyword, record.client.editor.executionUi.commitKeyword, type);
      assert.deepEqual(answered.spanGrammar, spanGrammarOf(resolveSqlGrammar(type)), type);
    }
  });

  it("a package session that withdrew cancel and stated the blocking claim is described as such at connection/open", async () => {
    const engine = servedEngineRecord(failing.engine);
    const declared = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
    const handlers = realHandlers();
    const blocking = await handlers.openConnection({
      connection: plantedWire("p-host-thread", failing.engine, PLANTED_HOST_THREAD_USER),
      posture: POSTURE,
    });
    const plain = await handlers.openConnection({
      connection: plantedWire("p-not-host-thread", failing.engine),
      posture: POSTURE,
    });
    // The record offers cancel and states no claim; the session the open opened answers its own.
    assert.equal(declared.supportsQueryCancel, true);
    assert.deepEqual(blocking.description.capabilities, {
      ...declared,
      supportsQueryCancel: false,
      blocksServerWhileRunning: true,
    });
    assert.deepEqual(plain.description.capabilities, { ...declared, supportsQueryCancel: true });
    assert.equal(Object.hasOwn(plain.description.capabilities, "blocksServerWhileRunning"), false);
  });

  it("a package engine's open answer carries the labels its presentation declares, and null where it declares none", async () => {
    const handlers = realHandlers();
    const declared = await handlers.openConnection({
      connection: plantedWire("p-labelled", labelled.engine),
      posture: POSTURE,
    });
    assert.deepEqual(declared.description.labels, labels);
    const bare = await handlers.openConnection({ connection: plantedWire("p-bare"), posture: POSTURE });
    assert.equal(bare.description.labels, null);
  });

  it("connection/open and connection/test refuse a package engine's reserved path before its package's open is called", async () => {
    // The planted packages have no register row, so their local file claim reads its restrictive value: granted. The
    // bundled providers directory is the scratch directory, so a path in it is reserved on every platform. The user is
    // the failure cue, so an open the package were called for would answer the package's failure instead.
    const database = path.join(scratch, "acme.db");
    const handlers = realHandlers();
    const calls: [string, () => Promise<unknown>][] = [
      [
        "connection/open",
        () =>
          handlers.openConnection({
            connection: { ...plantedWire("p-reserved-open", failing.engine, PLANTED_FAILURE_CUES.plain), database },
            posture: POSTURE,
          }),
      ],
      [
        "connection/test",
        () =>
          handlers.testConnection({
            connection: { ...plantedWire("p-reserved-test", failing.engine, PLANTED_FAILURE_CUES.plain), database },
            posture: POSTURE,
          }),
      ],
    ];
    for (const [method, call] of calls) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each one's answer is its own.
      await assert.rejects(call(), (failure) => {
        assert.ok(failure instanceof ResponseError, `${method}: expected a ResponseError, got ${String(failure)}`);
        const data = failure.data as BackendErrorData;
        assert.deepEqual(
          { message: failure.message, code: data.code, outcome: data.outcome },
          { message: RESERVED_PROVIDERS_PATH, code: "CONFIG_ERROR", outcome: "not-sent" },
          method,
        );
        return true;
      });
    }
  });

  it("a provider package's engine is opened, its tree read and a statement run through its package session", async () => {
    const handlers = realHandlers();
    const connection = plantedWire("p-run");
    await handlers.openConnection({ connection, posture: POSTURE });
    const containers = await handlers.listContainers({ connectionId: "p-run" }, idle);
    assert.deepEqual(
      containers.map(({ name }) => name),
      [PLANTED_CONTAINER],
    );
    const objects = await handlers.listObjects(
      { connectionId: "p-run", container: [PLANTED_CONTAINER], kind: "item" },
      idle,
    );
    assert.deepEqual(
      objects.map(({ name, kind }) => [name, kind]),
      [["thing", "item"]],
    );
    // No register row grants the engine a reviewed grammar, so the gate asks about every statement: the run carries
    // the token query/target offered.
    const statement = "SELECT 1";
    const target = await handlers.runTarget({
      connectionId: "p-run",
      text: statement,
      selection: { start: 0, end: 0 },
      cursor: 0,
    });
    assert.ok(target.confirmation, "the gate asks about a statement of an engine whose grammar no row reviewed");
    const page = await handlers.runQuery(
      { connectionId: "p-run", queryId: "q-1", statement, confirmation: { token: target.confirmation.token } },
      idle,
    );
    assert.deepEqual(page.rows, [
      { key: "alpha", value: "1" },
      { key: "beta", value: "two" },
    ]);
    // The package offers no console.cancel, as the record's calls state.
    await refused(
      handlers.cancelQuery({ connectionId: "p-run", queryId: "q-1" }, idle),
      400,
      "Query cancellation is not supported for this database type",
      { code: "CANCEL_UNSUPPORTED" },
    );
  });

  it("runQuery answers a package engine's binary, non-finite, 64-bit and instant cells in the form the results view reads", async () => {
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-cells"), posture: POSTURE });
    const target = await handlers.runTarget({
      connectionId: "p-cells",
      text: PLANTED_CELLS_STATEMENT,
      selection: { start: 0, end: 0 },
      cursor: 0,
    });
    assert.ok(target.confirmation, "the gate asks about a statement of an engine whose grammar no row reviewed");
    const page = await handlers.runQuery(
      {
        connectionId: "p-cells",
        queryId: "q-cells",
        statement: PLANTED_CELLS_STATEMENT,
        confirmation: { token: target.confirmation.token },
      },
      idle,
    );
    assert.deepEqual(page.fields, [...PLANTED_CELL_COLUMNS]);
    // The JSON-RPC text the child writes: each cell as a legacy provider's row of the same data is written, a blob as
    // the Buffer's JSON, a non-finite number as its word, a 64-bit integer as its digits and an instant as its ISO text.
    const blob = '{"type":"Buffer","data":[222,173,190,239]}';
    assert.equal(
      JSON.stringify(page.rows),
      `[{"blob":${blob},"nan":"NaN","inf":"Infinity","ninf":"-Infinity","big":"9223372036854775807","at":"${PLANTED_CELL_INSTANT}","doc":{"$":"bytes","v":"3q2+7w=="},"nested":{"a":${blob},"b":["NaN","7"],"c":"${PLANTED_CELL_INSTANT}"}}]`,
    );
  });

  it("query/run refuses a catalog for an engine whose record offers no catalog session, before any open", async () => {
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-catalog"), posture: POSTURE });
    const opensBefore = editorOpens.length;
    await assert.rejects(
      handlers.runQuery({ connectionId: "p-catalog", queryId: "q-2", statement: "SELECT 1", catalog: "billing" }, idle),
      (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.equal(
          error.message,
          "This connection's engine offers no catalog session in this LibreDB Studio, so Studio opened nothing.",
        );
        assert.equal((error.data as BackendErrorData).outcome, "not-sent");
        return true;
      },
    );
    assert.equal(editorOpens.length, opensBefore);
  });

  it("query/run refuses an engine whose execute serves only the read-only session, before any open", async () => {
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-readonly", readOnlyOnly.engine), posture: POSTURE });
    const opensBefore = editorOpens.length;
    await assert.rejects(
      handlers.runQuery({ connectionId: "p-readonly", queryId: "q-3", statement: "SELECT 1" }, idle),
      (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.equal(
          error.message,
          "This connection's engine runs no editor statement in this LibreDB Studio: its provider package's execute serves only the read-only statement session agent mode and MCP read through, so Studio opened nothing.",
        );
        assert.equal((error.data as BackendErrorData).outcome, "not-sent");
        return true;
      },
    );
    assert.equal(editorOpens.length, opensBefore);
  });

  it("query/target and objects/selectStatement read a package engine's capabilities and grammar from its record", async () => {
    const engine = servedEngineRecord(planted.engine);
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-target"), posture: POSTURE });
    const text = "SELECT 1; SELECT 2";
    const target = await handlers.runTarget({
      connectionId: "p-target",
      text,
      selection: { start: 0, end: 0 },
      cursor: text.length,
    });
    assert.ok(engine.statementGrammar);
    const capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
    const { statement, range } = runTarget({
      text,
      selection: { start: 0, end: 0 },
      cursor: text.length,
      editorLanguage: servedEditorLanguageOf(capabilities),
      statementTerminator: capabilities.statementTerminator,
      grammar: engine.statementGrammar,
    });
    assert.deepEqual({ statement: target.statement, range: target.range }, { statement, range });
    const object = { path: [PLANTED_CONTAINER, "thing"], name: "thing", kind: "item" };
    let expected: unknown;
    try {
      expected = {
        statement: generateTableQuery(object.path, engine, capabilities, undefined, { readRanges: undefined }),
      };
    } catch (error) {
      expected = (error as Error).message;
    }
    const answered = await handlers
      .selectStatement({ connectionId: "p-target", object }, idle)
      .catch((error: unknown) => (error as Error).message);
    assert.deepEqual(answered, expected);
  });

  it("the open description and the run target read a package tab type's editor language from the served catalog, not from Studio's bundled table", async () => {
    // Studio's bundled table renders the speaking engine's tab type in its lender's Monaco language, which is not SQL.
    // Every record stating that tab type is a frozen copy rendering it in SQL under SQL's accent, which a catalog states
    // once per Monaco id, installed over the admitted catalog as the masking case installs its copy, so an answer read
    // from the served records differs from the bundled table's; the admitted catalog is put back after.
    const admitted = Object.freeze({ engines: servedEngines(), unavailable: unavailableEngines() });
    const { tabType } = servedEngineRecord(speaking.engine).client.editor;
    const sqlAccent = [...admitted.engines.values()].find(({ client }) => client.editor.tabEditor.monacoId === "sql")
      ?.client.editor.language.accent;
    assert.ok(sqlAccent);
    const engines = new Map(admitted.engines);
    for (const [id, record] of admitted.engines) {
      if (record.client.editor.tabType !== tabType) continue;
      engines.set(
        id,
        Object.freeze({
          ...record,
          client: Object.freeze({
            ...record.client,
            editor: Object.freeze({
              ...record.client.editor,
              tabEditor: Object.freeze({ ...record.client.editor.tabEditor, monacoId: "sql" as const }),
              language: Object.freeze({ ...record.client.editor.language, accent: sqlAccent }),
            }),
          }),
        }),
      );
    }
    forgetServerCatalog();
    installServerCatalog(Object.freeze({ engines, unavailable: admitted.unavailable }));
    try {
      const engine = servedEngineRecord(speaking.engine);
      // Control: the admitted record renders the tab type in a Monaco language other than SQL.
      assert.notEqual(admitted.engines.get(speaking.engine)?.client.editor.tabEditor.monacoId, "sql");
      const handlers = realHandlers();
      const { description } = await handlers.openConnection({
        connection: plantedWire("p-speaking", speaking.engine),
        posture: POSTURE,
      });
      assert.equal(description.editorLanguage, engine.client.editor.tabEditor.monacoId);

      const text = "SELECT 1; SELECT 2";
      const target = await handlers.runTarget({
        connectionId: "p-speaking",
        text,
        selection: { start: 0, end: 0 },
        cursor: text.length,
      });
      assert.ok(engine.statementGrammar);
      const capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
      const { statement, range } = runTarget({
        text,
        selection: { start: 0, end: 0 },
        cursor: text.length,
        // The record's Monaco id, which the open's answer was held to above.
        editorLanguage: description.editorLanguage,
        statementTerminator: capabilities.statementTerminator,
        grammar: engine.statementGrammar,
      });
      assert.equal(statement, "SELECT 2");
      assert.deepEqual({ statement: target.statement, range: target.range }, { statement, range });
    } finally {
      forgetServerCatalog();
      installServerCatalog(admitted);
    }
  });

  it("objects/selectStatement writes the request a package engine's request function wrote, and answers its decline as a 422 refusal", async () => {
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-requests", requesting.engine), posture: POSTURE });
    await handlers.openConnection({ connection: plantedWire("p-declining", declining.engine), posture: POSTURE });
    const object = { path: [PLANTED_CONTAINER, "thing"], name: "thing", kind: "item" };
    assert.deepEqual(await handlers.selectStatement({ connectionId: "p-requests", object }, idle), {
      statement: "walk thing 0",
    });
    await assert.rejects(handlers.selectStatement({ connectionId: "p-declining", object }, idle), (failure) => {
      assert.ok(failure instanceof ResponseError, `expected a ResponseError, got ${String(failure)}`);
      // As POST /api/db/objects/request answers it: a refusal the user reads, not a failure of the generator.
      assert.equal(failure.code, 422);
      assert.equal(failure.message, PACKAGE_REQUEST_DECLINED_SENTENCE);
      assert.deepEqual(failure.data, { code: "REQUEST_DECLINED" });
      return true;
    });
  });

  it("objects/selectStatement hands a package's request function the object's path and no columns", async () => {
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-columns", requesting.engine), posture: POSTURE });
    // The backend holds no columns for the object, so the function is handed the path and an empty list: its count, 0.
    const object = { path: [PLANTED_CONTAINER, "columned"], name: "columned", kind: "item" };
    assert.deepEqual(await handlers.selectStatement({ connectionId: "p-columns", object }, idle), {
      statement: "walk columned 0",
    });
  });

  it("a package engine's tree click is written with the object's readable pieces and the connection's read-only mode", async () => {
    // A read-only connection opens only on an engine whose record holds the mode enforced: the record of the scoping
    // engine is a frozen copy granting it, installed over the admitted catalog as the masking case installs its copy,
    // and the admitted catalog is put back after.
    const admitted = Object.freeze({ engines: servedEngines(), unavailable: unavailableEngines() });
    const engines = new Map(admitted.engines);
    const record = servedEngineRecord(scoping.engine);
    engines.set(
      scoping.engine,
      Object.freeze({ ...record, grants: Object.freeze({ ...record.grants, readOnlyEnforced: true }) }),
    );
    forgetServerCatalog();
    installServerCatalog(Object.freeze({ engines, unavailable: admitted.unavailable }));
    try {
      const handlers = realHandlers();
      const marker = crypto.randomUUID();
      await handlers.openConnection({ connection: plantedWire("p-scope", scoping.engine), posture: POSTURE });
      await handlers.openConnection({
        connection: { ...plantedWire("p-scope-read-only", scoping.engine), readOnly: true },
        posture: POSTURE,
      });
      const readRanges = [
        { key: `${marker}/a` },
        { prefix: `${marker}/b/` },
        { start: `${marker}/c`, end: `${marker}/d` },
      ];
      const object = { path: [PLANTED_CONTAINER, marker], name: marker, kind: "item" };
      const scopeOf = async (connectionId: string, sent: Record<string, unknown>) =>
        JSON.parse((await handlers.selectStatement({ connectionId, object: sent }, idle)).statement) as unknown;

      assert.deepEqual(await scopeOf("p-scope-read-only", { ...object, readRanges }), {
        namesKey: false,
        readRanges,
        readOnly: true,
      });
      assert.deepEqual(await scopeOf("p-scope", { ...object, readRanges: [] }), {
        namesKey: false,
        readRanges: [],
        readOnly: false,
      });
      // An object the tree listed no pieces for hands no such member: every piece of it is readable.
      assert.deepEqual(await scopeOf("p-scope", object), { namesKey: false, readOnly: false });
    } finally {
      forgetServerCatalog();
      installServerCatalog(admitted);
    }
  });

  it("an object whose readRanges is no list of pieces is refused as invalid params", async () => {
    const handlers = realHandlers();
    const marker = crypto.randomUUID();
    await handlers.openConnection({ connection: plantedWire("p-scope-refused", scoping.engine), posture: POSTURE });
    const object = { path: [PLANTED_CONTAINER, marker], name: marker, kind: "item" };
    for (const readRanges of [{ key: marker }, [{ key: marker, note: "x" }], [{ start: marker }], [marker]]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each refusal is its own object's.
      await assert.rejects(
        handlers.selectStatement({ connectionId: "p-scope-refused", object: { ...object, readRanges } }, idle),
        (failure) => {
          assert.ok(failure instanceof ResponseError, `expected a ResponseError, got ${String(failure)}`);
          assert.equal(failure.code, -32602);
          assert.match(failure.message, /^object\.readRanges /);
          return true;
        },
      );
    }
  });

  /** What the query route answers for a package's failure of `call` whose words no register row grants. */
  function routeSentence(call: string, code: string): string {
    return `The provider package's ${call} failed (${code}); the server's log holds its words.`;
  }

  /**
   * Asserts `call` rejects with the answer the routes give a package's failure (`packageFailureAnswer`): `message`,
   * the data's `code` and `outcome`, none of the package's own words, and one log line naming the package's `logged`
   * call.
   */
  async function packageAnswer(
    call: () => Promise<unknown>,
    expected: { message: string; code: string; outcome?: "not-sent" },
    logged: string,
  ): Promise<void> {
    const lines: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      await assert.rejects(call(), (failure) => {
        assert.ok(failure instanceof ResponseError, `expected a ResponseError, got ${String(failure)}`);
        const data = failure.data as BackendErrorData;
        assert.deepEqual(
          { message: failure.message, code: data.code, ...(data.outcome === "not-sent" && { outcome: data.outcome }) },
          expected,
        );
        assert.equal(JSON.stringify(failure.toJson()).includes(PLANTED_FAILURE_WORDS), false);
        return true;
      });
    } finally {
      console.error = error;
    }
    assert.equal(
      lines.filter((line) => line.includes(`A provider package's ${logged} failed`)).length,
      1,
      lines.join("\n"),
    );
  }

  it("every call's open answers a package's open failure as the routes do: its kind's class or a connection error, not-sent, in Studio's sentence, logged once", async () => {
    const cases = [
      { cue: PLANTED_FAILURE_CUES.kind, code: "AUTH_ERROR", sentence: routeSentence("open", "AUTH_ERROR") },
      { cue: PLANTED_FAILURE_CUES.plain, code: "CONNECTION_ERROR", sentence: routeSentence("open", "INTERNAL_ERROR") },
    ];
    for (const { cue, code, sentence } of cases) {
      const expected = { message: sentence, code, outcome: "not-sent" as const };
      const connection = plantedWire(`f-open-${cue}`, failing.engine, cue);
      // The record stored as a past open stored it, so each call after connection/open reaches its own open.
      const registry = new ConnectionRegistry();
      registry.set({
        connection: { ...connection, createdAt: new Date(connection.createdAt) } as never,
        posture: POSTURE,
      });
      const handlers = realHandlers(registry);
      const connectionId = connection.id;
      const calls: (() => Promise<unknown>)[] = [
        () => handlers.openConnection({ connection, posture: POSTURE }),
        () => handlers.listContainers({ connectionId }, idle),
        () => handlers.countObjects({ connectionId, container: [PLANTED_CONTAINER] }, idle),
        () => handlers.listObjects({ connectionId, container: [PLANTED_CONTAINER], kind: "item" }, idle),
        () => handlers.describeObject({ connectionId, path: [PLANTED_CONTAINER, "thing"], kind: "item" }, idle),
        () => handlers.runQuery({ connectionId, queryId: "q-open", statement: "SELECT 1" }, idle),
        () => handlers.cancelQuery({ connectionId, queryId: "q-open" }, idle),
        () =>
          handlers.selectStatement(
            { connectionId, object: { path: [PLANTED_CONTAINER, "thing"], name: "thing", kind: "item" } },
            idle,
          ),
        () => handlers.runTarget({ connectionId, text: "SELECT 1", selection: { start: 0, end: 0 }, cursor: 0 }),
      ];
      for (const call of calls) {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each one's log line is its own.
        await packageAnswer(call, expected, "open");
      }
    }
  });

  it("query/run, query/cancel and the tree calls answer a package's failure as the routes do, in Studio's sentence where no row grants its words, logged once", async () => {
    const handlers = realHandlers();
    const connectionId = "f-calls";
    await handlers.openConnection({ connection: plantedWire(connectionId, failing.engine), posture: POSTURE });
    for (const [cue, code] of [
      [PLANTED_FAILURE_CUES.kind, "QUERY_ERROR"],
      [PLANTED_FAILURE_CUES.plain, "INTERNAL_ERROR"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each one's log line is its own.
      await packageAnswer(
        () => handlers.runQuery({ connectionId, queryId: "q-run", statement: cue }, idle),
        { message: routeSentence("execute", code), code },
        "execute",
      );
    }
    for (const [cue, code] of [
      [PLANTED_FAILURE_CUES.kind, "CONNECTION_ERROR"],
      [PLANTED_FAILURE_CUES.plain, "INTERNAL_ERROR"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each one's log line is its own.
      await packageAnswer(
        () => handlers.cancelQuery({ connectionId, queryId: cue }, idle),
        { message: routeSentence("cancel", code), code },
        "cancel",
      );
    }
    for (const [cue, code] of [
      [PLANTED_FAILURE_CUES.kind, "PERMISSION_DENIED"],
      [PLANTED_FAILURE_CUES.plain, "INTERNAL_ERROR"],
    ] as const) {
      const reads: (() => Promise<unknown>)[] = [
        () => handlers.listContainers({ connectionId, parent: [cue] }, idle),
        () => handlers.countObjects({ connectionId, container: [cue] }, idle),
        () => handlers.listObjects({ connectionId, container: [cue], kind: "item" }, idle),
        () => handlers.describeObject({ connectionId, path: [cue, "thing"], kind: "item" }, idle),
      ];
      for (const read of reads) {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each one's log line is its own.
        await packageAnswer(read, { message: routeSentence("tree read", code), code }, "tree read");
      }
    }
  });
});
