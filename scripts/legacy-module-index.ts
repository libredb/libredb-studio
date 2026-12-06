/**
 * The legacy module index: for each legacy engine, the module beside its provider that holds its engine facets row and
 * the one that holds its own migration DDL functions, found by one placement rule over the file paths of
 * src/lib/db/providers and written by scripts/generate-engine-catalog.ts into two generated modules,
 * src/lib/db/engine-catalog/legacy-engine-facets.generated.ts, which `ENGINE_FACETS` (src/lib/db/engine-facets/index.ts)
 * reads, and src/lib/db/engine-catalog/legacy-migration-ddl.generated.ts, which `MIGRATION_DDL_FUNCTIONS`
 * (src/lib/db/migration-ddl/index.ts) reads. Neither table imports a provider module itself, so a legacy engine's move
 * deletes its declaration and its modules and reruns `bun run engines:generate`, and edits neither table.
 *
 * The placement rule: the module of kind K (`engine-facets` or `migration-ddl`) of engine X is the one file under
 * src/lib/db/providers of the shape `<family>/X/K.ts`, `<family>/X-K.ts` or `<family>/<directory>/X-K.ts`, the family
 * and the directory each one path segment and the file name compared whole, so `X3-K.ts`, `X-K.test.ts` and
 * `X/console/K.ts` are no module of X. The third shape is a directory that serves two engines, each module prefixed by
 * its engine's id. No such file, or more than one, is refused by name, and so is a listed path joined with a backslash:
 * the paths are repository-relative and joined with `/` on every platform, so every platform renders the same bytes.
 *
 * The export names are the two conventions the modules follow: `X_ENGINE_FACETS` for an engine's facets row, and
 * `X_<SLOT>` for an engine's own migration DDL function at a slot, X the id and the slot each in upper snake case
 * (`createTablePrimaryKey` is `CREATE_TABLE_PRIMARY_KEY`). Every declaration has a facets module. A declaration names
 * its own migration DDL function by the slot's own name and a shared one by its vocabulary name, the SDK's
 * `SHARED_MIGRATION_DDL_FUNCTIONS`, so only a slot whose declared value is the slot's own name has a row in the migration
 * DDL index, from the engine's migration DDL module, which a declaration naming no function of its own needs none of. A
 * declined change, a refused table DDL and a refused CREATE TABLE's key slots give no row; any other name gives none
 * either, and the composition refuses it by name when `MIGRATION_DDL` is composed.
 *
 * The legacy agent overlay index does the same for the agent engine registries, from the declarations and the file
 * paths of src/lib/agent/languages: src/lib/agent/languages/engines/legacy-server-overlays.generated.ts holds each
 * legacy engine's server overlay, imported from its agent leg, which `engines/server.ts` reads, and
 * src/lib/agent/languages/engines/legacy-client-overlays.generated.ts holds each one's family and client dialect as
 * data, which `engines/client.ts` reads. Neither registry imports an engine module itself, so a legacy engine's move
 * deletes its declaration and its agent leg, reruns `bun run engines:generate`, and edits neither registry.
 *
 * The agent placement rule: engine X's agent overlay module is the one file `<language>/engines/X.ts` under
 * src/lib/agent/languages, the language one path segment and the file name compared whole, so `X3.ts`, `X-ddl.ts`,
 * `X.test.ts`, `<language>/X.ts`, a module one directory deeper and `engines/X.ts` are no module of X. None is no agent
 * leg, and X gets no row; more than one, and a listed path joined with a backslash, are refused by name. The row's
 * family is the language directory its leg lives in, so no claim is read: `agent.statementLanguage` is a claim, and the
 * generated records are typed `satisfies AgentEngineServerOverlays` and `AgentEngineClientOverlays`, total over the
 * engines whose generated claim request names a module language and typed with each engine's requested family, so a
 * leg missing, extra or in another language's directory fails the typecheck at its generated row. Each leg exports
 * `X_SERVER_OVERLAY`, X the id in upper case. The client row is a projection of the declaration's
 * `agent.overlay.dialect`, which the declaration generator writes from the server overlay: `"supported"` where the
 * declaration states the member and `"unsupported"` where it states null, the catalog read read as its composition,
 * `catalogRead.compose`, which the schema requires on every catalog read; an overlay with no dialect gives an empty
 * one. A leg found for a declaration whose `agent.overlay` is null is refused by name.
 *
 * The legacy provider index does the same for the legacy adapter's open:
 * src/lib/db/engine-catalog/legacy-providers.generated.ts holds, for each legacy engine, a thunk that imports its
 * provider entry module by a literal specifier and answers the build the module exports, which `openLegacyEngine`
 * (src/lib/provider-host/legacy-adapter/open.ts) calls. The open
 * imports no provider module and names no engine itself, so a legacy engine's move deletes its declaration and its
 * modules, reruns `bun run engines:generate`, and edits the open not at all.
 *
 * The provider placement rule: engine X's provider entry module is the one file under src/lib/db/providers of the shape
 * `<family>/X.ts`, `<family>/X/index.ts`, or `<family>/<directory>/index.ts` where that directory holds X's prefixed
 * facets module `<family>/<directory>/X-engine-facets.ts` (a directory that serves several engines), the family and the
 * directory each one path segment and the file name compared whole; the same file found by two shapes counts once.
 * None, or more than one distinct file, is refused by name, and so is a listed path joined with a backslash. The
 * specifier is `@/` and the file's path without `.ts`, so a directory's entry is named with `/index`. Each entry module
 * exports `X_LEGACY_PROVIDER`, X the id in upper case, typed `LegacyProviderBuild` (src/lib/db/types.ts): the
 * construction of its class with the arguments it takes. Each row is
 * `() => import("<specifier>").then((loaded) => loaded.X_LEGACY_PROVIDER)`, not `(await import(...)).X`: knip reads
 * the latter as a namespace import and stops reporting the module's unused exports. The record is typed over the
 * bundled ids, so a declaration without a row, or a module without its build, fails the typecheck at the generated row.
 *
 * The legacy language index does the same for the agent language registries, from the declarations' module languages
 * and the file paths of src/lib/agent/languages: five modules under src/lib/agent/languages/engines/, the families
 * index (`legacy-language-families.generated.ts`), which `languages/pack.ts` and `agent-manifest.ts` read, and the
 * client, server, MCP and execution facets indexes, which `languages/client.ts`, `languages/server.ts`,
 * `languages/mcp.ts` and `languages/index.ts` read. No registry imports a module language's own module, so a module
 * language's move deletes its modules and its declarations' `agent.statementLanguage`, reruns
 * `bun run engines:generate`, and edits no registry. The language placement rule is `projectLegacyLanguages`'s.
 *
 * The index reads paths only, never a provider file's text: an export a module lacks fails the typecheck at the
 * generated import and every importer at load. Two declarations of one id are refused by the catalog projection, which
 * the generator runs first. The index is transitional: this file, its ten modules and its tests are deleted with the
 * last legacy engine's move.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { type MigrationDdlSlot, SHARED_MIGRATION_DDL_FUNCTIONS } from "@libredb/provider-sdk/sql";
import type { AuthoredAgent, MigrationDdlEntry } from "../src/lib/db/engine-catalog/projection";

/** The legacy providers' directory in the repository. */
export const PROVIDERS_DIRECTORY = "src/lib/db/providers";

