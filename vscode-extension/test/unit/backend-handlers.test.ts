import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { databaseErrorBody, internalErrorBody, TIMEOUT_SENTENCE } from "@/lib/api/error-body";
import { EXECUTE_SLACK_MS, runEditorQuery } from "@/lib/api/editor-query";
import { entryConsoleTarget } from "@/lib/api/session-target";
import { openDeadlineSentence } from "@/lib/db/connect-budget";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  CONFIRMATION_FIELD_MESSAGE,
  CONFIRMATION_REQUIRED_MESSAGE,
  CONFIRMATION_TYPED_MESSAGE,
} from "@/lib/api/run-confirmation";
import { INVALID_RUN_CONFIRMATION_SETTING } from "@/lib/config/run-confirmation";
import { consoleTextOverLimit, rowTextByteLimit } from "@/lib/db/statement-language-row";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { PROVIDER_TEXT_WITHHELD, providerTextScrub, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import {
  declaredSessionModel,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
  servedEngines,
  type ServerCatalog,
  servedPackage,
  unavailableEngines,
} from "@/lib/db/server-catalog";
import { type TypeIdRefusal, typeIdRefusal } from "@/lib/db/type-id";
import { generateTableQuery } from "@/lib/query-generators";
import { PACKAGE_REQUEST_DECLINED_SENTENCE } from "@/lib/provider-host/dialect-requests";
import { spanGrammarOf } from "@/lib/sql/spans";
import { runTarget } from "@/lib/sql/run-target";
import { TYPED_NAME_MISSING_REFUSAL } from "@/lib/editor/statement-analysis";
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
} from "@/lib/db/errors";
import {
  clearProviderCache,
  enabledProviderTypes,
  findCachedCatalogEntries,
  getOrCreateCatalogSession,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateServerSession,
  removeProvider,
} from "@/lib/db/factory";
import { testConnection } from "@/lib/api/test-connection";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { admitBundledProvidersAtBoot } from "@/lib/provider-host/boot";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { RESERVED_PROVIDERS_PATH } from "@/lib/db/provider-files";
import { servedEditorLanguageOf } from "@/lib/catalog/served-editor-language";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { engineCatalog } from "../../src/backend/engine-catalog";
import {
  type BackendFactory,
  type BackendHandlers,
  createHandlers,
  invalidParams,
  nodeMeetsFloor,
  openAnswerSpanGrammar,
  refusal,
  registerHandlers,
  RUN_CONFIRMATION_USER,
  RUN_ROUTE,
  TEST_ROUTE,
  toResponseError,
} from "../../src/backend/handlers";
import { ConnectionRegistry } from "../../src/backend/registry";
import {
  type BackendErrorData,
  EXIT_NOTIFICATION,
  METHODS,
  type QueryPage,
  type RunTargetResult,
} from "../../src/protocol";
import { TEST_PASSWORD } from "../fakes/credentials";
import { committedPackageCatalog, opensFile, PACKAGE_ENGINE, plantedPackageCatalog } from "../fakes/package-catalog";
import {
  PLANTED_CELL_COLUMNS,
  PLANTED_CELL_INSTANT,
  PLANTED_CELLS_STATEMENT,
  PLANTED_CONTAINER,
  PLANTED_FAILURE_CUES,
  PLANTED_HOST_THREAD_USER,
  PLANTED_FAILURE_WORDS,
  PLANTED_ROWS,
  type PlantedHooks,
  setPlantedHooks,
  writePlantedPackages,
} from "../fakes/planted-package";

/**
 * The engine a connection of `WIRE` opens: LibreDB, whose record is the one its provider package's committed manifest
 * composes (`WIRE_CATALOG`). The cases below read only the record; this file's fake factory opens no session
 * (`opensNoSession`).
 */
const WIRE_TYPE = "libredb";

/** The served catalog holding `WIRE`'s record: LibreDB's provider package, composed from its committed manifest. */
const WIRE_CATALOG = committedPackageCatalog("provider-libredb");

/** `catalog` with `WIRE`'s record beside its own, where it holds none of `WIRE`'s engine. */
function withWireRecord(catalog: ServerCatalog): ServerCatalog {
  if (catalog.engines.has(WIRE_TYPE)) return catalog;
  const engines = new Map(catalog.engines);
  const record = WIRE_CATALOG.engines.get(WIRE_TYPE);
  if (record === undefined) throw new Error("LibreDB's provider package composes no record of its engine.");
  engines.set(WIRE_TYPE, record);
  return Object.freeze({ ...catalog, engines });
}

/** Installs `catalog` with `WIRE`'s record in place of the catalog the enclosing block installed. */
function replaceServerCatalog(catalog: ServerCatalog): void {
  forgetServerCatalog();
  installServerCatalog(withWireRecord(catalog));
}

/**
 * Installs `WIRE_CATALOG` before each case of the enclosing block and forgets it after each, so a case that installs a
 * catalog of its own and forgets it leaves the next case `WIRE`'s record: the unit leg is one Mocha process, where a
 * hook at a file's top level would be a root hook of every file.
 */
function servesWireEngine(): void {
  beforeEach(() => replaceServerCatalog(WIRE_CATALOG));
  afterEach(forgetServerCatalog);
}

