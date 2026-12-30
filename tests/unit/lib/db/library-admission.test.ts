/**
 * The published library's admission (src/lib/provider-host/library-admission.ts): the providers entry's
 * `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` admit the packages the library's build
 * composed once, through the composed admission (src/lib/provider-host/composed-admission.ts) and the server's own
 * composition, before they open an engine the bundled records do not serve, and `admitBundledProviders` admits them on
 * an explicit call; an open of a bundled engine never admits, so a host that opens only bundled engines reads no
 * composed list and imports no package. A legacy engine's `createDatabaseProvider` and `getOrCreateProvider` answer the
 * factory's own providers, and a package engine's the session-backed ones
 * (src/lib/provider-host/session-backed-provider.ts): a provider over a session of its own, and a provider over the
 * factory's cached session of the connection. `readStatementVerdict` answers, after the same admission, the verdict
 * Studio's run gate reads from a package engine's own confirmation reader, read against `gateRun` itself.
 *
 * This file runs under Bun, in one process: the server catalog's slot is the process's, so each case reads the state
 * the case before it left, in order. Each package is the session fixture's (tests/helpers/package-session-fixture.ts),
 * its entry written under the system's temporary directory by its real path and handed to the admission as a composed
 * row whose `load` imports it; no file mode or line ending is relied on. The packed library's admission under Node, in
 * both formats and by a bundling host, is scripts/check-lib-load.mjs's admission step.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
  CONFIRMATION_TEXT_MAX_BYTES,
  type ConfirmationConnection,
  DIALECT_REQUEST_MAX_BYTES,
  type OpenContext,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { gateRun, type RunGateDecision } from "@/lib/api/run-confirmation";
import { forgetUsedRunConfirmations, runConfirmationIssuerForSession } from "@/lib/api/run-confirmation-token";
import { DatabaseError, ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { UNGRANTED_DENIED_FILE_ACCESS_SENTENCE } from "@/lib/db/claim-grants";
import { clearProviderCache, evictIdleProviders, getProviderCacheStats, removeProvider } from "@/lib/db/factory";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
  serverEngine,
} from "@/lib/db/server-catalog";
import { declaresCatalogSessions } from "@/lib/db/object-kinds";
import { GeneratorRefusedError } from "@/lib/db/query-generators";
import { consoleTextOverLimit } from "@/lib/db/statement-language-row";
import { QUERY_TIMEOUT_REFUSAL } from "@/lib/db/statement-timeout";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import type { ObjectRequestInput } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import type { ComposedPackage } from "@/lib/provider-host/composed-admission";
import {
  NAMES_KEY_SENTENCE,
  REQUEST_FORM_UNNAMED_SENTENCE,
  PACKAGE_REQUEST_DECLINED_SENTENCE,
  REQUEST_READ_RANGES_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
} from "@/lib/provider-host/dialect-requests";
import { TYPED_NAME_MISSING_REFUSAL } from "@/lib/editor/statement-analysis";
import { libraryAdmission, VERDICT_READ_IN_BROWSER_SENTENCE } from "@/lib/provider-host/library-admission";
import { SQL_WRITTEN_IN_BROWSER_SENTENCE } from "@/lib/provider-host/server-sql-writing";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import type { DatabaseConnection } from "@/lib/types";
import {
  admittedManifest,
  declaredLanguageSha256,
  type EditableEngine,
  manifestGrants,
  opensLocalFile,
  packageRow,
  withDeclaredFields,
  withSqlWritingFacts,
} from "../../../helpers/package-catalog";
import {
  composedSessionPackage,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../../helpers/package-session-fixture";
import {
  DROP_CONFIRMATION,
  namingConfirmationReader,
  PLANTED_CONFIRMATION_FUNCTION,
  PLANTED_CONFIRMATION_LANGUAGE,
  type PlantedConfirmation,
} from "../../../helpers/planted-confirmation-readers";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";
import { PLANTED_ROW_ACTION_MODEL } from "../../../helpers/planted-editor-engine";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import {
  SCHEMA_MODEL,
  SERVER_LEVEL_ROW,
  serverConnection,
  serverLevelPackage,
} from "../../../helpers/server-level-package";
import { valueImportClosure } from "../../../helpers/value-import-closure";
import {
  answerOf,
  PARITY_COLUMNS,
  PARITY_PATH,
  PARITY_PROFILE,
  parityExecute,
} from "../../../helpers/profile-parity-fixture";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
const scratch = scratchDirectory("libredb-library-admission-test-");

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  removeScratch(scratch);
});

/** A connection of type `type`; the planted engine's and an unknown type's are typed as a host's store gives them. */
function connection(type: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return { id: `library-${type}`, name: type, type, createdAt: new Date(0), ...extra } as DatabaseConnection;
}

/** What `run` rejected with; fails when it resolves. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("the call resolved");
}

/** A composed list answering `rows`, and how many times the admission read it. */
function composedList(rows: readonly ComposedPackage[]): {
  read: () => Promise<readonly ComposedPackage[]>;
  reads: () => number;
} {
  let reads = 0;
  return {
    read: async () => {
      reads += 1;
      return rows;
    },
    reads: () => reads,
  };
}

/**
 * An engine edit giving the engine Studio's held JSON editor language and a dialect row of its own that offers Profile
 * and names request functions, a count among them, so its package's entry exports the three, each calling the hook of
 * its own name; it states no SQL text, SQL writing or migration DDL.
 */
function writesDocumentRequests(engine: EditableEngine): void {
  const held = HELD_EDITOR_LANGUAGES.json;
  engine.editor = {
    ...engine.editor,
    dialect: {
      name: "acmeprofiledocs",
      offersColumnProfiling: true,
      offersCountQuery: true,
      withholdsSqlExport: true,
      requestFunctions: { table: "treeClickRequest", select: "generateQueryRequest", count: "countRequest" },
    },
    language: { queryLanguage: "json", monacoId: "json", accent: held.accent },
  };
  for (const member of ["sqlText", "sqlWriting", "migrationDdl"]) {
    delete (engine as Record<string, unknown>)[member];
  }
}

