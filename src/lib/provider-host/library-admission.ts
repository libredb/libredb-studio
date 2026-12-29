/**
 * The published library's admission of the provider packages its build composed: the library's build stages each
 * bundled package, admits it through boot's own admission on the bytes it ships, places it in its dist under
 * `providers/`, and composes the list of what it admitted as a module of the build, each row a literal import of the
 * package's entry (./library-bundled-packages, scripts/library-providers.ts). Its server entry,
 * `@libredb/studio/providers`, admits that list under Node through the composed admission (./composed-admission) and
 * the server's own composition, then installs the server catalog they compose. No providers directory, lock or loader
 * is read at run time, and no path is computed, so a host that bundles the library carries the packages with it.
 *
 * `libraryAdmission(composed)` answers the providers entry's admission over the list `composed` answers:
 * - `admitBundledProviders()` admits it once per instance and answers what it admitted, by name, version, digest and
 *   engines, and what it refused, by name, version and code. It reads the list, then runs `composedAdmission` under
 *   `PROVIDER_IMPORT_DEADLINE_MS` against Studio's grant register, which adds each admitted package's manifest grants,
 *   and composes the catalog with `composeServerCatalog` and that register. Only then, in one synchronous step, it
 *   begins the catalog's boot (`beginServerCatalogBoot`, which throws when a catalog is installed already, by another
 *   composition of the process, or a boot has begun or ended unfinished) and installs the catalog. So no reader of the
 *   process ever sees the library's boot pending, and a rejected admission, a list that cannot be read or a manifest
 *   grant the register refuses among them, leaves the boot's state as it found it: the rejection is the instance's own
 *   answer, not the process's, and the readers of the enabled set and the other compositions keep answering as with
 *   no catalog installed, when no engine is served. The install cannot throw once the boot began: both refuse only an
 *   installed catalog, and nothing runs between them. The first call's promise answers every later call, a rejection included. Both formats of the library
 *   loaded in one process share the one catalog slot, so the second format's admission rejects at
 *   `beginServerCatalogBoot`.
 * - `createDatabaseProvider` and `getOrCreateProvider` are the library's own, answering the session-backed providers
 *   (./session-backed-provider), and `withOneShotTunnel` is the provider factory's own (src/lib/db/factory.ts). Each is
 *   called after the admission when no catalog is installed: with none installed no engine is served, so every open
 *   admits first, and with one installed none does, since only the catalog the admission installs knows a package's
 *   engine. After the admission a package's engine is served: `createDatabaseProvider` and
 *   `getOrCreateProvider` read the engine's record (`servedEngineRecord`, its refusals marked not-sent as the
 *   factory's build marks them) and answer a session-backed provider, an object of the same published shape: `createDatabaseProvider`'s over
 *   a session of its own, `getOrCreateProvider`'s over the factory's cached session of the connection
 *   (`cachedSessionBackedProvider`), which `removeProvider`, `clearProviderCache`, `getProviderCacheStats` and the idle
 *   sweep act on; `withOneShotTunnel` serves any record.
 * - `writeObjectRequest` admits as the opens do, then answers the request a package engine's own function writes for an
 *   object (`writePackageRequest`, ./dialect-requests), Generate Test Data's whole request (`writePackageTestData`), or
 *   for a row action its object model declares for the object's kind (`writePackageRowAction`), for a host's server to answer its browser's workspace with. It holds its input to
 *   `ObjectRequestInput` before it admits anything, reads the engine's record as the opens read it, and refuses an
 *   engine whose requests Studio writes in the browser, and a row action its model does not declare for the kind, with
 *   the route's own sentences.
 * - `writeEngineSql` admits as the opens do, then answers the SQL Studio's server writes for an engine whose package
 *   names a function of its own at an SQL writing or migration DDL slot (`writeEngineSql`, ./server-sql-writing): the
 *   result export's SQL forms, the migration or one row's inline edit bound values, for a host's server to answer its
 *   browser's workspace with. It holds its input to `SqlWritingInput` before it admits anything, and refuses a form the
 *   engine's package names no function for with the route's own sentence.
 * - `readSchemaObjects` opens the connection's provider as `getOrCreateProvider` does, then answers the schema objects
 *   the embedded workspace's `onSchemaFetch` answers (`schemaObjects`, ./schema-objects), read as Studio's own
 *   connect-time schema reading reads them, for a host's server to answer its browser's workspace with.
 * - `readObjectProfile` reads, on the session `getOrCreateProvider` opens, the data profile the embedded workspace's
 *   `WorkspaceObjectReader.readObjectProfile` answers (`cachedSessionProfile`, ./session-backed-provider), read as the
 *   profile route reads it, for a host's server to answer its browser's workspace with. It holds its input to
 *   `ObjectProfileInput` before it admits anything.
 * - `readStatementVerdict` admits as the opens do, then answers the verdict on a statement of an engine whose package
 *   reads its own confirmation (`statementVerdict`, src/lib/editor/statement-analysis.ts, over the reading of the
 *   engine's record), the one Studio's run gate reads, for a host's server to answer its browser's workspace with. It
 *   holds the statement to a text before it admits anything, and refuses an engine whose statements Studio reads in the
 *   browser with `VERDICT_READ_IN_BROWSER_SENTENCE`.
 *
 * This module's own `admitBundledProviders`, `createDatabaseProvider`, `getOrCreateProvider`, `withOneShotTunnel`,
 * `readSchemaObjects`, `readObjectProfile`, `writeObjectRequest`, `writeEngineSql` and `readStatementVerdict`, which the providers entry exports (src/exports/providers.ts), are those of the instance over
 * `LIBRARY_BUNDLED_PACKAGES`, read on the first admission by a literal import of ./library-bundled-packages, the
 * module the library's build resolves to the list its stage step wrote. `libraryAdmission` itself is not exported by
 * the providers entry, so the list a package's manifest grants are read from has that one source. The library reserves
 * no providers directory, since it reads none. The browser catalog lists what the build admitted
 * (src/workspace/library-catalog.ts): a package refused here is listed there and answered as unavailable when opened.
 */
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { buildPhase } from "@/lib/db/errors";
import { withOneShotTunnel as factoryWithOneShotTunnel } from "@/lib/db/factory";
import {
  beginServerCatalogBoot,
  type EngineRecord,
  installServerCatalog,
  servedEngineRecord,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { requestFunctionNamed, requestWrittenOnServer, testDataFunctionNamed } from "@/lib/db/query-generators";
import { type StatementVerdict, statementVerdict } from "@/lib/editor/statement-analysis";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import type {
  DatabaseConnection,
  DatabaseProvider,
  EditorExecutionContext,
  ObjectProfileInput,
  ObjectReadRange,
  ObjectRequestInput,
  ProviderExecutionContext,
  ProviderOptions,
  SqlWritingAnswer,
  SqlWritingInput,
} from "@/lib/db/types";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import type { ProfileData } from "@/lib/export/data-profile";
import { logLateSettle } from "./admission-log";
import { PROVIDER_IMPORT_DEADLINE_MS } from "./admission-record";
import { type ComposedPackage, composedAdmission } from "./composed-admission";
import {
  DIALECT_REQUEST_FORMS,
  isDeclaredRowAction,
  isRequestColumnList,
  isRequestReadRangeList,
  isTestDataRows,
  isTestDataUnique,
  NAMES_KEY_SENTENCE,
  NOT_WRITTEN_ON_SERVER_SENTENCE,
  REQUEST_COLUMNS_SENTENCE,
  REQUEST_FORM_UNNAMED_SENTENCE,
  REQUEST_READ_RANGES_SENTENCE,
  TEST_DATA_ROWS_SENTENCE,
  TEST_DATA_UNIQUE_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
  writePackageRequest,
  writePackageRowAction,
  writePackageTestData,
} from "./dialect-requests";
import { schemaObjects } from "./schema-objects";
import { sqlWritingInput, writeEngineSql as writeServerSql } from "./server-sql-writing";
import { cachedSessionBackedProvider, cachedSessionProfile, sessionBackedProvider } from "./session-backed-provider";
import { packageConfirmationConnection } from "./open-context";

/** The route the library's admission logs a late settle under, as the composed admission logs its other lines. */
const ROUTE = "library-admission";

/** What the library's admission admitted and refused, by package. */
export interface LibraryAdmissionSummary {
  readonly admitted: readonly {
    readonly name: string;
    readonly version: string;
    /** The digest the build's lock entry pinned, as the build composed it. */
    readonly digest: string;
    readonly engines: readonly string[];
  }[];
  readonly refused: readonly { readonly name: string; readonly version: string; readonly code: string }[];
}

/**
 * The providers entry's admission and the opens it guards, each with the factory's own signature
 * (src/lib/db/factory.ts); see the module's docblock.
 */
export interface LibraryAdmission {
  readonly admitBundledProviders: () => Promise<LibraryAdmissionSummary>;
  /** The guard every open of the providers entry runs first: it admits while no catalog is installed, as the module's docblock states. */
  readonly admitFor: () => Promise<void>;
  readonly createDatabaseProvider: (
    connection: DatabaseConnection,
    options?: ProviderOptions,
    execution?: ProviderExecutionContext,
  ) => Promise<DatabaseProvider>;
  readonly getOrCreateProvider: (
    connection: DatabaseConnection,
    options?: ProviderOptions,
    execution?: EditorExecutionContext,
    wait?: OpenWait,
  ) => Promise<DatabaseProvider>;
  readonly withOneShotTunnel: <T>(
    connection: DatabaseConnection,
    run: (effective: DatabaseConnection) => Promise<T>,
  ) => Promise<T>;
  /** The schema objects the embedded workspace's `onSchemaFetch` answers; see `readSchemaObjects`. */
  readonly readSchemaObjects: (
    connection: DatabaseConnection,
    execution?: EditorExecutionContext,
  ) => Promise<readonly DetailedObject[]>;
  /** The data profile of one object, read on the cached session; see `readObjectProfile`. */
  readonly readObjectProfile: (
    connection: DatabaseConnection,
    input: ObjectProfileInput,
    execution?: EditorExecutionContext,
    options?: ObjectProfileOptions,
  ) => Promise<ProfileData>;
  /** The request a package engine's own function writes for an object or a row action; see `writeObjectRequest`. */
  readonly writeObjectRequest: (connection: DatabaseConnection, input: ObjectRequestInput) => Promise<string>;
  /** The SQL Studio's server writes with a package engine's own functions; see `writeEngineSql`. */
  readonly writeEngineSql: (connection: DatabaseConnection, input: SqlWritingInput) => Promise<SqlWritingAnswer>;
  /** The verdict on a statement of a package engine that reads its own confirmation; see `readStatementVerdict`. */
  readonly readStatementVerdict: (connection: DatabaseConnection, statement: string) => Promise<StatementVerdict>;
}

/**
 * The refusal of a verdict asked for an engine whose language names no confirmation reader of its package's own: the
 * browser's row of such an engine reads its statements itself, so there is nothing for a host's server to answer.
 */
export const VERDICT_READ_IN_BROWSER_SENTENCE =
  "Studio reads this engine's statements in the browser: its provider names no confirmation reader of its own.";

/**
 * The members an object request's input holds, by its form: the only ones read, so any other is refused by name, a
 * member of the other form and `readOnly` among them, since the connection's read-only mode is read from the connection
 * the host's server passes.
 */
const OBJECT_REQUEST_MEMBERS: Readonly<Record<ObjectRequestInput["form"], readonly string[]>> = Object.freeze({
  table: Object.freeze(["form", "path", "columns", "namesKey", "readRanges"]),
  select: Object.freeze(["form", "path", "columns", "namesKey", "readRanges"]),
  count: Object.freeze(["form", "path", "columns", "namesKey", "readRanges"]),
  insert: Object.freeze(["form", "path", "columns", "rows", "unique"]),
  rowAction: Object.freeze(["form", "path", "action", "kind"]),
});

/**
 * `input` held to `ObjectRequestInput` as a host's value, not trusted by its type, since a host's server passes on what
 * its browser sent: a plain record holding `form`, one of the three request forms, `insert` or `rowAction`, `path`, a list of one
 * or more texts, and the members of its form (`OBJECT_REQUEST_MEMBERS`) and no other member:
 * - for a request form, `columns`, a list of records each holding a name and a type, both texts, and nothing else
 *   (`isRequestColumnList`), where the path names one key the key browser opened `namesKey`, the literal true, which
 *   is left out otherwise, and where the tree listed the object's readable pieces `readRanges`, a list of records each
 *   holding one key, one prefix, or a start and an end, all texts, and nothing else (`isRequestReadRangeList`), which
 *   is left out otherwise;
 * - for `insert`, `columns` as a request form holds them, `rows`, a whole number from 1 to the SDK's
 *   `TEST_DATA_ROWS_MAX` (`isTestDataRows`), and `unique`, a list of texts each naming one of `columns`
 *   (`isTestDataUnique`);
 * - for `rowAction`, `action` and `kind`, each a non-empty text, held as they are: whether the engine declares that
 *   action for that kind is `writeObjectRequest`'s check, after the admission.
 *
 * Answers a frozen copy.
 *
 * @throws {TypeError} Naming the input or the member it holds wrong.
 */
function objectRequestInput(input: unknown): ObjectRequestInput {
  const prototype = typeof input === "object" && input !== null ? Object.getPrototypeOf(input) : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      "The object request input must be a record holding a form, a path and the members of its form.",
    );
  }
  const record = input as Record<PropertyKey, unknown>;
  const forms: readonly unknown[] = [...DIALECT_REQUEST_FORMS, "insert", "rowAction"];
  if (!forms.includes(record.form)) {
    throw new TypeError(
      'The object request input\'s "form" must be "table", "select", "count", "insert" or "rowAction".',
    );
  }
  const form = record.form as ObjectRequestInput["form"];
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string" || !OBJECT_REQUEST_MEMBERS[form].includes(key)) {
      throw new TypeError(
        `The object request input holds ${JSON.stringify(String(key))}, a member Studio does not read.`,
      );
    }
  }
  const path = record.path;
  if (!Array.isArray(path) || path.length === 0 || !path.every((segment) => typeof segment === "string")) {
    throw new TypeError('The object request input\'s "path" must be a list of one or more texts naming an object.');
  }
  if (form === "rowAction") {
    for (const member of ["action", "kind"] as const) {
      if (typeof record[member] !== "string" || record[member] === "") {
        throw new TypeError(`The object request input's "${member}" must be a non-empty text.`);
      }
    }
    return Object.freeze({
      form,
      path: Object.freeze([...path]),
      action: record.action as string,
      kind: record.kind as string,
    });
  }
  if (!isRequestColumnList(record.columns)) {
    throw new TypeError(`The object request input's ${REQUEST_COLUMNS_SENTENCE}.`);
  }
  const columns = Object.freeze(record.columns.map(({ name, type }) => Object.freeze({ name, type })));
  if (form === "insert") {
    if (!isTestDataRows(record.rows)) throw new TypeError(`The object request input's ${TEST_DATA_ROWS_SENTENCE}.`);
    if (!isTestDataUnique(record.unique, columns)) {
      throw new TypeError(`The object request input's ${TEST_DATA_UNIQUE_SENTENCE}.`);
    }
    return Object.freeze({
      form,
      path: Object.freeze([...path]),
      columns,
      rows: record.rows,
      unique: Object.freeze([...record.unique]),
    });
  }
  const namesKey = Object.hasOwn(record, "namesKey");
  if (namesKey && record.namesKey !== true) throw new TypeError(`The object request input's ${NAMES_KEY_SENTENCE}.`);
  let readRanges: readonly ObjectReadRange[] | undefined;
  if (Object.hasOwn(record, "readRanges")) {
    if (!isRequestReadRangeList(record.readRanges)) {
      throw new TypeError(`The object request input's ${REQUEST_READ_RANGES_SENTENCE}.`);
    }
    readRanges = record.readRanges;
  }
  return Object.freeze({
    form,
    path: Object.freeze([...path]),
    columns,
    ...(namesKey ? { namesKey: true as const } : {}),
    ...(readRanges === undefined
      ? {}
      : { readRanges: Object.freeze(readRanges.map((piece) => Object.freeze({ ...piece }))) }),
  });
}

