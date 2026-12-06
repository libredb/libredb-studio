// Provider packages planted on disk for the backend's admission, as a channel's bundled providers directory holds them
// (docs/DISTRIBUTION.md, "Bundled providers directory"): each artifact written as `<name>/<version>/` with its
// package.json, its manifest and an entry that imports nothing, beside the lock Studio's own serializer writes, its
// digest computed by Studio's own walk. The manifest is the SDK's minimal manifest, read by path and never copied, with
// its engine id, display name, commit keyword and object model changed, offering the object tree and nothing else beyond
// the execute call, `console.cancel` too where the package says so, and its Test Connection check,
// `testConnection.check`, where it says so; where it states the statement sessions its execute serves, its execute
// honours `readOnly` and states them. The entry of a package that is not hooked answers by itself, with no hook a test
// sets, so a forked child admits it as the unit leg's process does: every open answers a handle that carries the
// connection's user, every statement
// `PLANTED_ROWS` under `PLANTED_COLUMNS` but `PLANTED_CELLS_STATEMENT`, which answers one row of every cell kind outside
// plain JSON, and `PLANTED_VERSION_STATEMENT`, which answers the Studio version its call's context carries, every tree
// request one container and one object of the one kind its model states, every cancel that the run was not cancelled,
// and every check one caution naming the connection's user in quotes. Where the package declares connection fields of
// its own, every open keeps the values its connection holds in them, and `PLANTED_DECLARED_STATEMENT` answers one row
// per declared field, its name and that value. A call whose cue (`PLANTED_FAILURE_CUES`) is a failure cue rejects
// instead, in `PLANTED_FAILURE_WORDS`: with a kind raised as data, as the SDK's `providerError` builds it, or with a
// plain `Error`, and a check whose connection's user is the `check` cue
// with a plain `Error`. An open whose connection's user is `PLANTED_HOST_THREAD_USER` answers a refinement that
// withdraws `console.cancel` and states that its statements run on the host's own thread. A package that says how
// (`requests`) states a query dialect of its own, speaking json in the editor of the bundled engine that speaks json with
// no dialect, whose row names two request functions its entry exports: each writes `walk <object> <column count>`, or
// the scope it was handed as JSON, or declines. A package that says so (`speaksLenderLanguage`) speaks, with no dialect
// and its SQL text kept, the editor language of the first bundled engine that states no dialect and renders its tab type
// in a Monaco language other than SQL, read from the bundled records by what its entry states, so its tabs open under
// that engine's tab type. A package that says so (`speaksJson`) states a query dialect named after its engine, speaking
// json as a `requests` package does, with no request functions and its SQL text kept, as a shipped engine that speaks
// json keeps its own.
// A hooked package (`hooked`) offers `console.cancel`, `console.endScope` and the object tree, and its entry answers
// nothing by itself: its `open`, `close`, `health`, execute, cancel, endScope and tree each call the hook of the same
// name (`execute`, `cancel`, `endScope`, `tree` for the calls of a segment) on
// `globalThis[Symbol.for("libredb-test.<engine>")]`, which `setPlantedHooks` sets, the convention of the repository's
// tests/helpers/package-session-fixture.ts. Only the process that sets those hooks can serve it, so a hooked package is
// planted for an in-process admission and never for a forked child.
// The repository's own helpers (tests/helpers/provider-artifacts.ts, package-session-fixture.ts) read import.meta.dir
// or the lock command's Bun-run scanner, so the unit and integration legs, which run under Node, have this one. The
// import record of an entry that imports nothing is empty, which is what the lock command's scanner answers for it.
// Names and ids are fixture names, never an engine the bundled catalog serves; each admission in one process needs its
// own, since the loader's registry keeps every package a process admitted.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { artifactDigest, MANIFEST_FILE_NAME, walkArtifact } from "@/lib/provider-host/provider-artifact";
import { LOCK_FILE_NAME, type LockEntry, serializeProvidersLock } from "@/lib/provider-host/providers-lock-format";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");
const MINIMAL_MANIFEST_FILE = join(REPOSITORY_ROOT, "packages/provider-sdk/tests/fixtures/minimal-manifest.json");