describe("the published library's admission", () => {
  test("the library admits the packages its build composed on the first open of one of their engines, and never before", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-opened", engine: "acmeopened" };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);

    // Nothing is read or imported before an open. A bundled engine's open admitted nothing; no engine is bundled since
    // LibreDB's move, the last legacy engine's, so that case left with it (backlog PP398).
    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverEngine("acmeopened").kind).toBe("refused");

    // A type the bundled records do not serve reads the list once and admits, then is refused as the factory refuses it.
    expect(await rejection(() => library.createDatabaseProvider(connection("acmeunknown")))).toBeInstanceOf(
      UnknownProviderError,
    );
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(serverCatalogInstalled()).toBe(true);
    expect(serverEngine("acmeopened").kind).toBe("served");

    // The package's engine is served now: its provider is the session-backed one, built and not connected, and its
    // tunnel scope runs.
    const opened = await library.createDatabaseProvider(connection("acmeopened"));
    expect([opened.type, opened.isConnected()]).toEqual(["acmeopened" as never, false]);
    expect(await library.withOneShotTunnel(connection("acmeopened"), async () => "ran")).toBe("ran");
    // An explicit call admits nothing more and answers the same frozen summary.
    const summary = await library.admitBundledProviders();
    expect(summary).toEqual({
      admitted: [
        { name: "@acme/provider-opened", version: "1.0.0", digest: composed.row.digest, engines: ["acmeopened"] },
      ],
      refused: [],
    });
    expect(Object.isFrozen(summary)).toBe(true);
    expect(await library.admitBundledProviders()).toBe(summary);
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
  });

  test("an admission that cannot read its composed list is answered as it is thrown, and leaves no boot begun or unfinished", async () => {
    forgetServerCatalog();
    const thrown = new Error("the composed list could not be read");
    const library = libraryAdmission(() => Promise.reject(thrown));
    const error = await rejection(() => library.createDatabaseProvider(connection("acmeabsent")));
    expect(error).toBe(thrown);
    // The failure is the instance's own answer: the process's catalog boot is left as no boot had begun.
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
    // Every later call answers the same error, an explicit one included. A bundled engine still opened; no engine is
    // bundled since LibreDB's move, so that half left with it (backlog PP398).
    expect(await rejection(() => library.admitBundledProviders())).toBe(error);
    expect(await rejection(() => library.getOrCreateProvider(connection("acmeabsent")))).toBe(error);
  });

  // "a bundled engine's open beside an admission in flight reads the enabled set the admission leaves, never a pending
  // boot" and "a bundled engine's first open admits the library's packages when the enabled set names an engine only
  // they serve" left with LibreDB's move: no engine is bundled, so every open admits first (backlog PP398).

  test("a package engine's getOrCreateProvider answers a cached session-backed provider", async () => {
    // A legacy engine's createDatabaseProvider and getOrCreateProvider answered the factory's own providers; no engine
    // is served by one since LibreDB's move (backlog PP398). The admission below serves the package's engine.
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-listed", engine: "acmelisted" };
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);

    const calls: string[] = [];
    setHooks("acmelisted", {
      open: () => {
        calls.push("open");
        return Promise.resolve({ handle: {} });
      },
      close: () => {
        calls.push("close");
        return Promise.resolve();
      },
    });
    const cached = await library.getOrCreateProvider(connection("acmelisted"), {}, { allowExternalFileAccess: true });
    expect(cached.type).toBe("acmelisted" as never);
    expect(cached.isConnected()).toBe(true);
    expect(getProviderCacheStats().connections).toEqual(["library-acmelisted"]);
    await removeProvider("library-acmelisted");
    expect(calls).toEqual(["open", "close"]);
    expect(cached.isConnected()).toBe(false);
  });

  test("a package engine's getOrCreateProvider reads an absent file access posture as denied, as a legacy engine's cached provider does", async () => {
    // The catalog the cases before installed serves the package's engine with no register row, so its grant refuses a
    // denied posture with core's own sentence.
    const library = libraryAdmission(composedList([]).read);
    expect(serverEngine("acmelisted").kind).toBe("served");
    const calls: string[] = [];
    setHooks("acmelisted", {
      open: () => {
        calls.push("open");
        return Promise.resolve({ handle: {} });
      },
      close: () => {
        calls.push("close");
        return Promise.resolve();
      },
    });

    for (const execution of [undefined, {}, { allowExternalFileAccess: false }]) {
      const refused = await rejection(() => library.getOrCreateProvider(connection("acmelisted"), {}, execution));
      expect(refused).toBeInstanceOf(DatabaseError);
      expect((refused as Error).message).toBe(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE);
      expect((refused as DatabaseError).outcome).toBe("not-sent");
    }
    expect(calls).toEqual([]);
    expect(getProviderCacheStats().size).toBe(0);

    const opened = await library.getOrCreateProvider(connection("acmelisted"), {}, { allowExternalFileAccess: true });
    expect(opened.isConnected()).toBe(true);
    await removeProvider("library-acmelisted");
    expect(calls).toEqual(["open", "close"]);
  });

  test("readSchemaObjects admits on its first call and reads a package engine's relations with their columns through the cached session, under the host's context", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-schema",
      engine: "acmeschema",
      offered: ["objects.tree"],
      edit: (declared) => {
        declared.objects = structuredClone(SCHEMA_MODEL) as never;
      },
    };
    const list = composedList([composedSessionPackage(scratch, pkg).row]);
    const library = libraryAdmission(list.read);
    const opens: OpenContext[] = [];
    const trees: TreeRequest[] = [];
    const widget = { path: ["main", "widgets"], name: "widgets", kind: "item" };
    const id = { name: "id", type: "integer", nullable: false, isPrimary: true };
    setHooks("acmeschema", {
      open: (ctx: unknown) => {
        opens.push(ctx as OpenContext);
        return Promise.resolve({ handle: {} });
      },
      close: () => Promise.resolve(),
      tree: (_handle: unknown, request: unknown) => {
        const asked = request as TreeRequest;
        trees.push(asked);
        if (asked.action === "containers") {
          return Promise.resolve({ containers: [{ path: ["main"], name: "main", level: 0, isSessionDefault: true }] });
        }
        if (asked.action === "list") return Promise.resolve({ objects: [widget] });
        return Promise.resolve({ details: [{ path: widget.path, columns: [id], indexes: [], foreignKeys: [] }] });
      },
    });
    expect(list.reads()).toBe(0);

    // The context is the host's, handed to the open as `getOrCreateProvider` hands it: with none, file access is
    // denied, which the package's engine, granted no row, refuses before any open.
    const refused = await rejection(() => library.readSchemaObjects(connection("acmeschema")));
    expect((refused as Error).message).toBe(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE);
    expect(list.reads()).toBe(1);
    expect(opens).toEqual([]);

    const objects = await library.readSchemaObjects(connection("acmeschema"), { allowExternalFileAccess: true });
    expect(objects).toEqual([
      { name: "widgets", kind: "item", path: ["main", "widgets"], columns: [id], indexes: [], foreignKeys: [] },
    ]);
    expect(opens.map((ctx) => ctx.policy.allowExternalFileAccess)).toEqual([true]);
    expect(trees.map((request) => request.action)).toEqual(["containers", "list", "describeMany"]);
    expect(trees[2]).toMatchObject({ container: ["main"], kind: "item", limit: 1, defaultSql: true });
    // Read through the factory's cached session of the connection, which the cache's removal closes.
    expect(getProviderCacheStats().connections).toEqual(["library-acmeschema"]);
    await removeProvider("library-acmeschema");
    expect(list.reads()).toBe(1);
  });

  test("readSchemaObjects reads a granted server-level engine's connection that names no database in that connection's own database, never the server", async () => {
    forgetServerCatalog();
    const base = serverLevelPackage("@acme/provider-schemaserver", "acmeschemaserver");
    const pkg: SessionPackage = {
      ...base,
      edit: (declared) => {
        base.edit?.(declared);
        const { grants } = packageRow(
          { name: "@acme/provider-schemaserver", version: "1.0.0", digest: "" },
          "acmeschemaserver",
          SERVER_LEVEL_ROW,
        );
        (declared as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
      },
    };
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const opens: OpenContext[] = [];
    const trees: TreeRequest[] = [];
    const widget = { path: ["public", "widgets"], name: "widgets", kind: "item" };
    setHooks("acmeschemaserver", {
      open: (ctx: unknown) => {
        opens.push(ctx as OpenContext);
        return Promise.resolve({ handle: {} });
      },
      close: () => Promise.resolve(),
      tree: (_handle: unknown, request: unknown) => {
        const asked = request as TreeRequest;
        trees.push(asked);
        if (asked.action === "containers") {
          return Promise.resolve({
            containers: [{ path: ["public"], name: "public", level: 0, isSessionDefault: true }],
          });
        }
        if (asked.action === "list") return Promise.resolve({ objects: [widget] });
        return Promise.resolve({ details: [{ path: widget.path, columns: [], indexes: [], foreignKeys: [] }] });
      },
    });
    const server = serverConnection("acmeschemaserver") as unknown as DatabaseConnection;
    const context = { allowExternalFileAccess: true };

    // The providers entry's provider states no catalog sessions, so the read has no server-level arm to take.
    const provider = await library.getOrCreateProvider(server, undefined, context);
    expect(declaresCatalogSessions(provider.getCapabilities())).toBe(false);
    expect(provider.getCapabilities().catalogSessions).toBeUndefined();

    const objects = await library.readSchemaObjects(server, context);
    expect(objects.map((object) => object.path)).toEqual([["public", "widgets"]]);
    // One open, in the connection's own database and not as a server session, read through the three tree requests.
    expect(opens.map((ctx) => ctx.serverLevel)).toEqual([undefined]);
    expect(trees.map((request) => request.action)).toEqual(["containers", "list", "describeMany"]);
    await clearProviderCache();
  });

  test("a composed package's manifest grant is its engine's grant, keyed by its composed digest", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-granted",
      engine: "acmegranted",
      edit: (engine) => {
        const { grants } = packageRow({ name: "@acme/provider-granted", version: "1.0.0", digest: "" }, "acmegranted", {
          agentExecution: true,
        });
        (engine as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
      },
    };
    const composed = composedSessionPackage(scratch, pkg);
    await libraryAdmission(composedList([composed.row]).read).admitBundledProviders();
    const answer = serverEngine("acmegranted");
    if (answer.kind !== "served") throw new Error(`acmegranted answered ${answer.kind}`);
    expect(answer.engine.grants.agentExecution).toBe(true);
    expect(answer.engine.source.digest).toBe(composed.row.digest);
    expect(answer.engine.source.package?.directory).toBeNull();
  });

  test("a composed package stating a grant the register refuses rejects the admission by name", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-overgranted",
      engine: "acmeovergranted",
      edit: (engine) => {
        const { grants } = packageRow(
          { name: "@acme/provider-overgranted", version: "1.0.0", digest: "" },
          "acmeovergranted",
          { statementLanguage: "acmeql" },
        );
        (engine as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
      },
    };
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const error = await rejection(() => library.admitBundledProviders());
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.split("\n")[0]).toBe(
      "The bundled provider package @acme/provider-overgranted 1.0.0 states a grant the grant register refuses:",
    );
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
  });

  test("createDatabaseProvider refuses a type that names no engine, and an engine whose package was refused at admission, by name and not-sent, as a build sends nothing", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-mismatched", engine: "acmemismatched" };
    // A composed manifest other than its entry's: the package is refused at admission, and its engine is unavailable.
    const composed = composedSessionPackage(scratch, pkg, (engine) => {
      (engine as Record<string, unknown>).displayName = "Acme Mismatched";
    });
    const library = libraryAdmission(composedList([composed.row]).read);

    const unknown = await rejection(() => library.createDatabaseProvider(connection("acmenamesnone")));
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect((await library.admitBundledProviders()).refused).toEqual([
      { name: pkg.name, version: "1.0.0", code: "PROVIDER_RECORD_INVALID" },
    ]);
    const unavailable = await rejection(() => library.createDatabaseProvider(connection(pkg.engine)));
    expect(unavailable).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailable as DatabaseError).outcome).toBe("not-sent");
  });

  test("getOrCreateProvider and readSchemaObjects refuse a type that names no engine, and an engine whose package was refused at admission, by name and not-sent, before any open", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-mismatched-cached", engine: "acmemismatchedcached" };
    // A composed manifest other than its entry's: the package is refused at admission, and its engine is unavailable.
    const composed = composedSessionPackage(scratch, pkg, (engine) => {
      (engine as Record<string, unknown>).displayName = "Acme Mismatched";
    });
    const library = libraryAdmission(composedList([composed.row]).read);

    const unknown = await rejection(() => library.getOrCreateProvider(connection("acmenamesnone")));
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    const unknownRead = await rejection(() => library.readSchemaObjects(connection("acmenamesnone")));
    expect(unknownRead).toBeInstanceOf(UnknownProviderError);
    expect((unknownRead as DatabaseError).outcome).toBe("not-sent");
    expect((await library.admitBundledProviders()).refused.map(({ name }) => name)).toEqual([pkg.name]);
    const unavailable = await rejection(() => library.getOrCreateProvider(connection(pkg.engine)));
    expect(unavailable).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailable as DatabaseError).outcome).toBe("not-sent");
    const unavailableRead = await rejection(() => library.readSchemaObjects(connection(pkg.engine)));
    expect(unavailableRead).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailableRead as DatabaseError).outcome).toBe("not-sent");
    expect(getProviderCacheStats().size).toBe(0);
  });
});