/** What `readObjectProfile` reads besides its input: the caller's signal, which stops the profile when it aborts. */
export interface ObjectProfileOptions {
  readonly signal?: AbortSignal;
}

/** The members an object profile's input holds: the only ones read, so any other is refused by name. */
const OBJECT_PROFILE_MEMBERS: readonly string[] = Object.freeze(["path", "columns"]);

/**
 * `input` held to `ObjectProfileInput` as a host's value, not trusted by its type, since a host's server passes on what
 * its browser sent: a plain record holding `path`, a list of one or more texts, and `columns`, a list of texts, and no
 * other member. Answers a frozen copy.
 *
 * @throws {TypeError} Naming the input or the member it holds wrong.
 */
function objectProfileInput(input: unknown): ObjectProfileInput {
  const prototype = typeof input === "object" && input !== null ? Object.getPrototypeOf(input) : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("readObjectProfile's input must be a record holding a path and columns.");
  }
  const record = input as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string" || !OBJECT_PROFILE_MEMBERS.includes(key)) {
      throw new TypeError(
        `readObjectProfile's input holds ${JSON.stringify(String(key))}, a member Studio does not read.`,
      );
    }
  }
  const { path, columns } = record;
  if (!Array.isArray(path) || path.length === 0 || !path.every((segment) => typeof segment === "string")) {
    throw new TypeError("readObjectProfile's input's \"path\" must be a list of one or more texts naming an object.");
  }
  if (!Array.isArray(columns) || !columns.every((column) => typeof column === "string")) {
    throw new TypeError("readObjectProfile's input's \"columns\" must be a list of texts naming the object's columns.");
  }
  return Object.freeze({ path: Object.freeze([...path]), columns: Object.freeze([...columns]) });
}