/** The entry every planted package declares. */
const ENTRY = "dist/index.mjs";

/** A package a test plants. */
export interface PlantedPackage {
  /** The package's name, unique in the process. */
  readonly name: string;
  /** Its one engine's id, unique in the process. */
  readonly engine: string;
  /** The engine's declared display name. */
  readonly displayName: string;
  /** The keyword the engine's manifest declares for its commit, `editor.commitKeyword`. */
  readonly commitKeyword: string;
  /** Whether the package offers `console.cancel`; absent, it does not. */
  readonly offersCancel?: boolean;
  /** Whether the package offers its Test Connection check, `testConnection.check`; absent, its manifest leaves it out. */
  readonly offersTestCheck?: boolean;
  /**
   * The statement sessions its execute serves, written with `honours: ["readOnly"]` only where set; absent, the
   * manifest's execute is the minimal manifest's.
   */
  readonly sessions?: readonly string[];
  /** The engine's presentation, written as its declaration's `presentation` only where set. */
  readonly presentation?: Readonly<Record<string, unknown>>;
  /**
   * Where set, the engine states a query dialect of its own whose row names request functions, each writing
   * `walk <the object's name> <the number of columns it was handed>` (`walk`), the scope it was handed as JSON
   * (`scope`), or declining every object (`decline`).
   */
  readonly requests?: "walk" | "scope" | "decline";
  /**
   * Whether the engine speaks the editor language of the first bundled engine that states no query dialect and renders
   * its tab type in a Monaco language other than SQL (`lenderLanguage`), with no dialect of its own; absent, it speaks
   * the minimal manifest's SQL.
   */
  readonly speaksLenderLanguage?: boolean;
  /**
   * Whether the engine states a query dialect named after its id, speaking Monaco's json as a `requests` engine does,
   * with no request functions and the minimal manifest's SQL text kept; absent, it speaks the minimal manifest's SQL.
   */
  readonly speaksJson?: true;
  /**
   * Whether the package offers `console.cancel`, `console.endScope` and the object tree through an entry whose every
   * call is the hook of its name a test sets with `setPlantedHooks`; absent, its entry answers by itself.
   */
  readonly hooked?: true;
  /**
   * Connection fields the engine declares for itself, listed after the minimal manifest's fields, each with its label:
   * a text box declared secret, or, with `choices`, a select declared identity that offers None, framed in the provider
   * cache key, which no row grants, so Studio stores it as secret; absent, it declares none.
   */
  readonly declaredFields?: readonly {
    readonly name: string;
    readonly label: string;
    readonly choices?: readonly { readonly value: string; readonly label: string }[];
  }[];
}

/** The hooks a hooked package's calls reach, by name: `open`, `close`, `health`, `execute`, `cancel`, `endScope`, `tree`. */
export type PlantedHooks = Readonly<Record<string, (...args: never[]) => unknown>>;

/** The key a hooked package of `engine` reads its hooks under. */
function hooksKey(engine: string): symbol {
  return Symbol.for(`libredb-test.${engine}`);
}

/**
 * Sets the hooks a hooked package of `engine` calls, replacing any it had; `undefined` deletes them, after which a call
 * of that package throws a TypeError naming the missing hook's read.
 */
export function setPlantedHooks(engine: string, hooks: PlantedHooks | undefined): void {
  const global = globalThis as Record<symbol, unknown>;
  if (hooks === undefined) delete global[hooksKey(engine)];
  else global[hooksKey(engine)] = hooks;
}

/** The names a planted dialect row states for its request functions. */
const REQUEST_FUNCTIONS = Object.freeze({ table: "treeClickRequest", select: "generateQueryRequest" });