/** The names the request-writing fixture's dialect row states for its two request functions. */
const REQUEST_FUNCTIONS = Object.freeze({ table: "treeClickRequest", select: "generateQueryRequest" });

/**
 * Gives a session fixture engine a query dialect of its own whose row names request functions in place of request
 * templates, so the package's entry exports the two functions, each calling the hook of its own name.
 */
function writesRequests(engine: EditableEngine): void {
  engine.editor = {
    ...engine.editor,
    dialect: {
      name: `x${randomUUID().replaceAll("-", "").slice(0, 24)}`,
      withholdsSqlExport: true,
      requestFunctions: { ...REQUEST_FUNCTIONS },
    },
  };
}

/** The name a test data writing fixture's row states for its Generate Test Data function. */
const TEST_DATA_FUNCTION = "testDataRequest";

/** As `writesRequests`, its row naming a Generate Test Data function too. */
function writesTestData(engine: EditableEngine): void {
  writesRequests(engine);
  const dialect = (engine.editor as { dialect: { requestFunctions: Record<string, string> } }).dialect;
  dialect.requestFunctions = { ...dialect.requestFunctions, insert: TEST_DATA_FUNCTION };
}

/** Names the package's own typed literal and bound edit, written on Studio's server. */
function writesSql(engine: EditableEngine): void {
  const writing = withSqlWritingFacts(engine);
  writing.placeholder = "placeholderQuestion";
  writing.export.typedLiteral = "acmeTyped";
  writing.inlineEdit.boundEdit = "acmeBound";
}

describe("the library's SQL writing", () => {
  test("writeEngineSql writes a package engine's export and bound edits as Studio's server does, admitting its packages first", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-writing", engine: "acmewriting", edit: writesSql };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    const marker = randomUUID();
    setHooks(pkg.engine, {
      acmeTyped: (value) => (typeof value === "string" ? `ACME '${value}'` : null),
      acmeBound: (text, _declared, bind) => `ACME(${(bind as (value: string) => string)(text as string)})`,
    });

    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(
      await library.writeEngineSql(connection(pkg.engine), {
        form: "export",
        format: "sql-insert",
        fields: ["id", "tag"],
        rows: [{ id: 7, tag: marker }],
        firstRow: 0,
        tabName: "acme_rows",
      }),
    ).toEqual({ text: `INSERT INTO acme_rows ("id", "tag") VALUES (7, ACME '${marker}');` });
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(
      await library.writeEngineSql(connection(pkg.engine), {
        form: "bound-edit",
        edits: [{ text: marker, declaredType: null }],
      }),
    ).toEqual({ values: ["ACME(?)"], binds: [marker] });

    // A malformed input is refused by name before anything is called, and a form the package names no function for
    // in Studio's sentence.
    expect(
      await rejection(() =>
        library.writeEngineSql(connection(pkg.engine), { form: "bound-edit", edits: [{ text: 1 }] } as never),
      ),
    ).toBeInstanceOf(TypeError);
    const browserWritten = await rejection(() =>
      library.writeEngineSql(connection(pkg.engine), {
        form: "migration",
        diff: { tables: [], summary: { added: 0, removed: 0, modified: 0 }, hasChanges: false },
      }),
    );
    expect((browserWritten as Error).message).toBe(SQL_WRITTEN_IN_BROWSER_SENTENCE);
  });
});