/** The generated engine facets index module in the repository, which `ENGINE_FACETS` reads. */
export const LEGACY_ENGINE_FACETS_MODULE = "src/lib/db/engine-catalog/legacy-engine-facets.generated.ts";

/** The generated migration DDL index module in the repository, which `MIGRATION_DDL_FUNCTIONS` reads. */
export const LEGACY_MIGRATION_DDL_MODULE = "src/lib/db/engine-catalog/legacy-migration-ddl.generated.ts";

/** The generated legacy provider index module in the repository, which `openLegacyEngine` reads. */
export const LEGACY_PROVIDERS_MODULE = "src/lib/db/engine-catalog/legacy-providers.generated.ts";

/** Studio's agent statement languages' directory in the repository, each language's engine legs under it. */
export const AGENT_LANGUAGES_DIRECTORY = "src/lib/agent/languages";

/** The generated agent server overlay index module in the repository, which `engines/server.ts` reads. */
export const LEGACY_SERVER_OVERLAYS_MODULE = "src/lib/agent/languages/engines/legacy-server-overlays.generated.ts";

/** The generated agent client overlay index module in the repository, which `engines/client.ts` reads. */
export const LEGACY_CLIENT_OVERLAYS_MODULE = "src/lib/agent/languages/engines/legacy-client-overlays.generated.ts";

/**
 * Studio's reference statement language, which the SQL family shares: its registry rows stay hand-written, so the
 * language index lists every other module language. Held equal to `DEFAULT_STATEMENT_LANGUAGE`
 * (src/lib/agent/languages/client.ts) by tests/unit/db/legacy-module-index.test.ts; the generator does not import that
 * module, which would load every client pack into the script and read a module it writes.
 */
export const FAMILY_LANGUAGE = "sql";

/** The generated module language family types, which `languages/pack.ts` and `agent-manifest.ts` read. */
export const LEGACY_LANGUAGE_FAMILIES_MODULE = "src/lib/agent/languages/engines/legacy-language-families.generated.ts";

/** The generated module language client facets, which `languages/client.ts` reads. */
export const LEGACY_LANGUAGE_CLIENT_PACKS_MODULE =
  "src/lib/agent/languages/engines/legacy-language-client-packs.generated.ts";

/** The generated module language server facets, which `languages/server.ts` reads. */
export const LEGACY_LANGUAGE_SERVER_PACKS_MODULE =
  "src/lib/agent/languages/engines/legacy-language-server-packs.generated.ts";

/** The generated module language MCP facets, which `languages/mcp.ts` reads. */
export const LEGACY_LANGUAGE_MCP_FACETS_MODULE =
  "src/lib/agent/languages/engines/legacy-language-mcp-facets.generated.ts";

/** The generated module language execution facets, which `languages/index.ts` reads. */
export const LEGACY_LANGUAGE_EXECUTIONS_MODULE =
  "src/lib/agent/languages/engines/legacy-language-executions.generated.ts";

/** A kind of module a legacy engine keeps beside its provider and the index imports. */
export type LegacyModuleKind = "engine-facets" | "migration-ddl";

/** A provider module as the index imports it: its file and its `@/` specifier. */
export interface LegacyModule {
  readonly path: string;
  readonly specifier: string;
}

/** One binding the index imports: the engine, its module and the export the module holds for it. */
export interface LegacyModuleExport extends LegacyModule {
  readonly id: string;
  readonly exportName: string;
}

/**
 * The legacy module index: every engine's facets row in ascending id order, and per migration DDL slot, in the SDK's
 * slot order, every engine's own function in ascending id order, an empty list where no engine names one.
 */
export interface LegacyModuleIndex {
  readonly engineFacets: readonly LegacyModuleExport[];
  readonly migrationDdl: { readonly [S in MigrationDdlSlot]: readonly LegacyModuleExport[] };
}

/** What the index reads of a declaration. */
export interface LegacyDeclaration {
  readonly id: string;
  readonly migrationDdl: MigrationDdlEntry;
}