/** The statement whose execute answers one row per declared field: its name, and the value the open's connection held. */
export const PLANTED_DECLARED_STATEMENT = "planted-declared";

/** The planted package's version. */
const PLANTED_VERSION = "1.0.0";

/** The columns every planted statement answers. */
const PLANTED_COLUMNS = Object.freeze([{ name: "key" }, { name: "value", type: "text" }]);

/** The rows every planted statement answers. */
export const PLANTED_ROWS = Object.freeze([Object.freeze(["alpha", "1"]), Object.freeze(["beta", "two"])]);

/**
 * The statement whose execute answers `PLANTED_CELL_COLUMNS` and one row of every cell kind outside plain JSON a package
 * may answer: four bytes, NaN, both infinities, a bigint past 2^53, an instant, an object whose keys are exactly `$` and
 * `v`, and an object nesting bytes, NaN, a bigint and an instant. Written in the entry as JavaScript, since its values
 * have no JSON form.
 */
export const PLANTED_CELLS_STATEMENT = "planted-cells";

/**
 * The statement whose execute answers one row under `PLANTED_COLUMNS`: `studioVersion` and the `studioVersion` of the
 * execute's context, or null where the context carries none.
 */
export const PLANTED_VERSION_STATEMENT = "planted-studio-version";

/** The columns the cells statement answers, in its row's order. */
export const PLANTED_CELL_COLUMNS = Object.freeze(["blob", "nan", "inf", "ninf", "big", "at", "doc", "nested"]);

/** The instant of the cells statement's instant cells, as `toISOString` writes it. */
export const PLANTED_CELL_INSTANT = "2026-11-30T12:00:00.000Z";

/** The cells statement's row, as the entry's source writes it. */
const PLANTED_CELL_ROW_SOURCE = [
  "new Uint8Array([0xde, 0xad, 0xbe, 0xef])",
  "NaN",
  "Infinity",
  "-Infinity",
  "9223372036854775807n",
  `new Date(${JSON.stringify(PLANTED_CELL_INSTANT)})`,
  '{ $: "bytes", v: "3q2+7w==" }',
  `{ a: new Uint8Array([0xde, 0xad, 0xbe, 0xef]), b: [NaN, 7n], c: new Date(${JSON.stringify(PLANTED_CELL_INSTANT)}) }`,
].join(", ");

/**
 * The values that make a planted call reject, each read from the call's cue: the connection's `user` field for the
 * open and for the Test Connection check, the statement for an execute, the first segment of the parent, container or
 * path for a tree read, and the run id for a cancel. `kind` rejects with the kind of `PLANTED_FAILURE_KINDS` raised as
 * data, `plain` with a plain `Error`, and `check` only the check, with a plain `Error`.
 */
export const PLANTED_FAILURE_CUES = Object.freeze({
  kind: "planted-fail-kind",
  plain: "planted-fail-plain",
  check: "planted-fail-check",
});

/**
 * The connection user under which a planted open answers a refinement that withdraws `console.cancel` and states that
 * the session's statements run on the host's own thread; every other user's open answers no refinement.
 */
export const PLANTED_HOST_THREAD_USER = "planted-host-thread";

/** The kind each planted call raises as data on the `kind` cue. */
const PLANTED_FAILURE_KINDS = Object.freeze({
  open: "authentication",
  execute: "query",
  tree: "permission",
  cancel: "connection",
});

/** The words every planted failure carries, the package's own, which a client receives only where a row grants them. */
export const PLANTED_FAILURE_WORDS = "PLANTED PACKAGE OWN WORDS";

/** The one container level and the one kind with columns a planted engine's tree states. */
const OBJECT_MODEL = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      hasSource: false,
      sourceLanguage: null,
      hasColumns: true,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: false,
      machineNames: null,
      group: null,
    },
  ],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
};

/** The container every planted tree answers. */
export const PLANTED_CONTAINER = "s1";