/** Admits the packages `composed` answers and installs the catalog they compose; see the module's docblock. */
async function admitAndInstall(composed: () => Promise<readonly ComposedPackage[]>): Promise<LibraryAdmissionSummary> {
  const answer = await composedAdmission(await composed(), {
    deadlineMs: PROVIDER_IMPORT_DEADLINE_MS,
    register: STUDIO_GRANT_REGISTER,
    onLateSettle: (pkg, settle) => logLateSettle(ROUTE, pkg, settle),
  });
  const catalog = composeServerCatalog(answer.admitted, answer.refused, answer.register);
  beginServerCatalogBoot();
  installServerCatalog(catalog);
  return Object.freeze({
    admitted: Object.freeze(
      answer.admitted.map(({ name, version, digest, manifest }) =>
        Object.freeze({ name, version, digest, engines: Object.freeze(manifest.engines.map(({ id }) => id)) }),
      ),
    ),
    refused: Object.freeze(answer.refused.map(({ name, version, code }) => Object.freeze({ name, version, code }))),
  });
}

/**
 * The record of `connection`'s engine, which a provider package serves. The record is read as the factory reads it: a
 * type that names no engine, or an unavailable one, is refused by name, not-sent, since nothing was sent.
 */
async function packageEngineRecord(connection: DatabaseConnection): Promise<EngineRecord> {
  return await buildPhase(async () => servedEngineRecord(connection.type));
}