/** An engine's agent overlay module as the agent index imports it: its file, its `@/` specifier and its language. */
export interface AgentOverlayModule extends LegacyModule {
  readonly language: string;
}

/** What a client row says of a SQL engine's catalog read, plan estimate and catalog capture: present or not. */
export interface LegacyClientDialect {
  readonly catalogRead: "supported" | "unsupported";
  readonly planEstimate: "supported" | "unsupported";
  readonly catalogCapture: "supported" | "unsupported";
}

/** One engine's client row: its family, the language directory of its leg, and its client dialect, or null for none. */
export interface LegacyClientRow {
  readonly id: string;
  readonly family: string;
  readonly dialect: LegacyClientDialect | null;
}

/** The legacy agent overlay index: every legacy engine with an agent leg, in ascending id order, server and client. */
export interface LegacyAgentOverlayIndex {
  readonly server: readonly LegacyModuleExport[];
  readonly client: readonly LegacyClientRow[];
}

/** What the agent index reads of a declaration: its id and its agent overlay. */
export interface LegacyAgentDeclaration {
  readonly id: string;
  readonly agent: Pick<AuthoredAgent, "overlay">;
}

/** The formatter's line width (biome.json), within which an import stays on one line. */
const LINE_WIDTH = 120;

/** The header of a generated index module whose file paths are read under `directory`. */
function header(directory: string): string[] {
  return [
    "// Generated by scripts/generate-engine-catalog.ts from src/lib/db/engine-declarations and the file paths under",
    `// ${directory}; never edit it by hand. Move a provider module or a declaration and run: bun run engines:generate`,
  ];
}

/** Every `.ts` file under `directory` of `root`, repository-relative, joined with `/` and sorted. */
function filesUnder(root: string, directory: string): string[] {
  const files: string[] = [];
  const walk = (segments: readonly string[]): void => {
    for (const entry of readdirSync(path.join(root, ...segments), { withFileTypes: true })) {
      if (entry.isDirectory()) walk([...segments, entry.name]);
      else if (entry.isFile() && entry.name.endsWith(".ts")) files.push([...segments, entry.name].join("/"));
    }
  };
  walk(directory.split("/"));
  return files.sort(compareText);
}

/** Every `.ts` file under `root`'s provider directory, repository-relative, joined with `/` and sorted. */
export function providerFiles(root: string): string[] {
  return filesUnder(root, PROVIDERS_DIRECTORY);
}

/** Every `.ts` file under `root`'s agent languages directory, repository-relative, joined with `/` and sorted. */
export function agentLanguageFiles(root: string): string[] {
  return filesUnder(root, AGENT_LANGUAGES_DIRECTORY);
}

/** Code-unit order, the order every generated module keys its records in. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Engine `id`'s module of `kind` among `files` by the placement rule, `member` naming the declaration member that needs
 * it in a refusal.
 *
 * @throws {Error} Naming the path, for a listed path joined with a backslash; naming the engine, the kind and the three
 *   shapes, where no file has one; naming the engine, the kind and the files, where more than one has.
 */
export function legacyModuleOf(
  id: string,
  kind: LegacyModuleKind,
  files: readonly string[],
  member?: string,
): LegacyModule {
  const prefix = `${PROVIDERS_DIRECTORY}/`;
  const candidates: string[] = [];
  for (const file of files) {
    if (file.includes("\\")) throw new Error(`${file} is not a repository-relative path joined with /.`);
    if (!file.startsWith(prefix)) continue;
    const [, directory, name, ...deeper] = file.slice(prefix.length).split("/");
    if (deeper.length > 0) continue;
    const found =
      name === undefined
        ? directory === `${id}-${kind}.ts`
        : (directory === id && name === `${kind}.ts`) || name === `${id}-${kind}.ts`;
    if (found) candidates.push(file);
  }
  if (candidates.length === 0) {
    throw new Error(
      `${id} has no ${kind} module${member === undefined ? "" : ` for ${member}`}: ${PROVIDERS_DIRECTORY} holds none of <family>/${id}/${kind}.ts, <family>/${id}-${kind}.ts and <family>/<directory>/${id}-${kind}.ts.`,
    );
  }
  if (candidates.length > 1) {
    throw new Error(
      `${id} has more than one ${kind} module, ${candidates.sort(compareText).join(" and ")}: keep exactly one.`,
    );
  }
  const [file] = candidates as [string];
  return { path: file, specifier: `@/${file.slice("src/".length, -".ts".length)}` };
}

/** `name` in upper snake case: `createTablePrimaryKey` is `CREATE_TABLE_PRIMARY_KEY`. */
function upperSnake(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
}

/** Each function slot a written migration DDL states, with the member path a refusal names, in the SDK's slot order. */
function declaredSlots(ddl: MigrationDdlEntry): { slot: MigrationDdlSlot; member: string; value: unknown }[] {
  if (ddl.tableDdl === "refused") return [];
  const { createTable } = ddl;
  const createSlots =
    createTable.kind === "refused"
      ? [
          {
            slot: "createTableRefusal" as const,
            member: "migrationDdl.createTable.createTableRefusal",
            value: createTable.createTableRefusal,
          },
        ]
      : [
          {
            slot: "createTablePrimaryKey" as const,
            member: "migrationDdl.createTable.primaryKey",
            value: createTable.primaryKey,
          },
          {
            slot: "createTableForeignKey" as const,
            member: "migrationDdl.createTable.foreignKey",
            value: createTable.foreignKey,
          },
        ];
  const statementSlots = [
    "columnDef",
    "createIndex",
    "dropIndex",
    "addForeignKey",
    "dropForeignKey",
    "addColumn",
    "dropColumn",
    "modifyColumn",
    "dropTable",
  ] as const;
  return [
    ...createSlots,
    ...statementSlots.map((slot) => ({ slot, member: `migrationDdl.${slot}`, value: ddl[slot] })),
  ];
}

