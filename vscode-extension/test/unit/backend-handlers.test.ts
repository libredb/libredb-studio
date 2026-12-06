import assert from "node:assert/strict";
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
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { databaseErrorBody, internalErrorBody, TIMEOUT_SENTENCE } from "@/lib/api/error-body";
import { PROVIDER_TEXT_WITHHELD, providerTextScrub, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import {
  declaredSessionModel,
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
  TimeoutError,
  UnknownProviderError,
  connectPhase,
} from "@/lib/db/errors";
import {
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
  TEST_ROUTE,
  toResponseError,
} from "../../src/backend/handlers";
import { ConnectionRegistry } from "../../src/backend/registry";
import { type BackendErrorData, EXIT_NOTIFICATION, METHODS } from "../../src/protocol";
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
 * legacy engine, moved into its provider package (#3182): a provider session is now built only for a legacy record,
 * which no served catalog holds, and the restatement of those cases on a package session is backlog PP398. A package
 * engine's open, tree, run, cancel and failure answers are the cases of "a provider package's engine" below.
 */
function opensNoSession(method: string): never {
  throw new Error(`This file's fake factory opens no session: ${method} was called.`);
}

function fakeFactory(over: Partial<BackendFactory> = {}) {
  const calls: unknown[][] = [];
  const factory: BackendFactory = {
    getOrCreateEditorSession: async () => opensNoSession("getOrCreateEditorSession"),
    getOrCreateMetadataSession: async () => opensNoSession("getOrCreateMetadataSession"),
    getOrCreateProvider: async () => opensNoSession("getOrCreateProvider"),
    getOrCreateMetadataProvider: async () => opensNoSession("getOrCreateMetadataProvider"),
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
  const savedBundled = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
  let scratch: string;
  // Every open of the editor's session through the real factory, by its connection's type.
  const editorOpens: string[] = [];

  before(async () => {
    // The real path, so the lock's read reaches the same step on macOS, whose temporary directory is a link.
    scratch = realpathSync.native(mkdtempSync(path.join(tmpdir(), "libredb-handlers-planted-")));
    writePlantedPackages(scratch, [planted, failing, readOnlyOnly, labelled, requesting, scoping, declining]);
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
});