/** The manifest of `pkg` as JSON. */
function manifestOf(pkg: PlantedPackage): Record<string, unknown> {
  const manifest = JSON.parse(readFileSync(MINIMAL_MANIFEST_FILE, "utf8")) as Record<string, unknown> & {
    calls: Record<string, Record<string, unknown>>;
    engines: Record<string, Record<string, unknown>>[];
    compatibility: Record<string, unknown>[];
  };
  const engine = manifest.engines[0] as Record<string, Record<string, unknown>>;
  (engine as Record<string, unknown>).id = pkg.engine;
  (engine as Record<string, unknown>).displayName = pkg.displayName;
  (manifest.compatibility[0] as Record<string, unknown>).engine = pkg.engine;
  (manifest.calls.objects as Record<string, unknown>).tree = "offered";
  if (pkg.offersCancel === true || pkg.hooked === true) {
    (manifest.calls.console as Record<string, unknown>).cancel = "offered";
  }
  if (pkg.hooked === true) (manifest.calls.console as Record<string, unknown>).endScope = "offered";
  if (pkg.offersTestCheck === true) manifest.calls.testConnection = { check: "offered" };
  if (pkg.sessions !== undefined) {
    (manifest.calls.console as Record<string, unknown>).execute = {
      honours: ["readOnly"],
      sessions: [...pkg.sessions],
    };
  }
  // An engine declares a monitoring panel only where the package offers `monitoring.panel`, which a planted one does not.
  (manifest.calls.monitoring as Record<string, unknown>).panel = "not-offered";
  const panels = (engine.facets as Record<string, Record<string, unknown>>).monitoring as Record<string, unknown>;
  for (const panel of Object.keys(panels)) panels[panel] = "not-offered";
  (engine as Record<string, unknown>).objects = OBJECT_MODEL;
  (engine.editor as Record<string, unknown>).commitKeyword = pkg.commitKeyword;
  if (pkg.presentation !== undefined)
    (engine as Record<string, unknown>).presentation = structuredClone(pkg.presentation);
  if (pkg.requests !== undefined) withRequestDialect(engine as Record<string, unknown>, pkg.engine);
  if (pkg.speaksJson === true) withJsonDialect(engine as Record<string, unknown>, pkg.engine, undefined);
  if (pkg.speaksLenderLanguage === true) {
    (engine as Record<string, unknown>).editor = {
      ...(engine.editor as Record<string, unknown>),
      dialect: null,
      language: lenderLanguage(),
    };
  }
  const declared = pkg.declaredFields ?? [];
  const connection = engine.connection as Record<string, unknown> & { dialog: Record<string, unknown[]> };
  connection.fields = [...(connection.fields as string[]), ...declared.map(({ name }) => name)];
  connection.declaredFields = declared.map(({ name, choices }) =>
    choices === undefined
      ? {
          name,
          class: "secret",
          cacheKey: true,
          resolvable: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: {
            control: { kind: "text", typing: "verbatim", monospace: false, numeric: false },
            save: "typed",
            icon: null,
          },
        }
      : {
          name,
          class: "identity",
          cacheKey: true,
          resolvable: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: { control: { kind: "select", offerNone: true }, save: "nonEmpty", icon: "key" },
        },
  );
  connection.dialog.options = [
    ...connection.dialog.options,
    ...declared.flatMap(({ name, choices }) => (choices === undefined ? [] : [{ field: name, choices }])),
  ];
  connection.dialog.labels = [
    ...connection.dialog.labels,
    ...declared.map(({ name, label }) => ({ field: name, text: label })),
  ];
  return manifest;
}

/**
 * States a query dialect named after `id` on `engine`, whose row names `REQUEST_FUNCTIONS` and states no SQL text,
 * writing and DDL (`withJsonDialect`).
 */
function withRequestDialect(engine: Record<string, unknown>, id: string): void {
  withJsonDialect(engine, id, REQUEST_FUNCTIONS);
  engine.sqlText = null;
  engine.sqlWriting = null;
  engine.migrationDdl = null;
}