/**
 * The legacy module index of `declarations` over the provider `files`: the same whatever order either is given in.
 *
 * @throws {Error} `legacyModuleOf`'s sentence, for a declaration whose facets module, or whose migration DDL module where
 *   it names a function of its own, is missing or doubled, the latter naming the slot's member.
 */
export function projectLegacyModules(
  declarations: readonly LegacyDeclaration[],
  files: readonly string[],
): LegacyModuleIndex {
  const ordered = [...declarations].sort((a, b) => compareText(a.id, b.id));
  const engineFacets = ordered.map(({ id }) =>
    Object.freeze({
      id,
      ...legacyModuleOf(id, "engine-facets", files),
      exportName: `${id.toUpperCase()}_ENGINE_FACETS`,
    }),
  );
  const slots = Object.keys(SHARED_MIGRATION_DDL_FUNCTIONS) as MigrationDdlSlot[];
  const migrationDdl = Object.fromEntries(slots.map((slot) => [slot, [] as LegacyModuleExport[]])) as Record<
    MigrationDdlSlot,
    LegacyModuleExport[]
  >;
  for (const { id, migrationDdl: ddl } of ordered) {
    for (const { slot, member, value } of declaredSlots(ddl)) {
      if (value !== slot) continue;
      const found = legacyModuleOf(id, "migration-ddl", files, member);
      migrationDdl[slot].push(Object.freeze({ id, ...found, exportName: `${id.toUpperCase()}_${upperSnake(slot)}` }));
    }
  }
  return Object.freeze({
    engineFacets: Object.freeze(engineFacets),
    migrationDdl: Object.freeze(
      Object.fromEntries(
        slots.map((slot) => [slot, Object.freeze(migrationDdl[slot])]),
      ) as LegacyModuleIndex["migrationDdl"],
    ),
  });
}

/**
 * The import lines of `bindings`, one statement per module in the order the modules first appear, each module's names
 * in ascending order: on one line where it fits the line width, and otherwise one name per line, as the formatter
 * lays it out.
 */
function importLines(bindings: readonly LegacyModuleExport[]): string[] {
  const names = new Map<string, string[]>();
  for (const { specifier, exportName } of bindings) names.set(specifier, [...(names.get(specifier) ?? []), exportName]);
  return [...names].map(([specifier, list]) => {
    const sorted = [...list].sort(compareText);
    const line = `import { ${sorted.join(", ")} } from "${specifier}";`;
    return line.length <= LINE_WIDTH
      ? line
      : ["import {", ...sorted.map((name) => `  ${name},`), `} from "${specifier}";`].join("\n");
  });
}

/** The members of a frozen record of `bindings` at `indent`, one `id: EXPORT_NAME,` line each. */
function memberLines(bindings: readonly LegacyModuleExport[], indent: string): string[] {
  return bindings.map(({ id, exportName }) => `${indent}${id}: ${exportName},`);
}

/**
 * The text of the generated engine facets index module: a header, the two type imports, one import per legacy engine's
 * facets module in ascending id order, and one frozen record typed over the bundled ids, so a declaration and a module
 * set that do not match fail the typecheck here.
 */
export function renderLegacyEngineFacets(index: LegacyModuleIndex): string {
  return [
    ...header(PROVIDERS_DIRECTORY),
    'import type { EngineFacets } from "@/lib/db/engine-facets/types";',
    'import type { BundledEngineId } from "./catalog.generated";',
    ...importLines(index.engineFacets),
    "",
    "/** Each legacy engine's facets row, imported from the module beside its provider, read by `ENGINE_FACETS`. */",
    // An empty table is written on one line, as the formatter lays it out.
    ...(index.engineFacets.length === 0
      ? ["export const LEGACY_ENGINE_FACETS: Readonly<Record<BundledEngineId, EngineFacets>> = Object.freeze({});"]
      : [
          "export const LEGACY_ENGINE_FACETS: Readonly<Record<BundledEngineId, EngineFacets>> = Object.freeze({",
          ...memberLines(index.engineFacets, "  "),
          "});",
        ]),
    "",
  ].join("\n");
}

/**
 * The text of the generated migration DDL index module: a header, one import per legacy engine's migration DDL module
 * in ascending id order, and one frozen record of every slot in the SDK's order, each a frozen record of the engines'
 * own functions at it. It carries no annotation, so each function keeps its own type and `MIGRATION_DDL_FUNCTIONS`
 * types each slot at its reader, where a function of another slot's type fails the typecheck.
 */
export function renderLegacyMigrationDdl(index: LegacyModuleIndex): string {
  const all = Object.values(index.migrationDdl)
    .flat()
    .sort((a, b) => compareText(a.id, b.id));
  return [
    ...header(PROVIDERS_DIRECTORY),
    ...importLines(all),
    "",
    "/** Each legacy engine's own migration DDL functions by slot, read by `MIGRATION_DDL_FUNCTIONS`. */",
    "export const LEGACY_MIGRATION_DDL_FUNCTIONS = Object.freeze({",
    ...Object.entries(index.migrationDdl).flatMap(([slot, bindings]) =>
      bindings.length === 0
        ? [`  ${slot}: Object.freeze({}),`]
        : [`  ${slot}: Object.freeze({`, ...memberLines(bindings, "    "), "  }),"],
    ),
    "});",
    "",
  ].join("\n");
}