/** The library's admission over the packages `composed` answers, read once, on the first admission; see the module's docblock. */
export function libraryAdmission(composed: () => Promise<readonly ComposedPackage[]>): LibraryAdmission {
  let admission: Promise<LibraryAdmissionSummary> | undefined;
  const admitBundledProviders = (): Promise<LibraryAdmissionSummary> => {
    admission ??= admitAndInstall(composed);
    return admission;
  };
  /**
   * Admits before an open while no catalog is installed: with none installed no engine is served
   * (`serverEngine` in src/lib/db/server-catalog.ts reads an empty catalog), so every open before the install admits,
   * and an open whose admission rejected answers that rejection. With a catalog installed it admits nothing.
   */
  const admitFor = async (): Promise<void> => {
    if (!serverCatalogInstalled()) await admitBundledProviders();
  };
  return Object.freeze({
    admitBundledProviders,
    admitFor,
    createDatabaseProvider: async (
      connection: DatabaseConnection,
      options?: ProviderOptions,
      execution: ProviderExecutionContext = {},
    ): Promise<DatabaseProvider> => {
      await admitFor();
      // The engine's record first: a package's provider is session-backed.
      const engine = await packageEngineRecord(connection);
      return await sessionBackedProvider(connection, engine, execution);
    },
    getOrCreateProvider: async (
      connection: DatabaseConnection,
      options?: ProviderOptions,
      execution?: EditorExecutionContext,
      wait?: OpenWait,
    ): Promise<DatabaseProvider> => {
      await admitFor();
      // The engine's record first: a package's provider is session-backed over the factory's cached session.
      const engine = await packageEngineRecord(connection);
      return await cachedSessionBackedProvider(connection, engine, execution ?? {}, wait);
    },
    withOneShotTunnel: async <T>(
      connection: DatabaseConnection,
      run: (effective: DatabaseConnection) => Promise<T>,
    ): Promise<T> => {
      await admitFor();
      return await factoryWithOneShotTunnel(connection, run);
    },
    readSchemaObjects: async (
      connection: DatabaseConnection,
      execution?: EditorExecutionContext,
    ): Promise<readonly DetailedObject[]> => {
      await admitFor();
      // Opened as `getOrCreateProvider` opens it, so the read shares the host's cached session of the connection.
      const engine = await packageEngineRecord(connection);
      return await schemaObjects(await cachedSessionBackedProvider(connection, engine, execution ?? {}));
    },
    readObjectProfile: async (
      connection: DatabaseConnection,
      input: ObjectProfileInput,
      execution?: EditorExecutionContext,
      options?: ObjectProfileOptions,
    ): Promise<ProfileData> => {
      // Validate, then admit, then read: a malformed input admits nothing and opens nothing.
      const held = objectProfileInput(input);
      const signal = options?.signal;
      if (signal !== undefined && !(signal instanceof AbortSignal)) {
        throw new TypeError("readObjectProfile's options.signal must be an AbortSignal.");
      }
      await admitFor();
      // Read on the session `getOrCreateProvider` opens, the host's cached session of the connection.
      const engine = await packageEngineRecord(connection);
      return await cachedSessionProfile(connection, engine, execution ?? {}, held, signal);
    },
    writeObjectRequest: async (connection: DatabaseConnection, input: ObjectRequestInput): Promise<string> => {
      // Validate, then admit, then call: a malformed input admits nothing and calls no package.
      const request = objectRequestInput(input);
      await admitFor();
      const engine = await buildPhase(async () => servedEngineRecord(connection.type));
      if (!requestWrittenOnServer(engine)) throw new Error(NOT_WRITTEN_ON_SERVER_SENTENCE);
      if (
        request.form === "insert"
          ? !testDataFunctionNamed(engine)
          : request.form !== "rowAction" && !requestFunctionNamed(engine, request.form)
      ) {
        throw new Error(REQUEST_FORM_UNNAMED_SENTENCE);
      }
      // The read-only mode is the connection's the host's server passes, never a member of the input.
      const readOnly = connection.readOnly === true;
      if (request.form === "rowAction") {
        // The action and the kind are the browser's: the package is called only for an action its model declares.
        if (!isDeclaredRowAction(engine, request.kind, request.action)) throw new Error(UNDECLARED_ROW_ACTION_SENTENCE);
        return writePackageRowAction(engine, request.path, request.action, { kind: request.kind, readOnly });
      }
      if (request.form === "insert") {
        return writePackageTestData(engine, request.path, request.columns, {
          rows: request.rows,
          unique: request.unique,
          readOnly,
        });
      }
      return writePackageRequest(engine, request.form, request.path, request.columns, {
        namesKey: request.namesKey === true,
        ...(request.readRanges === undefined ? {} : { readRanges: request.readRanges }),
        readOnly,
      });
    },
    writeEngineSql: async (connection: DatabaseConnection, input: SqlWritingInput): Promise<SqlWritingAnswer> => {
      // Validate, then admit, then call: a malformed input admits nothing and calls no package.
      const held = sqlWritingInput(input);
      await admitFor();
      const engine = await buildPhase(async () => servedEngineRecord(connection.type));
      return writeServerSql(engine, held);
    },
    readStatementVerdict: async (connection: DatabaseConnection, statement: string): Promise<StatementVerdict> => {
      // Validate, then admit, then call: a statement that is no text admits nothing and calls no package.
      if (typeof statement !== "string") throw new TypeError("The statement must be a text.");
      await admitFor();
      const engine = await buildPhase(async () => servedEngineRecord(connection.type));
      if (engine.statementLanguageData?.confirmation.reader !== "package-function") {
        throw new Error(VERDICT_READ_IN_BROWSER_SENTENCE);
      }
      // No environment is passed: the embedded workspace escalates no connection by its environment.
      return statementVerdict(
        statement,
        readingOfRecord(engine, packageConfirmationConnection(connection, engine)),
        connection.name,
      );
    },
  });
}

