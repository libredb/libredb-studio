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
 *   answer, not the process's, and the readers of the enabled set and the other compositions keep answering from the
 *   bundled records. An install that throws after the boot began ends it unfinished and is thrown on, as the server's
 *   boot does. The first call's promise answers every later call, a rejection included. Both formats of the library
 *   loaded in one process share the one catalog slot, so the second format's admission rejects at
 *   `beginServerCatalogBoot`.
 * - `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` are the provider factory's own
 *   (src/lib/db/factory.ts), but `createDatabaseProvider` and `getOrCreateProvider` for a package's engine, which answer
 *   the session-backed providers (./session-backed-provider). Each is called after the admission when no catalog is
 *   installed and the connection's type names no engine the bundled records serve, or `LIBREDB_ENABLED_PROVIDERS`
 *   names an id they serve no engine of, since only the catalog the admission installs knows a package's engine. Any
 *   other open of a bundled engine never admits, so a host that opens only bundled engines reads no composed list and
 *   imports no package; it waits for an admission already in flight to settle, whatever its outcome, so the factory
 *   reads the enabled set against the catalog the admission leaves (one that names a package's engine is known only to
 *   that catalog), never mid-admission. After the admission a package's engine is served: `createDatabaseProvider` and
 *   `getOrCreateProvider` read the engine's record (`servedEngineRecord`, its refusals marked not-sent as the
 *   factory's build marks them) and answer a record that offers a legacy provider the factory's own provider, and a
 *   package's record a session-backed provider, an object of the same published shape: `createDatabaseProvider`'s over
 *   a session of its own, `getOrCreateProvider`'s over the factory's cached session of the connection
 *   (`cachedSessionBackedProvider`), which `removeProvider`, `clearProviderCache`, `getProviderCacheStats` and the idle
 *   sweep act on as on a legacy engine's cached provider; `withOneShotTunnel` serves any record.
 * - `writeObjectRequest` admits as the opens do, then answers the request a package engine's own function writes for an
 *   object (`writePackageRequest`, ./dialect-requests), or for a row action its object model declares for the object's
 *   kind (`writePackageRowAction`), for a host's server to answer its browser's workspace with. It holds its input to
 *   `ObjectRequestInput` before it admits anything, reads the engine's record as the opens read it, and refuses an
 *   engine whose requests Studio writes in the browser, and a row action its model does not declare for the kind, with
 *   the route's own sentences.
 * - `writeEngineSql` admits as the opens do, then answers the SQL Studio's server writes for an engine whose package
 *   names a function of its own at an SQL writing or migration DDL slot (`writeEngineSql`, ./server-sql-writing): the
 *   result export's SQL forms, the migration or one row's inline edit bound values, for a host's server to answer its
 *   browser's workspace with. It holds its input to `SqlWritingInput` before it admits anything, and refuses a form the
 *   engine's package names no function for with the route's own sentence.
 *
 * This module's own `admitBundledProviders`, `createDatabaseProvider`, `getOrCreateProvider`, `withOneShotTunnel`,
 * `writeObjectRequest` and `writeEngineSql`, which the providers entry exports (src/exports/providers.ts), are those of the instance over
 * `LIBRARY_BUNDLED_PACKAGES`, read on the first admission by a literal import of ./library-bundled-packages, the
 * module the library's build resolves to the list its stage step wrote. `libraryAdmission` itself is not exported by
 * the providers entry, so the list a package's manifest grants are read from has that one source. The library reserves
 * no providers directory, since it reads none. The browser catalog lists what the build admitted
 * (src/workspace/library-catalog.ts): a package refused here is listed there and answered as unavailable when opened.
 */
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { enabledProvidersListed } from "@/lib/db/enabled-providers";
import { buildPhase } from "@/lib/db/errors";
import {
  createDatabaseProvider as factoryCreateDatabaseProvider,
  getOrCreateProvider as factoryGetOrCreateProvider,
  withOneShotTunnel as factoryWithOneShotTunnel,
} from "@/lib/db/factory";
import {
  beginServerCatalogBoot,
  type EngineRecord,
  endServerCatalogBootUnfinished,
  installServerCatalog,
  offersLegacyProvider,
  servedEngineRecord,
  serverCatalogInstalled,
  serverEngine,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { requestFunctionNamed, requestWrittenOnServer } from "@/lib/db/query-generators";
import type {
  DatabaseConnection,
  DatabaseProvider,
  EditorExecutionContext,
  ObjectReadRange,
  ObjectRequestInput,
  ProviderExecutionContext,
  ProviderOptions,
  SqlWritingAnswer,
  SqlWritingInput,
} from "@/lib/db/types";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { logLateSettle } from "./admission-log";
import { PROVIDER_IMPORT_DEADLINE_MS } from "./admission-record";
import { type ComposedPackage, composedAdmission } from "./composed-admission";
import {
  DIALECT_REQUEST_FORMS,
  isDeclaredRowAction,
  isRequestColumnList,
  isRequestReadRangeList,
  NAMES_KEY_SENTENCE,
  NOT_WRITTEN_ON_SERVER_SENTENCE,
  REQUEST_COLUMNS_SENTENCE,
  REQUEST_FORM_UNNAMED_SENTENCE,
  REQUEST_READ_RANGES_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
  writePackageRequest,
  writePackageRowAction,
} from "./dialect-requests";
import { sqlWritingInput, writeEngineSql as writeServerSql } from "./server-sql-writing";
import { cachedSessionBackedProvider, sessionBackedProvider } from "./session-backed-provider";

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
 * The providers entry's admission and the factory's entry points it guards, each with the factory's own signature
 * (src/lib/db/factory.ts); see the module's docblock.
 */
export interface LibraryAdmission {
  readonly admitBundledProviders: () => Promise<LibraryAdmissionSummary>;
  /** The guard every open of the providers entry runs first: it admits or waits as the module's docblock states for an open of `type`. */
  readonly admitFor: (type: unknown) => Promise<void>;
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
  /** The request a package engine's own function writes for an object or a row action; see `writeObjectRequest`. */
  readonly writeObjectRequest: (connection: DatabaseConnection, input: ObjectRequestInput) => Promise<string>;
  /** The SQL Studio's server writes with a package engine's own functions; see `writeEngineSql`. */
  readonly writeEngineSql: (connection: DatabaseConnection, input: SqlWritingInput) => Promise<SqlWritingAnswer>;
}

/**
 * The members an object request's input holds, by its form: the only ones read, so any other is refused by name, a
 * member of the other form and `readOnly` among them, since the connection's read-only mode is read from the connection
 * the host's server passes.
 */
const OBJECT_REQUEST_MEMBERS: Readonly<Record<ObjectRequestInput["form"], readonly string[]>> = Object.freeze({
  table: Object.freeze(["form", "path", "columns", "namesKey", "readRanges"]),
  select: Object.freeze(["form", "path", "columns", "namesKey", "readRanges"]),
  count: Object.freeze(["form", "path", "columns", "namesKey", "readRanges"]),
  rowAction: Object.freeze(["form", "path", "action", "kind"]),
});

/**
 * `input` held to `ObjectRequestInput` as a host's value, not trusted by its type, since a host's server passes on what
 * its browser sent: a plain record holding `form`, one of the three request forms or `rowAction`, `path`, a list of one
 * or more texts, and the members of its form (`OBJECT_REQUEST_MEMBERS`) and no other member:
 * - for a request form, `columns`, a list of records each holding a name and a type, both texts, and nothing else
 *   (`isRequestColumnList`), where the path names one key the key browser opened `namesKey`, the literal true, which
 *   is left out otherwise, and where the tree listed the object's readable pieces `readRanges`, a list of records each
 *   holding one key, one prefix, or a start and an end, all texts, and nothing else (`isRequestReadRangeList`), which
 *   is left out otherwise;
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
  const forms: readonly unknown[] = [...DIALECT_REQUEST_FORMS, "rowAction"];
  if (!forms.includes(record.form)) {
    throw new TypeError('The object request input\'s "form" must be "table", "select", "count" or "rowAction".');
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
    columns: Object.freeze(record.columns.map(({ name, type }) => Object.freeze({ name, type }))),
    ...(namesKey ? { namesKey: true as const } : {}),
    ...(readRanges === undefined
      ? {}
      : { readRanges: Object.freeze(readRanges.map((piece) => Object.freeze({ ...piece }))) }),
  });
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
  try {
    installServerCatalog(catalog);
  } catch (error) {
    endServerCatalogBootUnfinished();
    throw error;
  }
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
 * The record of `connection`'s engine when a provider package serves it, or null for a record that offers a legacy
 * provider, which the factory's own entry points serve. The record is read as the factory reads it: a type that names
 * no engine, or an unavailable one, is refused by name, not-sent, since nothing was sent.
 */
async function packageEngineRecord(connection: DatabaseConnection): Promise<EngineRecord | null> {
  const engine = await buildPhase(async () => servedEngineRecord(connection.type));
  return offersLegacyProvider(engine, connection) ? null : engine;
}

/** The library's admission over the packages `composed` answers, read once, on the first admission; see the module's docblock. */
export function libraryAdmission(composed: () => Promise<readonly ComposedPackage[]>): LibraryAdmission {
  let admission: Promise<LibraryAdmissionSummary> | undefined;
  const admitBundledProviders = (): Promise<LibraryAdmissionSummary> => {
    admission ??= admitAndInstall(composed);
    return admission;
  };
  /**
   * Admits before an open of `type` when no catalog is installed and the bundled records serve no engine of it, or
   * `LIBREDB_ENABLED_PROVIDERS` lists an id they serve no engine of (`enabledProvidersListed`), whose open then answers
   * the admission's rejection; before any other open of a bundled engine, waits for an admission in flight to settle,
   * its outcome answered by the package opens and the explicit call, not this one.
   */
  const admitFor = async (type: unknown): Promise<void> => {
    if (serverCatalogInstalled()) return;
    const listed = enabledProvidersListed() ?? [];
    if (serverEngine(type).kind !== "served" || listed.some((id) => serverEngine(id).kind !== "served")) {
      await admitBundledProviders();
      return;
    }
    if (admission !== undefined) await Promise.allSettled([admission]);
  };
  return Object.freeze({
    admitBundledProviders,
    admitFor,
    createDatabaseProvider: async (
      connection: DatabaseConnection,
      options?: ProviderOptions,
      execution: ProviderExecutionContext = {},
    ): Promise<DatabaseProvider> => {
      await admitFor(connection.type);
      // The engine's record first: a record that offers a legacy provider is the factory's own; a package's is
      // session-backed.
      const engine = await packageEngineRecord(connection);
      if (engine === null) return await factoryCreateDatabaseProvider(connection, options, execution);
      return await sessionBackedProvider(connection, engine, execution);
    },
    getOrCreateProvider: async (
      connection: DatabaseConnection,
      options?: ProviderOptions,
      execution?: EditorExecutionContext,
      wait?: OpenWait,
    ): Promise<DatabaseProvider> => {
      await admitFor(connection.type);
      // The engine's record first: a record that offers a legacy provider is the factory's own; a package's is
      // session-backed over the factory's cached session.
      const engine = await packageEngineRecord(connection);
      if (engine === null) return await factoryGetOrCreateProvider(connection, options, execution, wait);
      return await cachedSessionBackedProvider(connection, engine, execution ?? {}, wait);
    },
    withOneShotTunnel: async <T>(
      connection: DatabaseConnection,
      run: (effective: DatabaseConnection) => Promise<T>,
    ): Promise<T> => {
      await admitFor(connection.type);
      return await factoryWithOneShotTunnel(connection, run);
    },
    writeObjectRequest: async (connection: DatabaseConnection, input: ObjectRequestInput): Promise<string> => {
      // Validate, then admit, then call: a malformed input admits nothing and calls no package.
      const request = objectRequestInput(input);
      await admitFor(connection.type);
      const engine = await buildPhase(async () => servedEngineRecord(connection.type));
      if (!requestWrittenOnServer(engine)) throw new Error(NOT_WRITTEN_ON_SERVER_SENTENCE);
      if (request.form !== "rowAction" && !requestFunctionNamed(engine, request.form)) {
        throw new Error(REQUEST_FORM_UNNAMED_SENTENCE);
      }
      // The read-only mode is the connection's the host's server passes, never a member of the input.
      const readOnly = connection.readOnly === true;
      if (request.form === "rowAction") {
        // The action and the kind are the browser's: the package is called only for an action its model declares.
        if (!isDeclaredRowAction(engine, request.kind, request.action)) throw new Error(UNDECLARED_ROW_ACTION_SENTENCE);
        return writePackageRowAction(engine, request.path, request.action, { kind: request.kind, readOnly });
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
      await admitFor(connection.type);
      const engine = await buildPhase(async () => servedEngineRecord(connection.type));
      return writeServerSql(engine, held);
    },
  });
}

/** The published library's admission over the packages its build composed, the one the providers entry exports. */
const LIBRARY_ADMISSION = libraryAdmission(
  async () => (await import("@/lib/provider-host/library-bundled-packages")).LIBRARY_BUNDLED_PACKAGES,
);

/**
 * Admits the packages the published library's build composed once and answers what it admitted and refused; the first
 * open of an engine the bundled records do not serve calls it too.
 *
 * @throws {Error} Naming the package, when the grant register refuses a grant a composed package's manifest states.
 */
export const admitBundledProviders = LIBRARY_ADMISSION.admitBundledProviders;

/**
 * The provider factory's `createDatabaseProvider` for a legacy engine and the session-backed provider for a package's
 * engine, after the library's admission when the type asks for it.
 */
export const createDatabaseProvider = LIBRARY_ADMISSION.createDatabaseProvider;

/**
 * The provider factory's `getOrCreateProvider` for a legacy engine and the cached session-backed provider for a
 * package's engine, after the library's admission when the type asks for it.
 */
export const getOrCreateProvider = LIBRARY_ADMISSION.getOrCreateProvider;

/** The provider factory's `withOneShotTunnel`, after the library's admission when the type asks for it. */
export const withOneShotTunnel = LIBRARY_ADMISSION.withOneShotTunnel;

/**
 * The request a provider package engine's own function writes for the object at `input.path` and its `input.columns`,
 * in `input.form`: the text a tree click runs (`table`), Generate Query writes (`select`) or Generate Count Query writes
 * (`count`), for an engine whose dialect row names request functions. It is what a host's server answers its browser's `WorkspaceObjectReader.writeObjectRequest` with
 * (src/workspace/types.ts): the workspace never runs a package's code, so its host asks here. The function is called as
 * Studio's own server calls it (`writePackageRequest`, ./dialect-requests), after the library's admission when the type
 * asks for it. Only `connection.type` is read; the whole connection is taken, as the other entry points take it.
 *
 * Every refusal is an `Error` whose message is Studio's own sentence, quoting nothing the function wrote, which a host
 * may relay to its browser.
 *
 * @throws {TypeError} Naming the member, for an input that is not a record of a request form, an object path and the
 * object's columns, each a record of a name and a type alone, or holds a member Studio does not read, before anything
 * is admitted or called.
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