describe("the library's object requests", () => {
  test("the library writes the request a package's function wrote for an object, admitting its packages first", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-requested", engine: "acmerequested", edit: writesRequests };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const last = (args: unknown[]) => (args[0] as readonly string[]).at(-1);
    setHooks(pkg.engine, {
      [REQUEST_FUNCTIONS.table]: (...args) => {
        handed.push(args);
        return `walk ${last(args)}`;
      },
      [REQUEST_FUNCTIONS.select]: (...args) => {
        handed.push(args);
        return `read ${last(args)}`;
      },
    });
    const path = ["u1", marker];

    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(await library.writeObjectRequest(connection(pkg.engine), { form: "table", path, columns: [] })).toBe(
      `walk ${marker}`,
    );
    // The first request for the package's type admitted the composed list, once.
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(await library.writeObjectRequest(connection(pkg.engine), { form: "select", path, columns: [] })).toBe(
      `read ${marker}`,
    );
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    // Each function was handed the path, as a frozen copy, and the input's no columns.
    expect(handed).toHaveLength(2);
    for (const args of handed) {
      expect(args).toEqual([path, [], { namesKey: false, readOnly: false }]);
      expect(args[0]).not.toBe(path);
      expect(Object.isFrozen(args[0])).toBe(true);
    }
  });

  test("writeObjectRequest hands the function the input's columns, and refuses a column of another form by name", async () => {
    // The catalog the first case installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const written = (...args: unknown[]) => {
      handed.push(args);
      const [objectPath, columns] = args as [readonly string[], readonly { name: string; type: string }[]];
      return [objectPath.at(-1), ...columns.map(({ name, type }) => `${name} ${type}`)].join("\n");
    };
    setHooks(engine, { [REQUEST_FUNCTIONS.table]: written, [REQUEST_FUNCTIONS.select]: written });
    const columns = [
      { name: `v${marker}`, type: "Vector(3)" },
      { name: "id", type: "text" },
    ];

    expect(
      await library.writeObjectRequest(connection(engine), { form: "select", path: ["u1", marker], columns }),
    ).toBe(`${marker}\nv${marker} Vector(3)\nid text`);
    expect(handed).toEqual([[["u1", marker], columns, { namesKey: false, readOnly: false }]]);
    const [, handedColumns] = handed[0] as [unknown, readonly object[]];
    expect(handedColumns).not.toBe(columns);
    expect([handedColumns, ...handedColumns].every((value) => Object.isFrozen(value))).toBe(true);

    for (const malformed of [
      [{ name: "id", type: 7 }],
      [{ name: "id", type: "text", isPrimary: true }],
      { name: "id", type: "text" },
    ]) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), {
          form: "select",
          path: ["u1", marker],
          columns: malformed,
        } as unknown as ObjectRequestInput),
      );
      expect({ malformed, type: error instanceof TypeError }).toEqual({ malformed, type: true });
      expect((error as Error).message).toContain('"columns"');
    }
    expect(handed).toHaveLength(1);
  });

  test("the library's writer admits namesKey true in its closed record, hands the function the scope, and refuses any other value", async () => {
    // The catalog the first case installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const handed: unknown[] = [];
    const written = (...args: unknown[]) => {
      handed.push(args[2]);
      const [objectPath, , scope] = args as [readonly string[], unknown, { namesKey: boolean }];
      return `${scope.namesKey ? "read" : "walk"} ${objectPath.at(-1)}`;
    };
    setHooks(engine, { [REQUEST_FUNCTIONS.table]: written, [REQUEST_FUNCTIONS.select]: written });
    const asked = { form: "table", path: ["u1", `${marker}:*`], columns: [] } as const;

    expect(await library.writeObjectRequest(connection(engine), { ...asked, namesKey: true })).toBe(`read ${marker}:*`);
    expect(await library.writeObjectRequest(connection(engine), asked)).toBe(`walk ${marker}:*`);
    expect(handed).toEqual([
      { namesKey: true, readOnly: false },
      { namesKey: false, readOnly: false },
    ]);

    for (const namesKey of [false, "true", 1, null, undefined]) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), { ...asked, namesKey } as unknown as ObjectRequestInput),
      );
      expect({ namesKey, type: error instanceof TypeError }).toEqual({ namesKey, type: true });
      expect((error as Error).message).toBe(`The object request input's ${NAMES_KEY_SENTENCE}.`);
    }
    expect(handed).toHaveLength(2);
  });

  test("the library's writer hands the function the input's readable pieces and its own connection's read-only mode, and refuses an input that states the mode", async () => {
    // The catalog the first case installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const handed: unknown[] = [];
    const written = (...args: unknown[]) => {
      handed.push(args[2]);
      return `walk ${marker}`;
    };
    setHooks(engine, { [REQUEST_FUNCTIONS.table]: written, [REQUEST_FUNCTIONS.select]: written });
    const asked = { form: "table", path: ["u1", marker], columns: [] } as const;
    const readRanges = [
      { key: `${marker}/a` },
      { prefix: `${marker}/b/` },
      { start: `${marker}/c`, end: `${marker}/d` },
    ];

    await library.writeObjectRequest(connection(engine, { readOnly: true }), { ...asked, readRanges });
    await library.writeObjectRequest(connection(engine), { ...asked, form: "select", readRanges: [] });
    await library.writeObjectRequest(connection(engine, { readOnly: true }), asked);
    expect(handed).toEqual([
      { namesKey: false, readRanges, readOnly: true },
      { namesKey: false, readRanges: [], readOnly: false },
      { namesKey: false, readOnly: true },
    ]);
    const [stated] = handed as { readRanges: readonly object[] }[];
    expect(stated.readRanges).not.toBe(readRanges);
    expect([stated.readRanges, ...stated.readRanges].every((value) => Object.isFrozen(value))).toBe(true);
    expect(Object.hasOwn(handed[2] as object, "readRanges")).toBe(false);

    // The mode is the connection's: an input that states it is refused by name, before any call.
    for (const readOnly of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each refusal is its own input's.
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), { ...asked, readOnly } as unknown as ObjectRequestInput),
      );
      expect({ readOnly, type: error instanceof TypeError }).toEqual({ readOnly, type: true });
      expect((error as Error).message).toBe(
        'The object request input holds "readOnly", a member Studio does not read.',
      );
    }
    for (const malformed of [
      undefined,
      { key: marker },
      [{ key: marker, note: "x" }],
      [{ start: marker }],
      [{ key: 1 }],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each refusal is its own input's.
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), {
          ...asked,
          readRanges: malformed,
        } as unknown as ObjectRequestInput),
      );
      expect({ malformed, type: error instanceof TypeError }).toEqual({ malformed, type: true });
      expect((error as Error).message).toBe(`The object request input's ${REQUEST_READ_RANGES_SENTENCE}.`);
    }
    expect(handed).toHaveLength(3);
  });

  test("a declined or refused request rejects in Studio's sentence, quoting nothing the function wrote", async () => {
    // The catalog the case before installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      setHooks(engine, { [REQUEST_FUNCTIONS.table]: () => null, [REQUEST_FUNCTIONS.select]: () => null });
      const declined = await rejection(() =>
        library.writeObjectRequest(connection(engine), { form: "table", path: ["u1", marker], columns: [] }),
      );
      expect(declined).toBeInstanceOf(GeneratorRefusedError);
      expect((declined as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);

      const refused: [string, () => unknown][] = [
        ["over its bound", () => `${marker}${"x".repeat(DIALECT_REQUEST_MAX_BYTES)}`],
        ["holding a tab", () => `walk\u0009${marker}`],
        [
          "a throw",
          () => {
            throw new Error(`no such object ${marker}`);
          },
        ],
      ];
      for (const [name, answer] of refused) {
        setHooks(engine, { [REQUEST_FUNCTIONS.table]: answer, [REQUEST_FUNCTIONS.select]: answer });
        const error = await rejection(() =>
          library.writeObjectRequest(connection(engine), { form: "select", path: ["u1", marker], columns: [] }),
        );
        expect({ name, refused: error instanceof PackageFunctionError }).toEqual({ name, refused: true });
        expect((error as Error).message).not.toContain(marker);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("writeObjectRequest hands Generate Test Data's function the path, the columns, the scope and Studio's value writer, which answers only during the call", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-testdata", engine: "acmetestdata", edit: writesTestData };
    const composed = composedSessionPackage(scratch, pkg);
    const library = libraryAdmission(composedList([composed.row]).read);
    const marker = randomUUID();
    const handed: unknown[][] = [];
    let kept: ((...args: unknown[]) => unknown) | undefined;
    const counted = () => "walk";
    setHooks(pkg.engine, {
      [REQUEST_FUNCTIONS.table]: counted,
      [REQUEST_FUNCTIONS.select]: counted,
      [TEST_DATA_FUNCTION]: (...args: unknown[]) => {
        handed.push(args);
        const value = args[3] as (column: string, name: string, type: string, row: number) => string;
        kept = value as (...args: unknown[]) => unknown;
        return `insert ${(args[0] as string[]).at(-1)} ${value("email", "email", "string", 0)}`;
      },
    });
    const columns = [{ name: "email", type: "string" }];
    const asked = { form: "insert", path: ["u1", marker], columns, rows: 3, unique: ["email"] } as const;
    const written = await library.writeObjectRequest(connection(pkg.engine), asked);
    expect(written).toMatch(new RegExp(`^insert ${marker} user1\\.[0-9a-f]{6}@example\\.com$`));
    expect(handed).toHaveLength(1);
    expect(handed[0]?.slice(0, 3)).toEqual([["u1", marker], columns, { rows: 3, unique: ["email"], readOnly: false }]);
    expect(typeof handed[0]?.[3]).toBe("function");
    // The writer answers only during the call it was handed to.
    expect(() => kept?.("email", "email", "string", 1)).toThrow(TypeError);
    // The read-only mode is the connection's.
    await library.writeObjectRequest({ ...connection(pkg.engine), readOnly: true }, asked);
    expect(handed[1]?.[2]).toEqual({ rows: 3, unique: ["email"], readOnly: true });
  });

  test("writeObjectRequest refuses Generate Test Data's input by the member it holds wrong, and an engine whose row names no such function", async () => {
    // The catalog the case before installed serves the test data writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    let calls = 0;
    const counted = () => {
      calls += 1;
      return "walk";
    };
    setHooks("acmetestdata", {
      [REQUEST_FUNCTIONS.table]: counted,
      [REQUEST_FUNCTIONS.select]: counted,
      [TEST_DATA_FUNCTION]: counted,
    });
    const asked = { form: "insert", path: ["u1", "c"], columns: [{ name: "a", type: "string" }], rows: 2, unique: [] };
    const malformed: [unknown, string][] = [
      [{ ...asked, rows: 0 }, '"rows"'],
      [{ ...asked, rows: 101 }, '"rows"'],
      [{ ...asked, rows: 2.5 }, '"rows"'],
      [{ ...asked, rows: "2" }, '"rows"'],
      [{ ...asked, rows: undefined }, '"rows"'],
      [{ ...asked, unique: ["b"] }, '"unique"'],
      [{ ...asked, unique: "a" }, '"unique"'],
      [{ ...asked, unique: [1] }, '"unique"'],
      [{ ...asked, namesKey: true }, '"namesKey"'],
    ];
    for (const [input, member] of malformed) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each refusal is its own input's.
      const error = await rejection(() =>
        library.writeObjectRequest(connection("acmetestdata"), input as ObjectRequestInput),
      );
      expect({ input, type: error instanceof TypeError }).toEqual({ input, type: true });
      expect((error as Error).message).toContain(member);
    }
    expect(calls).toBe(0);
  });

  test("the library refuses a request for an engine whose package writes none, a malformed input and an unknown type, each by name", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-unasked", engine: "acmeunasked", edit: writesRequests };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    let calls = 0;
    const counted = () => {
      calls += 1;
      return "walk";
    };
    setHooks(pkg.engine, { [REQUEST_FUNCTIONS.table]: counted, [REQUEST_FUNCTIONS.select]: counted });

    // A malformed input is refused by the member it holds wrong, before anything is admitted or called.
    const malformed: [unknown, string][] = [
      [{ form: "total", path: ["a"], columns: [] }, '"form"'],
      [{ form: "table", path: [], columns: [] }, '"path"'],
      [{ form: "table", path: ["a", 1], columns: [] }, '"path"'],
      [{ form: "table", columns: [] }, '"path"'],
      [{ form: "table", path: ["a"] }, '"columns"'],
      [{ form: "table", path: ["a"], columns: [{ name: "id", type: "text", nullable: true }] }, '"columns"'],
      [null, "input"],
      [[], "input"],
      [{ form: "table", path: ["a"], columns: [], scope: [] }, '"scope"'],
    ];
    for (const [input, member] of malformed) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(pkg.engine), input as ObjectRequestInput),
      );
      expect({ input, type: error instanceof TypeError }).toEqual({ input, type: true });
      expect((error as Error).message).toContain(member);
    }
    expect([list.reads(), composed.loads(), calls]).toEqual([0, 0, 0]);

    // A bundled engine's request was refused in the route's sentence, admitting nothing; no engine is bundled since
    // LibreDB's move (backlog PP398).

    // A count of an engine whose package names no count function is refused in the route's sentence, calling nothing.
    const uncounted = await rejection(() =>
      library.writeObjectRequest(connection(pkg.engine), { form: "count", path: ["main", "t"], columns: [] }),
    );
    expect((uncounted as Error).message).toBe(REQUEST_FORM_UNNAMED_SENTENCE);
    expect([list.reads(), composed.loads(), calls]).toEqual([1, 1, 0]);
    // So is Generate Test Data's request of an engine whose row names no such function.
    const unwritten = await rejection(() =>
      library.writeObjectRequest(connection(pkg.engine), {
        form: "insert",
        path: ["main", "t"],
        columns: [],
        rows: 1,
        unique: [],
      }),
    );
    expect((unwritten as Error).message).toBe(REQUEST_FORM_UNNAMED_SENTENCE);
    expect(calls).toBe(0);

    // A type that names no engine admits first, then is refused by name and not-sent, as the factory refuses it.
    const unknown = await rejection(() =>
      library.writeObjectRequest(connection("acmenamesnone"), { form: "table", path: ["a"], columns: [] }),
    );
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect([list.reads(), composed.loads(), calls]).toEqual([1, 1, 0]);
  });

  test("the library writes the request a package's row action function wrote, handed the action, the kind and its own connection's read-only mode", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-rowacts",
      engine: "acmerowacts",
      offered: ["objects.tree"],
      edit: writesRowActions,
    };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    const marker = randomUUID();
    const handed: unknown[][] = [];
    setHooks(pkg.engine, {
      [ROW_ACTION_FUNCTION]: (...args) => {
        handed.push(args);
        const [objectPath, actionId, scope] = args as [readonly string[], string, { kind: string; readOnly: boolean }];
        return `${actionId} ${objectPath.at(-1)} ${scope.kind} ${scope.readOnly}`;
      },
    });
    const path = ["u1", marker];
    const asked = { form: "rowAction", path, action: "inspect", kind: "widgets" } as const;

    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(await library.writeObjectRequest(connection(pkg.engine), asked)).toBe(`inspect ${marker} widgets false`);
    // The first request for the package's type admitted the composed list, once.
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(
      await library.writeObjectRequest(connection(pkg.engine, { readOnly: true }), { ...asked, action: "trace" }),
    ).toBe(`trace ${marker} widgets true`);
    expect(handed).toEqual([
      [path, "inspect", { kind: "widgets", readOnly: false }],
      [path, "trace", { kind: "widgets", readOnly: true }],
    ]);
    const [first] = handed as [readonly string[], string, object][];
    expect(first?.[0]).not.toBe(path);
    expect([first?.[0], first?.[2]].every((value) => Object.isFrozen(value))).toBe(true);

    // A declined row action rejects in Studio's sentence; a throw quotes nothing the function wrote.
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      setHooks(pkg.engine, { [ROW_ACTION_FUNCTION]: () => null });
      const declined = await rejection(() => library.writeObjectRequest(connection(pkg.engine), asked));
      expect(declined).toBeInstanceOf(GeneratorRefusedError);
      expect((declined as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);
      setHooks(pkg.engine, {
        [ROW_ACTION_FUNCTION]: () => {
          throw new Error(`no such widget ${marker}`);
        },
      });
      const thrown = await rejection(() => library.writeObjectRequest(connection(pkg.engine), asked));
      expect(thrown).toBeInstanceOf(PackageFunctionError);
      expect((thrown as Error).message).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });

  test("the library refuses a row action its engine does not declare for the kind, and a row action input holding any member of another form, before any call", async () => {
    // The catalog the case before installed serves the row action package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerowacts";
    let calls = 0;
    setHooks(engine, {
      [ROW_ACTION_FUNCTION]: () => {
        calls += 1;
        return "inspect";
      },
    });
    const asked = { form: "rowAction", path: ["u1", "w1"], action: "inspect", kind: "widgets" } as const;

    // An action the model does not declare, a kind that declares it not, and a kind of no action: refused in the
    // route's sentence, the package never called.
    for (const [action, kind] of [
      ["undeclared", "widgets"],
      ["inspect", "gadgets"],
      ["inspect", "nowhere"],
    ]) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), { ...asked, action: action as string, kind: kind as string }),
      );
      expect({ action, kind, type: error instanceof Error && !(error instanceof TypeError) }).toEqual({
        action,
        kind,
        type: true,
      });
      expect((error as Error).message).toBe(UNDECLARED_ROW_ACTION_SENTENCE);
    }

    // A malformed row action input is refused by the member it holds wrong; a member of the other form, or the
    // read-only mode, is not one Studio reads for a row action.
    const malformed: [unknown, string][] = [
      [{ form: "rowAction", path: ["u1", "w1"], kind: "widgets" }, '"action"'],
      [{ ...asked, action: "" }, '"action"'],
      [{ ...asked, action: 7 }, '"action"'],
      [{ form: "rowAction", path: ["u1", "w1"], action: "inspect" }, '"kind"'],
      [{ ...asked, kind: ["widgets"] }, '"kind"'],
      [{ ...asked, path: [] }, '"path"'],
      [{ ...asked, columns: [] }, '"columns"'],
      [{ ...asked, namesKey: true }, '"namesKey"'],
      [{ ...asked, readRanges: [] }, '"readRanges"'],
      [{ ...asked, readOnly: false }, '"readOnly"'],
      // And a request of the two other forms holds no row action member.
      [{ form: "table", path: ["u1", "w1"], columns: [], action: "inspect" }, '"action"'],
      [{ form: "select", path: ["u1", "w1"], columns: [], kind: "widgets" }, '"kind"'],
    ];
    for (const [input, member] of malformed) {
      const error = await rejection(() => library.writeObjectRequest(connection(engine), input as ObjectRequestInput));
      expect({ input, type: error instanceof TypeError }).toEqual({ input, type: true });
      expect((error as Error).message).toContain(member);
    }
    const form = await rejection(() =>
      library.writeObjectRequest(connection(engine), { ...asked, form: "total" } as unknown as ObjectRequestInput),
    );
    expect((form as Error).message).toBe(
      'The object request input\'s "form" must be "table", "select", "count", "insert" or "rowAction".',
    );
    expect(calls).toBe(0);

    // A bundled engine's row action was refused in the route's sentence; none is bundled since LibreDB's move (PP398).
  });
});