/** The published library's admission over the packages its build composed, the one the providers entry exports. */
const LIBRARY_ADMISSION = libraryAdmission(
  async () => (await import("@/lib/provider-host/library-bundled-packages")).LIBRARY_BUNDLED_PACKAGES,
);

/**
 * Admits the packages the published library's build composed once and answers what it admitted and refused; the first
 * open before the catalog is installed calls it too.
 *
 * @throws {Error} Naming the package, when the grant register refuses a grant a composed package's manifest states.
 */
export const admitBundledProviders = LIBRARY_ADMISSION.admitBundledProviders;

/**
 * The session-backed provider for a package's engine, after the library's admission when the type asks for it.
 */
export const createDatabaseProvider = LIBRARY_ADMISSION.createDatabaseProvider;

/**
 * The cached session-backed provider for a package's engine, after the library's admission when the type asks for it.
 */
export const getOrCreateProvider = LIBRARY_ADMISSION.getOrCreateProvider;

/** The provider factory's `withOneShotTunnel`, after the library's admission when the type asks for it. */
export const withOneShotTunnel = LIBRARY_ADMISSION.withOneShotTunnel;

/**
 * The schema objects of `connection`, each with its columns, as standalone Studio's own schema reading reads them
 * (`schemaObjects`, ./schema-objects): the relation kinds the engine declares, under the root container on an engine
 * with no container level, in every container on an engine with one, and on an engine with two in the schemas of the
 * session-default catalog, or of every catalog where no single catalog is the session's or that catalog lists no
 * schema. It reads under the inventory's bounds, at most `INVENTORY_LIMIT` objects from at most `INVENTORY_PAIR_LIMIT`
 * listings (src/lib/db/inventory-bounds.ts), with each column's default SQL, which the embedded Diff's migration writes;
 * on an engine whose catalog reports a default only as a value, that can cost one more read per table that has a
 * default, on every call. It is what a host's server answers its browser's `StudioWorkspaceProps.onSchemaFetch` with
 * (src/workspace/types.ts). The provider is opened as `getOrCreateProvider(connection, undefined, execution)` opens it,
 * the cached one the host's tree reads, after the library's admission when the type asks for it, so `execution` is the
 * server-owned context `getOrCreateProvider` takes: a connection that opens a file on the host's server needs
 * `{ allowExternalFileAccess: true }` here too. A read a bound cut answers what it read and logs the bound once at warn.
 *
 * @throws {UnknownProviderError} For a type that names no engine, and `ProviderUnavailableError` for one that is
 * unavailable, by name and not-sent; and every refusal of `getOrCreateProvider`'s open as it answers it.
 * @throws {Error} A listing's or a description's failure as the provider answers it, with no partial answer.
 */