/**
 * Engine `id`'s provider entry module among `files` by the provider placement rule.
 *
 * @throws {Error} Naming the path, for a listed path joined with a backslash; naming the engine and the three shapes,
 *   where no file has one; naming the engine and the files, where more than one distinct file has.
 */
export function legacyProviderModuleOf(id: string, files: readonly string[]): LegacyModule {
  const prefix = `${PROVIDERS_DIRECTORY}/`;
  const listed = new Set(files);
  const candidates = new Set<string>();
  for (const file of files) {
    if (file.includes("\\")) throw new Error(`${file} is not a repository-relative path joined with /.`);
    if (!file.startsWith(prefix)) continue;
    const [family, directory, name, ...deeper] = file.slice(prefix.length).split("/");
    if (deeper.length > 0) continue;
    const found =
      name === undefined
        ? directory === `${id}.ts`
        : name === "index.ts" &&
          (directory === id || listed.has(`${prefix}${family}/${directory}/${id}-engine-facets.ts`));
    if (found) candidates.add(file);
  }
  if (candidates.size === 0) {
    throw new Error(
      `${id} has no provider entry module: ${PROVIDERS_DIRECTORY} holds none of <family>/${id}.ts, <family>/${id}/index.ts and <family>/<directory>/index.ts beside <family>/<directory>/${id}-engine-facets.ts.`,
    );
  }
  if (candidates.size > 1) {
    throw new Error(
      `${id} has more than one provider entry module, ${[...candidates].sort(compareText).join(" and ")}: keep exactly one.`,
    );
  }
  const [file] = [...candidates] as [string];
  return { path: file, specifier: `@/${file.slice("src/".length, -".ts".length)}` };
}

/**
 * The legacy provider index of `declarations` over the provider `files`: one row per declaration in ascending id
 * order, the same whatever order either is given in.
 *
 * @throws {Error} `legacyProviderModuleOf`'s sentence, for a declaration whose entry module is missing or doubled.
 */
export function projectLegacyProviders(
  declarations: readonly { readonly id: string }[],
  files: readonly string[],
): readonly LegacyModuleExport[] {
  return Object.freeze(
    [...declarations]
      .sort((a, b) => compareText(a.id, b.id))
      .map(({ id }) =>
        Object.freeze({ id, ...legacyProviderModuleOf(id, files), exportName: `${id.toUpperCase()}_LEGACY_PROVIDER` }),
      ),
  );
}

/** The lines of one row of the provider index, laid out as the formatter lays it out. */
function providerRowLines({ id, specifier, exportName }: LegacyModuleExport): string[] {
  const load = `import("${specifier}").then((loaded) => loaded.${exportName}),`;
  const line = `  ${id}: () => ${load}`;
  if (line.length <= LINE_WIDTH) return [line];
  if (`    ${load}`.length <= LINE_WIDTH) return [`  ${id}: () =>`, `    ${load}`];
  return [`  ${id}: () =>`, `    import("${specifier}").then(`, `      (loaded) => loaded.${exportName},`, "    ),"];
}

/**
 * The text of the generated legacy provider index module: a header, the two type imports, and one frozen record typed
 * over the bundled ids, each legacy engine's thunk in ascending id order. It imports no module by value: each thunk
 * loads its engine's entry module when the open builds that engine, by a literal specifier every build output traces.
 */
export function renderLegacyProviders(rows: readonly LegacyModuleExport[]): string {
  return [
    ...header(PROVIDERS_DIRECTORY),
    'import type { LegacyProviderBuild } from "@/lib/db/types";',
    'import type { BundledEngineId } from "./catalog.generated";',
    "",
    "/** Each legacy engine's provider build, loaded from its entry module on demand, read by `openLegacyEngine`. */",
    // An empty table is written as the formatter lays it out: its one line is past the line width.
    ...(rows.length === 0
      ? [
          "export const LEGACY_PROVIDERS: Readonly<Record<BundledEngineId, () => Promise<LegacyProviderBuild>>> = Object.freeze(",
          "  {},",
          ");",
        ]
      : [
          "export const LEGACY_PROVIDERS: Readonly<Record<BundledEngineId, () => Promise<LegacyProviderBuild>>> = Object.freeze({",
          ...rows.flatMap(providerRowLines),
          "});",
        ]),
    "",
  ].join("\n");
}

/**
 * Engine `id`'s agent overlay module among `files` by the agent placement rule, or null where it has none.
 *
 * @throws {Error} Naming the path, for a listed path joined with a backslash; naming the engine and the files, where
 *   more than one has the placement.
 */
export function agentOverlayModuleOf(id: string, files: readonly string[]): AgentOverlayModule | null {
  const prefix = `${AGENT_LANGUAGES_DIRECTORY}/`;
  const candidates: { file: string; language: string }[] = [];
  for (const file of files) {
    if (file.includes("\\")) throw new Error(`${file} is not a repository-relative path joined with /.`);
    if (!file.startsWith(prefix)) continue;
    const segments = file.slice(prefix.length).split("/");
    const [language, engines, name] = segments;
    if (segments.length === 3 && engines === "engines" && name === `${id}.ts`) {
      candidates.push({ file, language: language as string });
    }
  }
  if (candidates.length === 0) return null;
  if (candidates.length > 1) {
    throw new Error(
      `${id} has more than one agent overlay module, ${candidates
        .map(({ file }) => file)
        .sort(compareText)
        .join(" and ")}: keep exactly one.`,
    );
  }
  const [{ file, language }] = candidates as [{ file: string; language: string }];
  return { path: file, specifier: `@/${file.slice("src/".length, -".ts".length)}`, language };
}

/** Whether a declared dialect member is stated: `"supported"`, or `"unsupported"` where it is null. */
function presence(stated: boolean): "supported" | "unsupported" {
  return stated ? "supported" : "unsupported";
}