/** The name the row action fixture's dialect row states for its row action function. */
const ROW_ACTION_FUNCTION = "rowActionRequest";

/**
 * Gives a session fixture engine `PLANTED_ROW_ACTION_MODEL`, whose kind `widgets` declares the row actions `inspect`
 * and `trace` and whose kind `gadgets` declares none, and a query dialect of its own whose row names the two request
 * functions and the row action function, so the package's entry exports the three, each calling the hook of its name.
 */
function writesRowActions(engine: EditableEngine): void {
  writesRequests(engine);
  (engine as Record<string, unknown>).objects = structuredClone(PLANTED_ROW_ACTION_MODEL);
  const dialect = engine.editor?.dialect as Record<string, unknown>;
  dialect.requestFunctions = { ...REQUEST_FUNCTIONS, rowAction: ROW_ACTION_FUNCTION };
}

/**
 * A package whose statement language names the planted confirmation reader (`namingConfirmationReader`) with
 * `confirmation`, its manifest stating the grants a register row reviewing its grammar and its language data grants,
 * as the library's build composes a package's own grants; `reviewed` false states none, so no row reviewed its language.
 */
function readsConfirmation(
  name: string,
  engine: string,
  confirmation: PlantedConfirmation = DROP_CONFIRMATION,
  reviewed = true,
): SessionPackage {
  const naming = (declared: EditableEngine) => namingConfirmationReader(declared, confirmation);
  if (!reviewed) return { name, engine, edit: naming };
  const { grants } = packageRow({ name, version: "1.0.0", digest: "" }, engine, {
    grammarSha256: declaredGrammarSha256({ name, engine, edit: naming }),
    statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
    languageSha256: declaredLanguageSha256(admittedManifest(engine, naming)),
    decidesAlone: confirmation.decidesAlone,
    readsSqlText: false,
  });
  return {
    name,
    engine,
    edit: (declared) => {
      naming(declared);
      (declared as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
    },
  };
}

/**
 * Sets `engine`'s hooks: its confirmation reader is `reader`, and its open, close and execute only record their call,
 * since no verdict opens a session; answers every call the package received, by name.
 */
function plantedReader(engine: string, reader: (text: string) => unknown): string[] {
  const called: string[] = [];
  const record = (name: string) => () => {
    called.push(name);
    return Promise.reject(new Error(`the verdict called ${name}`));
  };
  setHooks(engine, {
    open: record("open"),
    close: record("close"),
    execute: record("execute"),
    [PLANTED_CONFIRMATION_FUNCTION]: (...args: unknown[]) => {
      called.push("reader");
      return reader(args[0] as string);
    },
  });
  return called;
}

/**
 * The planted reader: a text of more than one line is refused with `sentence`, one starting with `drop` names `drop`
 * and asks `typed` of it where it is given, and any other names no operation.
 */
function refusingOrNamingDrop(sentence: string, typed?: (text: string) => unknown): (text: string) => unknown {
  return (text) => {
    if (text.includes("\n")) return { kind: "refusal", sentence };
    if (!text.startsWith("drop")) return { kind: "operations", operations: [] };
    return typed === undefined
      ? { kind: "operations", operations: ["drop"] }
      : { kind: "operations", operations: ["drop"], typed: typed(text) };
  };
}

/** The record the server's catalog serves for `engine`, which the run gate reads. */
function servedRecord(engine: string): EngineRecord {
  const answer = serverEngine(engine);
  if (answer.kind !== "served") throw new Error(`${engine} answered ${answer.kind}`);
  return answer.engine;
}

/** The run gate's answer to `sql` sent with `confirmation: "ask"` on `on`, a connection of `record`'s engine. */
function gated(record: EngineRecord, on: DatabaseConnection, sql: string): Promise<RunGateDecision> {
  return gateRun(
    {
      route: "query",
      issuer: runConfirmationIssuerForSession({ username: "alice", role: "user", iat: 1_700_000_000 }),
      connection: on as EngineConnection,
      engine: record,
      catalog: undefined,
      sql,
      params: undefined,
      confirmation: "ask",
      explain: false,
    },
    () => Date.UTC(2026, 11, 7, 12, 0, 0),
  );
}

describe("the library's object profile", () => {
  /** A connection of `engine` with its own id, the host's file access and a password generated at run time. */
  const profiled = (engine: string, extra: Partial<DatabaseConnection> = {}) =>
    connection(engine, { id: `profile-${randomUUID()}`, password: randomUUID(), ...extra });
  const context = { allowExternalFileAccess: true };

  /** Hooks for `engine`'s package: each open, close and execute counted, its execute `execute`. */
  const profileHooks = (engine: string, execute: (handle: unknown, request: unknown) => Promise<unknown>) => {
    const seen = { opens: 0, closes: 0, statements: [] as string[] };
    setHooks(engine, {
      open: () => {
        seen.opens += 1;
        return Promise.resolve({ handle: {} });
      },
      close: () => {
        seen.closes += 1;
        return Promise.resolve();
      },
      health: () => Promise.resolve({}),
      execute: (handle: unknown, request: unknown) => {
        seen.statements.push((request as { statement: string }).statement);
        return execute(handle, request);
      },
    });
    return seen;
  };

  /** A library over one package of `engine`, its catalog forgotten first, and how many times it read its list. */
  const profileLibrary = (engine: string, edit?: (declared: EditableEngine) => void) => {
    forgetServerCatalog();
    const list = composedList([
      composedSessionPackage(scratch, {
        name: `@acme/provider-${engine}`,
        engine,
        ...(edit === undefined ? {} : { edit }),
      }).row,
    ]);
    return { library: libraryAdmission(list.read), reads: list.reads };
  };

  test.each([
    ["an input that is no record", [["s1", "items"]], "must be a record holding a path and columns"],
    ["a missing path", { columns: ["id"] }, '"path" must be a list of one or more texts naming an object'],
    ["an empty path", { path: [], columns: ["id"] }, '"path" must be a list of one or more texts naming an object'],
    ["a path holding no text", { path: ["s1", 2], columns: ["id"] }, '"path" must be a list'],
    ["columns that are no list", { path: ["items"], columns: "id" }, '"columns" must be a list of texts'],
    ["a column that is no text", { path: ["items"], columns: ["id", null] }, '"columns" must be a list of texts'],
    ["an unknown member", { path: ["items"], columns: ["id"], catalog: "c" }, 'holds "catalog", a member Studio'],
  ])("refuses %s before it admits anything, naming the member", async (_label, input, sentence) => {
    const { library, reads } = profileLibrary("acmeprofileinput");
    const seen = profileHooks("acmeprofileinput", parityExecute);
    const refused = await rejection(() =>
      library.readObjectProfile(profiled("acmeprofileinput"), input as never, context),
    );
    expect(refused).toBeInstanceOf(TypeError);
    expect((refused as Error).message).toStartWith("readObjectProfile's input");
    expect((refused as Error).message).toContain(sentence);
    expect([reads(), seen.opens]).toEqual([0, 0]);
  });

  test("refuses a signal that is no AbortSignal before it admits anything", async () => {
    const { library, reads } = profileLibrary("acmeprofilesignal");
    const refused = await rejection(() =>
      library.readObjectProfile(
        profiled("acmeprofilesignal"),
        { path: PARITY_PATH, columns: PARITY_COLUMNS },
        context,
        { signal: { aborted: false } as never },
      ),
    );
    expect(refused).toBeInstanceOf(TypeError);
    expect((refused as Error).message).toBe("readObjectProfile's options.signal must be an AbortSignal.");
    expect(reads()).toBe(0);
  });

  test("refuses an engine whose record offers no column profile and a statement timeout the host cannot wait on, and opens nothing", async () => {
    const { library } = profileLibrary("acmeprofilenone", (engine) => {
      (engine.editor as Record<string, unknown>).withholdsColumnProfile = true;
    });
    const seen = profileHooks("acmeprofilenone", parityExecute);
    const input = { path: PARITY_PATH, columns: PARITY_COLUMNS };
    const none = await rejection(() => library.readObjectProfile(profiled("acmeprofilenone"), input, context));
    expect([(none as DatabaseError).code, (none as DatabaseError).outcome, (none as Error).message]).toEqual([
      ApiErrorCode.FACET_NOT_OFFERED,
      "not-sent",
      "This connection's engine offers no column profile in this LibreDB Studio, so Studio opened nothing.",
    ]);

    const offered = profileLibrary("acmeprofiletimeout").library;
    const timed = profileHooks("acmeprofiletimeout", parityExecute);
    const timeout = await rejection(() =>
      offered.readObjectProfile(profiled("acmeprofiletimeout", { queryTimeout: -1 }), input, context),
    );
    expect((timeout as Error).message).toBe(QUERY_TIMEOUT_REFUSAL);
    expect([seen.opens, timed.opens]).toEqual([0, 0]);
  });

  test("answers the profile of an object: its total, each column's figures and the first columns' samples, the parity fixture's", async () => {
    const { library, reads } = profileLibrary("acmeprofileparity");
    const seen = profileHooks("acmeprofileparity", parityExecute);
    const input = Object.freeze({ path: PARITY_PATH, columns: PARITY_COLUMNS });
    expect(await library.readObjectProfile(profiled("acmeprofileparity"), input, context)).toEqual(PARITY_PROFILE);
    expect([reads(), seen.opens, seen.statements.length]).toEqual([1, 1, 4]);
  });

  test("answers the profile of an engine that names a count request function from the documents its select request reads", async () => {
    const engine = "acmeprofiledocs";
    const { library } = profileLibrary(engine, writesDocumentRequests);
    const select = `read ${randomUUID()}`;
    const count = `count ${randomUUID()}`;
    const seen = profileHooks(engine, (_handle, request) => {
      const { statement } = request as { statement: string };
      if (statement === select) {
        return answerOf(
          ["name", "address"],
          [
            ["ada", { city: "Oslo" }],
            [null, { city: "Rome" }],
          ],
        );
      }
      return answerOf(["n"], [[BigInt(40)]]);
    });
    const handed: unknown[][] = [];
    setHooks(engine, {
      ...((globalThis as Record<symbol, unknown>)[Symbol.for(`libredb-test.${engine}`)] as Record<string, never>),
      treeClickRequest: () => null,
      generateQueryRequest: (...args: unknown[]) => {
        handed.push(["select", ...args]);
        return select;
      },
      countRequest: (...args: unknown[]) => {
        handed.push(["count", ...args]);
        return count;
      },
    });
    const answer = await library.readObjectProfile(
      profiled(engine),
      { path: ["shop", "people"], columns: ["name", "address.city"] },
      context,
    );
    expect(answer).toEqual({
      tableName: "people",
      totalRows: 40,
      columns: [
        {
          name: "name",
          type: "string",
          totalRows: 40,
          nullCount: 1,
          nullPercent: 50,
          distinctCount: 1,
          sampleValues: ["ada", "NULL"],
        },
        {
          name: "address.city",
          type: "string",
          totalRows: 40,
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 2,
          sampleValues: ["Oslo", "Rome"],
        },
      ],
    });
    // The read-only mode is the connection's, told to the package's functions.
    const scope = { namesKey: false, readOnly: false };
    expect(handed).toEqual([
      [
        "select",
        ["shop", "people"],
        [
          { name: "name", type: "" },
          { name: "address.city", type: "" },
        ],
        { ...scope, sampleSize: 1000 },
      ],
      ["count", ["shop", "people"], [], scope],
    ]);
    expect(seen.statements).toEqual([select, count]);
  });

  /** A library over one package whose engine opens a local file, granted `deniedFileAccessRefusal`. */
  const fileLibrary = (engine: string, deniedFileAccessRefusal: string | null) =>
    profileLibrary(engine, (declared) => {
      opensLocalFile(declared);
      // Left out, the posture claim reads true (#3252).
      delete declared.policy.readsFileAccessPosture;
      const { grants } = packageRow({ name: `@acme/provider-${engine}`, version: "1.0.0", digest: "" }, engine, {
        opensLocalFile: true,
        readsFileAccessPosture: true,
        deniedFileAccessRefusal,
      });
      (declared as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
    }).library;

  test("a connection that opens a file is refused under {} where its engine refuses denied file access, before any open, and is read where the host grants the access", async () => {
    const refusal = `This engine opens no file with file access denied (${randomUUID()}).`;
    const library = fileLibrary("acmeprofilefile", refusal);
    const seen = profileHooks("acmeprofilefile", parityExecute);
    const file = profiled("acmeprofilefile", { database: path.join(scratch, "profile-file.db") });
    const input = { path: PARITY_PATH, columns: PARITY_COLUMNS };

    for (const denied of [undefined, {}]) {
      const refused = await rejection(() => library.readObjectProfile(file, input, denied));
      expect([(refused as Error).message, (refused as DatabaseError).outcome]).toEqual([refusal, "not-sent"]);
    }
    expect(seen.opens).toBe(0);
    expect(await library.readObjectProfile(file, input, context)).toEqual(PARITY_PROFILE);
    expect(seen.opens).toBe(1);
  });

  test("a connection that opens a file is read under {} on a session of its own with file access denied where its engine refuses no denied access", async () => {
    const library = fileLibrary("acmeprofileposture", null);
    const postures: unknown[] = [];
    setHooks("acmeprofileposture", {
      open: (ctx: unknown) => {
        postures.push((ctx as OpenContext).policy.allowExternalFileAccess);
        return Promise.resolve({ handle: {} });
      },
      close: () => Promise.resolve(),
      execute: parityExecute,
    });
    const file = profiled("acmeprofileposture", { database: path.join(scratch, "profile-posture.db") });
    const input = { path: PARITY_PATH, columns: PARITY_COLUMNS };

    // The host's other reads grant the access; the profile under {} does not read on their session.
    await library.getOrCreateProvider(file, {}, context);
    expect(await library.readObjectProfile(file, input, {})).toEqual(PARITY_PROFILE);
    expect(await library.readObjectProfile(file, input, context)).toEqual(PARITY_PROFILE);
    expect(postures).toEqual([true, false]);
  });

  test("names the columns past the limit and profiles none of them", async () => {
    const { library } = profileLibrary("acmeprofilewide");
    const seen = profileHooks("acmeprofilewide", (_handle, request) => {
      const { statement } = request as { statement: string };
      if (statement.startsWith("SELECT COUNT(*) AS total FROM")) return answerOf(["total"], [[1]]);
      if (statement.startsWith("SELECT COUNT(*) AS total_count")) {
        return answerOf(
          ["total_count", "non_null_count", "distinct_count", "min_value", "max_value"],
          [[1, 1, 1, 1, 1]],
        );
      }
      return answerOf([], []);
    });
    const columns = Array.from({ length: 22 }, (_, at) => `c${at}`);
    const answer = await library.readObjectProfile(profiled("acmeprofilewide"), { path: ["wide"], columns }, context);
    expect(answer.columns.map(({ name }) => name)).toEqual(columns.slice(0, 20));
    expect(answer.omittedColumns).toEqual(["c20", "c21"]);
    // The count, one statement per profiled column, and one sample.
    expect(seen.statements).toHaveLength(22);
    expect(seen.statements.some((statement) => statement.includes('"c20"'))).toBe(false);
  });

  test("refuses a profile with no column after the open, in the route's sentence, and sends nothing", async () => {
    const { library } = profileLibrary("acmeprofileempty");
    const seen = profileHooks("acmeprofileempty", parityExecute);
    const refused = await rejection(() =>
      library.readObjectProfile(profiled("acmeprofileempty"), { path: ["items"], columns: [] }, context),
    );
    expect((refused as Error).message).toBe("No columns to profile");
    expect([seen.opens, seen.statements]).toEqual([1, []]);
  });

  test("reads on the connection's cached session, opened once across two calls, and leaves no read marked on it", async () => {
    await clearProviderCache();
    const { library } = profileLibrary("acmeprofilecached");
    const seen = profileHooks("acmeprofilecached", parityExecute);
    const held = profiled("acmeprofilecached");
    const input = { path: PARITY_PATH, columns: PARITY_COLUMNS };
    await library.readObjectProfile(held, input, context);
    await library.readObjectProfile(held, input, context);
    expect([seen.opens, seen.statements.length]).toEqual([1, 8]);
    expect(getProviderCacheStats().connections).toEqual([held.id]);
    // No read is left marked running on the entry: the idle sweep closes it.
    expect(await evictIdleProviders(0)).toBe(1);
    expect(seen.closes).toBe(1);
  });

  test("withholds the connection's credentials from a read's failure and from a measure's refusal, and leaves no read marked on the session", async () => {
    await clearProviderCache();
    const { library } = profileLibrary("acmeprofileleak");
    const held = profiled("acmeprofileleak");
    const password = held.password as string;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const failing = profileHooks("acmeprofileleak", (handle, request) =>
        (request as { statement: string }).statement.startsWith('SELECT COUNT(*) AS total_count, COUNT("id")')
          ? Promise.reject(new Error(`authentication failed for ${password}`))
          : parityExecute(handle, request),
      );
      const answer = await library.readObjectProfile(held, { path: PARITY_PATH, columns: PARITY_COLUMNS }, context);
      expect(JSON.stringify(answer)).not.toContain(password);
      expect(answer.columns[0]?.error ?? answer.columns[0]?.warnings).toBeDefined();

      profileHooks("acmeprofileleak", () => Promise.reject(new Error(`authentication failed for ${password}`)));
      const failed = await rejection(() =>
        library.readObjectProfile(held, { path: PARITY_PATH, columns: PARITY_COLUMNS }, context),
      );
      // A package granted no words: Studio's sentence naming the call, never the package's.
      expect((failed as Error).message).toBe(
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      );
      expect(`${(failed as Error).message} ${(failed as Error).stack}`).not.toContain(password);
      expect(failing.opens).toBe(1);
      expect(await evictIdleProviders(0)).toBe(1);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("stops when the caller's signal aborts, sends no further read, and leaves no read marked on the session", async () => {
    await clearProviderCache();
    const { library } = profileLibrary("acmeprofileabort");
    const started = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<unknown>();
    const seen = profileHooks("acmeprofileabort", () => {
      started.resolve();
      return answered.promise;
    });
    const controller = new AbortController();
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const read = rejection(() =>
        library.readObjectProfile(
          profiled("acmeprofileabort"),
          { path: PARITY_PATH, columns: PARITY_COLUMNS },
          context,
          { signal: controller.signal },
        ),
      );
      await started.promise;
      controller.abort();
      const stopped = await read;
      expect([(stopped as DatabaseError).code, (stopped as Error).message]).toEqual([
        ApiErrorCode.QUERY_CANCELLED,
        "The query was cancelled.",
      ]);
      expect(seen.statements).toHaveLength(1);
      // The read the stop answered settles; then nothing is marked on the session.
      answered.resolve(await answerOf(["total"], [[1]]));
      await answered.promise;
      await Bun.sleep(0);
      expect(seen.statements).toHaveLength(1);
      expect(await evictIdleProviders(0)).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the library's statement verdict", () => {
  test("readStatementVerdict answers a planted package's reader's verdict as Studio's run gate answers it, admitting its packages first", async () => {
    forgetServerCatalog();
    forgetUsedRunConfirmations();
    const pkg = readsConfirmation("@acme/provider-verdict", "acmeverdict");
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    const sentence = `Send one statement per run (${randomUUID()}).`;
    const called = plantedReader(
      pkg.engine,
      refusingOrNamingDrop(sentence, (text) => ({ type: "text", text: text.slice("drop ".length) })),
    );
    const on = connection(pkg.engine);
    const marker = randomUUID();

    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    const refused = await library.readStatementVerdict(on, "get a\nget b");
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(refused).toEqual({ decision: "refuse", refusal: sentence });
    const record = servedRecord(pkg.engine);
    const gateRefused = await gated(record, on, "get a\nget b");
    if (gateRefused.kind !== "answer") throw new Error("the gate ran the refused text");
    expect([gateRefused.status, gateRefused.body.code, gateRefused.body.error]).toEqual([
      400,
      ApiErrorCode.STATEMENT_REFUSED,
      sentence,
    ]);

    const asked = await library.readStatementVerdict(on, `drop ${marker}`);
    expect(asked).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "text", expected: marker },
    });
    const gateAsked = await gated(record, on, `drop ${marker}`);
    if (gateAsked.kind !== "answer") throw new Error("the gate ran the asked text");
    expect(gateAsked.status).toBe(428);
    expect(gateAsked.body.confirmation?.typedConfirmation).toEqual(
      asked.decision === "confirm" ? asked.typedConfirmation : null,
    );

    expect(await library.readStatementVerdict(on, `get ${marker}`)).toEqual({ decision: "run" });
    expect(await gated(record, on, `get ${marker}`)).toEqual({ kind: "run", unconfirmed: false });

    // The verdict reads the package's reader alone: no session is opened and nothing is executed.
    expect(called.filter((name) => name !== "reader")).toEqual([]);
    expect(called.length).toBeGreaterThan(0);
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
  });

  test("readStatementVerdict hands the reader no text past the language's bound or the SDK's ceiling", async () => {
    forgetServerCatalog();
    const bounded = readsConfirmation("@acme/provider-verdict-bounded", "acmeverdictbounded", {
      ...DROP_CONFIRMATION,
      maxTextBytes: 32,
    });
    const unbounded = readsConfirmation("@acme/provider-verdict-unbounded", "acmeverdictunbounded");
    const library = libraryAdmission(
      composedList([composedSessionPackage(scratch, bounded).row, composedSessionPackage(scratch, unbounded).row]).read,
    );
    const boundedCalls = plantedReader(bounded.engine, refusingOrNamingDrop(randomUUID()));
    const unboundedCalls = plantedReader(unbounded.engine, refusingOrNamingDrop(randomUUID()));

    // Over the declared bound: refused with the bound's own sentence, the reader never handed it.
    const over = `get ${"x".repeat(36)}`;
    expect(new TextEncoder().encode(over).length).toBe(40);
    expect(await library.readStatementVerdict(connection(bounded.engine), over)).toEqual({
      decision: "refuse",
      refusal: consoleTextOverLimit(over, 32) as string,
    });
    expect(boundedCalls).toEqual([]);
    // At the bound: the reader is handed it once.
    const at = `get ${"x".repeat(28)}`;
    expect(await library.readStatementVerdict(connection(bounded.engine), at)).toEqual({ decision: "run" });
    expect(boundedCalls).toEqual(["reader"]);

    // No declared bound: a text past the SDK's ceiling is asked about, unread, as the run gate asks.
    const past = `get ${"x".repeat(CONFIRMATION_TEXT_MAX_BYTES - 3)}`;
    expect(await library.readStatementVerdict(connection(unbounded.engine), past)).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    expect(unboundedCalls).toEqual([]);
  });

  test("readStatementVerdict refuses a statement that is no text before anything is admitted, an engine whose statements the browser reads in Studio's sentence, and a type that names no engine by name", async () => {
    forgetServerCatalog();
    const reading = readsConfirmation("@acme/provider-verdict-checked", "acmeverdictchecked");
    const browser: SessionPackage = { name: "@acme/provider-verdict-browser", engine: "acmeverdictbrowser" };
    const first = composedSessionPackage(scratch, reading);
    const second = composedSessionPackage(scratch, browser);
    const list = composedList([first.row, second.row]);
    const library = libraryAdmission(list.read);
    const readingCalls = plantedReader(reading.engine, refusingOrNamingDrop(randomUUID()));
    const browserCalls = plantedReader(browser.engine, refusingOrNamingDrop(randomUUID()));

    for (const statement of [1, undefined, { text: "get items" }]) {
      const error = await rejection(() => library.readStatementVerdict(connection(reading.engine), statement as never));
      expect({ statement, type: error instanceof TypeError }).toEqual({ statement, type: true });
      expect((error as Error).message).toBe("The statement must be a text.");
    }
    expect([list.reads(), first.loads(), second.loads()]).toEqual([0, 0, 0]);
    expect(readingCalls).toEqual([]);

    const inBrowser = await rejection(() => library.readStatementVerdict(connection(browser.engine), "drop items"));
    expect(inBrowser).toBeInstanceOf(Error);
    expect((inBrowser as Error).message).toBe(VERDICT_READ_IN_BROWSER_SENTENCE);
    expect(browserCalls).toEqual([]);

    const unknown = await rejection(() => library.readStatementVerdict(connection("acmenamesnone"), "drop items"));
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect([list.reads(), first.loads(), second.loads()]).toEqual([1, 1, 1]);
  });

  test("a typed ask of the connection's name expects the name of the connection the host passes, and a connection with no name is refused", async () => {
    forgetServerCatalog();
    const pkg = readsConfirmation("@acme/provider-verdict-named", "acmeverdictnamed");
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const target = randomUUID();
    plantedReader(
      pkg.engine,
      refusingOrNamingDrop(randomUUID(), () => ({ type: "connection-name", targets: [target] })),
    );
    const name = `Keys ${randomUUID()}`;

    expect(await library.readStatementVerdict(connection(pkg.engine, { name }), `drop ${target}`)).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: name, targets: [target] },
    });
    expect(await library.readStatementVerdict(connection(pkg.engine, { name: "" }), `drop ${target}`)).toEqual({
      decision: "refuse",
      refusal: TYPED_NAME_MISSING_REFUSAL,
    });
  });

  test("readStatementVerdict reads no environment: a production connection is asked what any other is", async () => {
    forgetServerCatalog();
    const pkg = readsConfirmation("@acme/provider-verdict-production", "acmeverdictproduction");
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    plantedReader(pkg.engine, refusingOrNamingDrop(randomUUID()));
    const marker = randomUUID();

    for (const text of [`drop ${marker}`, `get ${marker}`]) {
      const plain = await library.readStatementVerdict(connection(pkg.engine), text);
      const production = await library.readStatementVerdict(
        connection(pkg.engine, { environment: "production" }),
        text,
      );
      expect({ text, production }).toEqual({ text, production: plain });
    }
    expect(
      await library.readStatementVerdict(connection(pkg.engine, { environment: "production" }), `drop ${marker}`),
    ).toEqual({ decision: "confirm", unreadable: false, typedConfirmation: null });
  });

  test("an engine whose register row did not review its language data is asked about every statement, and its reader is never called", async () => {
    forgetServerCatalog();
    const pkg = readsConfirmation(
      "@acme/provider-verdict-unreviewed",
      "acmeverdictunreviewed",
      DROP_CONFIRMATION,
      false,
    );
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const called = plantedReader(pkg.engine, refusingOrNamingDrop(randomUUID()));

    for (const text of ["get a\nget b", "drop items", "get items"]) {
      const verdict = await library.readStatementVerdict(connection(pkg.engine), text);
      expect({ text, decision: verdict.decision }).toEqual({ text, decision: "confirm" });
      expect(verdict.decision === "confirm" ? verdict.typedConfirmation : undefined).toBeNull();
    }
    expect(called).toEqual([]);
  });

  test("a reader that throws is read as unreadable, so the verdict asks", async () => {
    forgetServerCatalog();
    const pkg = readsConfirmation("@acme/provider-verdict-throwing", "acmeverdictthrowing");
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const called = plantedReader(pkg.engine, () => {
      throw new Error(randomUUID());
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(await library.readStatementVerdict(connection(pkg.engine), "get items")).toEqual({
        decision: "confirm",
        unreadable: false,
        typedConfirmation: null,
      });
      expect(called).toEqual(["reader"]);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("readStatementVerdict hands the reader the sanitized connection context, agrees with gateRun, and opens no session", async () => {
    forgetServerCatalog();
    forgetUsedRunConfirmations();
    const naming = (declared: EditableEngine) => {
      namingConfirmationReader(declared, DROP_CONFIRMATION);
      withDeclaredFields([
        { name: "writes", class: "public", cacheKey: true },
        { name: "apiToken", class: "secret", cacheKey: true },
      ])(declared);
    };
    const { grants } = packageRow(
      { name: "@acme/provider-verdict-conn", version: "1.0.0", digest: "" },
      "acmeverdictconn",
      {
        grammarSha256: declaredGrammarSha256({
          name: "@acme/provider-verdict-conn",
          engine: "acmeverdictconn",
          edit: naming,
        }),
        statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
        languageSha256: declaredLanguageSha256(admittedManifest("acmeverdictconn", naming)),
        decidesAlone: true,
        readsSqlText: false,
        connectionFieldClasses: [{ field: "writes", class: "public" }],
      },
    );
    const pkg: SessionPackage = {
      name: "@acme/provider-verdict-conn",
      engine: "acmeverdictconn",
      edit: (declared) => {
        naming(declared);
        (declared as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
      },
    };
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const seen: unknown[][] = [];
    const called: string[] = [];
    const record = (name: string) => () => {
      called.push(name);
      return Promise.reject(new Error(`the verdict called ${name}`));
    };
    setHooks(pkg.engine, {
      open: record("open"),
      close: record("close"),
      execute: record("execute"),
      [PLANTED_CONFIRMATION_FUNCTION]: (...args: unknown[]) => {
        called.push("reader");
        seen.push(args);
        const [text, conn] = args as [string, ConfirmationConnection | undefined];
        if (!text.startsWith("drop")) return { kind: "operations", operations: [] };
        if (conn?.readOnly === true) {
          return {
            kind: "refusal",
            sentence: conn.seedId === undefined ? "Read-only connection." : "Read-only seed.",
          };
        }
        if (conn !== undefined && !conn.withheld.includes("writes") && conn.fields.writes !== "allow") {
          return { kind: "refusal", sentence: "Writes are not allowed." };
        }
        return { kind: "operations", operations: ["drop"] };
      },
    });

    const secret = randomUUID();
    const base = connection(pkg.engine, { password: secret, apiToken: secret } as Partial<DatabaseConnection>);
    const restricted = { ...base, writes: "refuse" } as DatabaseConnection;
    const writable = { ...base, writes: "allow" } as DatabaseConnection;
    const readOnlySeed = {
      ...base,
      id: "seed:s1",
      seedId: "s1",
      readOnly: true,
      writes: "allow",
    } as DatabaseConnection;

    expect(await library.readStatementVerdict(restricted, "drop items")).toEqual({
      decision: "refuse",
      refusal: "Writes are not allowed.",
    });
    expect(await library.readStatementVerdict(writable, "drop items")).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    expect(await library.readStatementVerdict(restricted, "drop items")).toEqual({
      decision: "refuse",
      refusal: "Writes are not allowed.",
    });
    expect(await library.readStatementVerdict(readOnlySeed, "drop items")).toEqual({
      decision: "refuse",
      refusal: "Read-only seed.",
    });
    expect(await gated(servedRecord(pkg.engine), readOnlySeed, "drop items")).toEqual({
      kind: "answer",
      status: 400,
      body: { error: "Read-only seed.", code: ApiErrorCode.STATEMENT_REFUSED },
    });
    expect(JSON.stringify(seen)).not.toContain(secret);
    expect(seen[0]?.[1]).toStrictEqual({ readOnly: false, fields: { writes: "refuse" }, withheld: ["apiToken"] });
    expect(called.filter((name) => name !== "reader")).toEqual([]);
  });
});

describe("the providers entry's reach", () => {
  test("the providers entry reaches no provider loader, lock reader, artifact reader, anchor file or boot admission", () => {
    const { modules, packages } = valueImportClosure("src/exports/providers.ts");
    const reached = (name: string): boolean => [...modules, ...packages].some((module) => module.includes(name));
    expect(
      [
        "src/lib/provider-host/boot.ts",
        "src/lib/provider-host/admission.ts",
        "src/lib/provider-host/providers-lock.ts",
        "src/lib/provider-host/provider-artifact.ts",
        "src/lib/provider-host/provider-closure.ts",
        "src/lib/provider-host/package-directories.ts",
        "src/lib/provider-host/library-providers-directory",
        "@libredb/provider-loader",
      ].filter(reached),
    ).toEqual([]);
    // Controls on the walk: the entry reaches the composed admission and the record half it shares with boot, and
    // boot's own closure holds the loader and the lock reader.
    expect(modules).toContain("src/lib/provider-host/composed-admission.ts");
    expect(modules).toContain("src/lib/provider-host/admission-record.ts");
    const boot = valueImportClosure("src/lib/provider-host/boot.ts");
    expect(boot.modules).toContain("src/lib/provider-host/providers-lock.ts");
    expect(boot.packages).toContain("@libredb/provider-loader");
  });

  test("the providers entry reaches the profile's shared core and none of the route's session, query event, error response or masking modules", () => {
    const { modules } = valueImportClosure("src/exports/providers.ts");
    expect(modules).toContain("src/lib/api/object-profile.ts");
    expect(modules).toContain("src/lib/api/profile-reads.ts");
    expect(
      modules.filter(
        (module) =>
          module.startsWith("src/lib/query-events/") ||
          [
            "src/lib/api/errors.ts",
            "src/lib/api/editor-provider.ts",
            "src/lib/api/require-session.ts",
            "src/lib/data-masking.ts",
            "src/lib/export/data-profile.ts",
          ].includes(module),
      ),
    ).toEqual([]);
  });

  test("the providers entry exports exactly its published names", async () => {
    const file = path.join(REPOSITORY_ROOT, "src", "exports", "providers.ts");
    const [source] = await parseSources([{ path: file, text: fs.readFileSync(file, "utf8") }]);
    const names = source.statements
      .filter(ts.isExportDeclaration)
      .flatMap((declaration) => {
        const clause = declaration.exportClause;
        if (clause === undefined || !ts.isNamedExports(clause)) throw new Error("an export * names no published name");
        return clause.elements.map((element) => element.name.text);
      })
      .sort();
    expect(source.statements.filter((statement) => !ts.isExportDeclaration(statement))).toEqual([]);
    expect(names).toEqual(
      [
        "admitBundledProviders",
        "createDatabaseProvider",
        "getOrCreateProvider",
        "isProviderPackageOpenFailure",
        "LibraryAdmissionSummary",
        "describeSchema",
        "ObjectProfileOptions",
        "SchemaDescriptionOptions",
        "readObjectProfile",
        "readSchemaObjects",
        "readStatementVerdict",
        "withOneShotTunnel",
        "writeEngineSql",
        "writeObjectRequest",
        "removeProvider",
        "clearProviderCache",
        "getProviderCacheStats",
        "createLLMProvider",
        "getDefaultProvider",
        "resetDefaultProvider",
      ].sort(),
    );
  });
});