export const readSchemaObjects = LIBRARY_ADMISSION.readSchemaObjects;

/**
 * The data profile of the object at `input.path` over `input.columns`, read as `POST /api/db/profile` reads it
 * (`objectProfile`, src/lib/api/object-profile.ts): the object's row count, each column's null, distinct, min and max
 * figures, and the first five columns' sample values, the figures an engine refuses for a column named as that
 * column's warnings. It is what a host's server answers its browser's `WorkspaceObjectReader.readObjectProfile` with
 * (src/workspace/types.ts). The profile reads at most 20 columns, one statement at a time, and names the rest
 * `omittedColumns`; on an engine whose package writes its requests it reads at most 1000 documents of the object and its
 * count request. Every read waits on the connection's statement timeout. It reads on the session
 * `getOrCreateProvider(connection, undefined, execution)` opens, the cached one the host's tree reads, after the library's
 * admission when the type asks for it, so `execution` is the server-owned context `getOrCreateProvider` takes.
 * `options.signal` is the caller's: a host route passes its request's signal, and a request that leaves stops the open's
 * wait and the read in flight and sends no further read.
 *
 * It holds no Studio session, no rate limit and records no query event: each call costs the engine a scan of the object
 * per column, so a host's endpoint for it belongs behind its own session and limits.
 *
 * @throws {TypeError} Naming the member, for an input that is not a record of a path of one or more texts and a list of
 * column texts, or holds another member, and for a signal that is no `AbortSignal`, before anything is admitted or
 * opened.
 * @throws {UnknownProviderError} For a type that names no engine, and `ProviderUnavailableError` for one that is
 * unavailable, by name and not-sent.
 * @throws {Error} With the query route's sentence for a statement timeout the host cannot wait on, before anything is
 * opened; `FacetNotOfferedError`, not-sent, for an engine whose record offers no column profile, before anything is
 * opened; "No columns to profile" for an empty column list, after the open; and Studio's sentence where a package's
 * request function declined the object or failed, before anything is sent.
 * @throws {DatabaseError} The open's failure and a failure that ends the profile, as Studio's routes answer them, with
 * the connection's credentials withheld; the caller's abort as `QueryCancelledError`.
 */