/**
 * States a query dialect named after `id` on `engine`, speaking Monaco's json with the facts Studio holds it with
 * (`HELD_EDITOR_LANGUAGES`), whose row names `requestFunctions` where they are given and none where they are not.
 */
function withJsonDialect(
  engine: Record<string, unknown>,
  id: string,
  requestFunctions: Readonly<Record<string, string>> | undefined,
): void {
  engine.editor = {
    ...(engine.editor as Record<string, unknown>),
    dialect: {
      name: id,
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: null,
      ...(requestFunctions !== undefined && { requestFunctions: { ...requestFunctions } }),
    },
    language: {
      queryLanguage: "json",
      monacoId: "json",
      accent: HELD_EDITOR_LANGUAGES.json.accent,
      console: HELD_EDITOR_LANGUAGES.json.console,
    },
  };
}

/**
 * The editor language of the first bundled engine, in catalog order, that states no query dialect and renders its tab
 * type in a Monaco language other than SQL, read from the bundled records by what its entry states, never by its id: its
 * query language, Monaco id, accent and console, as a manifest's `editor.language` states them.
 *
 * @throws {Error} By name, once no bundled engine renders such a tab type: the tests that read it are rewritten then.
 */
function lenderLanguage(): Record<string, unknown> {
  const lender = [...LEGACY_ENGINES.values()].find(
    ({ client }) => client.editor.queryDialect === null && client.editor.tabEditor.monacoId !== "sql",
  );
  if (lender === undefined) throw new Error("no bundled engine renders a non-SQL tab type with no dialect");
  const { editor } = lender.client;
  return {
    queryLanguage: editor.queryLanguage,
    monacoId: editor.tabEditor.monacoId,
    accent: editor.language.accent,
    console: editor.language.console,
  };
}

/** The function table a package of `pkg` exports, as entry source: none, or its two request functions. */
function functionsSource(pkg: PlantedPackage): string {
  if (pkg.requests === undefined) return "";
  const write = {
    walk: "(path, columns) => `walk ${path[path.length - 1]} ${columns.length}`",
    scope: "(path, columns, scope) => JSON.stringify(scope)",
    decline: "() => null",
  }[pkg.requests];
  return `, functions: { ${JSON.stringify(pkg.engine)}: { ${REQUEST_FUNCTIONS.table}: ${write}, ${REQUEST_FUNCTIONS.select}: ${write} } }`;
}

/**
 * The entry of a hooked package of `manifest`: the record whose every call is the hook of its name, read when the call is
 * made, so a test changes them between calls.
 */
function hookedEntryOf(manifest: Record<string, unknown>, engine: string): string {
  const hook = (name: string) => `(...args) => globalThis[KEY].${name}(...args)`;
  return [
    `const KEY = Symbol.for(${JSON.stringify(`libredb-test.${engine}`)});`,
    `const manifest = ${JSON.stringify(manifest)};`,
    "const impl = {",
    `  open: ${hook("open")},`,
    `  close: ${hook("close")},`,
    `  health: ${hook("health")},`,
    `  console: { execute: ${hook("execute")}, cancel: ${hook("cancel")}, endScope: ${hook("endScope")} },`,
    `  objects: { tree: ${hook("tree")} },`,
    "  maintenance: {},",
    "  monitoring: {},",
    "};",
    'export default { contract: "0.1", manifest, impl };',
    "",
  ].join("\n");
}