/**
 * The legacy agent overlay index of `declarations` over the agent language `files`: the same whatever order either is
 * given in.
 *
 * @throws {Error} `agentOverlayModuleOf`'s sentence; and naming the engine and its leg, for a leg found for a
 *   declaration whose `agent.overlay` is null.
 */
export function projectLegacyAgentOverlays(
  declarations: readonly LegacyAgentDeclaration[],
  files: readonly string[],
): LegacyAgentOverlayIndex {
  const ordered = [...declarations].sort((a, b) => compareText(a.id, b.id));
  const server: LegacyModuleExport[] = [];
  const client: LegacyClientRow[] = [];
  for (const { id, agent } of ordered) {
    const found = agentOverlayModuleOf(id, files);
    if (found === null) continue;
    const { overlay } = agent;
    if (overlay === null) {
      throw new Error(
        `${id} states agent.overlay as null, so ${found.path} has no place: an engine that speaks no statement language keeps no agent leg.`,
      );
    }
    server.push(
      Object.freeze({
        id,
        path: found.path,
        specifier: found.specifier,
        exportName: `${id.toUpperCase()}_SERVER_OVERLAY`,
      }),
    );
    const { dialect } = overlay;
    client.push(
      Object.freeze({
        id,
        family: found.language,
        dialect:
          dialect === null
            ? null
            : Object.freeze({
                catalogRead: presence(dialect.catalogRead?.compose !== undefined),
                planEstimate: presence(dialect.planEstimate !== null),
                catalogCapture: presence(dialect.catalogCapture !== null),
              }),
      }),
    );
  }
  return Object.freeze({ server: Object.freeze(server), client: Object.freeze(client) });
}

/**
 * The text of the generated agent server overlay index module: a header, the registry's type, one import per legacy
 * engine's agent leg in ascending id order, and one frozen record of each engine's overlay copied whole, as the server
 * registry keeps it, typed `satisfies AgentEngineServerOverlays`, so a leg missing, extra or in another family's
 * directory fails the typecheck here.
 */
export function renderLegacyServerOverlays(index: LegacyAgentOverlayIndex): string {
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    'import type { AgentEngineServerOverlays } from "@/lib/agent/languages/pack";',
    ...importLines(index.server),
    "",
    "/** Each legacy engine's agent server overlay, imported from its agent leg, read by `engines/server.ts`. */",
    // An empty registry is written on one line, as the formatter lays it out.
    ...(index.server.length === 0
      ? ["export const LEGACY_SERVER_OVERLAYS = Object.freeze({} satisfies AgentEngineServerOverlays);"]
      : [
          "export const LEGACY_SERVER_OVERLAYS = Object.freeze({",
          ...index.server.map(({ id, exportName }) => `  ${id}: Object.freeze({ ...${exportName} }),`),
          "} satisfies AgentEngineServerOverlays);",
        ]),
    "",
  ].join("\n");
}

/** The lines of one client row, laid out as the formatter lays it out. */
function clientRowLines({ id, family, dialect }: LegacyClientRow): string[] {
  if (dialect === null) return [`  ${id}: Object.freeze({ family: "${family}", overlay: Object.freeze({}) }),`];
  const members = Object.entries(dialect).map(([member, value]) => `${member}: "${value}"`);
  const line = `      dialect: Object.freeze({ ${members.join(", ")} }),`;
  return [
    `  ${id}: Object.freeze({`,
    `    family: "${family}",`,
    "    overlay: Object.freeze({",
    ...(line.length <= LINE_WIDTH
      ? [line]
      : ["      dialect: Object.freeze({", ...members.map((member) => `        ${member},`), "      }),"]),
    "    }),",
    "  }),",
  ];
}

/**
 * The text of the generated agent client overlay index module: a header, the registry's type, and one frozen record of
 * each legacy engine's family and client dialect in ascending id order, data only, so a browser bundle that reads it
 * loads no engine module, typed `satisfies AgentEngineClientOverlays`, so a row whose family is not the engine's
 * requested one fails the typecheck here.
 */
export function renderLegacyClientOverlays(index: LegacyAgentOverlayIndex): string {
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    'import type { AgentEngineClientOverlays } from "@/lib/agent/languages/pack";',
    "",
    "/** Each legacy engine's family and client dialect, projected from its declaration, read by `engines/client.ts`. */",
    // An empty registry is written on one line, as the formatter lays it out.
    ...(index.client.length === 0
      ? ["export const LEGACY_CLIENT_OVERLAYS = Object.freeze({} satisfies AgentEngineClientOverlays);"]
      : [
          "export const LEGACY_CLIENT_OVERLAYS = Object.freeze({",
          ...index.client.flatMap(clientRowLines),
          "} satisfies AgentEngineClientOverlays);",
        ]),
    "",
  ].join("\n");
}

/** A module language's own family types as the families module imports them: its file, specifier and type's name. */
export interface LegacyLanguageFamilyType extends LegacyModule {
  readonly typeName: string;
}

/**
 * One module language's row: its client and server facets, its MCP facet and its execution facet where it has a module
 * for each, and its own family types where it has them, each binding's `id` the language.
 */
export interface LegacyLanguageRow {
  readonly id: string;
  readonly client: LegacyModuleExport;
  readonly server: LegacyModuleExport;
  readonly mcp: LegacyModuleExport | null;
  readonly execution: LegacyModuleExport | null;
  readonly family: LegacyLanguageFamilyType | null;
}

/** The language index: every module language a legacy declaration requests, in ascending id order. */
export interface LegacyLanguageIndex {
  readonly languages: readonly LegacyLanguageRow[];
}