export const readObjectProfile = LIBRARY_ADMISSION.readObjectProfile;

/**
 * The request a provider package engine's own function writes for the object at `input.path` and its `input.columns`,
 * in `input.form`: the text a tree click runs (`table`), Generate Query writes (`select`) or Generate Count Query writes
 * (`count`), for an engine whose dialect row names request functions, or Generate Test Data's whole request (`insert`),
 * written for `input.rows` rows and `input.unique` columns by the function the row names for it and handed Studio's
 * value writer (`writePackageTestData`). It is what a host's server answers its browser's `WorkspaceObjectReader.writeObjectRequest` with
 * (src/workspace/types.ts): the workspace never runs a package's code, so its host asks here. The function is called as
 * Studio's own server calls it (`writePackageRequest`, ./dialect-requests), after the library's admission when the type
 * asks for it. Only `connection.type` is read; the whole connection is taken, as the other entry points take it.
 *
 * Every refusal is an `Error` whose message is Studio's own sentence, quoting nothing the function wrote, which a host
 * may relay to its browser.
 *
 * @throws {TypeError} Naming the member, for an input that is not a record of a request form, an object path and the
 * object's columns, each a record of a name and a type alone, for Generate Test Data's input whose row count or unique
 * columns are out of their form, or holds a member Studio does not read, before anything is admitted or called.
 * @throws {UnknownProviderError} For a type that names no engine, and `ProviderUnavailableError` for one that is
 * unavailable, by name and not-sent.
 * @throws {Error} With `NOT_WRITTEN_ON_SERVER_SENTENCE`, for an engine whose requests Studio writes in the browser, and
 * with `REQUEST_FORM_UNNAMED_SENTENCE`, for a form its package names no function for.
 * @throws {GeneratorRefusedError} With `PACKAGE_REQUEST_DECLINED_SENTENCE`, where the function writes none for the
 * object.
 * @throws {PackageFunctionError} Where the function threw or its answer was refused, logged once where it was raised.
 */