const WIRE = {
  id: "c1",
  name: "Orders",
  type: WIRE_TYPE,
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
 * Refuses a session or provider open of this file's fake factory: no case here opens one. The cases that opened a
 * legacy provider session through it (the object reads, query/run and its confirmation gate, objects/selectStatement,
 * query/target, query/cancel, the open answers and the credential scrub of each call) were deleted when LibreDB, the last
 * legacy engine, moved into its provider package (#3182), since a provider session is now built only for a legacy
 * record, which no served catalog holds. They are restated in the nested describes of "a provider package's engine"
 * below, on a planted provider package's session opened through the real factory and host core, with the cases whose
 * subject was the legacy provider itself left deleted, each with a sentence where it stood.
 */
function opensNoSession(method: string): never {
  throw new Error(`This file's fake factory opens no session: ${method} was called.`);
}

function fakeFactory(over: Partial<BackendFactory> = {}) {
  const calls: unknown[][] = [];
  const factory: BackendFactory = {
    getOrCreateEditorSession: async () => opensNoSession("getOrCreateEditorSession"),
    getOrCreateMetadataSession: async () => opensNoSession("getOrCreateMetadataSession"),
    getOrCreateServerSession: async () => opensNoSession("getOrCreateServerSession"),
    getOrCreateCatalogSession: async () => opensNoSession("getOrCreateCatalogSession"),
    findCachedCatalogEntries: () => [],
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
function backend(over: Partial<BackendFactory> = {}) {
  const { factory, calls } = fakeFactory(over);
  const registry = new ConnectionRegistry();
  return { handlers: createHandlers(factory, RUNTIME, registry), factory, calls, registry };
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

/** A token that counts the listeners registered on it and those still live, its source for cancelling it. */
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
    const { factory } = fakeFactory({ enabledProviderTypes: () => null });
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
  servesWireEngine();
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
    replaceServerCatalog(plantedPackageCatalog(opensFile));
    try {
      const { handlers, calls } = backend({ enabledProviderTypes: () => [PACKAGE_ENGINE] });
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
    replaceServerCatalog(plantedPackageCatalog(opensFile));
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
      const { handlers } = backend({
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
        WIRE_TYPE,
      );
      const { handlers } = backend({ testConnection: () => Promise.reject(late) });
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
  it("refuses a file-opening connection the extension does not open, before any factory call, and stores nothing", async () => {
    replaceServerCatalog(plantedPackageCatalog(opensFile));
    try {
      const { handlers, calls, registry } = backend({ enabledProviderTypes: () => [PACKAGE_ENGINE] });
      const relative = { ...FILE_WIRE, database: "app.db" };
      await assert.rejects(handlers.openConnection({ connection: relative, posture: POSTURE }), /absolute path/);
      assert.deepEqual(calls, []);
      assert.equal(registry.get(FILE_WIRE.id), undefined);
    } finally {
      forgetServerCatalog();
    }
  });
});

describe("connection/close", () => {
  it("refuses a connectionId that is not a non-empty string", async () => {
    await refused(
      backend().handlers.closeConnection({ connectionId: 3 }),
      -32602,
      "connectionId must be a non-empty string",
    );
  });
});

const RUN = { connectionId: "c1", queryId: "q-1", statement: "SELECT n FROM t", limit: 2, offset: 0 };
const idle = new CancellationTokenSource().token;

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

/** The target's answer with its offer's token and expiry checked for shape and replaced by `ASKED`'s words. */
function shaped(answer: RunTargetResult): RunTargetResult {
  const offer = answer.confirmation;
  assert.ok(offer !== null, "expected an offer");
  assert.equal(typeof offer.token, "string");
  assert.ok(offer.token.length > 0);
  assert.equal(new Date(offer.expiresAt).toISOString(), offer.expiresAt);
  return { ...answer, confirmation: { ...offer, token: ASKED.token, expiresAt: ASKED.expiresAt } };
}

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
    const { handlers } = backend({ enabledProviderTypes: () => null });
    assert.deepEqual(handlers.listEngines({}), engineCatalog(servedEngines(), null));
  });

  it("answers the engines of the catalog installed in its process", () => {
    replaceServerCatalog(plantedPackageCatalog());
    try {
      const { handlers } = backend({ enabledProviderTypes: () => null });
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

  it("a pasted text of an engine with a named reader is read by its package", () => {
    const secret = crypto.randomUUID();
    const handed: unknown[][] = [];
    installServerCatalog(
      plantedPackageCatalog(
        (engine) => {
          engine.connection.connectionString = {
            accepted: true,
            dialogOffersUri: false,
            scheme: null,
            urlTls: null,
            paste: { reader: "pasteReader", catchAll: false, formats: ["acmeform://"], claims: ["acmeform://"] },
            seedCheck: null,
          };
        },
        null,
        {
          pasteReader: (...args: never[]) => {
            handed.push(args);
            return {
              outcome: "read",
              fields: { host: "db.example", port: "7001", password: secret },
              notices: [`The password ${secret} was applied.`],
              cautions: ["The proxy parameter was not applied."],
            };
          },
        },
      ),
    );
    try {
      const { handlers, calls } = backend();
      // The text is read in this process by the package's reader, handed the paste trimmed with its scheme
      // lower-cased, and a sentence quoting a secret field's value is withheld, as the web's route withholds it.
      assert.deepEqual(
        JSON.parse(JSON.stringify(handlers.parsePastedConnection({ text: " ACMEFORM://db.example " }))),
        {
          parsed: {
            type: PACKAGE_ENGINE,
            host: "db.example",
            port: "7001",
            password: secret,
            notice: PROVIDER_TEXT_WITHHELD,
            cautions: ["The proxy parameter was not applied."],
          },
          label: "Acme Form",
        },
      );
      assert.deepEqual(handed, [["acmeform://db.example"]]);
      // A claimed text over the bound is refused before the package is called, and an unclaimed one reads nothing.
      assert.deepEqual(handlers.parsePastedConnection({ text: `acmeform://${"x".repeat(16_384)}` }), {
        parsed: { type: PACKAGE_ENGINE, refusal: "The pasted text is larger than 16 KiB, the most Studio reads." },
        label: "Acme Form",
      });
      assert.deepEqual(handlers.parsePastedConnection({ text: "other://db.example" }), { parsed: null, label: null });
      assert.equal(handed.length, 1);
      assert.deepEqual(calls, []);
    } finally {
      forgetServerCatalog();
    }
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
    const bare = toResponseError(new QueryError("syntax error", WIRE_TYPE));
    assert.deepEqual(Object.keys(bare.data ?? {}), ["code", "kind", "outcome"]);
    const timeout = toResponseError(new TimeoutError("Query timeout after 60000ms", WIRE_TYPE, 60000));
    assert.deepEqual(timeout.data, { code: "TIMEOUT_ERROR", retryable: true, kind: "timeout", outcome: "unknown" });
  });

  it("puts a database error's kind and outcome beside its code", async () => {
    const lost = toResponseError(new ConnectionError("Connection terminated unexpectedly", WIRE_TYPE));
    assert.deepEqual(lost.data, {
      code: "CONNECTION_ERROR",
      retryable: true,
      kind: "connection",
      outcome: "unknown",
    });
    const failed = await connectPhase(() =>
      Promise.reject(new ConnectionError("connect ECONNREFUSED", WIRE_TYPE)),
    ).catch((error: unknown) => error);
    assert.deepEqual(toResponseError(failed).data, {
      code: "CONNECTION_ERROR",
      retryable: true,
      kind: "connection",
      outcome: "not-sent",
    });
    assert.deepEqual(toResponseError(new RefusedBeforeSendError("refused before sending", WIRE_TYPE)).data, {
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
    const missing = new QueryError('relation "orders" does not exist', WIRE_TYPE);
    missing.sqlstate = "42P01";
    assert.equal(Object.hasOwn(toResponseError(missing).data ?? {}, "sqlState"), false);
  });
});

describe("toResponseError with the connection's scrub", () => {
  const password = crypto.randomUUID();
  const scrub = providerTextScrub({ ...REVIVED, password }, "any");

  it("a withheld error keeps its status, code, kind, outcome and retryable, and its message is the withheld sentence", async () => {
    const failed = await connectPhase(() =>
      Promise.reject(new ConnectionError(`could not connect as ${password}`, WIRE_TYPE)),
    ).catch((error: unknown) => error);
    const clean = await connectPhase(() => Promise.reject(new ConnectionError("could not connect", WIRE_TYPE))).catch(
      (error: unknown) => error,
    );
    const withheld = toResponseError(failed, scrub);
    const answered = toResponseError(clean, scrub);
    assert.equal(withheld.code, answered.code);
    assert.deepEqual(withheld.data, answered.data);
    assert.equal(withheld.message, withheldErrorMessage("ConnectionError"));

    const detailed = toResponseError(
      new QueryError("syntax error", WIRE_TYPE, "SELECT 1", 4, `near ${password}`),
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
      new AuthenticationError("denied", WIRE_TYPE, { fixStatement: `ALTER ROLE x PASSWORD '${password}'` }),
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
    const missing = new QueryError('relation "orders" does not exist', WIRE_TYPE);
    missing.sqlstate = "42P01";
    const answered = toResponseError(missing, scrub);
    assert.equal(answered.code, 400);
    assert.deepEqual(answered.data, { code: "QUERY_ERROR", kind: "query", outcome: "unknown", sqlState: "42P01" });
    assert.deepEqual(Object.keys(answered.data ?? {}), ["code", "kind", "outcome", "sqlState"]);
  });

  it("a withheld error's data carries no SQLSTATE", () => {
    const missing = new QueryError(`relation "orders" does not exist for ${password}`, WIRE_TYPE);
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
    const error = new QueryError("syntax error", WIRE_TYPE, "SELECT 1", 4, "near SELEC");
    const scrubbed = toResponseError(error, scrub);
    const plain = toResponseError(error);
    assert.equal(scrubbed.code, plain.code);
    assert.equal(scrubbed.message, plain.message);
    assert.deepEqual(scrubbed.data, plain.data);
  });
});

describe("provider errors that hold the connection's credential", () => {
  servesWireEngine();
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

  it("connection/test answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
    const { handlers } = backend({
      testConnection: async () => {
        throw new ConnectionError(`password authentication failed for ${password}`, WIRE_TYPE);
      },
    });
    await withheldAnswer(
      handlers.testConnection({ connection: wire, posture: POSTURE }),
      new ConnectionError("password authentication failed", WIRE_TYPE),
    );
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
    const { host, calls } = await initialized({}, fakeFactory({ enabledProviderTypes: () => null }));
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
        new QueryCancelledError("The query was cancelled.", WIRE_TYPE),
        499,
        "The query was cancelled.",
        { code: "QUERY_CANCELLED", kind: "cancelled", outcome: "unknown" },
      ],
      [
        new QueryError('syntax error at or near "FORM"', WIRE_TYPE, undefined, 10, "near FORM"),
        400,
        'syntax error at or near "FORM"',
        { code: "QUERY_ERROR", details: { position: 10, detail: "near FORM" }, kind: "query", outcome: "unknown" },
      ],
      [
        new QueryError("syntax error", WIRE_TYPE),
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
        new AuthenticationError('password authentication failed for user "app"', WIRE_TYPE, {
          fixStatement: "ALTER ROLE app LOGIN;",
        }),
        401,
        'password authentication failed for user "app"',
        { code: "AUTH_ERROR", fixStatement: "ALTER ROLE app LOGIN;", kind: "authentication", outcome: "unknown" },
      ],
      [
        new PermissionDeniedError("permission denied for table orders", WIRE_TYPE),
        403,
        "permission denied for table orders",
        { code: "PERMISSION_DENIED", kind: "permission", outcome: "unknown" },
      ],
      [
        new TimeoutError("Query timeout after 60000ms", WIRE_TYPE, 60000),
        504,
        TIMEOUT_SENTENCE,
        { code: "TIMEOUT_ERROR", retryable: true, kind: "timeout", outcome: "unknown" },
      ],
      [
        new ConnectionError("connect ECONNREFUSED 127.0.0.1:5432", WIRE_TYPE),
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
        new DatabaseError("The driver failed", WIRE_TYPE),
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
          token.onCancellationRequested(() => reject(new QueryCancelledError("The query was cancelled.", WIRE_TYPE)));
        }),
    });
    const source = new CancellationTokenSource();
    const answer = host.sendRequest(METHODS.runQuery, RUN, source.token);
    await settled();
    source.cancel();
    await assert.rejects(answer, (error) => error instanceof ResponseError && error.code === 499);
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
  // A seventh package, whose every call is a hook a case sets (`setPlantedHooks`), offering cancel, endScope and the
  // tree: the session the restated cases of the deleted fake legacy provider run on.
  const hooked = {
    name: "acme-handlers-hooked",
    engine: "acmehandlershooked",
    displayName: "Acme Handlers Hooked",
    commitKeyword: "SETTLE",
    hooked: true as const,
  };
  // An eighth package, whose engine states a json dialect and keeps its SQL text, for the non-SQL editor language.
  const speaking = {
    name: "acme-handlers-json",
    engine: "acmehandlersjson",
    displayName: "Acme Handlers Json",
    commitKeyword: "SETTLE",
    speaksJson: true as const,
  };
  const savedBundled = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
  let scratch: string;
  // Every open of the editor's session through the real factory, by its connection's type.
  const editorOpens: string[] = [];

  before(async () => {
    // The real path, so the lock's read reaches the same step on macOS, whose temporary directory is a link.
    scratch = realpathSync.native(mkdtempSync(path.join(tmpdir(), "libredb-handlers-planted-")));
    writePlantedPackages(scratch, [
      planted,
      failing,
      readOnlyOnly,
      labelled,
      requesting,
      scoping,
      declining,
      hooked,
      speaking,
    ]);
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = scratch;
    forgetServerCatalog();
    forgetProvidersDirectory();
    assert.equal(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS), true);
    hooks();
  });
  afterEach(() => {
    hooks();
    hookCalls.length = 0;
  });
  after(async () => {
    // The cached hooked sessions close through their close hook, so the hooks go only after the cache is cleared.
    await clearProviderCache();
    setPlantedHooks(hooked.engine, undefined);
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
      getOrCreateServerSession,
      getOrCreateCatalogSession,
      findCachedCatalogEntries,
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

  /** Every call of the hooked package's default hooks, `[hook, ...args]`, cleared after each case. */
  const hookCalls: unknown[][] = [];
  // The number of opens the hooked package answered, which numbers each open's handle.
  let hookedOpens = 0;

  /** The columns a hooked execute answers by default, as the unhooked planted entry answers them. */
  const HOOKED_COLUMNS = [{ name: "key" }, { name: "value", type: "text" }];

  /** A result source answering `PLANTED_ROWS` under `HOOKED_COLUMNS`, as the unhooked planted entry's does. */
  function rowsSource() {
    let at = 0;
    return {
      columns: HOOKED_COLUMNS,
      next: async (limit: { maxRows: number }) => {
        const batch = PLANTED_ROWS.slice(at, at + limit.maxRows);
        at += batch.length;
        return { rows: batch, done: at >= PLANTED_ROWS.length };
      },
      close: async () => undefined,
    };
  }

  /** What the unhooked planted entry's tree answers `request` with. */
  function treeAnswer(request: { action: string; container?: string[]; path?: string[] }): unknown {
    switch (request.action) {
      case "containers":
        return {
          containers: [{ path: [PLANTED_CONTAINER], name: PLANTED_CONTAINER, level: 0, isSessionDefault: true }],
        };
      case "count":
        return { counts: { item: { count: 1 } } };
      case "list":
        return { objects: [{ path: [...(request.container ?? []), "thing"], name: "thing", kind: "item" }] };
      case "describe":
        return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };
      default:
        return { details: [] };
    }
  }

  /**
   * The hooked package's default hooks, each recording its call in `hookCalls`: an open answers a handle numbered by
   * open order with the connection's user, an execute two rows, a cancel that the run was not cancelled, an endScope no
   * open transaction, and the tree as the unhooked planted entry answers it.
   */
  const DEFAULT_HOOKS: PlantedHooks = {
    open: async (ctx: { connection: { user?: string } }) => {
      hookCalls.push(["open", ctx]);
      hookedOpens += 1;
      return { handle: { session: hookedOpens, user: ctx.connection.user } };
    },
    close: async (...args: unknown[]) => void hookCalls.push(["close", ...args]),
    health: async (...args: unknown[]) => {
      hookCalls.push(["health", ...args]);
      return {};
    },
    execute: async (...args: unknown[]) => {
      hookCalls.push(["execute", ...args]);
      return { results: [rowsSource()], warnings: [], executionTimeMs: 1, pageApplied: false };
    },
    cancel: async (...args: unknown[]) => {
      hookCalls.push(["cancel", ...args]);
      return { cancelled: false };
    },
    endScope: async (...args: unknown[]) => {
      hookCalls.push(["endScope", ...args]);
      return { openTransaction: "none" };
    },
    tree: async (handle: unknown, request: { action: string }) => {
      hookCalls.push(["tree", handle, request]);
      return treeAnswer(request);
    },
  };

  /** Sets the hooked package's hooks: the defaults, with `over` merged over them. */
  function hooks(over: PlantedHooks = {}): void {
    setPlantedHooks(hooked.engine, { ...DEFAULT_HOOKS, ...over });
  }

  /** How many statements the hooked package's execute was handed: "ran nothing" is none. */
  const executed = () => hookCalls.filter(([hook]) => hook === "execute").length;

  /** A frozen copy of `engineId`'s admitted record changed by `edit`, in a catalog over the admitted one. */
  function catalogWithCopy(engineId: string, edit: (record: EngineRecord) => EngineRecord): ServerCatalog {
    const engines = new Map(servedEngines());
    engines.set(engineId, Object.freeze(edit(servedEngineRecord(engineId))));
    return Object.freeze({ engines, unavailable: unavailableEngines() });
  }

  /**
   * Runs `body` with `engineId`'s record replaced by a frozen copy `edit` changed (its grants, its statement language
   * row, its connect budget), installed over the catalog served when it is called, and puts that catalog back after.
   * A case under a copy opens connection ids of its own, so no session cached under another record serves it.
   */
  async function withRecord<T>(
    engineId: string,
    edit: (record: EngineRecord) => EngineRecord,
    body: () => Promise<T>,
  ): Promise<T> {
    const served = Object.freeze({ engines: servedEngines(), unavailable: unavailableEngines() });
    const copied = catalogWithCopy(engineId, edit);
    forgetServerCatalog();
    installServerCatalog(copied);
    try {
      return await body();
    } finally {
      forgetServerCatalog();
      installServerCatalog(served);
    }
  }

  /** `withRecord` for every case of the enclosing describe: the copy is installed before each and put back after. */
  function servesRecord(engineId: string, edit: (record: EngineRecord) => EngineRecord): void {
    let served: ServerCatalog | undefined;
    beforeEach(() => {
      served = Object.freeze({ engines: servedEngines(), unavailable: unavailableEngines() });
      const copied = catalogWithCopy(engineId, edit);
      forgetServerCatalog();
      installServerCatalog(copied);
    });
    afterEach(() => {
      if (served === undefined) throw new Error("servesRecord's afterEach ran with no catalog saved by its beforeEach");
      forgetServerCatalog();
      installServerCatalog(served);
      served = undefined;
    });
  }

  /** `record` with `grants` merged over its own. */
  const granting = (grants: Partial<EngineRecord["grants"]>) => (record: EngineRecord) => ({
    ...record,
    grants: Object.freeze({ ...record.grants, ...grants }),
  });

  /**
   * The handlers over the real factory, every factory call recorded as `[method, ...args]` in `calls`, with `over`
   * replacing one opener (a gated or held one, or one that captures its wait): "before resolving a provider" is
   * `calls` not growing.
   */
  function recordedHandlers({
    registry = new ConnectionRegistry(),
    over = {},
  }: {
    registry?: ConnectionRegistry;
    over?: Partial<BackendFactory>;
  } = {}) {
    const calls: unknown[][] = [];
    const real: BackendFactory = {
      getOrCreateEditorSession,
      getOrCreateMetadataSession,
      getOrCreateServerSession,
      getOrCreateCatalogSession,
      findCachedCatalogEntries,
      removeProvider,
      clearProviderCache,
      enabledProviderTypes,
      testConnection,
      ...over,
    };
    const factory = Object.fromEntries(
      Object.entries(real).map(([method, call]) => [
        method,
        (...args: unknown[]) => {
          calls.push([method, ...args]);
          return (call as (...args: unknown[]) => unknown)(...args);
        },
      ]),
    ) as unknown as BackendFactory;
    return { handlers: createHandlers(factory, RUNTIME, registry), calls, registry };
  }

  /** The methods of `calls` that open or remove a session, the enabled set an open's file rule reads left out. */
  const sessionMethods = (calls: unknown[][]) =>
    calls.map(([method]) => method).filter((method) => method !== "enabledProviderTypes");

  /** A promise and the function that settles it, for a hook that must wait or tell the case it was reached. */
  function deferred(): { promise: Promise<void>; settle: () => void } {
    let settle: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  }

  /** Settles when `signal` aborts. */
  const abortOf = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });

  /** An open hook that records its call, settles `reached`, and connects only when `release` settles. */
  const hangingOpen =
    (reached: () => void, release: Promise<void>) =>
    async (ctx: { connection: { user?: string }; signal: AbortSignal }) => {
      hookCalls.push(["open", ctx]);
      reached();
      await Promise.race([abortOf(ctx.signal), release]);
      throw providerError("connection", { message: "The open was stopped." });
    };

  /** The 428's data: its code and its offer. */
  async function asked(call: Promise<unknown>, message = CONFIRMATION_REQUIRED_MESSAGE) {
    let data: BackendErrorData | undefined;
    await assert.rejects(call, (error) => {
      assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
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

  it("the open answer's commit keyword and span facts come from the engine's record", async () => {
    const engine = servedEngineRecord(planted.engine);
    const handlers = realHandlers();
    const { description } = await handlers.openConnection({ connection: plantedWire("p-open"), posture: POSTURE });
    const capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
    assert.deepEqual(description, {
      capabilities: { ...capabilities, supportsQueryCancel: false },
      labels: null,
      editorLanguage: servedEditorLanguageOf(engine),
      commitKeyword: planted.commitKeyword,
      // No register row reviewed the grammar its manifest declares.
      spanGrammar: null,
    });
    assert.equal(engine.grants.reviewedGrammar, false);
    assert.ok(engine.statementGrammar);
    // Where a register row reviewed it, the answer is the lexical facts of the record's own grammar.
    const reviewed = { ...engine, grants: { ...engine.grants, reviewedGrammar: true } };
    assert.deepEqual(openAnswerSpanGrammar(reviewed), spanGrammarOf(engine.statementGrammar));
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

  it("query/run refuses a catalog on a connection that runs every request in its own database, before any open", async () => {
    const handlers = realHandlers();
    await handlers.openConnection({ connection: plantedWire("p-catalog"), posture: POSTURE });
    const opensBefore = editorOpens.length;
    await assert.rejects(
      handlers.runQuery({ connectionId: "p-catalog", queryId: "q-2", statement: "SELECT 1", catalog: "billing" }, idle),
      (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.equal(
          error.message,
          'This acmehandlersplanted connection runs every request in its own database and cannot run one in "billing"',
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
      editorLanguage: servedEditorLanguageOf(engine),
      statementTerminator: capabilities.statementTerminator,
      grammar: engine.statementGrammar,
    });
    assert.deepEqual({ statement: target.statement, range: target.range }, { statement, range });
    const object = { path: [PLANTED_CONTAINER, "thing"], name: "thing", kind: "item" };
    let expected: unknown;
    try {
      expected = {
        statement: generateTableQuery(object.path, engine, capabilities, undefined),
      };
    } catch (error) {
      expected = (error as Error).message;
    }
    const answered = await handlers
      .selectStatement({ connectionId: "p-target", object }, idle)
      .catch((error: unknown) => (error as Error).message);
    assert.deepEqual(answered, expected);
  });

  // The editor language read from the served catalog for a package speaking a bundled engine's non-SQL tab type left:
  // MongoDB's move took the last bundled engine rendering a tab type other than SQL with no dialect (backlog PP383).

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

  describe("the confirmation gate on query/run (FND-5 6e)", () => {
    // A copy of the hooked engine's record whose grants say a row reviewed its grammar, so the gate reads a read as a
    // read and asks only about a write, as it does for a shipped engine with a register row.
    servesRecord(hooked.engine, granting({ reviewedGrammar: true }));
    const READ = "SELECT 1";
    const WRITE = "DELETE FROM t";
    const run = (connectionId: string, statement: string = READ) => ({ ...RUN, connectionId, statement });

    /** The handlers after an open of a hooked connection of `id`, or of `connection`, with the hook calls cleared. */
    async function openedOn(id: string, connection: object = plantedWire(id, hooked.engine)) {
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection, posture: POSTURE });
      hookCalls.length = 0;
      return made;
    }

    /** The token query/target mints for `statement` on `connectionId`, read off its offer. */
    async function tokenFor(
      handlers: BackendHandlers,
      statement: string,
      connectionId: string,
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

    it("answers a write sent with ask 428 with a token, and asks the provider to run nothing", async () => {
      const { handlers, calls } = await openedOn("g-ask");
      const before = calls.length;
      const offer = await asked(handlers.runQuery({ ...run("g-ask", WRITE), confirmation: "ask" }, idle));
      assert.deepEqual({ ...offer, token: "<token>", expiresAt: "<expiry>" }, ASKED);
      assert.equal(calls.length, before, "no provider is resolved for a request the gate answers");
      assert.equal(executed(), 0);
    });

    it("runs a write sent with no field in advisory, marked unconfirmed with one warning, and asks in required", async () => {
      const { handlers } = await openedOn("g-advisory");
      const lines: string[] = [];
      const warn = console.warn;
      console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
      let page: QueryPage;
      try {
        page = await handlers.runQuery(run("g-advisory", WRITE), idle);
      } finally {
        console.warn = warn;
      }
      assert.equal(page.confirmation, "unconfirmed");
      assert.equal(executed(), 1);
      assert.equal(RUN_ROUTE, "vscode/query/run");
      assert.equal(RUN_CONFIRMATION_USER, "vscode-extension");
      assert.equal(lines.length, 1);
      assert.equal(
        lines[0]?.endsWith(
          `{route=vscode/query/run, type=${hooked.engine}, user=vscode-extension} A statement that needs a confirmation ran without one`,
        ),
        true,
        lines[0],
      );
      assert.equal("confirmation" in (await handlers.runQuery(run("g-advisory"), idle)), false, "a read is not marked");

      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      hookCalls.length = 0;
      await asked(handlers.runQuery(run("g-advisory", WRITE), idle));
      assert.equal(executed(), 0);
    });

    it("runs a write once with the token query/target minted for it, and refuses the same token again", async () => {
      const { handlers } = await openedOn("g-once");
      const token = await tokenFor(handlers, WRITE, "g-once");
      const page = await handlers.runQuery({ ...run("g-once", WRITE), confirmation: { token } }, idle);
      assert.equal("confirmation" in page, false);
      assert.equal(executed(), 1);
      await invalid(
        handlers.runQuery({ ...run("g-once", WRITE), confirmation: { token } }, idle),
        "this confirmation has already been used",
      );
      assert.equal(executed(), 1);
    });

    it("refuses a token another child, another statement, another connection or another catalog was minted for, and a fabricated one", async () => {
      const connection = plantedWire("g-refuse", hooked.engine);
      const { handlers } = await openedOn("g-refuse", connection);
      // A token is bound to the connection's fingerprint, not its id, so the second connection is another server.
      await handlers.openConnection({
        connection: { ...plantedWire("g-refuse-2", hooked.engine), host: "acme-2.example" },
        posture: POSTURE,
      });
      // Another createHandlers is another child: its own issuer, drawn once and held in its memory.
      const other = recordedHandlers();
      await other.handlers.openConnection({ connection, posture: POSTURE });
      hookCalls.length = 0;
      const write = run("g-refuse", WRITE);

      const fromAnotherChild = await tokenFor(other.handlers, WRITE, "g-refuse");
      await invalid(
        handlers.runQuery({ ...write, confirmation: { token: fromAnotherChild } }, idle),
        "this confirmation could not be verified",
      );

      const forAnotherStatement = await tokenFor(handlers, "DELETE FROM u", "g-refuse");
      await invalid(
        handlers.runQuery({ ...write, confirmation: { token: forAnotherStatement } }, idle),
        "this confirmation was issued for another statement",
      );

      const onAnotherConnection = await tokenFor(handlers, WRITE, "g-refuse-2");
      await invalid(
        handlers.runQuery({ ...write, confirmation: { token: onAnotherConnection } }, idle),
        "this confirmation was issued for another connection",
      );

      // No package record offers a catalog session, so query/run refuses any catalog before the gate; query/target
      // hands its catalog to the gate, so a token it minted in a catalog is bound to it, and a run with none refuses it.
      const inAnotherCatalog = await tokenFor(handlers, WRITE, "g-refuse", "sales");
      await invalid(
        handlers.runQuery({ ...write, confirmation: { token: inAnotherCatalog } }, idle),
        "this confirmation was issued for another connection",
      );

      await invalid(
        handlers.runQuery({ ...write, confirmation: { token: crypto.randomUUID() } }, idle),
        "this confirmation could not be verified",
      );
      assert.equal(executed(), 0);
    });

    it("asks for a production connection's name whatever the request sends, and runs only with it", async () => {
      const name = crypto.randomUUID();
      const { handlers } = await openedOn("g-production", {
        ...plantedWire("g-production", hooked.engine),
        name,
        environment: "production",
      });
      const write = run("g-production", WRITE);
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
      const token = await tokenFor(handlers, WRITE, "g-production");
      const again = await asked(
        handlers.runQuery({ ...write, confirmation: { token } }, idle),
        CONFIRMATION_TYPED_MESSAGE,
      );
      assert.notEqual(again.token, token);
      await invalid(
        handlers.runQuery({ ...write, confirmation: { token, typed: crypto.randomUUID() } }, idle),
        "the typed confirmation does not match what this statement asks to be typed",
      );
      assert.equal(executed(), 0);
      // The first token was spent by neither refusal.
      await handlers.runQuery({ ...write, confirmation: { token, typed: name } }, idle);
      assert.equal(executed(), 1);
      await handlers.runQuery({ ...run("g-production"), confirmation: "ask" }, idle);
      assert.equal(executed(), 2);
    });

    it("classifies a page read like any run", async () => {
      const { handlers } = await openedOn("g-page");
      await asked(handlers.runQuery({ ...run("g-page", WRITE), offset: 2, confirmation: "ask" }, idle));
      assert.equal(executed(), 0);
    });

    it("refuses a malformed field with the route's sentence and no data, and runs nothing", async () => {
      const { handlers } = await openedOn("g-malformed");
      for (const confirmation of [{ token: 1 }, "yes"]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
        await refused(
          handlers.runQuery({ ...run("g-malformed"), confirmation }, idle),
          400,
          CONFIRMATION_FIELD_MESSAGE,
        );
      }
      assert.equal(executed(), 0);
    });

    it("refuses an unreadable run confirmation setting by name, and runs nothing", async () => {
      const { handlers } = await openedOn("g-setting");
      process.env.LIBREDB_RUN_CONFIRMATION = "strict";
      await assert.rejects(
        handlers.runQuery(run("g-setting"), idle),
        (error) => error instanceof DatabaseConfigError && error.message === INVALID_RUN_CONFIRMATION_SETTING,
      );
      assert.equal(executed(), 0);
    });

    it("keeps a refusal of the bounds or the text bound whatever confirmation holds", async () => {
      const bound = 64;
      // A frozen statement language row that reads no operation and states a console text bound of `bound` UTF-8 bytes.
      const row: DestructiveVocabulary = Object.freeze({
        operations: Object.freeze(new Set<string>()),
        read: () => [],
        decidesAlone: false,
        maxTextBytes: bound,
      });
      await withRecord(
        hooked.engine,
        (record) => ({ ...record, statementLanguageRow: row }),
        async () => {
          assert.equal(rowTextByteLimit(servedEngineRecord(hooked.engine).statementLanguageRow), bound);
          const { handlers, calls } = await openedOn("g-bounds");
          const before = calls.length;
          await refused(
            handlers.runQuery({ ...run("g-bounds", WRITE), limit: -1, confirmation: "yes" }, idle),
            -32602,
            "options.limit must be a non-negative integer",
          );
          const text = "x".repeat(bound + 1);
          const sentence = consoleTextOverLimit(text, bound);
          assert.ok(sentence !== undefined);
          await refused(
            handlers.runQuery({ ...run("g-bounds", text), confirmation: { token: 1 } }, idle),
            413,
            sentence,
            { code: "TEXT_TOO_LARGE" },
          );
          assert.equal(calls.length, before);
          assert.equal(executed(), 0);
        },
      );
    });
  });

  describe("query/target", () => {
    // A copy of the hooked engine's record whose grants say a row reviewed its grammar, as the gate's cases run under,
    // so the gate offers a confirmation only for a write.
    servesRecord(hooked.engine, granting({ reviewedGrammar: true }));
    const TEXT = "select 1;\nselect 2;";
    const NONE = { start: 0, end: 0 };
    const target = (
      handlers: BackendHandlers,
      connectionId: string,
      text: string,
      cursor: number,
      selection: unknown = NONE,
    ) => handlers.runTarget({ connectionId, text, selection, cursor });

    /** The handlers after an open of a connection of `id` on the hooked engine, or of `connection`. */
    async function on(id: string, connection: object = plantedWire(id, hooked.engine)) {
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection, posture: POSTURE });
      return made;
    }

    /** A frozen statement language row that asks about the operations of `asks`, read by `read`, and states `more`. */
    function rowOf(
      asks: string[],
      read: (text: string) => string[],
      more: Partial<DestructiveVocabulary> = {},
    ): DestructiveVocabulary {
      return Object.freeze({
        operations: Object.freeze(new Set(asks)),
        read,
        decidesAlone: false,
        ...more,
      });
    }

    /**
     * The RangeError runTarget itself throws for these offsets under the hooked engine's grammar, so the test holds its
     * sentence, not a copy.
     */
    function rangeSentence(text: string, selection: { start: number; end: number }, cursor: number): string {
      const grammar = servedEngineRecord(hooked.engine).statementGrammar;
      assert.ok(grammar !== null);
      try {
        runTarget({ text, selection, cursor, editorLanguage: "sql", statementTerminator: undefined, grammar });
      } catch (error) {
        assert.ok(error instanceof RangeError);
        return error.message;
      }
      assert.fail("runTarget accepted the offsets");
    }

    it("answers the cursor's statement, without its terminator, and where it sits", async () => {
      const { handlers } = await on("t-cursor");
      const first = { statement: "select 1", range: { start: 0, end: 8 }, confirmation: null };
      const second = { statement: "select 2", range: { start: 10, end: 18 }, confirmation: null };
      assert.deepEqual(await target(handlers, "t-cursor", TEXT, 3), first);
      // At the end of the first statement, and on the newline after its terminator, the first is the one before.
      assert.deepEqual(await target(handlers, "t-cursor", TEXT, 8), first);
      assert.deepEqual(await target(handlers, "t-cursor", TEXT, 9), first);
      // Offset 10 is where the second statement starts.
      assert.deepEqual(await target(handlers, "t-cursor", TEXT, 10), second);
      assert.deepEqual(await target(handlers, "t-cursor", TEXT, 19), second);
    });

    it("answers a non-blank selection as written, and falls back to the cursor on a blank one", async () => {
      const { handlers } = await on("t-selection");
      assert.deepEqual(await target(handlers, "t-selection", TEXT, 0, { start: 10, end: 18 }), {
        statement: "select 2",
        range: { start: 10, end: 18 },
        confirmation: null,
      });
      const spaced = "select 1;\n   \nselect 2;";
      assert.deepEqual(await target(handlers, "t-selection", spaced, 3, { start: 10, end: 13 }), {
        statement: "select 1",
        range: { start: 0, end: 8 },
        confirmation: null,
      });
    });

    it("answers an empty statement with no range for a text that holds no code", async () => {
      const { handlers } = await on("t-empty");
      assert.deepEqual(await target(handlers, "t-empty", "-- only a note\n/* and this */", 0), {
        statement: "",
        confirmation: null,
      });
      assert.deepEqual(await target(handlers, "t-empty", "", 0), { statement: "", confirmation: null });
    });

    it("answers the whole text with no range in an editor language other than sql, whatever the cursor", async () => {
      // The engine that speaks json keeps its SQL text, so its record holds a grammar; its copy's grants say a row
      // reviewed it, so the gate reads the text and asks nothing of a read.
      await withRecord(speaking.engine, granting({ reviewedGrammar: true }), async () => {
        const { handlers } = await on("t-json", plantedWire("t-json", speaking.engine));
        const text = "get user:1 and more";
        assert.deepEqual(await target(handlers, "t-json", text, 0), { statement: text, confirmation: null });
        assert.deepEqual(await target(handlers, "t-json", text, 12), { statement: text, confirmation: null });
      });
    });

    it("offers a confirmation for a target the gate asks about, and only that one", async () => {
      const { handlers } = await on("t-asks");
      const text = "select 1;\ndelete from t;";
      assert.deepEqual(await target(handlers, "t-asks", text, 3), {
        statement: "select 1",
        range: { start: 0, end: 8 },
        confirmation: null,
      });
      assert.deepEqual(shaped(await target(handlers, "t-asks", text, 12)), {
        statement: "delete from t",
        range: { start: 10, end: 23 },
        confirmation: ASKED,
      });
    });

    it("offers a confirmation for a selection that holds a write behind a read, which the gate splits as the runner does", async () => {
      const { handlers } = await on("t-behind");
      assert.deepEqual(shaped(await target(handlers, "t-behind", "select 1; drop table t", 0, { start: 0, end: 22 })), {
        statement: "select 1; drop table t",
        range: { start: 0, end: 22 },
        confirmation: ASKED,
      });
    });

    it("offers an unreadable run as unreadable", async () => {
      const { handlers } = await on("t-unreadable");
      const text = "SELECT E'\\'; DELETE FROM t";
      const answer = shaped(await target(handlers, "t-unreadable", text, 0, { start: 0, end: text.length }));
      assert.deepEqual(answer.confirmation, { ...ASKED, unreadable: true });
    });

    it("asks for a production connection's name on a write, and nothing on a read", async () => {
      const name = crypto.randomUUID();
      const { handlers } = await on("t-production", {
        ...plantedWire("t-production", hooked.engine),
        name,
        environment: "production",
      });
      assert.deepEqual(shaped(await target(handlers, "t-production", "DELETE FROM t", 0)).confirmation, {
        ...ASKED,
        typedConfirmation: { type: "connection-name", expected: name, targets: [] },
      });
      assert.equal((await target(handlers, "t-production", "SELECT 1", 0)).confirmation, null);
    });

    it("asks for the row's text on a statement its engine's row asks typed text of, off production", async () => {
      // The copy's statement language row asks about one operation, `wipe`, and asks for a text before
      // `wipe-lease <id>`; the hooked engine's grammar reads the text as no write, so the row's ask is the whole answer.
      const lease = crypto.randomUUID();
      const revoke = `wipe-lease ${lease}`;
      const row = rowOf(["wipe"], (text) => (text.startsWith("wipe") ? ["wipe"] : []), {
        typedConfirmation: (text: string) => (text === revoke ? { type: "text" as const, text: lease } : undefined),
      });
      await withRecord(
        hooked.engine,
        (record) => ({ ...record, statementLanguageRow: row }),
        async () => {
          const { handlers } = await on("t-typed", {
            ...plantedWire("t-typed", hooked.engine),
            environment: "development",
          });
          assert.deepEqual(shaped(await target(handlers, "t-typed", revoke, 0)).confirmation, {
            ...ASKED,
            typedConfirmation: { type: "text", expected: lease },
          });
        },
      );
    });

    it("refuses a write on a nameless production connection with the route's sentence and no data", async () => {
      const { handlers } = await on("t-nameless", {
        ...plantedWire("t-nameless", hooked.engine),
        name: "",
        environment: "production",
      });
      await refused(target(handlers, "t-nameless", "DELETE FROM t", 0), 400, TYPED_NAME_MISSING_REFUSAL);
    });

    it("refuses a catalog that is present and not a non-empty string", async () => {
      const { handlers } = await on("t-catalog");
      for (const catalog of ["", 3]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
        await refused(
          handlers.runTarget({ connectionId: "t-catalog", text: TEXT, selection: NONE, cursor: 0, catalog }),
          -32602,
          "catalog must be a non-empty string",
        );
      }
    });

    it("refuses an unreadable run confirmation setting by name", async () => {
      const { handlers } = await on("t-setting");
      process.env.LIBREDB_RUN_CONFIRMATION = "strict";
      await assert.rejects(
        target(handlers, "t-setting", "select 1", 0),
        (error) => error instanceof DatabaseConfigError && error.message === INVALID_RUN_CONFIRMATION_SETTING,
      );
    });

    it("offers a confirmation for a non-SQL target by its engine's own vocabulary", async () => {
      // A copy of the json engine's record grants that its text is not SQL and that its row decides alone, and carries
      // a row that asks about one operation, so the ask read is the row's.
      const row = rowOf(["detach delete"], (text) => (text.includes("DETACH DELETE") ? ["detach delete"] : []), {
        decidesAlone: true,
      });
      await withRecord(
        speaking.engine,
        (record) => ({
          ...granting({ readsSqlText: false, decidesAlone: true })(record),
          statementLanguageRow: row,
        }),
        async () => {
          const { handlers } = await on("t-vocabulary", plantedWire("t-vocabulary", speaking.engine));
          const drop = "MATCH (n) DETACH DELETE n";
          assert.deepEqual(shaped(await target(handlers, "t-vocabulary", drop, 0)), {
            statement: drop,
            confirmation: ASKED,
          });
          const find = "MATCH (n) RETURN n";
          assert.deepEqual(await target(handlers, "t-vocabulary", find, 0), { statement: find, confirmation: null });
        },
      );
    });

    it("offers a confirmation for a statement a row's claim would spare when Studio's review record does not list the claim", async () => {
      // The copy's row decides alone and reads no operation, so it would spare the DROP; its grants do not grant that
      // claim, so the DROP is read under the reviewed grammar and asks.
      const row = rowOf([], () => [], { decidesAlone: true });
      await withRecord(
        hooked.engine,
        (record) => ({ ...granting({ decidesAlone: false })(record), statementLanguageRow: row }),
        async () => {
          const { handlers } = await on("t-unlisted");
          const drop = "DROP TABLE t";
          assert.deepEqual(shaped(await target(handlers, "t-unlisted", drop, 0)), {
            statement: drop,
            range: { start: 0, end: drop.length },
            confirmation: ASKED,
          });
        },
      );
    });

    it("answers runTarget's RangeError as InvalidParams with its sentence", async () => {
      const { handlers } = await on("t-range");
      const offsets = [
        [{ start: 5, end: 2 }, 0],
        [{ start: 0, end: 99 }, 0],
        [NONE, 99],
      ] as const;
      await Promise.all(
        offsets.map(([selection, cursor]) =>
          refused(target(handlers, "t-range", TEXT, cursor, selection), -32602, rangeSentence(TEXT, selection, cursor)),
        ),
      );
    });

    it("refuses params it cannot read, naming the field, before resolving a provider", async () => {
      const { handlers, calls } = await on("t-params");
      const before = calls.length;
      await refused(
        target(handlers, "t-params", TEXT, 0, { start: 0.5, end: 1 }),
        -32602,
        "selection.start must be an integer",
      );
      await refused(
        target(handlers, "t-params", TEXT, 0, { start: 0, end: "1" }),
        -32602,
        "selection.end must be an integer",
      );
      await refused(target(handlers, "t-params", TEXT, 0, "0,1"), -32602, "selection must be an object");
      await refused(
        handlers.runTarget({ connectionId: "t-params", text: TEXT, selection: NONE, cursor: "3" }),
        -32602,
        "cursor must be an integer",
      );
      await refused(
        handlers.runTarget({ connectionId: "t-params", text: 7, selection: NONE, cursor: 0 }),
        -32602,
        "text must be a string",
      );
      await refused(handlers.runTarget({ text: TEXT }), -32602, "connectionId must be a non-empty string");
      assert.equal(calls.length, before);
    });

    it("refuses a connection this backend has not opened", async () => {
      const { handlers, calls } = await on("t-opened");
      const before = calls.length;
      await refused(
        handlers.runTarget({ connectionId: "t-never", text: TEXT, selection: NONE, cursor: 0 }),
        404,
        'No connection with id "t-never" is open in this LibreDB backend.',
        { code: "CONNECTION_NOT_OPEN" },
      );
      assert.equal(calls.length, before);
    });

    // A package's failure on query/target's open is answered by "every call's open answers a package's open failure as
    // the routes do", among whose calls runTarget is, so the old case of a provider's error answered with the
    // connection's scrub is not restated here.
  });

  describe("registerHandlers over a package session", () => {
    // A copy of the hooked engine's record whose grants say a row grants the package its own words, scrubbed, so a
    // package's SQLSTATE and words reach the client where the scrub leaves them.
    servesRecord(hooked.engine, granting({ ownWords: "scrubbed" }));

    const open: MessageConnection[] = [];
    afterEach(() => {
      for (const connection of open.splice(0)) connection.dispose();
    });

    /** A host connected to the recorded real handlers registered on a child connection, after an initialize. */
    async function initialized() {
      const { host, child } = pair();
      registerHandlers(child, recordedHandlers().handlers, () => undefined, Promise.resolve(true));
      child.listen();
      host.listen();
      open.push(host, child);
      await host.sendRequest(METHODS.initialize, { protocolVersion: 5 });
      return host;
    }

    it("a provider error's SQLSTATE reaches the client in data.sqlState", async () => {
      hooks({
        tree: async () => {
          throw providerError("query", { message: 'relation "app" does not exist', sqlState: "42P01" });
        },
      });
      const host = await initialized();
      await host.sendRequest(METHODS.openConnection, {
        connection: plantedWire("w-sqlstate", hooked.engine),
        posture: POSTURE,
      });
      assert.deepEqual(await answeredError(host, METHODS.listContainers, { connectionId: "w-sqlstate" }), {
        code: 400,
        message: 'relation "app" does not exist',
        data: { code: "QUERY_ERROR", kind: "query", outcome: "unknown", sqlState: "42P01" },
      });
    });

    it("writes no line holding a secret it was sent", async () => {
      const connection = plantedWire("w-secret", hooked.engine);
      hooks({
        open: async () => {
          throw providerError("authentication", {
            message: `password authentication failed for user "app" with password ${connection.password}`,
          });
        },
      });
      const lines: string[] = [];
      const methods = ["log", "info", "warn", "error"] as const;
      const originals = methods.map((name) => console[name]);
      for (const name of methods) console[name] = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
      const answers: Answered[] = [];
      try {
        const host = await initialized();
        answers.push(await answeredError(host, METHODS.openConnection, { connection, posture: POSTURE }));
        answers.push(await answeredError(host, METHODS.testConnection, { connection, posture: POSTURE }));
      } finally {
        methods.forEach((name, index) => {
          console[name] = originals[index];
        });
      }
      assert.deepEqual(
        answers.map(({ code }) => code),
        [401, 401],
      );
      // The package's open failed on each request, so each logged its line, and the password is in none of them.
      assert.equal(
        lines.filter((line) => line.includes("A provider package's open failed")).length,
        2,
        lines.join("\n"),
      );
      assert.deepEqual(
        lines.filter((line) => line.includes(connection.password)),
        [],
      );
      assert.equal(JSON.stringify(answers).includes(connection.password), false);
    });
  });

  describe("query/run", () => {
    // A copy of the hooked engine's record whose grants say a row reviewed its grammar, so a read runs with no
    // confirmation, as the gate's cases run under.
    servesRecord(hooked.engine, granting({ reviewedGrammar: true }));
    const run = (connectionId: string) => ({ ...RUN, connectionId });

    /** The handlers after an open of a hooked connection of `id`, or of `connection`, with the hook calls cleared. */
    async function openedOn(id: string, connection: object = plantedWire(id, hooked.engine)) {
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection, posture: POSTURE });
      hookCalls.length = 0;
      return made;
    }

    /**
     * The handlers over a registry that holds a hooked connection of `id`, with `fields` over its own, as a past open
     * stored it, so the run reaches its own open, with `over` replacing one opener.
     */
    function storedOn(id: string, fields: object = {}, over: Partial<BackendFactory> = {}) {
      const connection = { ...plantedWire(id, hooked.engine), ...fields };
      const registry = new ConnectionRegistry();
      registry.set({
        connection: { ...connection, createdAt: new Date(connection.createdAt) } as never,
        posture: POSTURE,
      });
      return recordedHandlers({ registry, over });
    }

    /**
     * An execute hook that records its call, settles `reached`, and waits until its call's signal aborts or `release`
     * settles, whichever comes first, then answers no result: an answer after the stop is closed quietly, where a failure
     * would be logged as the stopped statement's.
     */
    const hangingExecute =
      (reached: () => void, release: Promise<void>) =>
      async (handle: unknown, request: unknown, ctx: { signal: AbortSignal }) => {
        hookCalls.push(["execute", handle, request, ctx]);
        reached();
        await Promise.race([abortOf(ctx.signal), release]);
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
      };

    /** The execute requests the hooked package was handed, in order. */
    const executeRequests = () => hookCalls.filter(([hook]) => hook === "execute").map(([, , request]) => request);

    /** Asserts `call` rejects with QUERY_CANCELLED, its data's outcome `outcome`. */
    async function cancelledAs(call: Promise<unknown>, outcome: "unknown" | "not-sent"): Promise<void> {
      await assert.rejects(call, (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.equal(error.message, "The query was cancelled.");
        assert.deepEqual(
          [(error.data as BackendErrorData).code, (error.data as BackendErrorData).outcome],
          ["QUERY_CANCELLED", outcome],
        );
        return true;
      });
    }

    it("answers the query route's body for the same provider outputs (criterion 5)", async () => {
      const { handlers } = await openedOn("r-route");
      const answer = await handlers.runQuery(run("r-route"), idle);
      const body = {
        rows: [
          { key: "alpha", value: "1" },
          { key: "beta", value: "two" },
        ],
        fields: ["key", "value"],
        rowCount: 2,
        executionTime: 1,
        columnTypes: { value: "text" },
        pagination: { limit: 2, offset: 0, hasMore: false, totalReturned: 2, wasLimited: false },
      };
      assert.deepEqual(answer, body);
      // The route's steps over the same cached session the run read, as the query route runs them.
      const connection = plantedWire("r-route", hooked.engine);
      const revived = { ...connection, createdAt: new Date(connection.createdAt) };
      const entry = await getOrCreateEditorSession(revived as never, servedEngineRecord(hooked.engine), POSTURE);
      const route = await runEditorQuery(entryConsoleTarget(entry, revived as never), {
        statement: RUN.statement,
        options: { limit: 2, offset: 0 },
        queryId: "q-route",
        signal: new AbortController().signal,
        route: "test",
        scrub: providerTextScrub(revived as never, "any"),
      });
      assert.deepEqual(route.body, body);
      assert.equal("explainFormat" in answer, false);
      assert.equal("resultSetCount" in answer, false);
    });

    it("hands the package's execute the statement as sent and the run's id", async () => {
      // The legacy provider's query signature took the run's id only from a provider that could cancel; a package's
      // execute is handed it whatever it offers.
      const { handlers } = await openedOn("r-execute");
      await handlers.runQuery(run("r-execute"), idle);
      const [request] = executeRequests() as { statement: string; runId?: string }[];
      assert.equal(executeRequests().length, 1);
      assert.equal(request.statement, RUN.statement);
      assert.equal(request.runId, "q-1");
    });

    it("answers resultSetCount only when the text produced more than one result set", async () => {
      const setsOf = (count: number) => async () => ({
        results: Array.from({ length: count }, () => rowsSource()),
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      });
      hooks({ execute: setsOf(2) });
      const two = await openedOn("r-sets-2");
      assert.equal((await two.handlers.runQuery(run("r-sets-2"), idle)).resultSetCount, 2);
      hooks({ execute: setsOf(1) });
      const one = await openedOn("r-sets-1");
      assert.equal("resultSetCount" in (await one.handlers.runQuery(run("r-sets-1"), idle)), false);
    });

    it("answers a transaction the statement left open as rolled back (D74)", async () => {
      hooks({ endScope: async () => ({ openTransaction: "rolled-back" }) });
      const { handlers } = await openedOn("r-rolled");
      assert.equal((await handlers.runQuery(run("r-rolled"), idle)).openTransaction, "rolled-back");
    });

    it("ends the statement's own scope after the run, and answers an end that fails in the run's place", async () => {
      const ending = await openedOn("r-scope");
      const page = await ending.handlers.runQuery(run("r-scope"), idle);
      assert.equal("openTransaction" in page, false);
      const [request] = executeRequests() as { scope?: string }[];
      assert.equal(typeof request.scope, "string");
      const ends = hookCalls.filter(([hook]) => hook === "endScope");
      assert.deepEqual(
        ends.map(([, , end]) => end),
        [{ scope: request.scope }],
      );
      assert.ok(
        hookCalls.findIndex(([hook]) => hook === "endScope") > hookCalls.findIndex(([hook]) => hook === "execute"),
      );

      hooks({
        endScope: async () => {
          throw providerError("database", { message: "Could not roll back the transaction this request left open" });
        },
      });
      const failing = await openedOn("r-scope-fails");
      await assert.rejects(failing.handlers.runQuery(run("r-scope-fails"), idle), (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.deepEqual(
          [error.message, (error.data as BackendErrorData).code],
          [routeSentence("execute", "DATABASE_ERROR"), "DATABASE_ERROR"],
        );
        return true;
      });
    });

    it("refuses params it cannot read, naming the field, before resolving a provider", async () => {
      const { handlers, calls } = await openedOn("r-params");
      const before = calls.length;
      const params = run("r-params");
      await refused(
        handlers.runQuery({ ...params, limit: -1 }, idle),
        -32602,
        "options.limit must be a non-negative integer",
      );
      await refused(
        handlers.runQuery({ ...params, offset: 1.5 }, idle),
        -32602,
        "options.offset must be a non-negative integer",
      );
      await refused(handlers.runQuery({ ...params, queryId: "" }, idle), -32602, "queryId must be a non-empty string");
      await refused(handlers.runQuery({ ...params, statement: 5 }, idle), -32602, "statement must be a string");
      await refused(handlers.runQuery({ ...params, catalog: "" }, idle), -32602, "catalog must be a non-empty string");
      await refused(
        handlers.runQuery({ ...params, connectionId: 4 }, idle),
        -32602,
        "connectionId must be a non-empty string",
      );
      assert.equal(calls.length, before);
      assert.equal(executed(), 0);
    });

    it("refuses a connection this backend has not opened", async () => {
      const { handlers, calls } = await openedOn("r-opened");
      const before = calls.length;
      await refused(
        handlers.runQuery(run("r-never"), idle),
        404,
        'No connection with id "r-never" is open in this LibreDB backend.',
        { code: "CONNECTION_NOT_OPEN" },
      );
      assert.equal(calls.length, before);
    });

    it("refuses a connection whose statement timeout is not a whole number of milliseconds before resolving a provider", async () => {
      // connection/open refuses the same timeout, so the record is stored as a past open stored it.
      const { handlers, calls } = storedOn("r-timeout", { queryTimeout: "60000" });
      await refused(
        handlers.runQuery(run("r-timeout"), idle),
        -32602,
        "The connection's queryTimeout must be a whole number of milliseconds from 1 to 2147483647.",
      );
      assert.deepEqual(calls, []);
      assert.equal(executed(), 0);
    });

    it("refuses a text over its type's console bound before resolving a provider (TEXT_TOO_LARGE)", async () => {
      const bound = 64;
      // A frozen statement language row that reads no operation and states a console text bound of `bound` UTF-8 bytes.
      const row: DestructiveVocabulary = Object.freeze({
        operations: Object.freeze(new Set<string>()),
        read: () => [],
        decidesAlone: false,
        maxTextBytes: bound,
      });
      await withRecord(
        hooked.engine,
        (record) => ({ ...record, statementLanguageRow: row }),
        async () => {
          assert.equal(rowTextByteLimit(servedEngineRecord(hooked.engine).statementLanguageRow), bound);
          const { handlers, calls } = await openedOn("r-bound");
          const before = calls.length;
          const text = "x".repeat(bound + 1);
          const sentence = consoleTextOverLimit(text, bound);
          assert.ok(sentence !== undefined);
          await refused(handlers.runQuery({ ...run("r-bound"), statement: text }, idle), 413, sentence, {
            code: "TEXT_TOO_LARGE",
          });
          assert.equal(calls.length, before);
          assert.equal(executed(), 0);
        },
      );
    });

    it("cancels the statement on the engine once when the request's token is cancelled", async () => {
      const reached = deferred();
      const release = deferred();
      hooks({
        execute: hangingExecute(reached.settle, release.promise),
        cancel: async (handle: unknown, request: unknown) => {
          hookCalls.push(["cancel", handle, request]);
          return { cancelled: true };
        },
      });
      try {
        const { handlers } = await openedOn("r-cancel");
        const source = new CancellationTokenSource();
        const answer = handlers.runQuery(run("r-cancel"), source.token);
        await reached.promise;
        source.cancel();
        source.cancel();
        // The host answers the run at the cancellation, outcome unknown, and has sent the engine's cancel once by then.
        await cancelledAs(answer, "unknown");
        assert.deepEqual(
          hookCalls.filter(([hook]) => hook === "cancel").map(([, , request]) => request),
          [{ runId: "q-1" }],
        );
      } finally {
        release.settle();
      }
    });

    it("answers a provider error's SQLSTATE in data", async () => {
      hooks({
        execute: async () => {
          throw providerError("query", { message: 'relation "t" does not exist', sqlState: "42P01" });
        },
      });
      // A copy over the reviewed one whose grants also give the package its own words, scrubbed, so its SQLSTATE is
      // carried.
      await withRecord(hooked.engine, granting({ ownWords: "scrubbed" }), async () => {
        const { handlers } = await openedOn("r-sqlstate");
        await assert.rejects(handlers.runQuery(run("r-sqlstate"), idle), (error) => {
          assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
          assert.equal(error.message, 'relation "t" does not exist');
          assert.equal((error.data as BackendErrorData).sqlState, "42P01");
          return true;
        });
      });
    });

    it("query/run opens its provider under the run's own open wait, and a token cancelled while it opens answers QUERY_CANCELLED not-sent", async () => {
      const waits: { signal: AbortSignal }[] = [];
      const reached = deferred();
      const release = deferred();
      hooks({ open: hangingOpen(reached.settle, release.promise) });
      const { handlers } = storedOn(
        "r-wait",
        {},
        {
          getOrCreateEditorSession: (...args) => {
            waits.push(args[3] as { signal: AbortSignal });
            return getOrCreateEditorSession(...args);
          },
        },
      );
      try {
        const source = new CancellationTokenSource();
        const answer = handlers.runQuery(run("r-wait"), source.token);
        await reached.promise;
        assert.equal(waits.length, 1);
        assert.equal(waits[0]?.signal.aborted, false);
        source.cancel();
        await cancelledAs(answer, "not-sent");
        assert.equal(waits[0]?.signal.aborted, true);
        assert.equal(executed(), 0);
      } finally {
        release.settle();
      }
    });

    it("query/run whose open its connect budget ended answers TIMEOUT_ERROR in Studio's sentence naming the budget, not-sent", async () => {
      const budget = 300;
      const release = deferred();
      hooks({ open: hangingOpen(() => undefined, release.promise) });
      try {
        await withRecord(
          hooked.engine,
          (record) => ({ ...record, catalog: Object.freeze({ ...record.catalog, connectBudgetMs: budget }) }),
          async () => {
            const { handlers } = storedOn("r-budget");
            await assert.rejects(handlers.runQuery(run("r-budget"), idle), (error) => {
              assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
              assert.equal(error.message, openDeadlineSentence(budget));
              assert.deepEqual(error.data, {
                code: "TIMEOUT_ERROR",
                retryable: true,
                kind: "studio-timeout-refusal",
                outcome: "not-sent",
              });
              return true;
            });
            assert.equal(executed(), 0);
          },
        );
      } finally {
        release.settle();
      }
    });

    it("starts nothing for a request already cancelled", async () => {
      const { handlers } = await openedOn("r-cancelled");
      const source = new CancellationTokenSource();
      source.cancel();
      // Refused before any call, so nothing reached the database.
      await cancelledAs(handlers.runQuery(run("r-cancelled"), source.token), "not-sent");
      assert.equal(executed(), 0);
    });

    it("logs a cancel the engine refused under the run's route", async () => {
      const reached = deferred();
      const release = deferred();
      const cancelled = deferred();
      hooks({
        execute: hangingExecute(reached.settle, release.promise),
        cancel: async () => {
          cancelled.settle();
          throw new Error("cancel refused");
        },
      });
      const { handlers } = await openedOn("r-refused");
      const source = new CancellationTokenSource();
      const lines: string[] = [];
      const warn = console.warn;
      console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
      try {
        const answer = handlers.runQuery(run("r-refused"), source.token);
        await reached.promise;
        source.cancel();
        await cancelledAs(answer, "unknown");
        await cancelled.promise;
        await settled();
        await settled();
      } finally {
        console.warn = warn;
        release.settle();
      }
      assert.equal(RUN_ROUTE, "vscode/query/run");
      assert.equal(lines.length, 1, lines.join("\n"));
      assert.match(
        lines[0],
        /\{route=vscode\/query\/run, kind=internal, code=INTERNAL_ERROR\} The cancel sent after the request was aborted failed$/,
      );
    });
  });

  describe("query/cancel", () => {
    /** The handlers after an open of a hooked connection of `id`, with the hook calls cleared. */
    async function openedOn(id: string) {
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection: plantedWire(id, hooked.engine), posture: POSTURE });
      hookCalls.length = 0;
      return made;
    }

    /** The cancel requests the hooked package was handed, in order. */
    const cancelRequests = () => hookCalls.filter(([hook]) => hook === "cancel").map(([, , request]) => request);

    /** Asserts `call` rejects with QUERY_CANCELLED, its data's outcome `outcome`. */
    async function cancelledAs(call: Promise<unknown>, outcome: "unknown" | "not-sent"): Promise<void> {
      await assert.rejects(call, (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.equal(error.message, "The query was cancelled.");
        assert.deepEqual(
          [(error.data as BackendErrorData).code, (error.data as BackendErrorData).outcome],
          ["QUERY_CANCELLED", outcome],
        );
        return true;
      });
    }

    it("answers whether the engine stopped the statement", async () => {
      let stopped = true;
      hooks({
        cancel: async (handle: unknown, request: unknown) => {
          hookCalls.push(["cancel", handle, request]);
          return { cancelled: stopped };
        },
      });
      const { handlers, calls } = await openedOn("k-stopped");
      assert.deepEqual(await handlers.cancelQuery({ connectionId: "k-stopped", queryId: "q-7" }, idle), {
        cancelled: true,
      });
      assert.deepEqual(cancelRequests(), [{ runId: "q-7" }]);
      // The cancel is sent on the editor's session of the whole connection, opened under the record's posture and a
      // wait of the cancel's own, and on no catalog session, since the connection serves none.
      const [method, connection, engine, posture, wait] = calls.findLast(
        ([name]) => name === "getOrCreateEditorSession",
      ) as unknown[];
      assert.deepEqual(
        calls.filter(([name]) => name === "getOrCreateCatalogSession" || name === "getOrCreateServerSession"),
        [],
      );
      assert.deepEqual(
        [method, (connection as { id: string }).id, engine, posture],
        ["getOrCreateEditorSession", "k-stopped", servedEngineRecord(hooked.engine), POSTURE],
      );
      assert.ok((wait as { signal: unknown }).signal instanceof AbortSignal);
      stopped = false;
      assert.deepEqual(await handlers.cancelQuery({ connectionId: "k-stopped", queryId: "q-7" }, idle), {
        cancelled: false,
      });
    });

    // A cancel on a server-level connection, which is sent to its catalog sessions too, is a case of "a server-level
    // connection" below.

    it("cancelQuery reaches the package through the host core's cancel call", async () => {
      hooks({
        cancel: async (handle: unknown, request: { runId: string }) => {
          hookCalls.push(["cancel", handle, request]);
          return { cancelled: request.runId === "q-7" };
        },
      });
      const { handlers } = await openedOn("k-core");
      const sent: unknown[] = [];
      const answers = await withHostCore(
        (real) => ({
          ...real,
          cancelCall: (session, request, ctx, ports) => {
            sent.push(request);
            return real.cancelCall(session, request, ctx, ports);
          },
        }),
        async () => [
          await handlers.cancelQuery({ connectionId: "k-core", queryId: "q-7" }, idle),
          await handlers.cancelQuery({ connectionId: "k-core", queryId: "q-8" }, idle),
        ],
      );
      assert.deepEqual(answers, [{ cancelled: true }, { cancelled: false }]);
      assert.deepEqual(sent, [{ runId: "q-7" }, { runId: "q-8" }]);
      assert.deepEqual(cancelRequests(), [{ runId: "q-7" }, { runId: "q-8" }]);
    });

    it("refuses a connection this backend has not opened, and params it cannot read", async () => {
      const { handlers, calls } = await openedOn("k-params");
      const before = calls.length;
      await refused(
        handlers.cancelQuery({ connectionId: "k-never", queryId: "q-7" }, idle),
        404,
        'No connection with id "k-never" is open in this LibreDB backend.',
        { code: "CONNECTION_NOT_OPEN" },
      );
      await refused(
        handlers.cancelQuery({ connectionId: "k-params" }, idle),
        -32602,
        "queryId must be a non-empty string",
      );
      await refused(handlers.cancelQuery({ queryId: "q-7" }, idle), -32602, "connectionId must be a non-empty string");
      assert.equal(calls.length, before);
      assert.deepEqual(cancelRequests(), []);
    });

    it("query/cancel takes its request's cancellation as its caller signal, while the provider opens and while the engine answers", async () => {
      // While the package opens: the cancel stops waiting, answers not-sent and sends no cancel. The record is stored as
      // a past open stored it, so the cancel reaches its own open.
      const opening = deferred();
      const releaseOpen = deferred();
      hooks({ open: hangingOpen(opening.settle, releaseOpen.promise) });
      const connection = plantedWire("k-opening", hooked.engine);
      const registry = new ConnectionRegistry();
      registry.set({
        connection: { ...connection, createdAt: new Date(connection.createdAt) } as never,
        posture: POSTURE,
      });
      const waiting = recordedHandlers({ registry });
      try {
        const whileOpening = new CancellationTokenSource();
        const leftOpening = waiting.handlers.cancelQuery(
          { connectionId: "k-opening", queryId: "q-7" },
          whileOpening.token,
        );
        await opening.promise;
        whileOpening.cancel();
        await cancelledAs(leftOpening, "not-sent");
        assert.deepEqual(cancelRequests(), []);
      } finally {
        releaseOpen.settle();
      }

      // While the engine answers: the cancel stops waiting at once, and the late answer is not logged as a failure.
      hooks();
      const { handlers } = await openedOn("k-answering");
      const answering = deferred();
      const releaseAnswer = deferred();
      hooks({
        cancel: async (handle: unknown, request: unknown, ctx: { signal: AbortSignal }) => {
          hookCalls.push(["cancel", handle, request]);
          answering.settle();
          await Promise.race([abortOf(ctx.signal), releaseAnswer.promise]);
          return { cancelled: true };
        },
      });
      const lines: string[] = [];
      const warn = console.warn;
      const error = console.error;
      console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
      console.error = (...args: unknown[]) => void lines.push(args.join(" "));
      try {
        const whileAnswering = new CancellationTokenSource();
        const leftAnswering = handlers.cancelQuery(
          { connectionId: "k-answering", queryId: "q-7" },
          whileAnswering.token,
        );
        await answering.promise;
        assert.deepEqual(cancelRequests(), [{ runId: "q-7" }]);
        whileAnswering.cancel();
        await cancelledAs(leftAnswering, "unknown");
        releaseAnswer.settle();
        await settled();
        await settled();
        assert.deepEqual(lines, []);
      } finally {
        console.warn = warn;
        console.error = error;
        releaseAnswer.settle();
      }
    });

    it("query/cancel with a token already cancelled sends no cancel", async () => {
      const { handlers } = await openedOn("k-cancelled");
      const source = new CancellationTokenSource();
      source.cancel();
      await cancelledAs(
        handlers.cancelQuery({ connectionId: "k-cancelled", queryId: "q-7" }, source.token),
        "not-sent",
      );
      assert.deepEqual(cancelRequests(), []);
    });
  });

  describe("connection/open", () => {
    /** The connection the factory is handed for `wire`: its fields as sent, its creation time revived. */
    const revived = (wire: { createdAt: string }) => ({ ...wire, createdAt: new Date(wire.createdAt) });

    it("connection/open answers the engine's span grammar from its served record", async () => {
      // A copy whose grants say a row reviewed the grammar its manifest declares, as a shipped engine's register row
      // does, so the open answer carries that grammar's lexical facts.
      await withRecord(hooked.engine, granting({ reviewedGrammar: true }), async () => {
        const { handlers } = recordedHandlers();
        const { description } = await handlers.openConnection({
          connection: plantedWire("o-span", hooked.engine),
          posture: POSTURE,
        });
        const statementGrammar = servedEngineRecord(hooked.engine).statementGrammar;
        assert.ok(statementGrammar);
        assert.notEqual(description.spanGrammar, null);
        assert.deepEqual(description.spanGrammar, spanGrammarOf(statementGrammar));
        assert.deepEqual(JSON.parse(JSON.stringify(description.spanGrammar)), description.spanGrammar);
      });
    });

    // The legacy case "a masking exemption the provider declares that Studio's record does not hold is not in the
    // description" stays deleted: a package's capabilities are composed from its record, so no provider declares one.

    it("the description answers Studio's record of the masking exemption where the provider declares none", async () => {
      // The record of the connection's engine is a frozen copy granting a planted exemption, so the grant read is the
      // record's.
      const exemption = Object.freeze({ column: "^acme_id$", reason: "An opaque id no rule needs to mask." });
      await withRecord(hooked.engine, granting({ maskingExemptColumns: exemption }), async () => {
        const { handlers } = recordedHandlers();
        const { description } = await handlers.openConnection({
          connection: plantedWire("o-masking", hooked.engine),
          posture: POSTURE,
        });
        assert.deepEqual(description.capabilities.maskingExemptColumns, exemption);
      });
    });

    it("answers the editor language of the engine it opened, read from its record", async () => {
      const engine = servedEngineRecord(speaking.engine);
      const capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
      assert.deepEqual([capabilities.queryDialect, capabilities.queryLanguage], [speaking.engine, "json"]);
      const { handlers } = recordedHandlers();
      const { description } = await handlers.openConnection({
        connection: plantedWire("o-language", speaking.engine),
        posture: POSTURE,
      });
      assert.equal(description.editorLanguage, "json");
      assert.equal(description.editorLanguage, servedEditorLanguageOf(engine));
    });

    it("open answers the record's Monaco id for a package engine whose dialect and tab type are its own", async () => {
      // A copy of the hooked engine's record stating a dialect, a tab type and a Monaco id generated here, which no
      // other served record states, so only the record's own tab type answers it.
      const monacoId = `m-${randomUUID()}`;
      const owning = (record: EngineRecord): EngineRecord => ({
        ...record,
        client: {
          ...record.client,
          editor: {
            ...record.client.editor,
            queryDialect: `d-${randomUUID()}`,
            tabType: `t-${randomUUID()}`,
            tabEditor: { ...record.client.editor.tabEditor, monacoId: monacoId as EditorLanguage },
          },
        },
      });
      await withRecord(hooked.engine, owning, async () => {
        const { handlers } = recordedHandlers();
        const { description } = await handlers.openConnection({
          connection: plantedWire("o-own-language", hooked.engine),
          posture: POSTURE,
        });
        assert.equal(description.editorLanguage, monacoId);
      });
    });

    it("opens through the factory with an explicit posture, never an owner or readOnly, and stores the record", async () => {
      const { handlers, calls, registry } = recordedHandlers();
      const wire = plantedWire("o-posture", hooked.engine);
      await handlers.openConnection({ connection: wire, posture: { ...POSTURE, owner: "someone", readOnly: true } });
      // The enabled set the file rule reads, then the editor's session of the connection's record, and nothing else: a
      // package engine's open answer is composed from its record, so no provider is resolved for its declarations.
      assert.deepEqual(calls, [
        ["enabledProviderTypes"],
        ["getOrCreateEditorSession", revived(wire), servedEngineRecord(hooked.engine), POSTURE, undefined],
      ]);
      assert.deepEqual(Object.keys(calls[1][3] as object), ["allowExternalFileAccess"]);
      assert.deepEqual(registry.get("o-posture"), { connection: revived(wire), posture: POSTURE });
    });

    it("removes the old provider first only when the stored record differs", async () => {
      const { handlers, calls } = recordedHandlers();
      const wire = plantedWire("o-edited", hooked.engine);
      await handlers.openConnection({ connection: wire, posture: POSTURE });
      await handlers.openConnection({ connection: wire, posture: POSTURE });
      assert.deepEqual(sessionMethods(calls), ["getOrCreateEditorSession", "getOrCreateEditorSession"]);
      assert.deepEqual(
        hookCalls.filter(([hook]) => hook === "close"),
        [],
      );
      const before = calls.length;
      const edited = { ...wire, password: crypto.randomUUID() };
      await handlers.openConnection({ connection: edited, posture: POSTURE });
      assert.deepEqual(calls.slice(before), [
        ["enabledProviderTypes"],
        ["removeProvider", "o-edited"],
        ["getOrCreateEditorSession", revived(edited), servedEngineRecord(hooked.engine), POSTURE, undefined],
      ]);
      // The old record's session was closed by the removal, and the edited record opened a session of its own.
      assert.equal(hookCalls.filter(([hook]) => hook === "close").length, 1);
      assert.equal(hookCalls.filter(([hook]) => hook === "open").length, 2);
    });

    it("stores nothing when the open fails, and answers the package's open failure as the routes do", async () => {
      // The failing engine's open fails for a connection whose user is its failure cue.
      const failure = {
        message: routeSentence("open", "AUTH_ERROR"),
        code: "AUTH_ERROR",
        outcome: "not-sent" as const,
      };
      const { handlers, calls, registry } = recordedHandlers();
      const failingWire = plantedWire("o-fails", failing.engine, PLANTED_FAILURE_CUES.kind);
      await packageAnswer(
        () => handlers.openConnection({ connection: failingWire, posture: POSTURE }),
        failure,
        "open",
      );
      assert.equal(registry.get("o-fails"), undefined);

      const opened = plantedWire("o-fails-later", failing.engine);
      await handlers.openConnection({ connection: opened, posture: POSTURE });
      assert.ok(registry.get("o-fails-later") !== undefined);
      const edited = { ...opened, user: PLANTED_FAILURE_CUES.kind };
      await packageAnswer(() => handlers.openConnection({ connection: edited, posture: POSTURE }), failure, "open");
      assert.deepEqual(calls.at(-2), ["removeProvider", "o-fails-later"]);
      assert.equal(registry.get("o-fails-later"), undefined);
    });
  });

  describe("one open or close of an id at a time", () => {
    /** Lets every promise the handlers chained run. */
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

    /** The real factory, recorded, with each editor's open held until the case releases its gate. */
    function gated() {
      const gates: PromiseWithResolvers<void>[] = [];
      const made = recordedHandlers({
        over: {
          getOrCreateEditorSession: async (...args) => {
            const gate = Promise.withResolvers<void>();
            gates.push(gate);
            await gate.promise;
            return await getOrCreateEditorSession(...args);
          },
        },
      });
      return { ...made, gates };
    }

    it("runs a second open of an id after the first, which it then finds stored, and holds no other id", async () => {
      const { handlers, calls, gates } = gated();
      const wire = plantedWire("o-turn", hooked.engine);
      const first = handlers.openConnection({ connection: wire, posture: POSTURE });
      const second = handlers.openConnection({ connection: wire, posture: POSTURE });
      const other = handlers.openConnection({
        connection: plantedWire("o-turn-other", hooked.engine),
        posture: POSTURE,
      });
      await turn();
      // The first open of the id and the open of the other id are under way; the second open of the id waits.
      assert.equal(gates.length, 2);
      for (const gate of gates) gate.resolve();
      await Promise.all([first, other]);
      await turn();
      assert.equal(gates.length, 3);
      gates[2].resolve();
      await second;
      // The second open found the first one's record stored and equal, so it removed nothing.
      assert.deepEqual(sessionMethods(calls), [
        "getOrCreateEditorSession",
        "getOrCreateEditorSession",
        "getOrCreateEditorSession",
      ]);
    });

    it("runs a close of an id after the open of it under way, so nothing stays open", async () => {
      const { handlers, calls, registry, gates } = gated();
      const opening = handlers.openConnection({
        connection: plantedWire("o-turn-close", hooked.engine),
        posture: POSTURE,
      });
      const closing = handlers.closeConnection({ connectionId: "o-turn-close" });
      await turn();
      assert.deepEqual(sessionMethods(calls), ["getOrCreateEditorSession"]);
      gates[0].resolve();
      assert.equal((await Promise.all([opening, closing]))[1], null);
      assert.deepEqual(sessionMethods(calls), ["getOrCreateEditorSession", "removeProvider"]);
      assert.equal(registry.get("o-turn-close"), undefined);
      // The session the open made was closed by the close's removal.
      assert.equal(hookCalls.filter(([hook]) => hook === "close").length, 1);
    });
  });

  describe("connection/close", () => {
    it("removes the provider and the record, and does so again on a second close", async () => {
      const { handlers, calls, registry } = recordedHandlers();
      await handlers.openConnection({ connection: plantedWire("o-close", hooked.engine), posture: POSTURE });
      assert.equal(await handlers.closeConnection({ connectionId: "o-close" }), null);
      assert.deepEqual(calls.at(-1), ["removeProvider", "o-close"]);
      assert.equal(registry.get("o-close"), undefined);
      assert.equal(hookCalls.filter(([hook]) => hook === "close").length, 1);
      assert.equal(await handlers.closeConnection({ connectionId: "o-close" }), null);
      assert.deepEqual(calls.at(-1), ["removeProvider", "o-close"]);
      assert.deepEqual(sessionMethods(calls), ["getOrCreateEditorSession", "removeProvider", "removeProvider"]);
      assert.equal(hookCalls.filter(([hook]) => hook === "close").length, 1);
    });
  });

  describe("object reads", () => {
    const CONTAINER = [PLANTED_CONTAINER];
    const PATH = [PLANTED_CONTAINER, "thing"];

    /** The handlers after an open of a hooked connection of `id`, or of `connection`, with the hook calls cleared. */
    async function openedOn(id: string, connection: object = plantedWire(id, hooked.engine)) {
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection, posture: POSTURE });
      hookCalls.length = 0;
      return made;
    }

    /** The tree requests the hooked package was handed, in order. */
    const treeRequests = () => hookCalls.filter(([hook]) => hook === "tree").map(([, , request]) => request);

    /** The opener call a tree read on a hooked connection of `id` makes: its metadata session, under the record's posture. */
    function metadataOpen(id: string) {
      const connection = plantedWire(id, hooked.engine);
      return [
        "getOrCreateMetadataSession",
        { ...connection, password: "<generated>", createdAt: new Date(connection.createdAt) },
        servedEngineRecord(hooked.engine),
        POSTURE,
      ];
    }

    /** `call` with its connection's generated password put in place, so it compares with `metadataOpen`. */
    const withoutPassword = (call: unknown[] | undefined) => {
      const [method, connection, ...rest] = call ?? [];
      return [method, { ...(connection as object), password: "<generated>" }, ...rest];
    };

    /** Rejects-with for a failure the handlers answer as `toResponseError` answers `failure`. */
    async function answeredAs(call: Promise<unknown>, failure: unknown): Promise<void> {
      await assert.rejects(call, (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.deepEqual(error.toJson(), toResponseError(failure).toJson());
        return true;
      });
    }

    /** One tree call of each handler on the connection of `id`, and its action. */
    const treeCalls = (
      id: string,
    ): readonly {
      readonly action: "containers" | "count" | "list" | "describe";
      readonly call: (handlers: BackendHandlers, token: CancellationToken) => Promise<unknown>;
    }[] => [
      {
        action: "containers",
        call: (handlers, token) => handlers.listContainers({ connectionId: id, parent: CONTAINER }, token),
      },
      {
        action: "count",
        call: (handlers, token) => handlers.countObjects({ connectionId: id, container: CONTAINER }, token),
      },
      {
        action: "list",
        call: (handlers, token) =>
          handlers.listObjects({ connectionId: id, container: CONTAINER, kind: "item" }, token),
      },
      {
        action: "describe",
        call: (handlers, token) => handlers.describeObject({ connectionId: id, path: PATH, kind: "item" }, token),
      },
    ];

    it("lists containers on the package's metadata session opened under the record's posture, answering as it answered", async () => {
      const { handlers, calls } = await openedOn("b-list");
      assert.deepEqual(
        await handlers.listContainers({ connectionId: "b-list", parent: CONTAINER }, idle),
        (treeAnswer({ action: "containers" }) as { containers: unknown }).containers,
      );
      assert.deepEqual(treeRequests(), [{ action: "containers", parent: CONTAINER }]);
      assert.deepEqual(withoutPassword(calls.at(-1)), metadataOpen("b-list"));
      await handlers.listContainers({ connectionId: "b-list" }, idle);
      assert.deepEqual(treeRequests().at(-1), { action: "containers" });
    });

    it("counts, lists and describes on the package with the container, kind and path as sent", async () => {
      const { handlers } = await openedOn("b-reads");
      assert.deepEqual(
        await handlers.countObjects({ connectionId: "b-reads", container: CONTAINER }, idle),
        (treeAnswer({ action: "count" }) as { counts: unknown }).counts,
      );
      assert.deepEqual(treeRequests().at(-1), { action: "count", container: CONTAINER });
      assert.deepEqual(
        await handlers.listObjects({ connectionId: "b-reads", container: CONTAINER, kind: "item" }, idle),
        (treeAnswer({ action: "list", container: CONTAINER }) as { objects: unknown }).objects,
      );
      assert.deepEqual(treeRequests().at(-1), { action: "list", container: CONTAINER, kind: "item" });
      assert.deepEqual(
        await handlers.describeObject({ connectionId: "b-reads", path: PATH, kind: "item" }, idle),
        (treeAnswer({ action: "describe", path: PATH }) as { detail: unknown }).detail,
      );
      assert.deepEqual(treeRequests().at(-1), { action: "describe", path: PATH, kind: "item" });
    });

    // The legacy case "each tree call answers the provider's own answer ... as the same object" stays deleted: the same
    // object was the legacy bridge's pass-through, and the host core answers a package's tree answer as a checked copy,
    // so the two cases above assert the answers deep-equal.

    it("answers an object count's and description's sentences that hold the connection's credential withheld, and the clean ones as the package answered them", async () => {
      const connection = plantedWire("b-words", hooked.engine);
      const { password } = connection;
      const counts = {
        item: { count: 3, sampledFrom: `sampled by ${password}` },
      };
      const detail = {
        path: PATH,
        columns: [],
        indexes: { unavailable: `the index list is not readable by ${password}` },
        foreignKeys: [],
      };
      const cleanCounts = { item: { unavailable: "permission denied" } };
      const cleanDetail = { ...detail, indexes: { unavailable: "the index list is not readable" } };
      let answer: { counts: unknown; detail: unknown } = { counts, detail };
      hooks({
        tree: async (_handle: unknown, request: { action: string }) =>
          request.action === "count" ? { counts: answer.counts } : { detail: answer.detail },
      });
      // A copy whose grants give the package its own words, scrubbed, so a clean sentence reaches the client.
      await withRecord(hooked.engine, granting({ ownWords: "scrubbed" }), async () => {
        const { handlers } = await openedOn("b-words", connection);
        const counted = await handlers.countObjects({ connectionId: "b-words", container: CONTAINER }, idle);
        assert.deepEqual(counted, { item: { count: 3, sampledFrom: PROVIDER_TEXT_WITHHELD } });
        const described = await handlers.describeObject({ connectionId: "b-words", path: PATH, kind: "item" }, idle);
        assert.deepEqual(described, { ...detail, indexes: { unavailable: PROVIDER_TEXT_WITHHELD } });
        assert.equal(JSON.stringify([counted, described]).includes(password), false);

        answer = { counts: cleanCounts, detail: cleanDetail };
        assert.deepEqual(
          await handlers.countObjects({ connectionId: "b-words", container: CONTAINER }, idle),
          cleanCounts,
        );
        assert.deepEqual(
          await handlers.describeObject({ connectionId: "b-words", path: PATH, kind: "item" }, idle),
          cleanDetail,
        );
      });
    });

    it("refuses params it cannot read, naming the field, before resolving a provider", async () => {
      const { handlers, calls } = await openedOn("b-params");
      const before = calls.length;
      await refused(
        handlers.listContainers({ connectionId: "b-params", parent: [PLANTED_CONTAINER, 1] }, idle),
        -32602,
        "parent must be an array of strings",
      );
      await refused(
        handlers.countObjects({ connectionId: "b-params" }, idle),
        -32602,
        "container must be an array of strings",
      );
      await refused(
        handlers.listObjects({ connectionId: "b-params", container: CONTAINER, kind: 5 }, idle),
        -32602,
        "kind must be a string",
      );
      await refused(
        handlers.describeObject({ connectionId: "b-params", path: PLANTED_CONTAINER, kind: "item" }, idle),
        -32602,
        "path must be an array of strings",
      );
      await refused(handlers.listContainers({}, idle), -32602, "connectionId must be a non-empty string");
      assert.equal(calls.length, before);
      assert.deepEqual(treeRequests(), []);
    });

    it("refuses a connection this backend has not opened, before resolving a provider", async () => {
      const { handlers, calls } = await openedOn("b-opened");
      const before = calls.length;
      await refused(
        handlers.listContainers({ connectionId: "b-never" }, idle),
        404,
        'No connection with id "b-never" is open in this LibreDB backend.',
        { code: "CONNECTION_NOT_OPEN" },
      );
      assert.equal(calls.length, before);
      assert.deepEqual(treeRequests(), []);
    });

    it("answers a provider error's SQLSTATE in data", async () => {
      hooks({
        tree: async () => {
          throw providerError("query", { message: 'relation "app" does not exist', sqlState: "42P01" });
        },
      });
      // A copy whose grants give the package its own words, scrubbed, so its SQLSTATE is carried.
      await withRecord(hooked.engine, granting({ ownWords: "scrubbed" }), async () => {
        const { handlers } = await openedOn("b-sqlstate");
        await assert.rejects(handlers.listContainers({ connectionId: "b-sqlstate" }, idle), (error) => {
          assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
          assert.equal(error.message, 'relation "app" does not exist');
          assert.equal((error.data as BackendErrorData).sqlState, "42P01");
          return true;
        });
      });
    });

    it("each tree call reads through the host core's tree call, on the package's metadata session", async () => {
      const seen: { action: string; deadline: number }[] = [];
      const counted = countedToken();
      const { handlers, calls } = await openedOn("b-core");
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
          for (const { call } of treeCalls("b-core")) {
            // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each listener count is its own call's.
            await call(handlers, counted.token);
            assert.equal(counted.live(), 0, "the token's listener is disposed after the call answered");
            assert.deepEqual(withoutPassword(calls.at(-1)), metadataOpen("b-core"));
          }
          hooks({
            tree: async () => {
              throw providerError("query", { message: "the read failed" });
            },
          });
          await assert.rejects(treeCalls("b-core")[2].call(handlers, counted.token));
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
      assert.equal(counted.registered(), 5);
    });

    it("a tree call answers while the editor's session holds every read, without waiting for it", async () => {
      // The tree hook holds every read handed the editor's session until the end, and signals when one reaches it; it
      // answers every read handed any other session. A tree call that went to the editor's session loses the race at
      // once.
      const handles: unknown[] = [];
      hooks({
        open: async (ctx: { connection: { user?: string } }) => {
          const handle = await (DEFAULT_HOOKS.open as (ctx: unknown) => Promise<{ handle: unknown }>)(ctx);
          handles.push(handle.handle);
          return handle;
        },
      });
      const { handlers } = await openedOn("b-held");
      assert.equal(handles.length, 1);
      const [editor] = handles;
      const reached = deferred();
      const held = deferred();
      hooks({
        tree: async (handle: unknown, request: { action: string }) => {
          hookCalls.push(["tree", handle, request]);
          if (handle === editor) {
            reached.settle();
            await held.promise;
          }
          return treeAnswer(request);
        },
      });
      const winners: [string, string][] = [];
      try {
        for (const { action, call } of treeCalls("b-held")) {
          const answering = call(handlers, idle);
          // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each race is its own call's.
          const winner = await Promise.race([answering.then(() => "answer"), reached.promise.then(() => "editor")]);
          winners.push([action, winner]);
        }
      } finally {
        held.settle();
      }
      assert.deepEqual(
        winners,
        treeCalls("b-held").map(({ action }) => [action, "answer"]),
      );
      // No tree read was handed the editor's session.
      assert.deepEqual(
        hookCalls.filter(([hook, handle]) => hook === "tree" && handle === editor),
        [],
      );
      assert.equal(hookCalls.filter(([hook]) => hook === "tree").length, 4);
    });

    it("a tree call whose request is cancelled while the package reads answers QUERY_CANCELLED at once, outcome unknown", async () => {
      const { handlers } = await openedOn("b-cancel");
      for (const { call } of treeCalls("b-cancel")) {
        const reached = deferred();
        const release = deferred();
        hooks({
          tree: async (handle: unknown, request: unknown, ctx: { signal: AbortSignal }) => {
            hookCalls.push(["tree", handle, request]);
            reached.settle();
            await Promise.race([abortOf(ctx.signal), release.promise]);
            return treeAnswer(request as { action: string });
          },
        });
        const source = new CancellationTokenSource();
        const answering = call(handlers, source.token);
        try {
          // oxlint-disable-next-line no-await-in-loop -- the cancel comes once the package is reading.
          await reached.promise;
          source.cancel();
          // oxlint-disable-next-line no-await-in-loop -- the answer comes before the package's read settles.
          await answeredAs(
            answering,
            Object.assign(new QueryCancelledError("The query was cancelled."), { outcome: "unknown" as const }),
          );
        } finally {
          release.settle();
        }
      }
    });

    it("a tree call whose request is already cancelled reads nothing and answers QUERY_CANCELLED, not-sent", async () => {
      const source = new CancellationTokenSource();
      source.cancel();
      const notSent = Object.assign(new QueryCancelledError("The query was cancelled."), {
        outcome: "not-sent" as const,
      });
      const { handlers } = await openedOn("b-cancelled");
      for (const { call } of treeCalls("b-cancelled")) {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each answer is its own call's.
        await answeredAs(call(handlers, source.token), notSent);
      }
      assert.deepEqual(treeRequests(), []);
    });

    it("a tree call past its deadline answers TIMEOUT_ERROR naming the read", async () => {
      const nouns: Record<"containers" | "count" | "list" | "describe", string> = {
        containers: "The container listing",
        count: "The object count",
        list: "The object listing",
        describe: "The object description",
      };
      const { handlers } = await openedOn("b-deadline");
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
          for (const { action, call } of treeCalls("b-deadline")) {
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

    // The legacy cases "answers a provider's error as toResponseError answers it with the connection's scrub" and "each
    // tree call answers a provider's Studio error and a raw error ..." are the package case "query/run, query/cancel and
    // the tree calls answer a package's failure as the routes do ..." above: a kind raised as data and a plain Error.
  });

  /*
    A server-level connection of the hooked engine: its record copy grants the server level at the choice of database,
    its databases selected by the field database, and opens no local file, and the connection names no database, so it serves catalog sessions
    (`servesCatalogSessions` in src/lib/db/catalog-scope.ts). Its open answers the Database level above the declared
    one, its tree lists the server's databases on a server session and each database's objects on a session opened in
    that database, and a run naming a database runs there, as the server's routes answer
    (tests/api/db/objects/server-level-catalogs.test.ts).
  */
  describe("a server-level connection", () => {
    const DATABASE_SERVER_LEVEL = { field: "database", label: "Database", labelPlural: "Databases" };
    servesRecord(hooked.engine, granting({ serverLevelAtCatalogChoice: DATABASE_SERVER_LEVEL, opensLocalFile: false }));
    const DATABASES = ["crm", "shop"];
    const DATABASE_LEVEL = { id: "catalog", label: "Database", labelPlural: "Databases" };
    const SCHEMA_LEVEL = { id: "schema", label: "Folder", labelPlural: "Folders" };

    /** A hooked handle: the open it answers, the database its connection named and whether it was a server session's. */
    interface ServerHandle {
      readonly session: number;
      readonly database: unknown;
      readonly serverLevel: boolean;
    }

    /** Each run id an execute was handed in this case, with the session it ran on. */
    const runs: [number, string][] = [];

    /**
     * The hooked package answering as a server-level engine: each open a handle naming its database and whether it was
     * a server session's, a server session's top-level containers the server's databases, every other tree read as the
     * unhooked planted entry answers it, each execute one row naming its session's database, and a cancel
     * `cancelled: true` only for a run id an execute on the same session was handed.
     */
    function serverHooks(): void {
      runs.length = 0;
      hooks({
        open: async (ctx: { connection: { database?: unknown }; serverLevel?: true }) => {
          hookCalls.push(["open", ctx]);
          hookedOpens += 1;
          return {
            handle: { session: hookedOpens, database: ctx.connection.database, serverLevel: ctx.serverLevel === true },
          };
        },
        tree: async (handle: ServerHandle, request: { action: string }) => {
          hookCalls.push(["tree", handle, request]);
          if (!handle.serverLevel) return treeAnswer(request);
          return { containers: DATABASES.map((name) => ({ path: [name], name, level: 0 })) };
        },
        execute: async (handle: ServerHandle, ...rest: unknown[]) => {
          hookCalls.push(["execute", handle, ...rest]);
          const { runId } = rest[0] as { runId?: string };
          if (runId !== undefined) runs.push([handle.session, runId]);
          let done = false;
          const source = {
            columns: [{ name: "database" }],
            next: async () => {
              const rows = done ? [] : [[String(handle.database)]];
              done = true;
              return { rows, done: true };
            },
            close: async () => undefined,
          };
          return { results: [source], warnings: [], executionTimeMs: 1, pageApplied: false };
        },
        cancel: async (handle: ServerHandle, request: { runId: string }) => {
          hookCalls.push(["cancel", handle, request]);
          return { cancelled: runs.some(([session, runId]) => session === handle.session && runId === request.runId) };
        },
      });
    }

    /** A connection of the hooked engine of `id` that names no database. */
    function serverWire(id: string) {
      const wire: Omit<ReturnType<typeof plantedWire>, "database"> & { database?: string } = plantedWire(
        id,
        hooked.engine,
      );
      delete wire.database;
      return wire;
    }

    /** Each open the hooked package answered in this case: whether it was a server session's, and its database. */
    const openedAs = () =>
      hookCalls
        .filter(([hook]) => hook === "open")
        .map(([, ctx]) => {
          const opened = ctx as { connection: { database?: unknown }; serverLevel?: true };
          return [opened.serverLevel === true, opened.connection.database];
        });

    it("connection/open of a server-level connection answers the Database level and catalog sessions", async () => {
      serverHooks();
      const handlers = realHandlers();
      const { description } = await handlers.openConnection({ connection: serverWire("sl-open"), posture: POSTURE });
      assert.equal(description.capabilities.catalogSessions, true);
      assert.deepEqual(description.capabilities.containerLevels, [DATABASE_LEVEL, SCHEMA_LEVEL]);
      // A connection of the same engine that names a database answers the declared model and no catalog sessions.
      const named = await handlers.openConnection({
        connection: { ...serverWire("sl-named"), database: "crm" },
        posture: POSTURE,
      });
      assert.equal(named.description.capabilities.catalogSessions, undefined);
      assert.deepEqual(named.description.capabilities.containerLevels, [SCHEMA_LEVEL]);
    });

    it("the tree calls list the catalogs, then one catalog's schemas on its session", async () => {
      serverHooks();
      const handlers = realHandlers();
      await handlers.openConnection({ connection: serverWire("sl-tree"), posture: POSTURE });
      hookCalls.length = 0;

      const databases = await handlers.listContainers({ connectionId: "sl-tree" }, idle);
      assert.deepEqual(
        databases.map(({ path, level }) => [path, level]),
        DATABASES.map((name) => [[name], 0]),
      );
      const schemas = await handlers.listContainers({ connectionId: "sl-tree", parent: ["shop"] }, idle);
      assert.deepEqual(
        schemas.map(({ path, level }) => [path, level]),
        [[["shop", PLANTED_CONTAINER], 1]],
      );
      const objects = await handlers.listObjects(
        { connectionId: "sl-tree", container: ["shop", PLANTED_CONTAINER], kind: "item" },
        idle,
      );
      assert.deepEqual(
        objects.map(({ path }) => path),
        [["shop", PLANTED_CONTAINER, "thing"]],
      );
      // The databases were listed on a server session that names none, every other read on a session in "shop", its
      // address without the database.
      assert.deepEqual(openedAs(), [
        [true, undefined],
        [false, "shop"],
      ]);
      const reads = hookCalls
        .filter(([hook]) => hook === "tree")
        .map(([, handle, request]) => [(handle as ServerHandle).database, request]);
      // The second listing on the server session is the admission of "shop" before its session opens.
      assert.deepEqual(reads, [
        [undefined, { action: "containers" }],
        [undefined, { action: "containers" }],
        ["shop", { action: "containers" }],
        ["shop", { action: "list", container: [PLANTED_CONTAINER], kind: "item" }],
      ]);
      // A database the server does not list is refused before any session opens in it.
      await assert.rejects(
        handlers.listContainers({ connectionId: "sl-tree", parent: ["template1"] }, idle),
        (error) => {
          assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
          assert.equal(error.message, '"template1" is not a database this connection can open');
          return true;
        },
      );
      assert.ok(!openedAs().some(([, database]) => database === "template1"));
    });

    it("query/run with a catalog runs on that catalog's session", async () => {
      serverHooks();
      const handlers = realHandlers();
      await handlers.openConnection({ connection: serverWire("sl-run"), posture: POSTURE });
      hookCalls.length = 0;

      const page = await handlers.runQuery(
        { connectionId: "sl-run", queryId: "q-sl", statement: "SELECT 1", catalog: "shop" },
        idle,
      );
      assert.deepEqual(page.rows, [{ database: "shop" }]);
      const ran = hookCalls
        .filter(([hook]) => hook === "execute")
        .map(([, handle]) => (handle as ServerHandle).database);
      assert.deepEqual(ran, ["shop"]);
      assert.deepEqual(openedAs(), [
        [true, undefined],
        [false, "shop"],
      ]);
      // A catalog the server does not list is refused, and nothing runs.
      await assert.rejects(
        handlers.runQuery(
          { connectionId: "sl-run", queryId: "q-sl2", statement: "SELECT 1", catalog: "template1" },
          idle,
        ),
        (error) => {
          assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
          assert.equal(error.message, '"template1" is not a database this connection can open');
          assert.equal((error.data as BackendErrorData).outcome, "not-sent");
          return true;
        },
      );
      assert.equal(executed(), 1);
    });

    /** The database of the session each cancel was sent to, with its request, in order. */
    const cancelsSent = () =>
      hookCalls
        .filter(([hook]) => hook === "cancel")
        .map(([, handle, request]) => [(handle as ServerHandle).database, request]);

    it("query/cancel reaches a run in a catalog's session", async () => {
      serverHooks();
      const handlers = realHandlers();
      await handlers.openConnection({ connection: serverWire("sl-cancel"), posture: POSTURE });
      await handlers.runQuery(
        { connectionId: "sl-cancel", queryId: "q-sl-cancel", statement: "SELECT 1", catalog: "shop" },
        idle,
      );
      hookCalls.length = 0;

      assert.deepEqual(await handlers.cancelQuery({ connectionId: "sl-cancel", queryId: "q-sl-cancel" }, idle), {
        cancelled: true,
      });
      // The cancel was sent to the connection's own editor session, then to the cached session of shop, and opened none.
      assert.deepEqual(cancelsSent(), [
        [undefined, { runId: "q-sl-cancel" }],
        ["shop", { runId: "q-sl-cancel" }],
      ]);
      assert.deepEqual(openedAs(), []);
    });

    it("query/cancel opens no catalog session", async () => {
      serverHooks();
      const handlers = realHandlers();
      await handlers.openConnection({ connection: serverWire("sl-cancel-none"), posture: POSTURE });
      hookCalls.length = 0;

      assert.deepEqual(await handlers.cancelQuery({ connectionId: "sl-cancel-none", queryId: "q-none" }, idle), {
        cancelled: false,
      });
      assert.deepEqual(cancelsSent(), [[undefined, { runId: "q-none" }]]);
      assert.deepEqual(openedAs(), []);
    });
  });

  describe("objects/selectStatement", () => {
    // A copy of the hooked engine's record whose catalog entry states no SQL forms of its own, so Studio's shared forms
    // write its tree click: the planted manifest names generator functions of its package, which Studio refuses to run.
    servesRecord(hooked.engine, (record) => ({
      ...record,
      client: Object.freeze({ ...record.client, sqlGenerators: null }),
    }));
    const THING = { path: [PLANTED_CONTAINER, "thing"], name: "thing", kind: "item" };

    /** The handlers after an open of a hooked connection of `id`, with the hook calls cleared. */
    async function openedOn(id: string) {
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection: plantedWire(id, hooked.engine), posture: POSTURE });
      hookCalls.length = 0;
      return made;
    }

    /** The statement or the refusal the generator writes for `path` on the hooked engine's record. */
    function generated(path: string[]): { statement: string } | { refused: string } {
      const engine = servedEngineRecord(hooked.engine);
      const capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
      try {
        return { statement: generateTableQuery(path, engine, capabilities, undefined) };
      } catch (error) {
        return { refused: (error as Error).message };
      }
    }

    it("answers the generator's statement and describes nothing where no previewProjection is declared", async () => {
      const expected = generated(THING.path);
      assert.ok("statement" in expected, JSON.stringify(expected));
      const { handlers } = await openedOn("s-statement");
      assert.deepEqual(await handlers.selectStatement({ connectionId: "s-statement", object: THING }, idle), expected);
      // The record states no previewProjection, so no tree read was made for the object's columns.
      assert.deepEqual(
        hookCalls.filter(([hook]) => hook === "tree"),
        [],
      );
    });

    // The legacy cases "describes the object's columns where a previewProjection is declared on a kind with columns"
    // and "the columns are read through the host core's tree call, under the request's cancellation" stay deleted: no
    // package record states a previewProjection (`recordCapabilities` composes none), so that read is never made.

    it("answers the generator's own sentence as INTERNAL_ERROR when it refuses the path", async () => {
      const expected = generated([]);
      assert.ok("refused" in expected, JSON.stringify(expected));
      const { handlers } = await openedOn("s-refused");
      await refused(
        handlers.selectStatement({ connectionId: "s-refused", object: { ...THING, path: [] } }, idle),
        500,
        expected.refused,
        { code: "INTERNAL_ERROR" },
      );
    });

    it("refuses an object it cannot read, naming the field, before resolving a provider", async () => {
      const { handlers, calls } = await openedOn("s-object");
      const before = calls.length;
      const cases: [unknown, string][] = [
        ["orders", "object must be an object"],
        [{ path: "public.orders", kind: "table", name: "orders" }, "object.path must be an array of strings"],
        [{ path: [], kind: 5, name: "x" }, "object.kind must be a string"],
        [{ path: [], kind: "table" }, "object.name must be a string"],
      ];
      await Promise.all(
        cases.map(([object, message]) =>
          refused(handlers.selectStatement({ connectionId: "s-object", object }, idle), -32602, message),
        ),
      );
      await refused(
        handlers.selectStatement({ object: THING }, idle),
        -32602,
        "connectionId must be a non-empty string",
      );
      assert.equal(calls.length, before);
      assert.deepEqual(hookCalls, []);
    });

    it("refuses a connection this backend has not opened", async () => {
      const { handlers, calls } = await openedOn("s-opened");
      const before = calls.length;
      await refused(
        handlers.selectStatement({ connectionId: "s-never", object: THING }, idle),
        404,
        'No connection with id "s-never" is open in this LibreDB backend.',
        { code: "CONNECTION_NOT_OPEN" },
      );
      assert.equal(calls.length, before);
    });
  });

  describe("provider errors that hold the connection's credential", () => {
    // A copy of the hooked engine's record whose grants give the package its own words, scrubbed, and say a row
    // reviewed its grammar: the words reach the client where the scrub leaves them, and a read runs with no
    // confirmation.
    servesRecord(hooked.engine, granting({ ownWords: "scrubbed", reviewedGrammar: true }));
    const THING = { path: [PLANTED_CONTAINER, "thing"], name: "thing", kind: "item" };

    /**
     * Asserts the call answers a ResponseError that holds no form of `password`, with the status and the code the same
     * failure with clean words is answered with: the fresh error of the kind the package raised, whose message is core's
     * scrub of the package's words, Studio's withheld sentence (`raisedKindAnswer` in src/lib/api/package-errors.ts).
     */
    async function withheldAnswer(call: Promise<unknown>, password: string, clean: Error): Promise<void> {
      const expected = toResponseError(clean);
      await assert.rejects(call, (error) => {
        assert.ok(error instanceof ResponseError, `expected a ResponseError, got ${String(error)}`);
        assert.equal(error.code, expected.code);
        assert.equal((error.data as BackendErrorData).code, (expected.data as BackendErrorData).code);
        assert.equal(error.message, PROVIDER_TEXT_WITHHELD);
        assert.equal(JSON.stringify({ message: error.message, data: error.data }).includes(password), false, "a field");
        return true;
      });
    }

    /** A hook that throws a package failure of `kind` whose words hold `password`. */
    const raising = (kind: "authentication" | "permission" | "query", password: string) => async (): Promise<never> => {
      throw providerError(kind, { message: `refused for ${password}` });
    };

    /** The handlers after an open of a hooked connection of `id`, and that connection. */
    async function openedHolding(id: string) {
      const connection = plantedWire(id, hooked.engine);
      const made = recordedHandlers();
      await made.handlers.openConnection({ connection, posture: POSTURE });
      return { ...made, connection };
    }

    /**
     * The handlers over a registry that holds a hooked connection of `id` as a past open stored it, so the call reaches
     * its own open, and that connection.
     */
    function storedHolding(id: string) {
      const connection = plantedWire(id, hooked.engine);
      const registry = new ConnectionRegistry();
      registry.set({
        connection: { ...connection, createdAt: new Date(connection.createdAt) } as never,
        posture: POSTURE,
      });
      return { ...recordedHandlers({ registry }), connection };
    }

    it("connection/open answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const connection = plantedWire("x-open", hooked.engine);
      hooks({ open: raising("authentication", connection.password) });
      const { handlers } = recordedHandlers();
      await withheldAnswer(
        handlers.openConnection({ connection, posture: POSTURE }),
        connection.password,
        new AuthenticationError("password authentication failed"),
      );
    });

    it("objects/listContainers answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const { handlers, connection } = await openedHolding("x-containers");
      hooks({ tree: raising("permission", connection.password) });
      await withheldAnswer(
        handlers.listContainers({ connectionId: "x-containers" }, idle),
        connection.password,
        new PermissionDeniedError("permission denied"),
      );
    });

    it("objects/countObjects answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const { handlers, connection } = await openedHolding("x-count");
      hooks({ tree: raising("permission", connection.password) });
      await withheldAnswer(
        handlers.countObjects({ connectionId: "x-count", container: [PLANTED_CONTAINER] }, idle),
        connection.password,
        new PermissionDeniedError("permission denied"),
      );
    });

    it("objects/listObjects answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const { handlers, connection } = await openedHolding("x-list");
      hooks({ tree: raising("permission", connection.password) });
      await withheldAnswer(
        handlers.listObjects({ connectionId: "x-list", container: [PLANTED_CONTAINER], kind: "item" }, idle),
        connection.password,
        new PermissionDeniedError("permission denied"),
      );
    });

    it("objects/describeObject answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const { handlers, connection } = await openedHolding("x-describe");
      hooks({ tree: raising("permission", connection.password) });
      await withheldAnswer(
        handlers.describeObject({ connectionId: "x-describe", path: THING.path, kind: "item" }, idle),
        connection.password,
        new PermissionDeniedError("permission denied"),
      );
    });

    it("query/run answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const { handlers, connection } = await openedHolding("x-run");
      hooks({ execute: raising("query", connection.password) });
      await withheldAnswer(
        handlers.runQuery({ ...RUN, connectionId: "x-run" }, idle),
        connection.password,
        new QueryError("syntax error"),
      );
    });

    it("query/cancel answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      const { handlers, connection } = await openedHolding("x-cancel");
      hooks({ cancel: raising("permission", connection.password) });
      await withheldAnswer(
        handlers.cancelQuery({ connectionId: "x-cancel", queryId: "q-1" }, idle),
        connection.password,
        new PermissionDeniedError("permission denied"),
      );
    });

    it("objects/selectStatement answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      // The package's only call a tree click makes where the record states no previewProjection is the open of its
      // metadata session, so the record is stored as a past open stored it and that open fails.
      const { handlers, connection } = storedHolding("x-select");
      hooks({ open: raising("authentication", connection.password) });
      await withheldAnswer(
        handlers.selectStatement({ connectionId: "x-select", object: THING }, idle),
        connection.password,
        new AuthenticationError("password authentication failed"),
      );
    });

    it("query/target answers a provider error that holds the connection's credential withheld, with its own status and code", async () => {
      // The package's only call a run target makes is the open of the editor's session, so the record is stored as a
      // past open stored it and that open fails.
      const { handlers, connection } = storedHolding("x-target");
      hooks({ open: raising("authentication", connection.password) });
      await withheldAnswer(
        handlers.runTarget({ connectionId: "x-target", text: "SELECT 1", selection: { start: 0, end: 0 }, cursor: 0 }),
        connection.password,
        new AuthenticationError("password authentication failed"),
      );
    });

    it("query/run answers a warning that holds the credential withheld", async () => {
      const { handlers, connection } = await openedHolding("x-warning");
      hooks({
        execute: async () => ({
          results: [rowsSource()],
          warnings: [
            { message: `a notice about ${connection.password}`, code: "01000" },
            { message: "a clean notice" },
          ],
          executionTimeMs: 1,
          pageApplied: false,
        }),
      });
      const answer = await handlers.runQuery({ ...RUN, connectionId: "x-warning" }, idle);
      assert.deepEqual(answer.warnings, [
        { message: PROVIDER_TEXT_WITHHELD, code: "01000" },
        { message: "a clean notice" },
      ]);
    });
  });
});