/** What the language index reads of a declaration: its id, its statement language and whether it states it as data. */
export interface LegacyLanguageDeclaration {
  readonly id: string;
  readonly agent: Pick<AuthoredAgent, "statementLanguage">;
  readonly statementLanguageData: unknown;
}

/** The directories under the agent languages' directory that hold no module language of the index. */
const NOT_MODULE_LANGUAGES = new Set(["engines", FAMILY_LANGUAGE]);

/**
 * The language index of `declarations` over the agent language `files`: the same whatever order either is given in.
 *
 * A module language is the `agent.statementLanguage` of a declaration that states no `statementLanguageData`, other than
 * `FAMILY_LANGUAGE`. Its modules are found by the language placement rule under src/lib/agent/languages, the language
 * one path segment and the file name compared whole: `<L>/client.ts` exporting `<L>_CLIENT_PACK` and `<L>/server.ts`
 * exporting `<L>_SERVER_PACK`, both required; `<L>/mcp.ts` exporting `<L>_MCP_FACET`, where absent the language has no
 * MCP statement tool; `<L>/execution.ts` exporting `<L>_EXECUTION`, where absent the language has no tool arm and no
 * evidence tool; and `<L>/family.ts` exporting the type `<Name>Family`, where absent the language's family is its one
 * read, `ModuleLanguageFamily<L>` (src/lib/agent/languages/pack.ts). `<L>` in an export name is the id in upper case,
 * and `<Name>` the id with its first letter in upper case.
 *
 * @throws {Error} Naming the path, for a listed path joined with a backslash; naming the language, the engines that
 *   request it and the module, where a required module is missing; naming the directory, for a language directory no
 *   declaration requests.
 */
export function projectLegacyLanguages(
  declarations: readonly LegacyLanguageDeclaration[],
  files: readonly string[],
): LegacyLanguageIndex {
  const prefix = `${AGENT_LANGUAGES_DIRECTORY}/`;
  const listed = new Set<string>();
  const directories = new Set<string>();
  for (const file of files) {
    if (file.includes("\\")) throw new Error(`${file} is not a repository-relative path joined with /.`);
    if (!file.startsWith(prefix)) continue;
    listed.add(file);
    const segments = file.slice(prefix.length).split("/");
    if (segments.length > 1) directories.add(segments[0] as string);
  }
  const requesters = new Map<string, string[]>();
  for (const { id, agent, statementLanguageData } of declarations) {
    const language = agent.statementLanguage;
    if (language === null || statementLanguageData !== null || language === FAMILY_LANGUAGE) continue;
    requesters.set(language, [...(requesters.get(language) ?? []), id]);
  }
  for (const directory of [...directories].sort(compareText)) {
    if (!NOT_MODULE_LANGUAGES.has(directory) && !requesters.has(directory)) {
      throw new Error(`${prefix}${directory} holds a module language no legacy declaration requests.`);
    }
  }
  const languages = [...requesters.keys()].sort(compareText).map((language) => {
    const upper = language.toUpperCase();
    const moduleOf = (name: string, exportName: string): LegacyModuleExport | null => {
      const file = `${prefix}${language}/${name}.ts`;
      if (!listed.has(file)) return null;
      return Object.freeze({
        id: language,
        path: file,
        specifier: `@/${file.slice("src/".length, -".ts".length)}`,
        exportName,
      });
    };
    const required = (name: string, exportName: string): LegacyModuleExport => {
      const found = moduleOf(name, exportName);
      if (found === null) {
        const engines = [...(requesters.get(language) as string[])].sort(compareText).join(", ");
        throw new Error(
          `${language} is requested by ${engines} but ${AGENT_LANGUAGES_DIRECTORY} holds no ${language}/${name}.ts.`,
        );
      }
      return found;
    };
    const family = moduleOf("family", `${language.charAt(0).toUpperCase()}${language.slice(1)}Family`);
    return Object.freeze({
      id: language,
      client: required("client", `${upper}_CLIENT_PACK`),
      server: required("server", `${upper}_SERVER_PACK`),
      mcp: moduleOf("mcp", `${upper}_MCP_FACET`),
      execution: moduleOf("execution", `${upper}_EXECUTION`),
      family:
        family === null
          ? null
          : Object.freeze({ path: family.path, specifier: family.specifier, typeName: family.exportName }),
    });
  });
  return Object.freeze({ languages: Object.freeze(languages) });
}