export const writeObjectRequest = LIBRARY_ADMISSION.writeObjectRequest;

/**
 * The SQL Studio's server writes for an engine whose provider package names a function of its own at an SQL writing or
 * migration DDL slot, for `input`: the result export's SQL forms or the migration's text, or one row's inline edit bound
 * values (`SqlWritingAnswer`). It is what a host's server answers its browser's `WorkspaceObjectReader.writeEngineSql`
 * with (src/workspace/types.ts): the workspace never runs a package's code, so its host asks here. Written as Studio's
 * own server writes it (`writeEngineSql`, ./server-sql-writing), after the library's admission when the type asks for
 * it. Only `connection.type` is read; the whole connection is taken, as the other entry points take it. The rows of an
 * export are the ones `input` carries: a host that masks its rows sends them masked.
 *
 * Every refusal is an `Error` whose message is Studio's own sentence, quoting nothing a package function wrote or was
 * handed, which a host may relay to its browser.
 *
 * @throws {SqlWritingInputError} A `TypeError` naming the member, for an input that is not a `SqlWritingInput`, before
 * anything is admitted or called.
 * @throws {UnknownProviderError} For a type that names no engine, and `ProviderUnavailableError` for one that is
 * unavailable, by name and not-sent.
 * @throws {SqlWrittenInBrowserError} With `SQL_WRITTEN_IN_BROWSER_SENTENCE`, for a form the engine's package names no
 * function of its own for.
 * @throws {PackageFunctionError} Where a package function threw or its answer was refused, logged once where it was
 * raised.
 */
export const writeEngineSql = LIBRARY_ADMISSION.writeEngineSql;

/**
 * The verdict on `statement`, a statement of `connection`'s engine whose provider package reads its own confirmation
 * (`statementLanguageData.confirmation.reader` is `package-function`): `run`, `confirm` with what the person types
 * where the reader asks it, or `refuse` with a sentence. It is what a host's server answers its browser's
 * `StudioWorkspaceProps.onStatementVerdict` with (src/workspace/types.ts): the workspace never runs a package's code,
 * so its host asks here. The verdict is the one Studio's run gate reads (`statementVerdict`,
 * src/lib/editor/statement-analysis.ts, over the reading of the engine's record): the row's text bound first, then the
 * reader's refusal, whose sentence is the run gate's `STATEMENT_REFUSED` sentence, then whether and what the gate asks.
 * The reader is handed a text only at or under the language's declared bound and the SDK's
 * `CONFIRMATION_TEXT_MAX_BYTES`: a text over the declared bound is refused with the bound's sentence, a longer one
 * under no declared bound is asked about unread, and a reader that fails is read as unreadable, so the verdict asks.
 * Called after the library's admission when the type asks for it.
 *
 * `connection.type`, `connection.name`, `connection.readOnly`, `seedId` for an operator seed, and the engine's granted
 * non-secret declared fields (`packageConfirmationConnection`, never a secret or contract field) are read; the whole
 * connection is taken, as the other entry points take it. A typed ask of the connection's name expects
 * `connection.name`, so a host passes the connection under the name its workspace lists; a connection with no name is
 * refused with `TYPED_NAME_MISSING_REFUSAL`. The connection's environment is not read: the embedded workspace asks the
 * same on every environment.
 *
 * ADVISORY: the verdict tells the workspace what to ask the person, and authorizes nothing; what runs is the host's
 * `onQueryExecute` and, under it, the package's own session. It opens no connection, sends nothing to the engine and
 * reads no credential, but it runs the package's reader on a text the browser sent, so a host's endpoint for it belongs
 * behind the session and the limits of its run endpoint.
 *
 * @throws {TypeError} For a statement that is not a text, before anything is admitted or called.
 * @throws {UnknownProviderError} For a type that names no engine, and `ProviderUnavailableError` for one that is
 * unavailable, by name and not-sent.
 * @throws {Error} With `VERDICT_READ_IN_BROWSER_SENTENCE`, for an engine whose language names no confirmation reader
 * of its package's own, before any reader is called.
 */
export const readStatementVerdict = LIBRARY_ADMISSION.readStatementVerdict;