/** The entry of a package of `manifest`: the record whose calls answer by themselves, as the file's comment says. */
function entryOf(manifest: Record<string, unknown>, pkg: PlantedPackage): string {
  if (pkg.hooked === true) return hookedEntryOf(manifest, pkg.engine);
  const declared = (pkg.declaredFields ?? []).map(({ name }) => name);
  return [
    `const manifest = ${JSON.stringify(manifest)};`,
    `const columns = ${JSON.stringify(PLANTED_COLUMNS)};`,
    `const rows = ${JSON.stringify(PLANTED_ROWS)};`,
    `const cues = ${JSON.stringify(PLANTED_FAILURE_CUES)};`,
    `const kinds = ${JSON.stringify(PLANTED_FAILURE_KINDS)};`,
    `const hostThreadUser = ${JSON.stringify(PLANTED_HOST_THREAD_USER)};`,
    "const hostThread = { calls: { console: { cancel: 'not-offered' } }, runsStatements: 'on-host-thread' };",
    `const words = ${JSON.stringify(PLANTED_FAILURE_WORDS)};`,
    `const declaredStatement = ${JSON.stringify(PLANTED_DECLARED_STATEMENT)};`,
    `const declaredNames = ${JSON.stringify(declared)};`,
    // The record the SDK's providerError puts on its error, under the same registered symbol, since the entry imports
    // nothing.
    "function failure(cue, kind) {",
    "  if (cue === cues.plain) return new Error(words);",
    "  if (cue !== cues.kind) return undefined;",
    "  const error = new Error(words);",
    "  Object.defineProperty(error, Symbol.for('libredb.provider-error'), {",
    "    value: Object.freeze({ kind }),",
    "    enumerable: false,",
    "    writable: false,",
    "    configurable: false,",
    "  });",
    "  return error;",
    "}",
    "function answering(cue, kind, answer) {",
    "  const failed = failure(cue, kind);",
    "  return failed === undefined ? Promise.resolve(answer()) : Promise.reject(failed);",
    "}",
    `const cellsStatement = ${JSON.stringify(PLANTED_CELLS_STATEMENT)};`,
    `const cellColumns = ${JSON.stringify(PLANTED_CELL_COLUMNS.map((name) => ({ name })))};`,
    `const cellRow = () => [${PLANTED_CELL_ROW_SOURCE}];`,
    `const versionStatement = ${JSON.stringify(PLANTED_VERSION_STATEMENT)};`,
    "function versionSource(ctx) {",
    "  let sent = false;",
    "  return {",
    "    columns,",
    "    next: () => {",
    "      const batch = sent ? [] : [['studioVersion', ctx.studioVersion === undefined ? null : ctx.studioVersion]];",
    "      sent = true;",
    "      return Promise.resolve({ rows: batch, done: true });",
    "    },",
    "    close: () => Promise.resolve(),",
    "  };",
    "}",
    "function cellsSource() {",
    "  let sent = false;",
    "  return {",
    "    columns: cellColumns,",
    "    next: () => {",
    "      const batch = sent ? [] : [cellRow()];",
    "      sent = true;",
    "      return Promise.resolve({ rows: batch, done: true });",
    "    },",
    "    close: () => Promise.resolve(),",
    "  };",
    "}",
    "function declaredSource(handle) {",
    "  let sent = false;",
    "  return {",
    "    columns,",
    "    next: () => {",
    "      const batch = sent ? [] : declaredNames.map((name) => [name, handle.declared[name] ?? null]);",
    "      sent = true;",
    "      return Promise.resolve({ rows: batch, done: true });",
    "    },",
    "    close: () => Promise.resolve(),",
    "  };",
    "}",
    "function source() {",
    "  let at = 0;",
    "  return {",
    "    columns,",
    "    next: (limit) => {",
    "      const batch = rows.slice(at, at + limit.maxRows);",
    "      at += batch.length;",
    "      return Promise.resolve({ rows: batch, done: at >= rows.length });",
    "    },",
    "    close: () => Promise.resolve(),",
    "  };",
    "}",
    "function answerOf(request) {",
    "  switch (request.action) {",
    "    case 'containers':",
    `      return { containers: [{ path: [${JSON.stringify(PLANTED_CONTAINER)}], name: ${JSON.stringify(PLANTED_CONTAINER)}, level: 0, isSessionDefault: true }] };`,
    "    case 'count':",
    "      return { counts: { item: { count: 1 } } };",
    "    case 'list':",
    "      return { objects: [{ path: [...request.container, 'thing'], name: 'thing', kind: 'item' }] };",
    "    case 'describe':",
    "      return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };",
    "    default:",
    "      return { details: [] };",
    "  }",
    "}",
    "const impl = {",
    "  open: (ctx) =>",
    "    answering(ctx.connection.user, kinds.open, () => ({",
    "      handle: {",
    "        session: 'planted',",
    "        user: ctx.connection.user,",
    "        declared: Object.fromEntries(declaredNames.map((name) => [name, ctx.connection[name]])),",
    "      },",
    "      ...(ctx.connection.user === hostThreadUser ? { refine: hostThread } : {}),",
    "    })),",
    "  close: () => Promise.resolve(),",
    "  health: () => Promise.resolve({}),",
    "  console: {",
    "    execute: (handle, request, ctx) =>",
    "      answering(request.statement, kinds.execute, () => ({",
    "        results: [",
    "          request.statement === cellsStatement",
    "            ? cellsSource()",
    "            : request.statement === versionStatement",
    "              ? versionSource(ctx)",
    "              : request.statement === declaredStatement",
    "                ? declaredSource(handle)",
    "                : source(),",
    "        ],",
    "        warnings: [],",
    "        executionTimeMs: 1,",
    "        pageApplied: false,",
    "      })),",
    ...((manifest.calls as Record<string, Record<string, unknown>>).console.cancel === "offered"
      ? ["    cancel: (_handle, request) => answering(request.runId, kinds.cancel, () => ({ cancelled: false })),"]
      : []),
    "  },",
    "  objects: {",
    "    tree: (_handle, request) =>",
    "      answering((request.parent ?? request.container ?? request.path ?? [])[0], kinds.tree, () => answerOf(request)),",
    "  },",
    "  maintenance: {},",
    "  monitoring: {},",
    ...((manifest.calls as Record<string, Record<string, unknown>>).testConnection?.check === "offered"
      ? [
          "  testConnection: {",
          "    check: (handle) =>",
          "      handle.user === cues.check",
          "        ? Promise.reject(new Error(words))",
          "        : Promise.resolve({ cautions: [{ id: 'planted-user', text: `The account ${JSON.stringify(handle.user)} was checked.` }] }),",
          "  },",
        ]
      : []),
    "};",
    `export default { contract: "0.1", manifest, impl${functionsSource(pkg)} };`,
    "",
  ].join("\n");
}