/** The import lines of `bindings` as type imports, laid out as `importLines` lays out value imports. */
function typeImportLines(bindings: readonly LegacyModuleExport[]): string[] {
  return importLines(bindings).map((line) => line.replace(/^import \{/, "import type {"));
}

/** The type import of the families index's language id, which every value module of the language index reads. */
const LANGUAGE_ID_IMPORT = 'import type { LegacyModuleLanguageId } from "./legacy-language-families.generated";';

/**
 * The text of one frozen record of the language index, `satisfies` the record of `valueType` over the languages. With
 * no row the record is `{}`, laid out as the formatter lays out an empty record whose line passes its width.
 */
function languageRecord(
  name: string,
  doc: string,
  valueType: string,
  rows: readonly { readonly id: string; readonly value: string }[],
): string[] {
  const type = `Readonly<Record<LegacyModuleLanguageId, ${valueType}>>`;
  if (rows.length === 0) {
    return [`/** ${doc} */`, `export const ${name} = Object.freeze(`, `  {} satisfies ${type},`, ");"];
  }
  return [
    `/** ${doc} */`,
    `export const ${name} = Object.freeze({`,
    ...rows.map(({ id, value }) => `  ${id}: ${value},`),
    `} satisfies ${type});`,
  ];
}

/**
 * The text of the generated families module: a header, type imports only, and the interface of every module language's
 * family types, its own `family.ts`'s or `ModuleLanguageFamily<L>`, whose keys are the module languages; with no module
 * language, a record with no key, since the linter refuses an empty interface.
 */
export function renderLegacyLanguageFamilies(index: LegacyLanguageIndex): string {
  const own = index.languages.flatMap(({ id, family }) =>
    family === null ? [] : [{ id, path: family.path, specifier: family.specifier, exportName: family.typeName }],
  );
  const defaulted = index.languages.some(({ family }) => family === null);
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    ...typeImportLines(own),
    ...(defaulted ? ['import type { ModuleLanguageFamily } from "@/lib/agent/languages/pack";'] : []),
    "",
    "/**",
    " * Each module language's family types: its own `family.ts`'s, or `ModuleLanguageFamily`, its one read and nothing",
    " * else. Read by `languages/pack.ts`, whose family maps are keyed by it, and by `agent-manifest.ts`.",
    " */",
    ...(index.languages.length === 0
      ? ["export type LegacyLanguageFamilies = Record<never, never>;"]
      : [
          "export interface LegacyLanguageFamilies {",
          ...index.languages.map(({ id, family }) =>
            family === null
              ? `  readonly ${id}: ModuleLanguageFamily<"${id}">;`
              : `  readonly ${id}: ${family.typeName};`,
          ),
          "}",
        ]),
    "",
    "/** The module languages besides Studio's reference language, one directory each under src/lib/agent/languages. */",
    "export type LegacyModuleLanguageId = keyof LegacyLanguageFamilies;",
    "",
  ].join("\n");
}

/**
 * The text of the generated client facets module: a header, its types, one import per module language's client
 * module in ascending id order, and one frozen record of each language's client facet, typed over the languages, so a
 * language without its row fails the typecheck here.
 */
export function renderLegacyLanguageClientPacks(index: LegacyLanguageIndex): string {
  const bindings = index.languages.map(({ client }) => client);
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    'import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";',
    LANGUAGE_ID_IMPORT,
    ...importLines(bindings),
    "",
    ...languageRecord(
      "LEGACY_LANGUAGE_CLIENT_PACKS",
      "Each module language's client facet, imported from its own client module, read by `languages/client.ts`.",
      "AgentLanguageClientPack",
      bindings.map(({ id, exportName }) => ({ id, value: exportName })),
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated server facets module: a header, its types, one import per module language's server
 * module in ascending id order, and one frozen record of each language's server facet, typed over the languages.
 */
export function renderLegacyLanguageServerPacks(index: LegacyLanguageIndex): string {
  const bindings = index.languages.map(({ server }) => server);
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    'import type { AgentLanguageServerPack } from "@/lib/agent/languages/pack";',
    LANGUAGE_ID_IMPORT,
    ...importLines(bindings),
    "",
    ...languageRecord(
      "LEGACY_LANGUAGE_SERVER_PACKS",
      "Each module language's server facet, imported from its own server module, read by `languages/server.ts`.",
      "AgentLanguageServerPack",
      bindings.map(({ id, exportName }) => ({ id, value: exportName })),
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated MCP facets module: a header, its types, one import per module language's MCP module in
 * ascending id order, and one frozen record of each language's MCP facet, null for a language with no MCP module, so
 * MCP read stays closed on its engines, typed over the languages.
 */
export function renderLegacyLanguageMcpFacets(index: LegacyLanguageIndex): string {
  const bindings = index.languages.flatMap(({ mcp }) => (mcp === null ? [] : [mcp]));
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    'import type { AgentLanguageMcpFacet } from "@/lib/agent/languages/mcp";',
    LANGUAGE_ID_IMPORT,
    ...importLines(bindings),
    "",
    ...languageRecord(
      "LEGACY_LANGUAGE_MCP_FACETS",
      "Each module language's MCP facet, or null where it has no MCP statement tool, read by `languages/mcp.ts`.",
      "AgentLanguageMcpFacet | null",
      index.languages.map(({ id, mcp }) => ({ id, value: mcp === null ? "null" : mcp.exportName })),
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated execution facets module: a header, its types, one import per module language's execution
 * module in ascending id order, the facet with no tool arm and no evidence tool where some language has no execution
 * module, and one frozen record of each language's execution facet, that facet where it has no execution module, typed
 * over the languages. The facet is written here rather than imported, so no module of Studio's holds it while no module
 * language takes it.
 */
export function renderLegacyLanguageExecutions(index: LegacyLanguageIndex): string {
  const bindings = index.languages.flatMap(({ execution }) => (execution === null ? [] : [execution]));
  const defaulted = index.languages.some(({ execution }) => execution === null);
  return [
    ...header(AGENT_LANGUAGES_DIRECTORY),
    'import type { AgentLanguageExecutionPack } from "@/lib/agent/languages/pack";',
    LANGUAGE_ID_IMPORT,
    ...importLines(bindings),
    "",
    ...(defaulted
      ? [
          "/** The facet of a module language with no `execution.ts`: no tool arm, the read and the report only. */",
          "const NO_TOOL_EXECUTION = Object.freeze({ arms: Object.freeze({}) });",
          "",
        ]
      : []),
    ...languageRecord(
      "LEGACY_LANGUAGE_EXECUTIONS",
      "Each module language's execution facet, or the shared one with no tool, read by `languages/index.ts`.",
      "AgentLanguageExecutionPack",
      index.languages.map(({ id, execution }) => ({
        id,
        value: execution === null ? "NO_TOOL_EXECUTION" : execution.exportName,
      })),
    ),
    "",
  ].join("\n");
}