/**
 * Writes each package of `packages` into the providers directory `providers`, which must exist, and the lock pinning
 * every one.
 *
 * @throws {Error} Naming the package, when its artifact does not walk.
 */
export function writePlantedPackages(providers: string, packages: readonly PlantedPackage[]): void {
  const entries: LockEntry[] = packages.map((pkg) => {
    const directory = join(providers, ...pkg.name.split("/"), PLANTED_VERSION);
    const manifest = manifestOf(pkg);
    const files: Record<string, string> = {
      "package.json": `${JSON.stringify({ name: pkg.name, version: PLANTED_VERSION, type: "module" }, null, 2)}\n`,
      [MANIFEST_FILE_NAME]: `${JSON.stringify(manifest, null, 2)}\n`,
      [ENTRY]: entryOf(manifest, pkg),
    };
    for (const [relative, text] of Object.entries(files)) {
      const file = join(directory, ...relative.split("/"));
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    }
    const walked = walkArtifact(directory);
    if (!walked.ok) throw new Error(`the planted package ${pkg.name} does not walk: ${walked.fault.rule}`);
    return {
      name: pkg.name,
      version: PLANTED_VERSION,
      engines: [pkg.engine],
      entry: ENTRY,
      digest: artifactDigest(walked.files, []),
      source: "local",
      imports: [],
    };
  });
  writeFileSync(join(providers, LOCK_FILE_NAME), serializeProvidersLock(entries));
}
