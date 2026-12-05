/**
 * Studio's engine catalog, which engines it ships, where each lives and how long its open may take, its data-only
 * connection tables, its connection forms, its connection strings, each engine's execution UI and fence aliases, its
 * query dialects, tab type editors and editor languages, and each engine's SQL text, SQL writing, migration DDL and SQL
 * generator forms, projected from the engine declarations the catalog generator admits (docs/providers/CONTRACT.md,
 * clauses M-70, M-71, M-72, M-74, M-75, M-77, M-78, M-79, M-80 and M-81).
 *
 * `scripts/generate-engine-catalog.ts` projects the committed declarations' authored members with `projectCatalog`,
 * `projectConnectionTables`, `projectConnectionForms`, `projectConnectionStrings`, `projectEditorFacts`,
 * `projectQueryEditorFacts`, `projectSqlText`, `projectSqlWriting`, `projectMigrationDdl` and `projectSqlGenerators`,
 * renders the projections into `src/lib/db/engine-catalog/catalog.generated.ts`, `connection.generated.ts`,
 * `connection-flags.generated.ts`, `connection-form.generated.ts`, `connection-string.generated.ts`,
 * `editor.generated.ts`, `query-editor.generated.ts`, `sql-text.generated.ts`, `sql-writing.generated.ts`,
 * `migration-ddl.generated.ts` and `sql-generators.generated.ts`, the modules Studio's readers read, and holds each to
 * the set it admits through the SDK's digest-checked validator. This file holds the projections, the admission, the
 * generated modules' bytes, the readers that answer from them, and `bun run engines:generate` end to end on a scratch
 * copy of the sources it reads.
 */
import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FieldName } from "@libredb/provider-sdk/manifest";
import { SHARED_MIGRATION_DDL_FUNCTIONS } from "@libredb/provider-sdk/sql";
import {
  admittedDeclarations,
  authoredDeclarations,
  type BundledDeclaration,
  ENGINE_CATALOG_MODULE,
  ENGINE_CLAIMS_MODULE,
  ENGINE_CONNECTION_FLAGS_MODULE,
  ENGINE_CONNECTION_FORM_MODULE,
  ENGINE_CONNECTION_MODULE,
  ENGINE_CONNECTION_STRING_MODULE,
  ENGINE_DECLARATIONS_DIRECTORY,
  ENGINE_EDITOR_MODULE,
  ENGINE_MIGRATION_DDL_MODULE,
  ENGINE_QUERY_EDITOR_MODULE,
  ENGINE_SQL_GENERATORS_MODULE,
  ENGINE_SQL_TEXT_MODULE,
  ENGINE_SQL_WRITING_MODULE,
  ENGINE_STATEMENT_LANGUAGE_MODULE,
  renderCatalog,
  renderClaimRequests,
  renderConnectionFlags,
  renderConnectionForms,
  renderConnectionStrings,
  renderConnectionTables,
  renderEditorFacts,
  renderMigrationDdl,
  renderQueryEditorFacts,
  renderSqlGenerators,
  renderSqlText,
  renderSqlWriting,
  renderStatementLanguageData,
} from "../../../scripts/generate-engine-catalog";
import {
  AGENT_LANGUAGES_DIRECTORY,
  agentLanguageFiles,
  agentOverlayModuleOf,
  LEGACY_CLIENT_OVERLAYS_MODULE,
  LEGACY_ENGINE_FACETS_MODULE,
  LEGACY_LANGUAGE_CLIENT_PACKS_MODULE,
  LEGACY_LANGUAGE_EXECUTIONS_MODULE,
  LEGACY_LANGUAGE_FAMILIES_MODULE,
  LEGACY_LANGUAGE_MCP_FACETS_MODULE,
  LEGACY_LANGUAGE_SERVER_PACKS_MODULE,
  LEGACY_MIGRATION_DDL_MODULE,
  LEGACY_PROVIDERS_MODULE,
  LEGACY_SERVER_OVERLAYS_MODULE,
  type LegacyLanguageDeclaration,
  legacyModuleOf,
  legacyProviderModuleOf,
  projectLegacyAgentOverlays,
  projectLegacyLanguages,
  projectLegacyModules,
  projectLegacyProviders,
  providerFiles,
  renderLegacyClientOverlays,
  renderLegacyEngineFacets,
  renderLegacyLanguageClientPacks,
  renderLegacyLanguageExecutions,
  renderLegacyLanguageFamilies,
  renderLegacyLanguageMcpFacets,
  renderLegacyLanguageServerPacks,
  renderLegacyMigrationDdl,
  renderLegacyProviders,
  renderLegacyServerOverlays,
} from "../../../scripts/legacy-module-index";
import { EXTERNAL_DATABASE_TYPES, isExternalDatabaseType, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { BUNDLED_CATALOG, type BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_CLAIM_REQUESTS } from "@/lib/db/engine-catalog/claims.generated";
import {
  BUNDLED_CONNECTION_FIELDS,
  BUNDLED_CREDENTIAL_WARNINGS,
  BUNDLED_DECLARED_FIELDS,
  BUNDLED_REFUSED_FIELDS,
  BUNDLED_SEED_ONLY,
} from "@/lib/db/engine-catalog/connection.generated";
import {
  BUNDLED_CONNECTION_STRING_ACCEPTED,
  BUNDLED_DIALOG_OFFERS_URI,
  BUNDLED_READS_TRUST_MATERIAL,
} from "@/lib/db/engine-catalog/connection-flags.generated";
import { BUNDLED_CONNECTION_FORMS } from "@/lib/db/engine-catalog/connection-form.generated";
import { BUNDLED_CONNECTION_STRINGS } from "@/lib/db/engine-catalog/connection-string.generated";
import { BUNDLED_EXECUTION_UI, BUNDLED_FENCE_ALIASES } from "@/lib/db/engine-catalog/editor.generated";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import {
  BUNDLED_DIALECT_EDITORS,
  BUNDLED_EDITOR_LANGUAGES,
  BUNDLED_QUERY_DIALECTS,
} from "@/lib/db/engine-catalog/query-editor.generated";
import { BUNDLED_SQL_GENERATORS } from "@/lib/db/engine-catalog/sql-generators.generated";
import { BUNDLED_SQL_TEXT } from "@/lib/db/engine-catalog/sql-text.generated";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import {
  type ConnectionFormEntry,
  type ConnectionForms,
  type ConnectionStringEntry,
  type ConnectionTables,
  projectCatalog,
  projectClaimRequests,
  projectConnectionForms,
  projectConnectionStrings,
  projectConnectionTables,
  projectEditorFacts,
  projectMigrationDdl,
  projectQueryEditorFacts,
  projectSqlGenerators,
  projectSqlText,
  projectSqlWriting,
  projectStatementLanguageData,
  QUERY_LANGUAGE_TAB_TYPES,
} from "@/lib/db/engine-catalog/projection";
import { typeIdRow } from "@/lib/db/type-id";
import { type BundledTabType, DIALECT_EDITORS, type DialectEditor } from "@/lib/editor/dialect-editors";
import type { DatabaseType } from "@/lib/types";
import { LEGACY_STAND_IN } from "../../helpers/fake-legacy-provider";
import {
  ACME_LANGUAGE_DATA,
  admittedManifest,
  API_KEY_PAIR_PROJECTION,
  API_KEY_PAIR_REFUSAL,
  type EditableEngine,
  PLANTED_HOST_PATH_FIELDS,
  rawManifest,
  withApiKeyPair,
  withHostPathFields,
  withLoosestClaims,
  withStatementLanguageData,
} from "../../helpers/package-catalog";
import { committedPackageEngineDeclaration } from "../../helpers/committed-package-catalog";
import { fixtureEngineDeclaration } from "../../helpers/fixture-engine-declaration";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";
import { plantedSqlAgent } from "../../helpers/planted-sql-agent";
import { providerTriad } from "../../helpers/provider-layout";
import { packageEngineIds, shippedEngines } from "../../helpers/shipped-engines";

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCRIPT = path.join(ROOT, "scripts/generate-engine-catalog.ts");
const USAGE = "Usage: bun scripts/generate-engine-catalog.ts --write | --check [--out <directory>]";
// The 120 s given to each test that spawns the generator several times, each run admitting every declaration.
// Measured 2026-12-01 under heavy: the slowest of them, the editor module's, takes 3.7 s alone, with or without
// coverage, and the whole file 38 s; on CI's coverage shard the file took 160.7 s and that test passed its former 20 s
// limit (run 46649117233). 120 s is six times the limit it passed there.
const DIRECTORY = path.join(ROOT, ENGINE_DECLARATIONS_DIRECTORY);

/** The admitted set, read once: admission compiles the schema and validates every declaration. */
const ADMITTED: readonly BundledDeclaration[] = admittedDeclarations();

/** A commit keyword generated at run time: a letter, then letters and digits, 32 in all, as the schema allows. */
function keywordMarker(): string {
  return `K${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 32);
}

/**
 * DuckDB's declaration as its provider package states it (packages/provider-duckdb): a real second engine's declaration
 * beside the one Studio still admits, LibreDB's, since Studio ships neither DuckDB's nor PostgreSQL's (#3177).
 */
const DUCKDB = committedPackageEngineDeclaration("provider-duckdb", "duckdb") as unknown as BundledDeclaration;

/** The admitted declaration of `id`. */
function admitted(id: string): BundledDeclaration {
  const declaration = ADMITTED.find((d) => d.id === id);
  if (declaration === undefined) throw new Error(`no admitted declaration of ${id}`);
  return declaration;
}

/**
 * The engine of the SDK's minimal manifest planted under `id`, a name of no engine of Studio's, changed by `edit` and
 * admitted by the host validator. The minimal manifest states every SQL-family member, as a bundled declaration does.
 */
function planted(id: string, edit: (engine: EditableEngine) => void = () => undefined): BundledDeclaration {
  return admittedManifest(id, edit).engines[0] as BundledDeclaration;
}

/** A planted id that another planted id begins with: `prefixPair` plants both. */
const SORT_PREFIX = "acmesortprefix";

/**
 * Two planted declarations whose ids are a word and that word with a digit after it, the longer one first, so a
 * projection keyed in ascending id order has to sort an id after the id it begins with. Each declares a no-secret
 * warning, so the warnings table holds a row for both.
 */
function prefixPair(): BundledDeclaration[] {
  const warned = (engine: EditableEngine): void => {
    engine.connection.credentialWarnings = [{ kind: "no-secret", message: "Acme: a server without a key." }];
  };
  return [planted(`${SORT_PREFIX}3`, warned), planted(SORT_PREFIX, warned)];
}

/**
 * A declaration edit that requests a guarded write reach with the write paths it summarizes: editor, object edit and
 * maintenance each gated by a planted gate (as the declarations' validator title plants one), and the transaction path
 * absent, so the validator admits the request.
 */
function withGuardedWriteReach(engine: EditableEngine): void {
  const gated = { reach: "gated", gate: { module: "src/lib/db/read-only-gate.ts", symbol: "refuseWrites" } } as const;
  engine.policy = { ...engine.policy, writeReach: "guarded" };
  engine.safeguards = {
    ...engine.safeguards,
    writePaths: { editor: gated, objectEdit: gated, maintenance: gated, transaction: { reach: "absent", proof: null } },
  };
}

/** The refused-field sentence `plantedWarned` states for `user`. */
const PLANTED_USER_REFUSAL = "Acme has no user name. Nothing was sent.";

/**
 * A planted engine `acmewarned` that refuses `user` by name (dropped from its fields, which the validator requires of a
 * refused field) and states a credential warning of each member shape: a JWT warning with its expiry and access
 * members, then a no-secret one.
 */
function plantedWarned(): BundledDeclaration {
  return planted("acmewarned", (engine) => {
    engine.connection.fields = (engine.connection.fields as string[]).filter((field) => field !== "user");
    engine.connection.refused = [{ field: "user", refusal: PLANTED_USER_REFUSAL }];
    engine.connection.credentialWarnings = [
      { kind: "jwt", noExp: true, access: ["m", "absent"], message: "Acme: a token with no expiry." },
      { kind: "no-secret", message: "Acme: a server without a key." },
    ];
  });
}

/** The admitted set with {@link plantedWarned} beside it, the set the renderer cases below project. */
function withPlantedWarned(): readonly BundledDeclaration[] {
  return [...ADMITTED, plantedWarned()];
}

/** The request templates `plantedDialect` states: a click reading one bound, Generate Query naming a part and a flag. */
const PLANTED_GENERATORS = {
  table: { objectMember: "stream", members: [{ name: "bound", value: 10 }] },
  select: {
    objectMember: "stream",
    members: [
      { name: "part", value: "first" },
      { name: "follow", value: false },
    ],
  },
};

/**
 * A planted engine stating the query dialect `acmedial`, which offers SQL export and nothing else, masks no history and
 * states request templates, written in Studio's json editor language.
 */
function plantedDialect(): BundledDeclaration {
  return planted("acmedial", (engine) => {
    engine.editor = {
      ...engine.editor,
      dialect: {
        name: "acmedial",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: structuredClone(PLANTED_GENERATORS),
      },
      language: { queryLanguage: "json", monacoId: "json", accent: "border-hue-cyan/40", console: false },
    };
  });
}

/** A planted engine speaking JSON with no dialect of its own, in Monaco's json. */
function plantedJsonDocument(): BundledDeclaration {
  return planted("acmedoc", (engine) => {
    engine.editor = {
      ...engine.editor,
      dialect: null,
      language: { queryLanguage: "json", monacoId: "json", accent: "border-hue-cyan/40", console: false },
    };
  });
}

/**
 * A planted engine stating the query dialect `acmeconsole`, which offers nothing, written in a console editor language
 * of its own under the Monaco id `acmeconsole`.
 */
function plantedConsoleDialect(): BundledDeclaration {
  return planted("acmeconsole", (engine) => {
    engine.editor = {
      ...engine.editor,
      dialect: {
        name: "acmeconsole",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      language: { queryLanguage: "json", monacoId: "acmeconsole", accent: "border-hue-teal/40", console: true },
    };
  });
}

/**
 * A planted engine stating no query dialect, written in PromQL under the Monaco id `acme-series`, a key that is not an
 * identifier: its tabs open under PromQL's tab type.
 */
function plantedDialectless(): BundledDeclaration {
  return planted("acmeseries", (engine) => {
    engine.editor = {
      ...engine.editor,
      dialect: null,
      language: { queryLanguage: "promql", monacoId: "acme-series", accent: "border-hue-purple/40", console: false },
    };
  });
}

/** The credential flags `plantedMaskedDialect`'s history mask states, in its order. */
const PLANTED_MASKED_FLAGS: readonly string[] = Object.freeze(["--acme-pass", "--acme-key", "--acme-ticket"]);

/**
 * A planted engine stating the query dialect `acmemasked`, whose history mask names `PLANTED_MASKED_FLAGS`, written in
 * an editor language of its own under the Monaco id `acmemasked` that is no console.
 */
function plantedMaskedDialect(): BundledDeclaration {
  return planted("acmemasked", (engine) => {
    engine.editor = {
      ...engine.editor,
      dialect: {
        name: "acmemasked",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: { credentialFlags: [...PLANTED_MASKED_FLAGS] },
        generators: null,
      },
      language: { queryLanguage: "json", monacoId: "acmemasked", accent: "border-hue-teal-alt/40", console: false },
    };
  });
}

/** The refusal line of `plantedRefusedDdl`'s migration DDL. */
const PLANTED_DDL_REFUSAL = "-- Acme: Cannot generate table DDL. A planted engine writes no table.";

/** A planted engine whose migration DDL refuses table DDL with `PLANTED_DDL_REFUSAL`. */
function plantedRefusedDdl(): BundledDeclaration {
  return planted("acmeddl", (engine) => {
    engine.migrationDdl = {
      tableDdl: "refused",
      refusal: PLANTED_DDL_REFUSAL,
      transactionWrapper: null,
      reasons: ["A planted engine writes no table."],
    };
  });
}

/**
 * The first committed declaration, in id order, stating a query dialect and that is not `except`: the subject of a
 * generator run that flips that dialect's count query offer, chosen by shape so the case names no engine. Kubernetes'
 * move took the last bundled dialect offering no count query, so the run flips whichever offer the dialect states.
 *
 * @throws {Error} When no committed declaration states a dialect.
 */
function dialectDeclaration(except: readonly string[] = []): BundledDeclaration {
  const declaration = ADMITTED.find(
    (d) => !except.includes(d.id) && d.editor.dialect !== null && d.editor.dialect !== undefined,
  );
  if (declaration === undefined) throw new Error("no committed declaration states a query dialect");
  return declaration;
}

/**
 * The first committed declaration, in id order, writing its queries in a Monaco language of its own (neither `sql` nor
 * `json`): the subject of a generator run that edits that language's accent, chosen by shape so the case names no
 * engine. A planted declaration cannot be that subject: the generator refuses an id with no legacy provider module.
 *
 * @throws {Error} When no committed declaration states such a language.
 */
function ownLanguageDeclaration(): BundledDeclaration {
  const declaration = ADMITTED.find((d) => !["sql", "json"].includes(d.editor.language.monacoId));
  if (declaration === undefined) throw new Error("no committed declaration states a Monaco language of its own");
  return declaration;
}

/** The text of a declaration file planting the SDK's minimal manifest's engine under `id`. */
function plantedDeclarationText(id: string): string {
  return JSON.stringify(rawManifest(id).engines[0]);
}

/** A scratch copy of the committed declarations directory, removed by the returned function. */
function scratchDirectory(): { readonly directory: string; readonly remove: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), "engine-catalog-"));
  const directory = path.join(root, "declarations");
  mkdirSync(directory);
  for (const declaration of ADMITTED) {
    copyFileSync(path.join(DIRECTORY, `${declaration.id}.json`), path.join(directory, `${declaration.id}.json`));
  }
  return { directory, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * A scratch copy of the sources the generators read, its node_modules linked to the repository's, so
 * `bun run engines:generate` runs with the copy as its repository root and never writes the committed tree.
 */
/**
 * The source files under src/, other than the generated modules and the language's own, that import a module in the
 * legacy language `language`'s directory, read from their `from "..."` specifiers (the `@/` alias and relative ones).
 */
function handWrittenImporters(language: string): string[] {
  const directory = path.join(ROOT, AGENT_LANGUAGES_DIRECTORY, language);
  const inside = (file: string) => file === directory || file.startsWith(`${directory}${path.sep}`);
  return [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync({ cwd: ROOT })]
    .map((file) => path.join(ROOT, file))
    .filter((file) => !inside(file) && !file.endsWith(".generated.ts"))
    .filter((file) =>
      [...readFileSync(file, "utf8").matchAll(/from "([^"]+)"/g)].some(([, specifier = ""]) => {
        if (specifier.startsWith("@/")) return inside(path.join(ROOT, "src", specifier.slice(2)));
        return specifier.startsWith(".") && inside(path.resolve(path.dirname(file), specifier));
      }),
    );
}

function generatingCopy(): {
  readonly root: string;
  readonly generate: () => { readonly exitCode: number; readonly stderr: string };
  readonly remove: () => void;
} {
  const root = mkdtempSync(path.join(tmpdir(), "engines-generate-"));
  for (const entry of ["package.json", "tsconfig.json", "scripts", "src", "packages", "tests/helpers"]) {
    cpSync(path.join(ROOT, entry), path.join(root, entry), {
      recursive: true,
      filter: (source) => path.basename(source) !== "node_modules",
    });
  }
  symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  return {
    root,
    generate: () => {
      const run = Bun.spawnSync([process.execPath, "run", "engines:generate"], {
        cwd: root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { exitCode: run.exitCode, stderr: run.stderr.toString() };
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Writes the copy's db2 declaration with its connection fields and dialog as `edit` answers from the committed ones;
 * answers the fields written. The placement cases write on Db2's declaration, which places no field of its own: Oracle's,
 * which placed its service name behind Advanced, left with its move into its provider package.
 */
function editDb2Declaration(
  root: string,
  edit: (committed: BundledDeclaration["connection"]) => {
    readonly fields: readonly string[];
    readonly dialog: unknown;
  },
): FieldName[] {
  const file = path.join(root, ENGINE_DECLARATIONS_DIRECTORY, "duckdb.json");
  const committed = JSON.parse(readFileSync(file, "utf8")) as BundledDeclaration;
  const { fields, dialog } = edit(committed.connection);
  // Written as JSON and read back by the generator's admission, which is what checks the names.
  const connection = { ...committed.connection, fields, dialog };
  writeFileSync(file, `${JSON.stringify({ ...committed, connection }, null, 2)}\n`);
  return fields as FieldName[];
}

describe("the engine catalog, projected from the admitted declarations", () => {
  test("the catalog holds one entry per declaration, keyed in ascending id order whatever order they come in", () => {
    const catalog = projectCatalog([admitted("libredb"), DUCKDB]);

    expect(Object.keys(catalog)).toEqual(["duckdb", "libredb"]);
    expect(catalog).toEqual({
      duckdb: { location: "external", connectBudgetMs: null },
      libredb: { location: "embedded", connectBudgetMs: null },
    });
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.values(catalog).every((entry) => Object.isFrozen(entry))).toBe(true);
    // An id sorts after the id it begins with, given in either order.
    expect(Object.keys(projectCatalog(prefixPair()))).toEqual([SORT_PREFIX, `${SORT_PREFIX}3`]);
  });

  test("two declarations of one engine id are refused by name", () => {
    const twice = [admitted("libredb"), DUCKDB, admitted("libredb")];

    expect(() => projectCatalog(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectConnectionTables(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectConnectionForms(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectConnectionStrings(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectEditorFacts(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectQueryEditorFacts(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectSqlText(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectSqlWriting(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectMigrationDdl(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectSqlGenerators(twice)).toThrow('The engine id "libredb" is declared twice.');
    expect(() => projectClaimRequests(twice)).toThrow('The engine id "libredb" is declared twice.');
  });

  test("the catalog reads only the members a declaration authors", () => {
    // Every member but the authored ones replaced with the embedded store's: the catalog the generator writes first, before the
    // declaration generator rewrites those members, is therefore already the final one (D-2's premise).
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        location: d.location,
        connection: { ...donor.connection, connectBudgetMs: d.connection.connectBudgetMs },
      }),
    );

    expect(projectCatalog(replaced)).toEqual(projectCatalog(ADMITTED));
    // Vacuity: the replacement changed members the catalog would read if it read them.
    expect(replaced.filter((d, index) => d.displayName !== ADMITTED[index].displayName).length).toBeGreaterThan(0);
  });

  test("the connection tables hold one row per declaration, keyed in ascending id order whatever order they come in", () => {
    const tables = projectConnectionTables([admitted("libredb"), DUCKDB]);
    const ids = ["duckdb", "libredb"];

    for (const table of Object.values(tables)) {
      expect(Object.keys(table)).toEqual(table === tables.credentialWarnings ? [] : ids);
    }
    expect(tables.fields).toEqual({
      duckdb: DUCKDB.connection.fields,
      libredb: ["database"],
    });
    expect(tables.seedOnly).toEqual({ duckdb: null, libredb: null });
    expect(tables.refused).toEqual({ duckdb: {}, libredb: {} });
    expect(tables.readsTrustMaterial).toEqual({ duckdb: false, libredb: false });
    // No committed declaration accepts a connection string since PostgreSQL's moved into its provider package (#3177).
    expect(tables.connectionStringAccepted).toEqual({ duckdb: false, libredb: false });
    expect(tables.dialogOffersUri).toEqual({ duckdb: false, libredb: false });
    // An id sorts after the id it begins with, given in either order.
    const prefixed = projectConnectionTables(prefixPair());
    expect(Object.keys(prefixed.fields)).toEqual([SORT_PREFIX, `${SORT_PREFIX}3`]);
    expect(Object.keys(prefixed.credentialWarnings)).toEqual([SORT_PREFIX, `${SORT_PREFIX}3`]);

    // A refused list becomes a record in list order, a seed-only scope becomes kind with its templates kept, and an
    // engine with warnings holds them member by member.
    // The planted engine refuses fields it does not take and warns on one pair, its password generated at run time.
    const refusing = planted("acmerefused", (engine) => {
      engine.connection = {
        ...engine.connection,
        refused: [
          { field: "apiPath", refusal: `Acme takes no API path ${crypto.randomUUID()}` },
          { field: "namespaces", refusal: `Acme takes no namespaces ${crypto.randomUUID()}` },
          { field: "tlsServerName", refusal: `Acme takes no TLS server name ${crypto.randomUUID()}` },
        ],
        credentialWarnings: [
          {
            kind: "pair",
            user: "acmeadmin",
            password: crypto.randomUUID(),
            message: `A default pair ${crypto.randomUUID()}`,
          },
        ],
      } as never;
    });
    const warned = plantedWarned();
    // The planted engine that takes the API key pair states it as its seed-only set, with a projection refusal.
    const keyPair = planted("acmekeypair", withApiKeyPair);
    const rows = projectConnectionTables([warned, keyPair, refusing]);
    expect(Object.entries(rows.refused.acmerefused)).toEqual(
      refusing.connection.refused.map(({ field, refusal }) => [field, refusal]),
    );
    expect(Object.keys(rows.refused.acmerefused)).toEqual(["apiPath", "namespaces", "tlsServerName"]);
    expect(rows.seedOnly.acmekeypair).toEqual({
      fields: ["apiKeyId", "apiKeySecret"],
      kind: "set",
      refusal: API_KEY_PAIR_REFUSAL,
      projectionRefusal: API_KEY_PAIR_PROJECTION,
    });
    expect(rows.seedOnly.acmekeypair?.projectionRefusal).toContain('"{id}" of type "{type}"');
    expect(rows.refused.acmewarned).toEqual({ user: PLANTED_USER_REFUSAL });
    expect(rows.credentialWarnings).toEqual({
      acmerefused: refusing.connection.credentialWarnings,
      acmewarned: warned.connection.credentialWarnings,
    });
    expect(Object.keys(rows.credentialWarnings)).toEqual(["acmerefused", "acmewarned"]);
    expect(rows.credentialWarnings.acmewarned?.map((warning) => Object.keys(warning))).toEqual([
      ["kind", "noExp", "access", "message"],
      ["kind", "message"],
    ]);
    expect(Object.keys(rows.credentialWarnings.acmerefused?.[0] ?? {})).toEqual([
      "kind",
      "user",
      "password",
      "message",
    ]);

    // Frozen at every level: each table, each row, each warning and its access list.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(rows)).toBe(true);
    expect(frozen(tables)).toBe(true);
  });

  test("the connection tables read only the members a declaration authors", () => {
    // Every member but the authored ones replaced with the embedded store's: the tables the generator writes first, before the
    // declaration generator rewrites those members, are therefore already the final ones.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        location: d.location,
        connection: {
          ...donor.connection,
          fields: d.connection.fields,
          declaredFields: d.connection.declaredFields,
          seedOnly: d.connection.seedOnly,
          refused: d.connection.refused,
          connectionString: {
            ...donor.connection.connectionString,
            accepted: d.connection.connectionString.accepted,
            dialogOffersUri: d.connection.connectionString.dialogOffersUri,
          },
          readsTrustMaterial: d.connection.readsTrustMaterial,
          credentialWarnings: d.connection.credentialWarnings,
          connectBudgetMs: d.connection.connectBudgetMs,
        },
      }),
    );

    expect(projectConnectionTables(replaced)).toEqual(projectConnectionTables(ADMITTED));
    // Vacuity: the replacement changed connection members the tables would read if they read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    // Every legacy declaration states the same TLS modes since Snowflake's move, so TLS changes nothing here (PP392), and
    // the two left since PostgreSQL's move into its provider package (#3177) differ in their tunnel among these members.
    expect(differs((d) => d.connection.sshTunnel)).toBeGreaterThan(0);
  });

  test("the connection forms hold one entry per declaration, keyed in ascending id order whatever order they come in", () => {
    const given = [admitted("libredb"), DUCKDB];
    const forms = projectConnectionForms(given);

    expect(Object.keys(forms)).toEqual(["duckdb", "libredb"]);
    // Each entry holds the nine form members in one order, each as the declaration states it.
    const entryOf = ({ displayName, connection }: BundledDeclaration): ConnectionFormEntry => ({
      displayName,
      defaults: connection.defaults,
      tls: connection.tls,
      dialog: connection.dialog,
      hostUriSchemes: connection.hostUriSchemes,
      fieldRules: connection.fieldRules,
      hostHint: connection.hostHint,
      hostIdentity: connection.hostIdentity,
      import: connection.import,
    });
    for (const id of Object.keys(forms)) {
      const declaration = given.find((candidate) => candidate.id === id);
      if (declaration === undefined) throw new Error(`no declaration of ${id} was given`);
      expect(forms[id]).toEqual(entryOf(declaration));
      expect(Object.keys(forms[id] ?? {})).toEqual([
        "displayName",
        "defaults",
        "tls",
        "dialog",
        "hostUriSchemes",
        "fieldRules",
        "hostHint",
        "hostIdentity",
        "import",
      ]);
    }
    // Functions stay names, and a pattern stays its source and flags.
    // No legacy field rule states a format pattern since Databend's move took the last.
    // An id sorts after the id it begins with, given in either order.
    expect(Object.keys(projectConnectionForms(prefixPair()))).toEqual([SORT_PREFIX, `${SORT_PREFIX}3`]);

    // Frozen at every level, and a copy: no list or record of the declaration is handed out.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(forms)).toBe(true);
    expect(forms.duckdb?.dialog).not.toBe(DUCKDB.connection.dialog);
    expect(forms.duckdb?.fieldRules).not.toBe(DUCKDB.connection.fieldRules);
  });

  test("the connection forms read only the members a declaration authors", () => {
    // Every member but the authored ones replaced with the embedded store's: the forms the generator writes first, before the
    // declaration generator rewrites those members, are therefore already the final ones.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        displayName: d.displayName,
        connection: {
          ...donor.connection,
          defaults: d.connection.defaults,
          tls: d.connection.tls,
          dialog: d.connection.dialog,
          hostUriSchemes: d.connection.hostUriSchemes,
          fieldRules: d.connection.fieldRules,
          hostHint: d.connection.hostHint,
          hostIdentity: d.connection.hostIdentity,
          import: d.connection.import,
        },
      }),
    );

    expect(projectConnectionForms(replaced)).toEqual(projectConnectionForms(ADMITTED));
    // Vacuity: the replacement changed members the forms would read if they read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    // The two legacy declarations left since PostgreSQL's move into its provider package (#3177) state one scheme, none,
    // and the replacement keeps each one's fields, so the tunnel and the location are the members read here.
    expect(differs((d) => d.connection.sshTunnel)).toBeGreaterThan(0);
    expect(differs((d) => d.location)).toBeGreaterThan(0);
  });

  test("the connection strings hold one entry per declaration, keyed in ascending id order whatever order they come in", () => {
    // A planted declaration stating a scheme, a URL TLS reader and a paste, since no committed declaration states one
    // once PostgreSQL's moved into its provider package (#3177).
    const pasting = planted("acmepastes", (engine) => {
      engine.connection.connectionString = {
        accepted: true,
        dialogOffersUri: false,
        scheme: "acmepastes",
        urlTls: "urlTls",
        paste: { reader: "pasteReader", catchAll: false, formats: ["acmepastes://"] },
        seedCheck: null,
      };
    });
    const strings = projectConnectionStrings([admitted("libredb"), pasting, DUCKDB]);
    const declarationOf = (id: string): BundledDeclaration =>
      id === pasting.id ? pasting : id === DUCKDB.id ? DUCKDB : admitted(id);

    expect(Object.keys(strings)).toEqual(["acmepastes", "duckdb", "libredb"]);
    // Each entry holds the four connection string members a declaration authors, in one order, as it states them.
    const entryOf = ({ connection: { connectionString } }: BundledDeclaration): ConnectionStringEntry => ({
      scheme: connectionString.scheme,
      urlTls: connectionString.urlTls,
      paste: connectionString.paste,
      seedCheck: connectionString.seedCheck,
    });
    for (const id of Object.keys(strings)) {
      expect(strings[id]).toEqual(entryOf(declarationOf(id)));
      expect(Object.keys(strings[id] ?? {})).toEqual(["scheme", "urlTls", "paste", "seedCheck"]);
    }
    expect(strings.duckdb).toEqual({ scheme: null, urlTls: null, paste: null, seedCheck: null });
    // Functions stay names, and a paste keeps its reader's name, its catch-all flag and its formats in order.
    expect(strings.acmepastes).toEqual({
      scheme: "acmepastes",
      urlTls: "urlTls",
      paste: { reader: "pasteReader", catchAll: false, formats: ["acmepastes://"] },
      seedCheck: null,
    });
    expect(Object.keys(strings.acmepastes?.paste ?? {})).toEqual(["reader", "catchAll", "formats"]);
    // An id sorts after the id it begins with, given in either order.
    expect(Object.keys(projectConnectionStrings(prefixPair()))).toEqual([SORT_PREFIX, `${SORT_PREFIX}3`]);

    // Frozen at every level, and a copy: no list or record of the declaration is handed out.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(strings)).toBe(true);
    expect(strings.acmepastes?.paste).not.toBe(pasting.connection.connectionString.paste);
    expect(strings.acmepastes?.paste?.formats).not.toBe(pasting.connection.connectionString.paste?.formats);
  });

  test("the execution UI holds one entry per declaration and the fence aliases one per alias, keyed in ascending id order whatever order they come in", () => {
    // A planted engine stating a consent deadline and one fence alias, given first although its id sorts first too.
    const stated = planted("acmeeditorfacts", (engine) => {
      engine.editor = {
        ...engine.editor,
        consentDeadline: {
          chip: "Acme: killed at its timeout",
          sentence: "On Acme a read that runs past its timeout is killed mid-flight.",
        },
        fenceAliases: ["acmeeditor"],
      };
    });
    // The fixture engine commits with a keyword of its own and states one fence alias of its own.
    const fixture = fixtureEngineDeclaration(admitted("libredb"));
    // A planted engine stating several aliases, since no committed declaration states any once PostgreSQL's moved into
    // its provider package (#3177).
    const aliased = planted("acmealiased", (engine) => {
      engine.editor = { ...engine.editor, fenceAliases: ["acmealiasone", "acmealiastwo", "acmealiasthree"] };
    });
    const given = [fixture, stated, aliased, DUCKDB];
    const declarationOf = (id: string) => given.find((d) => d.id === id) ?? admitted(id);
    const facts = projectEditorFacts(given);

    expect(Object.keys(facts)).toEqual(["executionUi", "fenceAliases"]);
    expect(Object.keys(facts.executionUi)).toEqual(["acmealiased", "acmeeditorfacts", "acmefoo", "duckdb"]);
    // Each entry holds the two execution UI members a declaration authors, in one order, as it states them.
    for (const id of Object.keys(facts.executionUi)) {
      const { editor } = declarationOf(id);
      expect(facts.executionUi[id]).toEqual({
        commitKeyword: editor.commitKeyword,
        consentDeadline: editor.consentDeadline,
      });
      expect(Object.keys(facts.executionUi[id] ?? {})).toEqual(["commitKeyword", "consentDeadline"]);
    }
    expect(facts.executionUi.duckdb).toEqual({ commitKeyword: "COMMIT", consentDeadline: null });
    expect(facts.executionUi.acmefoo?.commitKeyword).toBe("APPLY");
    expect(facts.executionUi.acmeeditorfacts?.consentDeadline).toEqual(stated.editor.consentDeadline);
    expect(Object.keys(facts.executionUi.acmeeditorfacts?.consentDeadline ?? {})).toEqual(["chip", "sentence"]);
    // One alias entry per declared alias, mapped to its engine: in ascending id order, then each declaration's order.
    expect(facts.fenceAliases).toEqual({
      acmealiasone: "acmealiased",
      acmealiastwo: "acmealiased",
      acmealiasthree: "acmealiased",
      acmeeditor: "acmeeditorfacts",
      acmefooql: "acmefoo",
    });
    expect(Object.keys(facts.fenceAliases)).toEqual([
      ...aliased.editor.fenceAliases,
      ...stated.editor.fenceAliases,
      ...fixture.editor.fenceAliases,
    ]);
    // An id sorts after the id it begins with, given in either order.
    expect(Object.keys(projectEditorFacts(prefixPair()).executionUi)).toEqual([SORT_PREFIX, `${SORT_PREFIX}3`]);

    // Frozen at every level, and a copy: no record of the declaration is handed out.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(facts)).toBe(true);
    expect(facts.executionUi.acmeeditorfacts?.consentDeadline).not.toBe(stated.editor.consentDeadline);
  });

  test("the execution UI and the fence aliases read only the members a declaration authors", () => {
    // Every member but the authored ones replaced with the embedded store's: the editor facts the generator writes first, before
    // the declaration generator rewrites those members, are therefore already the final ones.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        editor: {
          ...donor.editor,
          commitKeyword: d.editor.commitKeyword,
          consentDeadline: d.editor.consentDeadline,
          fenceAliases: d.editor.fenceAliases,
        },
      }),
    );

    expect(projectEditorFacts(replaced)).toEqual(projectEditorFacts(ADMITTED));
    // Vacuity: the replacement changed members the editor facts would read if they read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    expect(differs((d) => d.editor.explainFormat)).toBeGreaterThan(0);
    expect(differs((d) => d.editor.dialect)).toBeGreaterThan(0);
    expect(differs((d) => d.editor.language)).toBeGreaterThan(0);
    expect(differs((d) => d.displayName)).toBeGreaterThan(0);
    expect(differs((d) => d.sqlText)).toBeGreaterThan(0);
  });

  test("an alias two declarations state, or one equal to another admitted engine id, is refused by name", () => {
    const withAliases = (id: string, fenceAliases: readonly string[]): BundledDeclaration => {
      const declaration = id === DUCKDB.id ? DUCKDB : admitted(id);
      return { ...declaration, editor: { ...declaration.editor, fenceAliases } };
    };
    // DuckDB's package declaration stating the alias Oracle stated before its move into its provider package: LibreDB's
    // is the one admitted declaration left since PostgreSQL's and DuckDB's moves (#3177), so DuckDB's stands beside it.
    const standIn = withAliases("duckdb", ["plsql"]);

    // Two declarations state one alias: both engines are named, in id order, whatever order they come in.
    for (const set of [
      [standIn, withAliases("libredb", [...admitted("libredb").editor.fenceAliases, "plsql"])],
      [withAliases("libredb", ["plsql"]), standIn],
    ]) {
      expect(() => projectEditorFacts(set)).toThrow('The fence alias "plsql" is declared by both duckdb and libredb.');
    }
    // One declaration states one alias twice: the engine and the alias are named, and the repetition is said as such.
    expect(() => projectEditorFacts([standIn, withAliases("libredb", ["acmekv", "acmekvql", "acmekv"])])).toThrow(
      'The fence alias "acmekv" of libredb is stated twice by its declaration.',
    );
    // An alias that is another admitted declaration's engine id.
    expect(() => projectEditorFacts([standIn, withAliases("libredb", ["duckdb"])])).toThrow(
      'The fence alias "duckdb" of libredb is the engine id of another admitted declaration.',
    );
    expect(() => projectEditorFacts([withAliases("duckdb", ["libredb"]), admitted("libredb")])).toThrow(
      'The fence alias "libredb" of duckdb is the engine id of another admitted declaration.',
    );
    // An alias equal to the declaration's own id, and a generic fence tag, are the validator's, per declaration.
    expect(() => projectEditorFacts([withAliases("libredb", ["libredb"])])).not.toThrow();
    expect(() => projectEditorFacts([withAliases("libredb", ["sql"])])).not.toThrow();
    // An alias of an id outside the set names no admitted engine, and none of the committed declarations is refused.
    expect(() => projectEditorFacts([withAliases("libredb", ["duckdb"])])).not.toThrow();
    expect(() => projectEditorFacts(ADMITTED)).not.toThrow();
  });

  test("the query dialects, the tab type editors and the editor languages hold one entry per stated key, keyed in ascending order whatever order the declarations come in", () => {
    // DuckDB's declaration states the sql tab type alone since PostgreSQL's moved into its provider package (#3177).
    const set = [plantedDialectless(), plantedJsonDocument(), plantedMaskedDialect()];
    set.splice(2, 0, plantedConsoleDialect());
    set.push(plantedDialect(), DUCKDB);
    const facts = projectQueryEditorFacts(set);

    expect(Object.keys(facts)).toEqual(["queryDialects", "dialectEditors", "editorLanguages"]);
    // One dialect entry per stated dialect, its tab type the dialect's name and every member present, in one order.
    expect(facts.queryDialects).toEqual({
      acmeconsole: {
        tabType: "acmeconsole",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      acmedial: {
        tabType: "acmedial",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: PLANTED_GENERATORS,
      },
      acmemasked: {
        tabType: "acmemasked",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: { credentialFlags: [...PLANTED_MASKED_FLAGS] },
        generators: null,
      },
    });
    expect(Object.keys(facts.queryDialects)).toEqual(["acmeconsole", "acmedial", "acmemasked"]);
    for (const entry of Object.values(facts.queryDialects)) {
      expect(Object.keys(entry)).toEqual([
        "tabType",
        "offersColumnProfiling",
        "offersCodeGeneration",
        "offersCountQuery",
        "offersSqlExport",
        "historyMask",
        "generators",
      ]);
    }
    expect(facts.queryDialects.acmemasked?.historyMask?.credentialFlags).toEqual([...PLANTED_MASKED_FLAGS]);
    // One editor per tab type: a dialect engine's tabs open under the dialect's name, a dialect-less one's under its
    // query language's tab type, so JSON with no dialect opens as mongodb and the planted PromQL engine's as promql.
    expect(facts.dialectEditors).toEqual({
      acmeconsole: { monacoId: "acmeconsole" },
      acmedial: { monacoId: "json" },
      acmemasked: { monacoId: "acmemasked" },
      mongodb: { monacoId: "json" },
      promql: { monacoId: "acme-series" },
      sql: { monacoId: "sql" },
    });
    expect(Object.keys(facts.dialectEditors)).toEqual([
      "acmeconsole",
      "acmedial",
      "acmemasked",
      "mongodb",
      "promql",
      "sql",
    ]);
    // One language entry per Monaco id, holding the accent and console the declarations state.
    expect(facts.editorLanguages).toEqual({
      "acme-series": { accent: "border-hue-purple/40", console: false },
      acmeconsole: { accent: "border-hue-teal/40", console: true },
      acmemasked: { accent: "border-hue-teal-alt/40", console: false },
      json: { accent: "border-hue-cyan/40", console: false },
      sql: { accent: "border-hue-blue/40", console: false },
    });
    expect(Object.keys(facts.editorLanguages)).toEqual(["acme-series", "acmeconsole", "acmemasked", "json", "sql"]);
    // A key that is not an identifier is rendered in the formatter's quotes, as the formatter keeps it.
    expect(renderQueryEditorFacts(facts)).toContain(
      '  "acme-series": Object.freeze({ accent: "border-hue-purple/40", console: false }),',
    );
    // The same answer for the set reversed and shuffled.
    expect(projectQueryEditorFacts([...set].reverse())).toEqual(facts);
    const shuffled = [set[3], set[0], set[5], set[1], set[2], set[4]];
    expect(JSON.stringify(projectQueryEditorFacts(shuffled))).toBe(JSON.stringify(facts));
    expect(JSON.stringify(projectQueryEditorFacts([...ADMITTED].reverse()))).toBe(
      JSON.stringify(projectQueryEditorFacts(ADMITTED)),
    );

    // Frozen at every level, and a copy: mutating the input after the call changes nothing.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(facts)).toBe(true);
    const masked = structuredClone(plantedMaskedDialect());
    const copied = projectQueryEditorFacts([masked]);
    const flags = masked.editor.dialect?.historyMask?.credentialFlags as string[];
    flags.push("--edited");
    expect(copied.queryDialects.acmemasked?.historyMask?.credentialFlags).not.toContain("--edited");
    expect(copied.queryDialects.acmemasked?.historyMask?.credentialFlags).not.toBe(flags);
    const acmedial = structuredClone(plantedDialect());
    const templated = projectQueryEditorFacts([acmedial]);
    const members = acmedial.editor.dialect?.generators?.table.members as { name: string; value: unknown }[];
    members.push({ name: "edited", value: 1 });
    expect(templated.queryDialects.acmedial?.generators).toEqual(PLANTED_GENERATORS);
    expect(templated.queryDialects.acmedial?.generators?.table.members).not.toBe(members);
  });

  test("the query editor facts read only the members a declaration authors", () => {
    // Every member but the authored ones replaced with the embedded store's: the query editor facts the generator writes first,
    // before the declaration generator rewrites those members, are therefore already the final ones.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    // The fixture engine joins the admitted ones: its commit keyword is one the embedded store's replacement changes.
    const given = [...ADMITTED, fixtureEngineDeclaration(donor)];
    const replaced = given.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        editor: { ...donor.editor, dialect: d.editor.dialect, language: d.editor.language },
      }),
    );

    expect(projectQueryEditorFacts(replaced)).toEqual(projectQueryEditorFacts(given));
    // Vacuity: the replacement changed members the query editor facts would read if they read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(given[index]))).length;
    expect(differs((d) => d.editor.explainFormat)).toBeGreaterThan(0);
    expect(differs((d) => d.editor.commitKeyword)).toBeGreaterThan(0);
    expect(differs((d) => d.editor.fenceAliases)).toBeGreaterThan(0);
    expect(differs((d) => d.displayName)).toBeGreaterThan(0);
    expect(differs((d) => d.sqlText)).toBeGreaterThan(0);
  });

  test("two declarations stating one dialect with different rows, one tab type in different editor languages, or one editor language with a different accent or console are refused by name", () => {
    const acmedial = plantedDialect();
    const duckdb = DUCKDB;
    const restated = (
      base: BundledDeclaration,
      editor: (committed: BundledDeclaration["editor"]) => Partial<BundledDeclaration["editor"]>,
    ): BundledDeclaration => ({ ...base, id: "acmefoo", editor: { ...base.editor, ...editor(base.editor) } });
    const dialect = acmedial.editor.dialect as NonNullable<BundledDeclaration["editor"]["dialect"]>;
    const json = acmedial.editor.language;

    // One dialect stated with different rows: both engines named, in ascending id order, whatever order they come in.
    const counting = restated(acmedial, () => ({ dialect: { ...dialect, offersCountQuery: true } }));
    for (const set of [
      [counting, acmedial],
      [acmedial, counting],
    ]) {
      expect(() => projectQueryEditorFacts(set)).toThrow(
        'The dialect "acmedial" is stated with different rows by acmedial and acmefoo.',
      );
    }
    // The flag list is compared in order.
    const masked = plantedMaskedDialect();
    const maskedDialect = masked.editor.dialect as NonNullable<BundledDeclaration["editor"]["dialect"]>;
    const flags = maskedDialect.historyMask?.credentialFlags ?? [];
    const reordered = restated(masked, () => ({
      dialect: { ...maskedDialect, historyMask: { credentialFlags: [...flags].reverse() } },
    }));
    expect(() => projectQueryEditorFacts([masked, reordered])).toThrow(
      'The dialect "acmemasked" is stated with different rows by acmefoo and acmemasked.',
    );
    // One tab type in different editor languages: a dialect-less SQL engine rendered in json, json's own facts kept.
    const inJson = restated(duckdb, (editor) => ({
      language: { ...json, queryLanguage: editor.language.queryLanguage },
    }));
    expect(() => projectQueryEditorFacts([duckdb, inJson])).toThrow(
      'The tab type "sql" is stated in different editor languages by acmefoo and duckdb.',
    );
    // One editor language with a different accent or console: a package restating Studio's sql or json is refused
    // while a Studio engine states it.
    const orange = restated(duckdb, (editor) => ({
      language: { ...editor.language, accent: "border-hue-orange/40" },
    }));
    expect(() => projectQueryEditorFacts([duckdb, orange])).toThrow(
      'The editor language "sql" is stated with a different accent, console, tokenizer or completion table by acmefoo and duckdb.',
    );
    const document = plantedJsonDocument();
    const jsonConsole = restated(document, (editor) => ({ language: { ...editor.language, console: true } }));
    expect(() => projectQueryEditorFacts([document, jsonConsole])).toThrow(
      'The editor language "json" is stated with a different accent, console, tokenizer or completion table by acmedoc and acmefoo.',
    );
    // A second declaration stating the planted dialect's exact row is admitted, with one entry.
    const same = restated(acmedial, () => ({}));
    expect(Object.keys(projectQueryEditorFacts([acmedial, same]).queryDialects)).toEqual(["acmedial"]);
    // None of the committed declarations is refused.
    expect(() => projectQueryEditorFacts(ADMITTED)).not.toThrow();
  });

  test("the query editor facts refuse, by engine and name, a query language with no tab type", () => {
    const duckdb = DUCKDB;
    const stating = (queryLanguage: string): BundledDeclaration => ({
      ...duckdb,
      id: "acmefoo",
      editor: { ...duckdb.editor, language: { ...duckdb.editor.language, queryLanguage } },
    });

    for (const queryLanguage of ["exampleql", "constructor"]) {
      expect(() => projectQueryEditorFacts([stating(queryLanguage)])).toThrow(
        `acmefoo: the query language "${queryLanguage}" is not one Studio holds a tab type for.`,
      );
    }
    // A dialect names the tab type itself, so its query language reads no tab type.
    const acmedial = plantedDialect();
    const dialected = {
      ...acmedial,
      editor: { ...acmedial.editor, language: { ...acmedial.editor.language, queryLanguage: "exampleql" } },
    };
    expect(Object.keys(projectQueryEditorFacts([dialected]).dialectEditors)).toEqual(["acmedial"]);
  });

  test("projectSqlText answers each declaration's SQL text but its redaction, frozen, in ascending id order", () => {
    // The two committed declarations left since PostgreSQL's moved into its provider package (#3177).
    const set = [admitted("libredb"), DUCKDB];
    const texts = projectSqlText(set);

    expect(Object.keys(texts)).toEqual(["duckdb", "libredb"]);
    for (const declaration of set) {
      const { readsSqlText, grammar, updateTarget, completion } = declaration.sqlText;
      expect(texts[declaration.id]).toEqual({ readsSqlText, grammar, updateTarget, completion });
      // Each member in one order, the redaction never among them: it is a claim, granted from the register row.
      expect(Object.keys(texts[declaration.id] ?? {})).toEqual([
        "readsSqlText",
        "grammar",
        "updateTarget",
        "completion",
      ]);
      // The grammar in the declaration's member order.
      expect(Object.keys(texts[declaration.id]?.grammar ?? {})).toEqual(Object.keys(grammar));
    }
    // The same answer for the set reversed, and for every committed declaration in any order.
    expect(JSON.stringify(projectSqlText([...set].reverse()))).toBe(JSON.stringify(texts));
    expect(JSON.stringify(projectSqlText([...ADMITTED].reverse()))).toBe(JSON.stringify(projectSqlText(ADMITTED)));
    // Frozen at every level, and a copy: mutating the input after the call changes nothing.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(texts)).toBe(true);
    const libredb = structuredClone(admitted("libredb"));
    const bounds = [...libredb.sqlText.grammar.nonNumericRowBounds];
    const copied = projectSqlText([libredb]);
    (libredb.sqlText.grammar.nonNumericRowBounds as string[]).push("NONE");
    expect(copied.libredb?.grammar.nonNumericRowBounds).toEqual(bounds);
    // Two declarations of one id are refused by name.
    expect(() => projectSqlText([admitted("libredb"), admitted("libredb")])).toThrow(
      'The engine id "libredb" is declared twice.',
    );
  });

  test("the SQL text reads only the members a declaration authors", () => {
    // Every member but the authored ones replaced with the embedded store's, its redaction included: the SQL text the generator
    // writes first, before the declaration generator rewrites those members, is therefore already the final one.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        sqlText: {
          readsSqlText: d.sqlText.readsSqlText,
          grammar: d.sqlText.grammar,
          redaction: donor.sqlText.redaction,
          updateTarget: d.sqlText.updateTarget,
          completion: d.sqlText.completion,
        },
      }),
    );

    expect(projectSqlText(replaced)).toEqual(projectSqlText(ADMITTED));
    // Vacuity: the replacement changed members the SQL text would read if it read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    expect(differs((d) => d.sqlText.redaction)).toBeGreaterThan(0);
    expect(differs((d) => d.sqlWriting)).toBeGreaterThan(0);
    expect(differs((d) => d.editor)).toBeGreaterThan(0);
    expect(differs((d) => d.policy)).toBeGreaterThan(0);
  });

  test("projectSqlWriting answers each declaration's SQL writing, frozen, in ascending id order", () => {
    // The two committed declarations left since PostgreSQL's moved into its provider package (#3177).
    const set = [admitted("libredb"), DUCKDB];
    const writings = projectSqlWriting(set);

    expect(Object.keys(writings)).toEqual(["duckdb", "libredb"]);
    for (const declaration of set) {
      expect(writings[declaration.id]).toEqual(declaration.sqlWriting);
      // Each member in the declaration's order, at every level.
      expect(JSON.stringify(writings[declaration.id])).toBe(JSON.stringify(declaration.sqlWriting));
    }
    // A pattern as its source and flags, and a function as its name.
    expect(writings.libredb?.export.typeVocabulary.numericWrapper).toEqual({
      source: String.raw`^\s*(?:Nullable|LowCardinality)\((.*)\)\s*$`,
      flags: "",
    });
    expect(writings.libredb?.escapeLiteral).toBe("literalStandard");
    // The same answer for the set reversed, and for every committed declaration in any order.
    expect(JSON.stringify(projectSqlWriting([...set].reverse()))).toBe(JSON.stringify(writings));
    expect(JSON.stringify(projectSqlWriting([...ADMITTED].reverse()))).toBe(
      JSON.stringify(projectSqlWriting(ADMITTED)),
    );
    // Frozen at every level, and a copy: mutating the input after the call changes nothing.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(writings)).toBe(true);
    const libredb = structuredClone(admitted("libredb"));
    const copied = projectSqlWriting([libredb]);
    (libredb.sqlWriting.export.standsAlone as string[]).push("smallmoney");
    expect(copied.libredb?.export.standsAlone).not.toContain("smallmoney");
  });

  test("the SQL writing reads only the members a declaration authors", () => {
    // Every member but the authored SQL writing replaced with the embedded store's: the SQL writing the generator writes first,
    // before the declaration generator rewrites those members, is therefore already the final one.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map((d): BundledDeclaration => ({ ...donor, id: d.id, sqlWriting: d.sqlWriting }));

    expect(projectSqlWriting(replaced)).toEqual(projectSqlWriting(ADMITTED));
    // Vacuity: the replacement changed members the SQL writing would read if it read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    expect(differs((d) => d.sqlText)).toBeGreaterThan(0);
    expect(differs((d) => d.migrationDdl)).toBeGreaterThan(0);
    expect(differs((d) => d.editor)).toBeGreaterThan(0);
    expect(differs((d) => d.policy)).toBeGreaterThan(0);
  });

  test("projectMigrationDdl answers each declaration's migration DDL, frozen, in ascending id order", () => {
    // The committed declaration that writes table DDL beside a planted refused one: PostgreSQL's, the other that did,
    // moved into its provider package (#3177).
    const set = [plantedRefusedDdl(), DUCKDB];
    const ddls = projectMigrationDdl(set);

    expect(Object.keys(ddls)).toEqual(["acmeddl", "duckdb"]);
    for (const declaration of set) {
      expect(ddls[declaration.id]).toEqual(declaration.migrationDdl);
      // Each member in the declaration's order, at every level.
      expect(JSON.stringify(ddls[declaration.id])).toBe(JSON.stringify(declaration.migrationDdl));
    }
    // A refused form as its line and reasons, a written one with its wrapper and each function as its name.
    expect(ddls.acmeddl?.tableDdl).toBe("refused");
    expect(ddls.duckdb?.tableDdl === "written" && ddls.duckdb.transactionWrapper).toEqual({
      begin: "BEGIN;",
      commit: "COMMIT;",
    });
    expect(ddls.duckdb?.tableDdl === "written" && ddls.duckdb.dropIndex).toBe("dropIndexStandard");
    // The same answer for the set reversed, and for every committed declaration in any order.
    expect(JSON.stringify(projectMigrationDdl([...set].reverse()))).toBe(JSON.stringify(ddls));
    expect(JSON.stringify(projectMigrationDdl([...ADMITTED].reverse()))).toBe(
      JSON.stringify(projectMigrationDdl(ADMITTED)),
    );
    // Frozen at every level, and a copy: mutating the input after the call changes nothing.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(ddls)).toBe(true);
    const duckdb = structuredClone(DUCKDB);
    const copied = projectMigrationDdl([duckdb]);
    (duckdb.migrationDdl.reasons as string[]).push("A planted reason.");
    expect(copied.duckdb?.reasons).not.toContain("A planted reason.");
  });

  test("the migration DDL reads only the members a declaration authors", () => {
    // Every member but the authored migration DDL replaced with the embedded store's: the migration DDL the generator writes
    // first, before the declaration generator rewrites those members, is therefore already the final one.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map((d): BundledDeclaration => ({ ...donor, id: d.id, migrationDdl: d.migrationDdl }));

    expect(projectMigrationDdl(replaced)).toEqual(projectMigrationDdl(ADMITTED));
    // Vacuity: the replacement changed members the migration DDL would read if it read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    expect(differs((d) => d.sqlWriting)).toBeGreaterThan(0);
    expect(differs((d) => d.editor)).toBeGreaterThan(0);
    expect(differs((d) => d.policy)).toBeGreaterThan(0);
  });

  test("the SQL generator forms read only the members a declaration authors", () => {
    // Every member but the authored SQL generator forms replaced with duckdb's: the forms the generator writes first,
    // before the declaration generator rewrites those members, are therefore already the final ones.
    const duckdb = DUCKDB;
    const replaced = ADMITTED.map((d): BundledDeclaration => ({ ...duckdb, id: d.id, sqlGenerators: d.sqlGenerators }));

    expect(projectSqlGenerators(replaced)).toEqual(projectSqlGenerators(ADMITTED));
    // Vacuity: the replacement changed members the SQL generator forms would read if they read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    expect(differs((d) => d.sqlWriting)).toBeGreaterThan(0);
    expect(differs((d) => d.migrationDdl)).toBeGreaterThan(0);
    expect(differs((d) => d.editor)).toBeGreaterThan(0);
    expect(differs((d) => d.policy)).toBeGreaterThan(0);
  });

  test("projectClaimRequests answers each declaration's policy, MCP, connection and agent mode claims as it authors them, frozen, in ascending id order", () => {
    // A planted engine that opens a local file, refuses a tunnel and a denied file access, takes no agent credential,
    // exempts a column from masking, each with a sentence of its own, names host path fields and offers agent mode no
    // curated reading.
    const refusals = {
      tunnel: `Acme opens a file on the Studio server ${crypto.randomUUID()}`,
      file: `Acme connections require an administrator ${crypto.randomUUID()}`,
    };
    const exemption = { column: "^acme_id$", reason: `An opaque id no rule needs to mask ${crypto.randomUUID()}` };
    const claims = planted("acmeclaims", (engine) => {
      engine.connection = {
        ...engine.connection,
        sshTunnel: { offered: false, refusal: refusals.tunnel },
        opensLocalFile: true,
        agentCredential: null,
      };
      withHostPathFields()(engine);
      engine.facets = { ...engine.facets, agentReadings: [] };
      engine.policy = {
        ...engine.policy,
        readsFileAccessPosture: true,
        deniedFileAccessRefusal: refusals.file,
        maskingExemptColumns: exemption,
      };
      withGuardedWriteReach(engine);
    });
    // A planted engine offered to MCP only under an agent credential its seeds take.
    const keyed = planted("acmeclaimkey", (engine) => {
      engine.connection = { ...engine.connection, agentCredential: { form: "pair", supersededBy: [] } };
      engine.mcp = { ...engine.mcp, agentCredentialRequired: true };
    });
    // A planted SQL engine whose catalog read is a command and whose agent credential the API key pair supersedes.
    const command = planted("acmecommand", (engine) => {
      withLoosestClaims(engine);
      withApiKeyPair(engine);
      engine.connection.agentCredential = { form: "pair", supersededBy: ["apiKeyId", "apiKeySecret"] };
    });
    // The two committed declarations left since PostgreSQL's moved into its provider package (#3177); the planted
    // command engine stands for the networked SQL engine PostgreSQL's declaration was here.
    const set = [claims, keyed, command, ...[admitted("libredb"), DUCKDB]];
    const requests = projectClaimRequests(set);
    const expected = (declaration: BundledDeclaration) => ({
      policy: declaration.policy,
      mcp: declaration.mcp,
      connection: {
        sshTunnel: declaration.connection.sshTunnel,
        hostPathFields: declaration.connection.hostPathFields,
        opensLocalFile: declaration.connection.opensLocalFile,
        serverLevelWithoutDatabase: declaration.connection.serverLevelWithoutDatabase,
        agentCredential: declaration.connection.agentCredential,
      },
      facets: { agentReadings: declaration.facets.agentReadings },
      agent: {
        statementLanguage: declaration.agent.statementLanguage,
        catalogReadCommandShaped: declaration.agent.overlay?.dialect?.catalogRead?.commandShaped === true,
      },
    });

    expect(Object.keys(requests)).toEqual(["acmeclaimkey", "acmeclaims", "acmecommand", "duckdb", "libredb"]);
    for (const declaration of set) {
      expect(requests[declaration.id]).toEqual(expected(declaration));
      // Each member in the declaration's order, every key its own property.
      expect(JSON.stringify(requests[declaration.id])).toBe(JSON.stringify(expected(declaration)));
      expect(Object.keys(requests[declaration.id] ?? {})).toEqual(["policy", "mcp", "connection", "facets", "agent"]);
    }
    // The agent mode claims as the declaration states them: a statement language or null, whether its catalog read is
    // a command, false where the declaration states no overlay, and the curated readings, the empty list included.
    expect(requests.libredb?.agent).toEqual({ statementLanguage: "libredbkv", catalogReadCommandShaped: false });
    expect(requests.acmecommand?.agent).toEqual({ statementLanguage: "sql", catalogReadCommandShaped: true });
    // No legacy declaration requests no language since Snowflake's move into its package (backlog PP392).
    expect(requests.libredb?.facets.agentReadings).toEqual(admitted("libredb").facets.agentReadings);
    expect(requests.acmeclaims?.facets).toEqual({ agentReadings: [] });
    // The connection claims in the declaration's vocabulary: a tunnel offered or refused with its sentence, the host
    // path fields, and a seed agent credential with its superseding fields, or null.
    expect(requests.acmeclaims?.connection.sshTunnel).toEqual({ offered: false, refusal: refusals.tunnel });
    expect(requests.acmecommand?.connection.sshTunnel).toEqual({ offered: true });
    expect(requests.acmeclaims?.connection.hostPathFields).toEqual([...PLANTED_HOST_PATH_FIELDS]);
    expect(requests.acmeclaims?.connection.opensLocalFile).toBe(true);
    expect(requests.acmecommand?.connection.serverLevelWithoutDatabase).toBe(true);
    expect(requests.acmecommand?.connection.agentCredential).toEqual({
      form: "pair",
      supersededBy: ["apiKeyId", "apiKeySecret"],
    });
    expect(requests.acmeclaims?.connection.agentCredential).toBeNull();
    // The declaration's vocabulary: a pair agent credential is `pair`, a refusal its sentence, an exemption its
    // pattern and reason.
    expect(requests.acmecommand?.policy.agentCredentialForm).toBe("pair");
    expect(requests.acmeclaims?.policy.writeReach).toBe("guarded");
    expect(requests.acmeclaims?.policy.deniedFileAccessRefusal).toBe(refusals.file);
    expect(requests.acmeclaims?.policy.maskingExemptColumns).toEqual(exemption);
    expect(requests.acmeclaimkey?.mcp.agentCredentialRequired).toBe(true);
    expect(requests.libredb?.mcp.agentCredentialRequired).toBe(false);
    // The same answer for the set reversed, and for every committed declaration in any order.
    expect(JSON.stringify(projectClaimRequests([...set].reverse()))).toBe(JSON.stringify(requests));
    expect(JSON.stringify(projectClaimRequests([...ADMITTED].reverse()))).toBe(
      JSON.stringify(projectClaimRequests(ADMITTED)),
    );
    // Frozen at every level, and a copy: mutating the input after the call changes nothing.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(requests)).toBe(true);
    const mutable = structuredClone(claims);
    const copied = projectClaimRequests([mutable]);
    (mutable.policy as { writeReach: string }).writeReach = "none";
    (mutable.policy.maskingExemptColumns as { column: string }).column = "^x$";
    (mutable.connection as { opensLocalFile: boolean }).opensLocalFile = false;
    (mutable.facets.agentReadings as string[]).push("storage");
    expect(copied.acmeclaims?.policy.writeReach).toBe(claims.policy.writeReach);
    expect(copied.acmeclaims?.facets.agentReadings).toEqual(claims.facets.agentReadings);
    expect(copied.acmeclaims?.connection.opensLocalFile).toBe(true);
    expect(copied.acmeclaims?.policy.maskingExemptColumns).toEqual(exemption);
  });

  test("the claim requests read only the members a declaration authors", () => {
    // Every member but the authored policy and MCP segments, connection claims, agent readings, statement language and
    // agent overlay, whose one claim the requests read, replaced with the embedded store's, the rest of the facets included: the
    // requests the generator writes first, before the declaration generator rewrites the other members, are therefore
    // already the final ones, and the authored safeguards, which no gate reads, are not read either.
    // DuckDB's package declaration is the donor: LibreDB's is the one admitted declaration left (#3177; backlog PP398).
    const donor = DUCKDB;
    const replaced = ADMITTED.map(
      (d): BundledDeclaration => ({
        ...donor,
        id: d.id,
        connection: {
          ...donor.connection,
          sshTunnel: d.connection.sshTunnel,
          hostPathFields: d.connection.hostPathFields,
          opensLocalFile: d.connection.opensLocalFile,
          serverLevelWithoutDatabase: d.connection.serverLevelWithoutDatabase,
          agentCredential: d.connection.agentCredential,
        },
        facets: { ...donor.facets, agentReadings: d.facets.agentReadings },
        agent: { statementLanguage: d.agent.statementLanguage, overlay: d.agent.overlay },
        policy: d.policy,
        mcp: d.mcp,
      }),
    );

    expect(projectClaimRequests(replaced)).toEqual(projectClaimRequests(ADMITTED));
    // Vacuity: the replacement changed members the claim requests would read if they read them.
    const differs = (read: (d: BundledDeclaration) => unknown) =>
      replaced.filter((d, index) => JSON.stringify(read(d)) !== JSON.stringify(read(ADMITTED[index]))).length;
    // No legacy declaration's safeguards differ from another's since Db2's, which refused its LOB columns inline, moved
    // into its provider package, so the safeguards are compared above without one that differs; the two legacy
    // declarations left since PostgreSQL's move (#3177) differ in their connection only in its tunnel, a member read.
    expect(differs((d) => d.facets.monitoring)).toBeGreaterThan(0);
    expect(differs((d) => d.facets.maintenance)).toBeGreaterThan(0);
  });

  test("every committed declaration is admitted through the SDK's digest-checked validator before it is projected", () => {
    expect(ADMITTED.map((d) => d.id)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(ADMITTED.length).toBe(SHIPPED_DATABASE_TYPES.length);
  });

  /** The planted declaration `acmedecl` declaring `entry` for itself, its name among its fields and labelled. */
  function declaringText(entry: Record<string, unknown>): string {
    const declaration = JSON.parse(plantedDeclarationText("acmedecl"));
    declaration.connection.fields = [...declaration.connection.fields, entry.name];
    declaration.connection.declaredFields = [entry];
    declaration.connection.dialog.labels = [{ field: entry.name, text: "Broker port" }];
    return JSON.stringify(declaration);
  }

  /** A declared field of the planted declaration: identity, in the fingerprint and the agent identity, resolvable. */
  const BROKER_PORT = {
    name: "brokerPort",
    class: "identity",
    cacheKey: false,
    resolvable: true,
    fingerprint: true,
    agentIdentity: true,
    dialog: {
      control: { kind: "text", typing: "unchecked", monospace: true, numeric: true },
      save: "typed",
      icon: "server",
    },
  } as const;

  test("a legacy declaration's declared fields are projected", () => {
    const scratch = scratchDirectory();
    try {
      writeFileSync(path.join(scratch.directory, "acmedecl.json"), declaringText(BROKER_PORT));
      const admitted = admittedDeclarations(scratch.directory);
      const tables = projectConnectionTables(admitted);
      // Each entry as the declaration states it, frozen at every level, beside every committed engine's list.
      expect(tables.declaredFields.acmedecl).toEqual([BROKER_PORT]);
      expect(Object.isFrozen(tables.declaredFields.acmedecl[0].dialog?.control)).toBe(true);
      expect(tables.fields.acmedecl).toContain("brokerPort");
      for (const { id } of ADMITTED)
        expect([id, tables.declaredFields[id]]).toEqual([id, BUNDLED_DECLARED_FIELDS[id as BundledEngineId]]);
      // The authored members read it too, where the generator refused a non-empty list before.
      expect(
        authoredDeclarations(scratch.directory).find(({ id }) => id === "acmedecl")?.connection.declaredFields,
      ).toEqual([BROKER_PORT]);
      // And the connection module renders it.
      expect(renderConnectionTables(tables)).toContain("acmedecl: Object.freeze([");
    } finally {
      scratch.remove();
    }
  });

  test("a legacy declaration whose declared field lacks a role is refused by file", () => {
    const scratch = scratchDirectory();
    try {
      for (const role of ["resolvable", "fingerprint", "agentIdentity"]) {
        const without = Object.fromEntries(Object.entries(BROKER_PORT).filter(([key]) => key !== role));
        writeFileSync(path.join(scratch.directory, "acmedecl.json"), declaringText(without));
        expect(() => admittedDeclarations(scratch.directory)).toThrow(
          /^acmedecl\.json is refused by the provider manifest schema: /,
        );
      }
    } finally {
      scratch.remove();
    }
  });

  test("a declaration the schema refuses, one whose id is not its file name, and a stray entry are each refused by name", () => {
    const scratch = scratchDirectory();
    try {
      const { directory } = scratch;
      const file = path.join(directory, "acmedecl.json");
      const text = plantedDeclarationText("acmedecl");

      writeFileSync(file, JSON.stringify({ ...JSON.parse(text), location: "nearby" }));
      expect(() => admittedDeclarations(directory)).toThrow(
        /^acmedecl\.json is refused by the provider manifest schema: /,
      );

      writeFileSync(file, JSON.stringify({ ...JSON.parse(text), id: "acmeother" }));
      expect(() => admittedDeclarations(directory)).toThrow(
        'acmedecl.json declares the engine id "acmeother", which is not its file name',
      );
      expect(() => authoredDeclarations(directory)).toThrow(
        'acmedecl.json names the engine id "acmeother", not its file name',
      );

      const unlocated = JSON.parse(text);
      delete unlocated.location;
      writeFileSync(file, JSON.stringify(unlocated));
      expect(() => authoredDeclarations(directory)).toThrow("acmedecl.json lacks its authored member location");

      writeFileSync(file, text);
      writeFileSync(path.join(directory, "notes.txt"), "kept\n");
      expect(() => admittedDeclarations(directory)).toThrow("notes.txt is not a declaration");
      expect(() => authoredDeclarations(directory)).toThrow("notes.txt is not a declaration");

      rmSync(path.join(directory, "notes.txt"));
      writeFileSync(path.join(directory, "acmefoo.json"), "{");
      expect(() => admittedDeclarations(directory)).toThrow(/^acmefoo\.json is not JSON: /);
      expect(() => authoredDeclarations(directory)).toThrow(/^acmefoo\.json is not JSON: /);

      rmSync(path.join(directory, "acmefoo.json"));
      expect(admittedDeclarations(directory).map(({ id }) => id)).toEqual([
        "acmedecl",
        ...ADMITTED.map(({ id }) => id),
      ]);
      rmSync(file);
      expect(admittedDeclarations(directory)).toEqual([...ADMITTED]);
    } finally {
      scratch.remove();
    }
  });

  test("a legacy declaration with a null SQL-family member is refused by engine and member", () => {
    const scratch = scratchDirectory();
    try {
      const { directory } = scratch;
      const text = plantedDeclarationText("acmedecl");
      const stating = (nullMembers: readonly string[], refusedMigration = false) => {
        const declaration = JSON.parse(text);
        if (refusedMigration) {
          declaration.migrationDdl = {
            tableDdl: "refused",
            refusal: "-- Acme: Cannot generate table DDL.",
            transactionWrapper: null,
            reasons: [],
          };
        }
        for (const member of nullMembers) declaration[member] = null;
        writeFileSync(path.join(directory, "acmedecl.json"), JSON.stringify(declaration));
      };
      const refusal = (member: string) =>
        `acmedecl.json, the declaration of the bundled engine "acmedecl", states ${member} as null: a bundled engine states every SQL-family member until it moves into its package, since Studio's generated SQL text, SQL writing and migration DDL modules hold a row for each`;

      for (const member of ["sqlText", "sqlWriting", "migrationDdl"]) {
        // A written migration DDL stands only beside an SQL writing, so SQL writing is stated null beside a refused one.
        stating([member], member === "sqlWriting");
        expect(() => authoredDeclarations(directory)).toThrow(refusal(member));
        expect(() => admittedDeclarations(directory)).toThrow(refusal(member));
      }
      stating(["migrationDdl", "sqlWriting", "sqlText"]);
      expect(() => authoredDeclarations(directory)).toThrow(refusal("sqlText"));
      expect(() => admittedDeclarations(directory)).toThrow(refusal("sqlText"));

      // A null sqlGenerators is admitted: it means the engine writes Studio's shared SQL forms.
      stating(["sqlGenerators"]);
      const admittedSet = admittedDeclarations(directory);
      expect(admittedSet[0]?.id).toBe("acmedecl");
      expect(admittedSet[0]?.sqlGenerators).toBeNull();
      expect(admittedSet.slice(1)).toEqual([...ADMITTED]);
      expect(authoredDeclarations(directory).map(({ id }) => id)).toEqual([
        "acmedecl",
        ...ADMITTED.map(({ id }) => id),
      ]);
    } finally {
      scratch.remove();
    }
  });

  test("--write's authored members of a declaration the validator refuses until its generated members are rewritten", () => {
    const scratch = scratchDirectory();
    try {
      const { directory } = scratch;
      // LibreDB's declaration, the one admitted declaration left since PostgreSQL's and DuckDB's moves (#3177).
      const standIn = admitted("libredb");
      const fields: string[] = [...standIn.connection.fields, "authSource"];
      writeFileSync(
        path.join(directory, "libredb.json"),
        JSON.stringify({ ...standIn, connection: { ...standIn.connection, fields } }),
      );

      // The declaration's dialog, authored for the previous fields, leaves authSource unplaced, so the validator refuses
      // the file while --write still projects its authored members.
      expect(() => admittedDeclarations(directory)).toThrow(
        /^libredb\.json is refused by the provider manifest schema: .*has no placement in the engine's connection dialog\.$/,
      );
      const authored = authoredDeclarations(directory);
      expect(authored.map((d) => d.id)).toEqual(ADMITTED.map((d) => d.id));
      expect(projectConnectionTables(authored).fields.libredb).toEqual(fields);
      // The authored members of an unedited file are the admitted declaration's, so both modes project one set alike.
      writeFileSync(path.join(directory, "libredb.json"), JSON.stringify(standIn));
      expect(projectConnectionTables(authoredDeclarations(directory))).toEqual(projectConnectionTables(ADMITTED));
      expect(projectCatalog(authoredDeclarations(directory))).toEqual(projectCatalog(ADMITTED));
      expect(projectConnectionForms(authoredDeclarations(directory))).toEqual(projectConnectionForms(ADMITTED));
      expect(projectConnectionStrings(authoredDeclarations(directory))).toEqual(projectConnectionStrings(ADMITTED));
    } finally {
      scratch.remove();
    }
  });

  test("the committed catalog module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_CATALOG_MODULE), "utf8");

    expect(committed === renderCatalog(projectCatalog(ADMITTED))).toBe(true);
    expect<unknown>(BUNDLED_CATALOG).toEqual(projectCatalog(ADMITTED));
    expect(committed).toContain("bun run engines:generate");
  });

  test("the committed connection modules are what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_CONNECTION_MODULE), "utf8");
    const flags = readFileSync(path.join(ROOT, ENGINE_CONNECTION_FLAGS_MODULE), "utf8");
    const tables = projectConnectionTables(ADMITTED);
    const bundled: ConnectionTables = {
      fields: BUNDLED_CONNECTION_FIELDS,
      declaredFields: BUNDLED_DECLARED_FIELDS,
      seedOnly: BUNDLED_SEED_ONLY,
      refused: BUNDLED_REFUSED_FIELDS,
      credentialWarnings: BUNDLED_CREDENTIAL_WARNINGS as ConnectionTables["credentialWarnings"],
      readsTrustMaterial: BUNDLED_READS_TRUST_MATERIAL,
      connectionStringAccepted: BUNDLED_CONNECTION_STRING_ACCEPTED,
      dialogOffersUri: BUNDLED_DIALOG_OFFERS_URI,
    };

    expect(committed === renderConnectionTables(tables)).toBe(true);
    expect(flags === renderConnectionFlags(tables)).toBe(true);
    expect(bundled).toEqual(tables);
    // Each record keyed as the projection keys it, in ascending id order.
    for (const name of Object.keys(tables) as (keyof ConnectionTables)[]) {
      expect(Object.keys(bundled[name])).toEqual(Object.keys(tables[name]));
    }
    expect(committed).toContain("bun run engines:generate");
    expect(flags).toContain("bun run engines:generate");
    // Each record is written into exactly one of the two modules: the flags module holds the three compatibility.ts
    // reads, the connection module the other five.
    const exported = (text: string) => [...text.matchAll(/^export const (\w+)/gm)].map((match) => match[1]);
    expect(exported(committed)).toEqual([
      "BUNDLED_CONNECTION_FIELDS",
      "BUNDLED_DECLARED_FIELDS",
      "BUNDLED_SEED_ONLY",
      "BUNDLED_REFUSED_FIELDS",
      "BUNDLED_CREDENTIAL_WARNINGS",
    ]);
    expect(exported(flags)).toEqual([
      "BUNDLED_READS_TRUST_MATERIAL",
      "BUNDLED_CONNECTION_STRING_ACCEPTED",
      "BUNDLED_DIALOG_OFFERS_URI",
    ]);
  });

  test("the committed connection form module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_CONNECTION_FORM_MODULE), "utf8");
    const forms: ConnectionForms = projectConnectionForms(ADMITTED);

    expect(committed).toBe(renderConnectionForms(forms));
    expect(BUNDLED_CONNECTION_FORMS).toEqual(forms);
    expect(Object.keys(BUNDLED_CONNECTION_FORMS)).toEqual(Object.keys(forms));
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_CONNECTION_FORMS",
    ]);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_CONNECTION_FORMS)).toBe(true);
  });

  test("the committed connection string module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_CONNECTION_STRING_MODULE), "utf8");
    const strings = projectConnectionStrings(ADMITTED);

    expect(committed).toBe(renderConnectionStrings(strings));
    expect(BUNDLED_CONNECTION_STRINGS).toEqual(strings);
    expect(Object.keys(BUNDLED_CONNECTION_STRINGS)).toEqual(Object.keys(strings));
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_CONNECTION_STRINGS",
    ]);
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_CONNECTION_STRINGS)).toBe(true);
  });

  test("the committed editor module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_EDITOR_MODULE), "utf8");
    const facts = projectEditorFacts(ADMITTED);

    expect(committed).toBe(renderEditorFacts(facts));
    expect(BUNDLED_EXECUTION_UI).toEqual(facts.executionUi);
    expect(Object.keys(BUNDLED_EXECUTION_UI)).toEqual(Object.keys(facts.executionUi));
    expect(Object.keys(BUNDLED_EXECUTION_UI)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect<Readonly<Record<string, string>>>(BUNDLED_FENCE_ALIASES).toEqual(facts.fenceAliases);
    expect(Object.keys(BUNDLED_FENCE_ALIASES)).toEqual(Object.keys(facts.fenceAliases));
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_EXECUTION_UI",
      "BUNDLED_FENCE_ALIASES",
    ]);
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_EXECUTION_UI)).toBe(true);
    expect(frozen(BUNDLED_FENCE_ALIASES)).toBe(true);
  });

  test("the committed query editor module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_QUERY_EDITOR_MODULE), "utf8");
    const facts = projectQueryEditorFacts(ADMITTED);

    expect(committed).toBe(renderQueryEditorFacts(facts));
    expect<unknown>(BUNDLED_QUERY_DIALECTS).toEqual(facts.queryDialects);
    expect(Object.keys(BUNDLED_QUERY_DIALECTS)).toEqual(Object.keys(facts.queryDialects));
    // Each count is the distinct editor members the legacy declarations state, read from their JSON.
    const editors = shippedEngines()
      .filter(({ layout }) => layout === "legacy")
      .map(({ declaration }) => declaration.editor);
    const distinct = (values: readonly string[]): number => new Set(values).size;
    const dialects = distinct(editors.flatMap(({ dialect }) => (dialect === null ? [] : [dialect.name])));
    expect(dialects).toBeGreaterThan(0);
    expect(Object.keys(BUNDLED_QUERY_DIALECTS)).toHaveLength(dialects);
    expect<unknown>(BUNDLED_DIALECT_EDITORS).toEqual(facts.dialectEditors);
    expect(Object.keys(BUNDLED_DIALECT_EDITORS)).toEqual(Object.keys(facts.dialectEditors));
    expect(Object.keys(BUNDLED_DIALECT_EDITORS)).toHaveLength(
      distinct(
        editors.map(
          ({ dialect, language }) =>
            dialect?.name ?? QUERY_LANGUAGE_TAB_TYPES[language.queryLanguage as keyof typeof QUERY_LANGUAGE_TAB_TYPES],
        ),
      ),
    );
    expect<unknown>(BUNDLED_EDITOR_LANGUAGES).toEqual(facts.editorLanguages);
    expect(Object.keys(BUNDLED_EDITOR_LANGUAGES)).toEqual(Object.keys(facts.editorLanguages));
    expect(Object.keys(BUNDLED_EDITOR_LANGUAGES)).toHaveLength(
      distinct(editors.map(({ language }) => language.monacoId)),
    );
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_QUERY_DIALECTS",
      "BUNDLED_DIALECT_EDITORS",
      "BUNDLED_EDITOR_LANGUAGES",
    ]);
    // No import and no annotation: a reader of the module loads no other module through it, and each reader types its
    // record over Studio's own key set.
    expect([...committed.matchAll(/^import .*$/gm)]).toEqual([]);
    expect([...committed.matchAll(/^export const .*$/gm)].map((match) => match[0])).toEqual([
      "export const BUNDLED_QUERY_DIALECTS = Object.freeze({",
      "export const BUNDLED_DIALECT_EDITORS = Object.freeze({",
      "export const BUNDLED_EDITOR_LANGUAGES = Object.freeze({",
    ]);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_QUERY_DIALECTS)).toBe(true);
    expect(frozen(BUNDLED_DIALECT_EDITORS)).toBe(true);
    expect(frozen(BUNDLED_EDITOR_LANGUAGES)).toBe(true);
  });

  test("the query editor records keep each value's literal type, so a reader's annotation refuses a name Studio holds no code for", () => {
    type Value<T> = T[keyof T];
    type MonacoIds = Value<typeof BUNDLED_DIALECT_EDITORS>["monacoId"];
    type TabTypes = Value<typeof BUNDLED_QUERY_DIALECTS>["tabType"];
    // Neither is widened to string, which every name would satisfy.
    const literal: [string extends MonacoIds ? false : true, string extends TabTypes ? false : true] = [true, true];
    const stray = Object.freeze({ ...BUNDLED_DIALECT_EDITORS, libredb: Object.freeze({ monacoId: "exampleeditor" }) });
    // @ts-expect-error A Monaco id Studio holds no code for fails the typecheck at the reader's annotation.
    const typed: Readonly<Record<BundledTabType, DialectEditor>> = stray;

    expect(literal).toEqual([true, true]);
    expect<string>(typed.libredb.monacoId).toBe("exampleeditor");
    expect(DIALECT_EDITORS.libredb.monacoId).toBe("libredb");
  });

  test("the committed SQL text module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_SQL_TEXT_MODULE), "utf8");
    const texts = projectSqlText(ADMITTED);

    expect(committed).toBe(renderSqlText(texts));
    expect<unknown>(BUNDLED_SQL_TEXT).toEqual(texts);
    expect(Object.keys(BUNDLED_SQL_TEXT)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(["BUNDLED_SQL_TEXT"]);
    // A clause's source is written in the formatter's quotes, its backslashes doubled: a planted clause, since no
    // committed declaration states one once PostgreSQL's moved into its provider package (#3177).
    const libredb = admitted("libredb");
    const clause = { source: String.raw`\s+AS\s+OF\s+(?:\d+|'[^']*')\s*$`, flags: "i" as const };
    const clauseStated: BundledDeclaration = {
      ...libredb,
      sqlText: { ...libredb.sqlText, grammar: { ...libredb.sqlText.grammar, trailingLimitClauses: [clause] } },
    };
    expect(renderSqlText(projectSqlText([clauseStated]))).toContain(
      String.raw`source: "\\s+AS\\s+OF\\s+(?:\\d+|'[^']*')\\s*$"`,
    );
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_SQL_TEXT)).toBe(true);
  });

  test("the committed SQL writing module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_SQL_WRITING_MODULE), "utf8");
    const writings = projectSqlWriting(ADMITTED);

    expect(committed).toBe(renderSqlWriting(writings));
    expect<unknown>(BUNDLED_SQL_WRITING).toEqual(writings);
    expect(Object.keys(BUNDLED_SQL_WRITING)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(["BUNDLED_SQL_WRITING"]);
    // A pattern's source is written in the formatter's quotes, its backslashes doubled. No committed declaration states
    // a CREATE TABLE key's note since Apache Cassandra's move into its provider package; the renderer's escape of a
    // note's line feed is held below.
    expect(committed).toContain(String.raw`source: "^\\s*(?:Nullable|LowCardinality)\\((.*)\\)\\s*$"`);
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_SQL_WRITING)).toBe(true);
  });

  test("the committed migration DDL module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_MIGRATION_DDL_MODULE), "utf8");
    const ddls = projectMigrationDdl(ADMITTED);

    expect(committed).toBe(renderMigrationDdl(ddls));
    expect<unknown>(BUNDLED_MIGRATION_DDL).toEqual(ddls);
    expect(Object.keys(BUNDLED_MIGRATION_DDL)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_MIGRATION_DDL",
    ]);
    // A wrapper as its two statements, a refusal line as its text, and each function as its name. No committed
    // declaration writes table DDL since PostgreSQL's and DuckDB's moves into their provider packages (#3177), so the
    // wrapper is read on a declaration stating the written entry PostgreSQL's provider package serves.
    const written = publishedClientCatalog().engines.find(({ id }) => id === "postgres")?.client.migrationDdl;
    if (written === undefined || written === null || written.tableDdl !== "written") {
      throw new Error("the published catalog serves no written PostgreSQL migration DDL");
    }
    expect(renderMigrationDdl(projectMigrationDdl([{ ...admitted("libredb"), migrationDdl: written }]))).toContain(
      'transactionWrapper: Object.freeze({ begin: "BEGIN;", commit: "COMMIT;" }),',
    );
    expect(renderMigrationDdl(projectMigrationDdl([plantedRefusedDdl()]))).toContain(
      JSON.stringify(PLANTED_DDL_REFUSAL),
    );
    // No committed declaration refuses its CREATE TABLE since Apache Cassandra's move into its provider package, so a
    // declaration stating the refused form is rendered over that written entry.
    const refusedCreateTable: BundledDeclaration = {
      ...admitted("libredb"),
      migrationDdl: {
        ...written,
        createTable: { kind: "refused", createTableRefusal: "createTableRefusal" },
      },
    };
    expect(renderMigrationDdl(projectMigrationDdl([refusedCreateTable]))).toContain(
      'createTableRefusal: "createTableRefusal"',
    );
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_MIGRATION_DDL)).toBe(true);
  });

  test("the committed SQL generator module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_SQL_GENERATORS_MODULE), "utf8");
    const forms = projectSqlGenerators(ADMITTED);

    expect(committed).toBe(renderSqlGenerators(forms));
    expect<unknown>(BUNDLED_SQL_GENERATORS).toEqual(forms);
    expect(Object.keys(BUNDLED_SQL_GENERATORS)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_SQL_GENERATORS",
    ]);
    // An engine that writes the shared forms as null; no legacy declaration states forms of its own since MySQL's and
    // Oracle's moves into their provider packages (backlog PP395).
    expect(committed).toContain("  libredb: null,");
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_SQL_GENERATORS)).toBe(true);
  });

  test("the committed claim requests module is what the generator renders from the admitted declarations", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_CLAIMS_MODULE), "utf8");
    const requests = projectClaimRequests(ADMITTED);

    expect(committed).toBe(renderClaimRequests(requests));
    expect<unknown>(BUNDLED_CLAIM_REQUESTS).toEqual(requests);
    expect(Object.keys(BUNDLED_CLAIM_REQUESTS)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(committed).toContain("bun run engines:generate");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_CLAIM_REQUESTS",
    ]);
    // Each engine's request as its declaration words it: a pair agent credential as `pair`, held on a planted declaration's
    // rendered request since PostgreSQL's, the last committed one stating it, moved into its provider package (#3177), and
    // each write reach a declaration requests by its word, a guarded one held on a planted declaration's rendered request.
    const paired = renderClaimRequests(
      projectClaimRequests([
        planted("acmepaired", (engine) => {
          (engine.policy as Record<string, unknown>).agentCredentialForm = "pair";
          engine.connection.agentCredential = { form: "pair", supersededBy: [] };
        }),
      ]),
    );
    expect(paired).toContain('agentCredentialForm: "pair"');
    const reaches = [...new Set(ADMITTED.map((declaration) => declaration.policy.writeReach))];
    expect(reaches.length).toBeGreaterThan(0);
    for (const reach of reaches) expect(committed).toContain(`writeReach: "${reach}",`);
    const guarded = renderClaimRequests(projectClaimRequests([planted("acmeguarded", withGuardedWriteReach)]));
    expect(guarded).toContain('writeReach: "guarded",');
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, as the projection answers it.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_CLAIM_REQUESTS)).toBe(true);
  });

  test("a projected string writes a control character as its escape and still refuses an invisible or line-breaking character", () => {
    // Rendered through the statement language module, the one whose data may hold a control character: a name rule's
    // character range that admits every code point but NUL starts at U+0001.
    type Datas = Parameters<typeof renderStatementLanguageData>[0];
    const render = (text: string) => renderStatementLanguageData({ acmelang: { name: text } } as unknown as Datas);
    for (const [character, escape] of [
      ["\u0001", "\\u0001"],
      ["\u0009", "\\u0009"],
      ["\u001f", "\\u001f"],
      ["\u007f", "\\u007f"],
      ["\u0085", "\\u0085"],
      ["\u009f", "\\u009f"],
    ]) {
      const text = render(`a${character}b`);
      expect(text).toContain(`name: "a${escape}b"`);
      expect(text).not.toContain(character);
    }
    // The line feed is still written as its short escape.
    expect(render("a\nb")).toContain('name: "a\\nb"');
    for (const character of ["­", "​", " ", " ", "﻿", "\ud800"]) {
      expect(() => render(`a${character}b`)).toThrow(
        `The generated module cannot write ${JSON.stringify(`a${character}b`)}: it holds a character it does not quote`,
      );
    }
  });

  test("the statement language projection holds the statement language data each declaration states, and null for every other engine", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_STATEMENT_LANGUAGE_MODULE), "utf8");
    const data = projectStatementLanguageData(ADMITTED);

    expect(committed).toBe(renderStatementLanguageData(data));
    expect<unknown>(BUNDLED_STATEMENT_LANGUAGE_DATA).toEqual(data);
    // A record total over the type ids, null for every engine that states none.
    expect(Object.keys(BUNDLED_STATEMENT_LANGUAGE_DATA)).toEqual([...SHIPPED_DATABASE_TYPES]);
    const stating = Object.entries(BUNDLED_STATEMENT_LANGUAGE_DATA).filter(([, entry]) => entry !== null);
    // The engines whose declaration or manifest states statement language data, over every shipped engine: the
    // projection holds exactly the legacy ones, and the rows below hold each declaration that states it.
    const shippedStating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(shippedStating.length).toBeGreaterThan(0);
    expect(stating.map(([id]) => id)).toEqual(
      shippedStating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
    );
    // Each row is its declaration's member as the file states it, in its own member order.
    for (const [id, entry] of stating) {
      const stated = JSON.parse(readFileSync(path.join(DIRECTORY, `${id}.json`), "utf8")).statementLanguageData;
      expect(typeof stated?.name).toBe("string");
      expect(JSON.stringify(entry)).toBe(JSON.stringify(stated));
      expect(JSON.stringify(data[id])).toBe(JSON.stringify(admitted(id).statementLanguageData));
    }
    // The same answer for the declarations in any order.
    expect(JSON.stringify(projectStatementLanguageData([...ADMITTED].reverse()))).toBe(JSON.stringify(data));
    expect(committed).toContain("bun run engines:generate");
    expect(committed).toContain("  libredb: null,");
    expect([...committed.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "BUNDLED_STATEMENT_LANGUAGE_DATA",
    ]);
    // Type imports only, so a reader of the module loads no other module through it.
    const imports = [...committed.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
    // Frozen at every level, and a copy: mutating the input after the call changes nothing.
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
    expect(frozen(BUNDLED_STATEMENT_LANGUAGE_DATA)).toBe(true);
    expect(frozen(data)).toBe(true);
    const copy = structuredClone(
      planted("acmelang", (engine) => withStatementLanguageData(engine, ACME_LANGUAGE_DATA)),
    );
    const copied = projectStatementLanguageData([copy]);
    (copy.statementLanguageData as { name: string }).name = "acmeedited";
    expect(copied.acmelang?.name).toBe(ACME_LANGUAGE_DATA.name);
    // Two declarations of one engine id are refused by name, as every projection refuses them.
    const languaged = planted("acmelang", (engine) => withStatementLanguageData(engine, ACME_LANGUAGE_DATA));
    expect(() => projectStatementLanguageData([languaged, languaged])).toThrow(
      'The engine id "acmelang" is declared twice.',
    );
  });

  test("the claim requests module checks its record against the entry type with satisfies, so each request keeps its literal type", () => {
    const rendered = renderClaimRequests(projectClaimRequests(ADMITTED));

    expect(rendered).toContain("export const BUNDLED_CLAIM_REQUESTS = Object.freeze({\n");
    expect(rendered.endsWith("\n}) satisfies Readonly<Record<BundledEngineId, ClaimRequestEntry>>;\n")).toBe(true);
    // An annotation would widen every request to the entry type, so no reader could read its literal type.
    expect(rendered).not.toContain("BUNDLED_CLAIM_REQUESTS:");
  });

  test("the generated tables are keyed by the bundled ids, so a declaration that leaves takes its rows with it", () => {
    // The last admitted declaration leaves, chosen at run time so the test names no engine id.
    const left = ADMITTED[ADMITTED.length - 1].id;
    const rest = ADMITTED.slice(0, -1);
    const catalog = renderCatalog(projectCatalog(rest));
    // Each module beside the catalog, with the number of engine-keyed records it types over the bundled ids.
    const keyed: readonly (readonly [string, string, number])[] = [
      ["claims", renderClaimRequests(projectClaimRequests(rest)), 1],
      ["connection-flags", renderConnectionFlags(projectConnectionTables(rest)), 3],
      ["connection-form", renderConnectionForms(projectConnectionForms(rest)), 1],
      ["connection-string", renderConnectionStrings(projectConnectionStrings(rest)), 1],
      ["connection", renderConnectionTables(projectConnectionTables(rest)), 5],
      ["editor", renderEditorFacts(projectEditorFacts(rest)), 1],
      ["migration-ddl", renderMigrationDdl(projectMigrationDdl(rest)), 1],
      ["sql-generators", renderSqlGenerators(projectSqlGenerators(rest)), 1],
      ["sql-text", renderSqlText(projectSqlText(rest)), 1],
      ["sql-writing", renderSqlWriting(projectSqlWriting(rest)), 1],
      ["statement-language", renderStatementLanguageData(projectStatementLanguageData(rest)), 1],
    ];

    expect(catalog).toContain("\n}) satisfies Readonly<Record<string, CatalogEntry>>;\n");
    expect(catalog).toContain("\nexport type BundledEngineId = keyof typeof BUNDLED_CATALOG;\n");
    expect(catalog).not.toContain("DatabaseType");
    for (const declaration of rest) expect(catalog).toContain(`\n  ${declaration.id}: `);
    for (const [module, text, records] of keyed) {
      expect({
        module,
        imports: text.includes('import type { BundledEngineId } from "./catalog.generated";\n'),
      }).toEqual({ module, imports: true });
      expect({ module, keyed: text.split("Record<BundledEngineId, ").length - 1 }).toEqual({ module, keyed: records });
      expect({ module, union: text.includes("DatabaseType") }).toEqual({ module, union: false });
    }
    expect(keyed.find(([module]) => module === "editor")?.[1]).toContain(
      "export const BUNDLED_FENCE_ALIASES: Readonly<Record<string, BundledEngineId>> =",
    );
    for (const text of [catalog, ...keyed.map(([, text]) => text)]) {
      expect(text).not.toContain(`\n  ${left}: `);
    }
  });

  test("the renderer writes a line feed and every other control character as an escape, and refuses a character it does not quote", () => {
    const writings = projectSqlWriting(ADMITTED);
    const libredb = writings.libredb as NonNullable<(typeof writings)["libredb"]>;
    const note = (text: string) => ({
      ...writings,
      libredb: { ...libredb, export: { ...libredb.export, createTableKey: { note: text, clause: "c" } } },
    });

    expect(renderSqlWriting(note("-- one\n-- two\n"))).toContain(String.raw`note: "-- one\n-- two\n",`);
    expect(renderSqlWriting(note("-- a\r\n"))).toContain(String.raw`note: "-- a\u000d\n",`);
    expect(renderSqlWriting(note("-- a\tb\u0085\n"))).toContain(String.raw`note: "-- a\u0009b\u0085\n",`);
    for (const text of ["-- a\u2028b\n", "-- a\u00adb\n"]) {
      expect(() => renderSqlWriting(note(text))).toThrow(
        `The generated module cannot write ${JSON.stringify(text)}: it holds a character it does not quote`,
      );
    }
    // A value it cannot write is refused naming the module it renders.
    const planted = { ...writings, libredb: { ...libredb, export: { ...libredb.export, insertForm: 1.5 } } };
    expect(() => renderSqlWriting(planted as unknown as typeof writings)).toThrow(
      `The generated module ${ENGINE_SQL_WRITING_MODULE} cannot write 1.5`,
    );
  });

  test("the renderer writes a backslash, a character outside ASCII, a control character and a number as the formatter leaves them", () => {
    const tables = projectConnectionTables(withPlantedWarned());
    const refusal = (text: string) => ({ ...tables, refused: { ...tables.refused, acmewarned: { user: text } } });
    const forms = projectConnectionForms(withPlantedWarned());
    const withPort = (port: number) => ({
      ...forms,
      acmewarned: { ...(forms.acmewarned as ConnectionFormEntry), defaults: { port } },
    });

    // A backslash is written doubled, so the module's string is the declaration's text.
    expect(renderConnectionTables(refusal("A back\\slash."))).toContain(
      'acmewarned: Object.freeze({ user: "A back\\\\slash." }),',
    );
    // A printable character outside ASCII is written as itself.
    expect(renderConnectionTables(refusal("Caf\u00e9\u2026"))).toContain(
      'acmewarned: Object.freeze({ user: "Caf\u00e9\u2026" }),',
    );
    // An integer is written as its decimal text.
    expect(renderConnectionForms(withPort(6334))).toContain("defaults: Object.freeze({ port: 6334 }),");
    // A control character is written as its four-digit escape, which the formatter leaves as it is.
    expect(renderConnectionTables(refusal("A tab\tand a delete\u007f."))).toContain(
      String.raw`acmewarned: Object.freeze({ user: "A tab\u0009and a delete\u007f." }),`,
    );
    // A number that is not an integer is refused by name.
    expect(() => renderConnectionForms(withPort(6334.5))).toThrow(
      `The generated module ${ENGINE_CONNECTION_FORM_MODULE} cannot write 6334.5`,
    );
    expect(() => renderConnectionForms(withPort(Number.NaN))).toThrow(
      `The generated module ${ENGINE_CONNECTION_FORM_MODULE} cannot write NaN`,
    );
    // What the committed declarations hold: patterns with a backslash and every port.
    const rendered = renderConnectionForms(forms);
    const backslashed = Object.values(forms).flatMap((entry) =>
      (entry?.fieldRules ?? []).flatMap(({ format }) =>
        format !== null && format.pattern.source.includes("\\") ? [format.pattern.source] : [],
      ),
    );
    // No legacy paste format holds a backslash since Apache Spark's move took the last; the loop holds any that returns.
    for (const source of backslashed) expect(rendered).toContain(JSON.stringify(source));
    // Every port the set states: the planted engine's, since no committed declaration states one once PostgreSQL's moved
    // into its provider package (#3177).
    const ports = Object.values(forms).flatMap((entry) =>
      typeof entry?.defaults.port === "number" ? [entry.defaults.port] : [],
    );
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) expect(rendered).toContain(`defaults: Object.freeze({ port: ${port} }),`);
  });

  /** The renderer's refusal of `text` in a refused-field sentence, the one it gives every character it does not quote. */
  function expectUnquoted(text: string): void {
    const tables = projectConnectionTables(withPlantedWarned());
    const planted = { ...tables, refused: { ...tables.refused, acmewarned: { user: text } } };
    expect(() => renderConnectionTables(planted)).toThrow(
      `The generated module cannot write ${JSON.stringify(text)}: it holds a character it does not quote`,
    );
  }

  test("the renderer refuses a line or paragraph separator by name", () => {
    expectUnquoted("A line\u2028separator.");
    expectUnquoted("A paragraph\u2029separator.");
  });

  test("the renderer refuses a soft hyphen by name", () => {
    expectUnquoted("A soft\u00adhyphen.");
  });

  test("the renderer refuses a zero-width character by name", () => {
    expectUnquoted("A zero\u200bwidth space.");
    expectUnquoted("A zero\u200cwidth non-joiner.");
    expectUnquoted("A zero\u200dwidth joiner.");
    expectUnquoted("A byte\ufefforder mark.");
  });

  test("the renderer refuses a lone surrogate by name, and writes a surrogate pair as itself", () => {
    expectUnquoted("A lone high\ud83d.");
    expectUnquoted("A lone low\ude00.");
    const tables = projectConnectionTables(withPlantedWarned());
    const planted = { ...tables, refused: { ...tables.refused, acmewarned: { user: "A pair\ud83d\ude00." } } };
    expect(renderConnectionTables(planted)).toContain('acmewarned: Object.freeze({ user: "A pair\ud83d\ude00." }),');
  });

  test("the connection module refuses by name a value it cannot write as the formatter lays it out", () => {
    const tables = projectConnectionTables(withPlantedWarned());
    const refusal = (text: string) => ({ ...tables, refused: { ...tables.refused, acmewarned: { user: text } } });
    const planted = (table: Partial<ConnectionTables>) => () => renderConnectionTables({ ...tables, ...table });
    const plantedFlag = (table: Partial<ConnectionTables>) => () => renderConnectionFlags({ ...tables, ...table });

    expect(planted(refusal("A line\u2028separator."))).toThrow("it holds a character it does not quote");
    // A member that is not an identifier is written in the formatter's quotes, and one the quotes cannot hold refused.
    expect(renderConnectionFlags({ ...tables, readsTrustMaterial: { "acme-foo": true } })).toContain(
      '  "acme-foo": true,',
    );
    expect(plantedFlag({ readsTrustMaterial: { ...tables.readsTrustMaterial, "acme\u2028foo": true } })).toThrow(
      "it holds a character it does not quote",
    );
    expect(
      plantedFlag({ dialogOffersUri: { ...tables.dialogOffersUri, acmewarned: 1.5 as unknown as boolean } }),
    ).toThrow(`The generated module ${ENGINE_CONNECTION_FLAGS_MODULE} cannot write 1.5`);
    // A sentence holding more double quotes than single ones is written in single quotes, as the formatter writes it.
    expect(renderConnectionTables(refusal('Say "no" and "yes", it\'s fine.'))).toContain(
      `acmewarned: Object.freeze({ user: 'Say "no" and "yes", it\\'s fine.' }),`,
    );
  });

  test("an empty record is written on its declaration's line, its satisfies type broken as the formatter breaks it", () => {
    const tables = projectConnectionTables(ADMITTED);
    const text = renderConnectionTables({ ...tables, credentialWarnings: {} });

    expect(text).toContain(
      [
        "export const BUNDLED_CREDENTIAL_WARNINGS = Object.freeze({}) satisfies Readonly<",
        "  Partial<Record<BundledEngineId, readonly CredentialWarning[]>>",
        ">;",
      ].join("\n"),
    );
    // An empty record whose line fits stays whole on it.
    expect(renderConnectionFlags({ ...tables, readsTrustMaterial: {} })).toContain(
      "export const BUNDLED_READS_TRUST_MATERIAL: Readonly<Record<BundledEngineId, boolean>> = Object.freeze({});",
    );
  });

  test("--check names a stale catalog module, --write writes it, and anything else is refused with the usage line", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "engine-catalog-module-"));
    const run = (...args: string[]) =>
      Bun.spawnSync([process.execPath, SCRIPT, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    try {
      const committed = run("--check");
      expect(committed.stderr.toString()).toBe("");
      expect(committed.exitCode).toBe(0);

      expect(run("--write", "--out", dir).exitCode).toBe(0);
      const out = path.join(dir, "catalog.generated.ts");
      writeFileSync(out, `${readFileSync(path.join(ROOT, ENGINE_CATALOG_MODULE), "utf8")}// stale\n`);
      const stale = run("--check", "--out", dir);
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr.toString()).toBe(
        `${out} is not what the engine declarations project\nrun: bun run engines:generate\n`,
      );

      rmSync(out);
      const missing = run("--check", "--out", dir);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr.toString()).toContain(`${out} is not what the engine declarations project`);

      expect(run("--write", "--out", dir).exitCode).toBe(0);
      expect(readFileSync(out, "utf8")).toBe(readFileSync(path.join(ROOT, ENGINE_CATALOG_MODULE), "utf8"));
      expect(run("--check", "--out", dir).exitCode).toBe(0);

      for (const args of [[], ["--check", "--write"], ["--write", "--out"], ["--check", "--verbose"]]) {
        const refused = run(...args);
        expect(refused.exitCode).toBe(2);
        expect(refused.stderr.toString()).toContain(USAGE);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The generator's runs: see the 120 s note beside USAGE.
  }, 120_000);

  test("--check names a stale connection module, and --write writes every projected module", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "engine-connection-module-"));
    const run = (...args: string[]) =>
      Bun.spawnSync([process.execPath, SCRIPT, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    try {
      const written = run("--write", "--out", dir);
      expect(written.exitCode).toBe(0);
      const catalog = path.join(dir, "catalog.generated.ts");
      const connection = path.join(dir, "connection.generated.ts");
      const flags = path.join(dir, "connection-flags.generated.ts");
      const form = path.join(dir, "connection-form.generated.ts");
      const strings = path.join(dir, "connection-string.generated.ts");
      const editor = path.join(dir, "editor.generated.ts");
      const queryEditor = path.join(dir, "query-editor.generated.ts");
      const sqlText = path.join(dir, "sql-text.generated.ts");
      const sqlWriting = path.join(dir, "sql-writing.generated.ts");
      const migrationDdl = path.join(dir, "migration-ddl.generated.ts");
      const sqlGenerators = path.join(dir, "sql-generators.generated.ts");
      const claims = path.join(dir, "claims.generated.ts");
      const statementLanguage = path.join(dir, "statement-language.generated.ts");
      const legacyFacets = path.join(dir, "legacy-engine-facets.generated.ts");
      const legacyDdl = path.join(dir, "legacy-migration-ddl.generated.ts");
      const legacyProviders = path.join(dir, "legacy-providers.generated.ts");
      const legacyServer = path.join(dir, "legacy-server-overlays.generated.ts");
      const legacyClient = path.join(dir, "legacy-client-overlays.generated.ts");
      const languages = LANGUAGE_MODULES.map(([module]) => `Wrote ${path.join(dir, path.basename(module))}\n`).join("");
      expect(written.stdout.toString()).toBe(
        `Wrote ${catalog}\nWrote ${connection}\nWrote ${flags}\nWrote ${form}\nWrote ${strings}\nWrote ${editor}\nWrote ${queryEditor}\nWrote ${sqlText}\nWrote ${sqlWriting}\nWrote ${migrationDdl}\nWrote ${sqlGenerators}\nWrote ${claims}\nWrote ${statementLanguage}\nWrote ${legacyFacets}\nWrote ${legacyDdl}\nWrote ${legacyProviders}\nWrote ${legacyServer}\nWrote ${legacyClient}\n${languages}`,
      );
      expect(readFileSync(connection, "utf8")).toBe(readFileSync(path.join(ROOT, ENGINE_CONNECTION_MODULE), "utf8"));
      expect(readFileSync(flags, "utf8")).toBe(readFileSync(path.join(ROOT, ENGINE_CONNECTION_FLAGS_MODULE), "utf8"));
      expect(readFileSync(catalog, "utf8")).toBe(readFileSync(path.join(ROOT, ENGINE_CATALOG_MODULE), "utf8"));
      const current = run("--check", "--out", dir);
      expect(current.exitCode).toBe(0);
      const languagesCurrent = LANGUAGE_MODULES.map(
        ([module]) => `${path.join(dir, path.basename(module))} is up to date\n`,
      ).join("");
      expect(current.stdout.toString()).toBe(
        `${catalog} is up to date\n${connection} is up to date\n${flags} is up to date\n${form} is up to date\n${strings} is up to date\n${editor} is up to date\n${queryEditor} is up to date\n${sqlText} is up to date\n${sqlWriting} is up to date\n${migrationDdl} is up to date\n${sqlGenerators} is up to date\n${claims} is up to date\n${statementLanguage} is up to date\n${legacyFacets} is up to date\n${legacyDdl} is up to date\n${legacyProviders} is up to date\n${legacyServer} is up to date\n${legacyClient} is up to date\n${languagesCurrent}`,
      );

      const text = readFileSync(connection, "utf8");
      // A line no projection writes, so the check reads the module stale whichever engines it holds.
      writeFileSync(connection, `${text}// stale\n`);
      const stale = run("--check", "--out", dir);
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr.toString()).toBe(
        `${connection} is not what the engine declarations project\nrun: bun run engines:generate\n`,
      );

      writeFileSync(connection, text);
      writeFileSync(flags, readFileSync(flags, "utf8").replace("libredb: false", "libredb: true"));
      const staleFlags = run("--check", "--out", dir);
      expect(staleFlags.exitCode).toBe(1);
      expect(staleFlags.stderr.toString()).toBe(
        `${flags} is not what the engine declarations project\nrun: bun run engines:generate\n`,
      );

      rmSync(connection);
      rmSync(catalog);
      rmSync(flags);
      const missing = run("--check", "--out", dir);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr.toString()).toBe(
        `${catalog} is not what the engine declarations project\n${connection} is not what the engine declarations project\n${flags} is not what the engine declarations project\nrun: bun run engines:generate\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The generator's runs: see the 120 s note beside USAGE.
  }, 120_000);

  test("EXTERNAL_DATABASE_TYPES and isExternalDatabaseType answer the location each declaration authors", () => {
    const external = ADMITTED.filter((d) => d.location === "external").map((d) => d.id);

    expect<string[]>([...EXTERNAL_DATABASE_TYPES]).toEqual(external);
    expect<readonly string[]>(SHIPPED_DATABASE_TYPES.filter((type) => isExternalDatabaseType(type))).toEqual(external);
    expect(ADMITTED.filter((d) => d.location === "embedded").map((d) => d.id)).toEqual(["libredb"]);
    expect(isExternalDatabaseType("libredb")).toBe(false);
    // A value the catalog does not hold is no external engine, prototype keys included.
    for (const value of ["acmefoo", "constructor", "toString", "__proto__"]) {
      expect(isExternalDatabaseType(value as DatabaseType)).toBe(false);
    }
  });
});

/** The specifier the generated index imports a provider file by: `@/` and its path under src/, with no extension. */
const specifierOf = (file: string) => `@/${file.slice("src/".length, -".ts".length)}`;

/**
 * `base`, a declaration of the committed set, as planted engine `id` whose migration DDL is `migrationDdl`. The index
 * reads only `id` and `migrationDdl`, so the planted declaration is not admitted: a package's validator would refuse an
 * engine's own function name, which is what these cases plant.
 */
function plantedLegacy(id: string, migrationDdl: BundledDeclaration["migrationDdl"]): BundledDeclaration {
  return { ...planted(id), migrationDdl };
}

/** A written migration DDL naming every slot by its vocabulary name, so it names no function of its own. */
function vocabularyDdl(): Extract<BundledDeclaration["migrationDdl"], { readonly tableDdl: "written" }> {
  return {
    tableDdl: "written",
    transactionWrapper: null,
    createTable: {
      kind: "written",
      primaryKey: "createTablePrimaryKeyStandard",
      foreignKey: "createTableForeignKeyStandard",
    },
    columnDef: "columnDefStandard",
    createIndex: "createIndexStandard",
    dropIndex: "dropIndexStandard",
    addForeignKey: "addForeignKeyStandard",
    dropForeignKey: "dropForeignKeyStandard",
    addColumn: "addColumnStandard",
    dropColumn: "dropColumnStandard",
    modifyColumn: "modifyColumnStandard",
    dropTable: "dropTableStandard",
    reasons: [],
  };
}

describe("the legacy module index, projected from the declarations and the provider directory's file paths", () => {
  const FILES = providerFiles(ROOT);

  test("a legacy engine's module is found at exactly one of the three placements, and none or two are refused by name", () => {
    const nested = "src/lib/db/providers/sql/acmefoo/engine-facets.ts";
    const flat = "src/lib/db/providers/sql/acmefoo-engine-facets.ts";
    const shared = "src/lib/db/providers/sql/search/acmefoo-engine-facets.ts";
    // Near misses: another engine's name that holds the id, a module one directory deeper, a test and a declaration file.
    const decoys = [
      "src/lib/db/providers/sql/acmefoo3-engine-facets.ts",
      "src/lib/db/providers/sql/xacmefoo-engine-facets.ts",
      "src/lib/db/providers/sql/acmefoo/console/engine-facets.ts",
      "src/lib/db/providers/sql/acmefoo/engine-facets.test.ts",
      "src/lib/db/providers/sql/acmefoo-engine-facets.d.ts",
      "src/lib/db/providers/sql/acmefoo/migration-ddl.ts",
    ];
    for (const file of [nested, flat, shared]) {
      expect(legacyModuleOf("acmefoo", "engine-facets", [...decoys, file])).toEqual({
        path: file,
        specifier: specifierOf(file),
      });
    }
    expect(legacyModuleOf("acmefoo", "migration-ddl", decoys)).toEqual({
      path: "src/lib/db/providers/sql/acmefoo/migration-ddl.ts",
      specifier: "@/lib/db/providers/sql/acmefoo/migration-ddl",
    });

    expect(() => legacyModuleOf("acmefoo", "engine-facets", decoys)).toThrow(
      "acmefoo has no engine-facets module: src/lib/db/providers holds none of <family>/acmefoo/engine-facets.ts, <family>/acmefoo-engine-facets.ts and <family>/<directory>/acmefoo-engine-facets.ts.",
    );
    expect(() => legacyModuleOf("acmefoo", "engine-facets", [flat, ...decoys, nested])).toThrow(
      `acmefoo has more than one engine-facets module, ${flat} and ${nested}: keep exactly one.`,
    );
    // The listing joins with `/` on every platform, so a backslash is a listing defect, never a path to compare.
    const windows = "src\\lib\\db\\providers\\sql\\acmefoo\\engine-facets.ts";
    expect(() => legacyModuleOf("acmefoo", "engine-facets", [nested, windows])).toThrow(
      `${windows} is not a repository-relative path joined with /.`,
    );
  });

  test("the legacy module index names each legacy declaration's modules, and no package engine", () => {
    const index = projectLegacyModules(ADMITTED, FILES);
    const ids = ADMITTED.map(({ id }) => id).sort();

    expect(index.engineFacets.map(({ id }) => id)).toEqual(ids);
    for (const entry of index.engineFacets) {
      expect(FILES).toContain(entry.path);
      expect(entry.specifier).toBe(specifierOf(entry.path));
      expect(entry.exportName).toBe(`${entry.id.toUpperCase()}_ENGINE_FACETS`);
    }
    // No legacy declaration names a migration DDL module of its own since DuckDB's move into its provider package
    // (backlog PP398), so the loop below holds the engine facets alone until one does.
    const own = Object.values(index.migrationDdl).flat();
    expect(own).toEqual([]);
    for (const entry of own) {
      expect(ids).toContain(entry.id);
      expect(FILES).toContain(entry.path);
      expect(entry.specifier).toBe(specifierOf(entry.path));
    }
    // No row and no module of an engine served from a provider package, read from the packages, never typed here.
    const packages = packageEngineIds();
    expect(packages.length).toBeGreaterThan(0);
    for (const entry of [...index.engineFacets, ...own]) {
      for (const id of packages) {
        expect(entry.id).not.toBe(id);
        expect(entry.specifier.includes(id)).toBe(false);
      }
    }
  });

  test("the migration DDL index holds an engine's own function only at a slot where its declaration names the slot's own name, and every slot is present", () => {
    const files = [
      "src/lib/db/providers/sql/acmeown/engine-facets.ts",
      "src/lib/db/providers/sql/acmeown/migration-ddl.ts",
      "src/lib/db/providers/sql/acmerefused-engine-facets.ts",
      "src/lib/db/providers/sql/acmerefused-migration-ddl.ts",
      "src/lib/db/providers/sql/acmenone-engine-facets.ts",
      "src/lib/db/providers/sql/acmeddl-engine-facets.ts",
    ];
    const own = plantedLegacy("acmeown", {
      ...vocabularyDdl(),
      createTable: { kind: "written", primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKeyInside" },
      createIndex: { decline: "-- Acme: Cannot create an index." },
      // Neither the slot's own name nor a vocabulary name: no function here, and the composition refuses it by name.
      dropIndex: "dropIndexOfAcme",
      dropTable: "dropTable",
    });
    const refusedCreate = plantedLegacy("acmerefused", {
      ...vocabularyDdl(),
      createTable: { kind: "refused", createTableRefusal: "createTableRefusal" },
    });
    // A declaration naming only vocabulary names needs no migration DDL module.
    const vocabulary = plantedLegacy("acmenone", vocabularyDdl());
    const index = projectLegacyModules([refusedCreate, plantedRefusedDdl(), vocabulary, own], files);

    expect(Object.keys(index.migrationDdl)).toEqual(Object.keys(SHARED_MIGRATION_DDL_FUNCTIONS));
    const named = Object.fromEntries(
      Object.entries(index.migrationDdl).map(([slot, entries]) => [
        slot,
        entries.map(({ id, exportName, specifier }) => `${id} ${exportName} ${specifier}`),
      ]),
    );
    expect(named).toEqual({
      createTablePrimaryKey: ["acmeown ACMEOWN_CREATE_TABLE_PRIMARY_KEY @/lib/db/providers/sql/acmeown/migration-ddl"],
      createTableForeignKey: [],
      createTableRefusal: [
        "acmerefused ACMEREFUSED_CREATE_TABLE_REFUSAL @/lib/db/providers/sql/acmerefused-migration-ddl",
      ],
      columnDef: [],
      createIndex: [],
      dropIndex: [],
      addForeignKey: [],
      dropForeignKey: [],
      addColumn: [],
      dropColumn: [],
      modifyColumn: [],
      dropTable: ["acmeown ACMEOWN_DROP_TABLE @/lib/db/providers/sql/acmeown/migration-ddl"],
    });

    // A slot's own name on an engine with no migration DDL module is refused, naming the slot's path.
    const orphan = plantedLegacy("acmenone", { ...vocabularyDdl(), modifyColumn: "modifyColumn" });
    expect(() => projectLegacyModules([orphan], files)).toThrow(
      "acmenone has no migration-ddl module for migrationDdl.modifyColumn: src/lib/db/providers holds none of <family>/acmenone/migration-ddl.ts, <family>/acmenone-migration-ddl.ts and <family>/<directory>/acmenone-migration-ddl.ts.",
    );
    const orphanKey = plantedLegacy("acmenone", {
      ...vocabularyDdl(),
      createTable: {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKey",
      },
    });
    expect(() => projectLegacyModules([orphanKey], files)).toThrow(
      "acmenone has no migration-ddl module for migrationDdl.createTable.foreignKey:",
    );
  });

  test("the committed legacy module index modules are what the generator renders from the admitted declarations and the provider files", () => {
    const index = projectLegacyModules(ADMITTED, FILES);
    const facets = readFileSync(path.join(ROOT, LEGACY_ENGINE_FACETS_MODULE), "utf8");
    const ddl = readFileSync(path.join(ROOT, LEGACY_MIGRATION_DDL_MODULE), "utf8");

    expect(facets).toBe(renderLegacyEngineFacets(index));
    expect(ddl).toBe(renderLegacyMigrationDdl(index));
    for (const text of [facets, ddl]) {
      expect(text).toContain("bun run engines:generate");
      expect(text).toContain("never edit it by hand");
    }
    expect([...facets.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(["LEGACY_ENGINE_FACETS"]);
    expect([...ddl.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual([
      "LEGACY_MIGRATION_DDL_FUNCTIONS",
    ]);
    // One import line or block per module, in ascending id order.
    const imported = [...facets.matchAll(/^import \{ (\w+) \} from "([^"]+)";$/gm)].map((match) => match[2]);
    expect(imported).toEqual(index.engineFacets.map(({ specifier }) => specifier));
  });

  test("--check names a stale legacy module index module, and --write writes every projected module", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "engine-legacy-index-module-"));
    const run = (...args: string[]) =>
      Bun.spawnSync([process.execPath, SCRIPT, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    try {
      const written = run("--write", "--out", dir);
      expect(written.exitCode).toBe(0);
      for (const generated of [
        LEGACY_ENGINE_FACETS_MODULE,
        LEGACY_MIGRATION_DDL_MODULE,
        LEGACY_PROVIDERS_MODULE,
        LEGACY_SERVER_OVERLAYS_MODULE,
        LEGACY_CLIENT_OVERLAYS_MODULE,
      ]) {
        const file = path.join(dir, path.basename(generated));
        expect(written.stdout.toString()).toContain(`Wrote ${file}\n`);
        const text = readFileSync(file, "utf8");
        expect(text).toBe(readFileSync(path.join(ROOT, generated), "utf8"));

        // A row edited by hand in the generated module is named, and only that module.
        writeFileSync(file, text.replace("Object.freeze({", "Object.freeze({\n  // edited by hand"));
        const stale = run("--check", "--out", dir);
        expect(stale.exitCode).toBe(1);
        expect(stale.stderr.toString()).toBe(
          `${file} is not what the engine declarations project\nrun: bun run engines:generate\n`,
        );

        rmSync(file);
        const missing = run("--check", "--out", dir);
        expect(missing.exitCode).toBe(1);
        expect(missing.stderr.toString()).toBe(
          `${file} is not what the engine declarations project\nrun: bun run engines:generate\n`,
        );

        expect(run("--write", "--out", dir).exitCode).toBe(0);
        expect(readFileSync(file, "utf8")).toBe(text);
      }
      expect(run("--check", "--out", dir).exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The generator's runs: see the 120 s note beside USAGE.
  }, 120_000);

  test("deleting a legacy engine's declaration and its modules and rerunning the catalog generator leaves the engine facets and migration DDL tables loading over the remaining engines, and the legacy adapter's open loading unedited, with no hand-written file changed", () => {
    // The subject is chosen by shape among the stand-ins that stay legacy until the last moves: the first of them naming
    // a migration DDL function of its own. An engine still moving into its provider package may yet be named by a
    // hand-written core module its move deletes, so it is never the subject. Once no stand-in names one, the first
    // engine of the facets index stands in, and the case then holds the facets table alone; it leaves with the index
    // when the last legacy engine moves. The paste order hand-written in src/lib/db/connection-string/index.ts names
    // postgres, mysql, oracle and db2, so none of them is the subject either.
    const index = projectLegacyModules(ADMITTED, FILES);
    const ownIds = new Set(Object.values(index.migrationDdl).flatMap((entries) => entries.map(({ id }) => id)));
    const subject =
      ["libredb"].find((id) => ownIds.has(id)) ?? index.engineFacets.find(({ id }) => id === "libredb")?.id;
    if (subject === undefined) throw new Error("the legacy module index holds no engine");
    const modules = [...index.engineFacets, ...Object.values(index.migrationDdl).flat()]
      .filter(({ id }) => id === subject)
      .map(({ path: file }) => file);
    // The subject's provider entry module leaves with it, unless another engine's entry is the same file: a directory
    // serving two engines is deleted by the move of its last engine.
    const providers = projectLegacyProviders(ADMITTED, FILES);
    const entry = providers.find(({ id }) => id === subject);
    if (entry === undefined) throw new Error(`the legacy provider index holds no row of ${subject}`);
    const sharedEntry = providers.some(({ id, path: file }) => id !== subject && file === entry.path);
    const copy = generatingCopy();
    try {
      rmSync(path.join(copy.root, ENGINE_DECLARATIONS_DIRECTORY, `${subject}.json`));
      for (const file of new Set([...modules, ...(sharedEntry ? [] : [entry.path])]))
        rmSync(path.join(copy.root, file));
      // A switch deletes the modules of a statement language only its engine requests too, as MongoDB's did.
      const language = admitted(subject).agent.statementLanguage;
      const shared = ADMITTED.some(({ id, agent }) => id !== subject && agent.statementLanguage === language);
      const languageDirectory = path.join(copy.root, "src/lib/agent/languages", language ?? "");
      if (language !== null && !shared && existsSync(languageDirectory)) {
        rmSync(languageDirectory, { recursive: true });
      }
      // A switch also deletes the engine's legacy row from the grant register. The copy's node_modules junction resolves
      // `@libredb/grant-register` to the repository's own package, whose register still holds the row and refuses it
      // once the engine has left, so the copy's tsconfig maps the package to the copy's own source, which bun reads
      // before node_modules.
      const register = path.join(copy.root, "packages/grant-register/src/register.json");
      const rows = JSON.parse(readFileSync(register, "utf8")) as { legacy?: string; engine: string }[];
      writeFileSync(
        register,
        `${JSON.stringify(
          rows.filter((row) => !(row.legacy !== undefined && row.engine === subject)),
          null,
          2,
        )}\n`,
      );
      const tsconfigFile = path.join(copy.root, "tsconfig.json");
      const tsconfig = JSON.parse(readFileSync(tsconfigFile, "utf8"));
      tsconfig.compilerOptions.paths["@libredb/grant-register"] = ["./packages/grant-register/src/index.ts"];
      writeFileSync(tsconfigFile, JSON.stringify(tsconfig, null, 2));
      const generated = Bun.spawnSync([process.execPath, "scripts/generate-engine-catalog.ts", "--write"], {
        cwd: copy.root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(generated.stderr.toString()).toBe("");
      expect(generated.exitCode).toBe(0);

      // A child process loads both tables from the copy; its output is parsed as JSON, so a CRLF line end on Windows
      // changes nothing, and the case relies on no file mode or link target but the copy's node_modules junction.
      writeFileSync(
        path.join(copy.root, "probe.ts"),
        [
          'import { ENGINE_FACETS } from "@/lib/db/engine-facets";',
          'import { MIGRATION_DDL, MIGRATION_DDL_FUNCTIONS } from "@/lib/db/migration-ddl";',
          'import { LEGACY_PROVIDERS } from "@/lib/db/engine-catalog/legacy-providers.generated";',
          'import { openLegacyEngine } from "@/lib/provider-host/legacy-adapter/open";',
          'const own = Object.entries(MIGRATION_DDL_FUNCTIONS).filter(([kind]) => kind !== "shared");',
          "const providers = Object.keys(LEGACY_PROVIDERS) as (keyof typeof LEGACY_PROVIDERS)[];",
          "const [first] = providers;",
          "console.log(JSON.stringify({",
          "  facets: Object.keys(ENGINE_FACETS),",
          "  ddl: Object.keys(MIGRATION_DDL),",
          "  own: [...new Set(own.flatMap(([, table]) => Object.keys(table)))],",
          "  open: typeof openLegacyEngine,",
          "  providers,",
          "  build: first === undefined ? null : typeof (await LEGACY_PROVIDERS[first]()),",
          "}));",
          "",
        ].join("\n"),
      );
      const probe = Bun.spawnSync([process.execPath, "probe.ts"], {
        cwd: copy.root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(probe.stderr.toString()).toBe("");
      expect(probe.exitCode).toBe(0);
      const loaded = JSON.parse(probe.stdout.toString()) as {
        facets: string[];
        ddl: string[];
        own: string[];
        open: string;
        providers: string[];
        build: string | null;
      };
      const remaining = ADMITTED.map(({ id }) => id)
        .filter((id) => id !== subject)
        .sort();
      expect(loaded.facets).toEqual(remaining);
      expect(loaded.ddl).toEqual(remaining);
      expect(loaded.own).not.toContain(subject);
      expect(loaded.open).toBe("function");
      expect(loaded.providers).toEqual(remaining);
      // The subject is LibreDB, the last legacy engine left since PostgreSQL's and DuckDB's moves into their provider
      // packages (#3177), so the index loads with no provider to build (backlog PP398).
      expect(remaining).toEqual([]);
      expect(loaded.build).toBeNull();
      const regenerated = readFileSync(path.join(copy.root, LEGACY_PROVIDERS_MODULE), "utf8");
      expect(regenerated.includes(`"${entry.specifier}"`)).toBe(sharedEntry);
      for (const file of [
        "src/lib/db/engine-facets/index.ts",
        "src/lib/db/migration-ddl/index.ts",
        "src/lib/provider-host/legacy-adapter/open.ts",
      ]) {
        expect(readFileSync(path.join(copy.root, file), "utf8")).toBe(readFileSync(path.join(ROOT, file), "utf8"));
      }
    } finally {
      copy.remove();
    }
    // Copying the sources, one generator run and one child load take a few seconds; well inside ten times that.
  }, 60000);
});

describe("the legacy provider index, projected from the declarations and the provider directory's file paths", () => {
  const FILES = providerFiles(ROOT);

  test("a legacy engine's provider entry module is found at exactly one of its three placements, and none or two are refused by name", () => {
    const flat = "src/lib/db/providers/sql/acmefoo.ts";
    const nested = "src/lib/db/providers/sql/acmefoo/index.ts";
    const shared = "src/lib/db/providers/sql/acmeduo/index.ts";
    const sharedFacets = "src/lib/db/providers/sql/acmeduo/acmefoo-engine-facets.ts";
    // Near misses: another engine's name that holds the id, a test, a module one directory deeper, a directory that
    // holds no facets module of the engine, and one that holds another engine's facets module whose name holds the id.
    const decoys = [
      "src/lib/db/providers/sql/acmefoo3.ts",
      "src/lib/db/providers/sql/xacmefoo.ts",
      "src/lib/db/providers/sql/acmefoo.test.ts",
      "src/lib/db/providers/sql/acmefoo/console/index.ts",
      "src/lib/db/providers/sql/acmefoo/index.test.ts",
      "src/lib/db/providers/sql/acmetrio/index.ts",
      "src/lib/db/providers/sql/acmetrio/acmefoo3-engine-facets.ts",
    ];
    for (const files of [[flat], [nested], [shared, sharedFacets]]) {
      const [entry] = files as [string];
      expect(legacyProviderModuleOf("acmefoo", [...decoys, ...files])).toEqual({
        path: entry,
        specifier: specifierOf(entry),
      });
    }
    // A directory named after the engine that also holds its prefixed facets module is found once, by two shapes.
    const named = "src/lib/db/providers/timeseries/acmefoo/index.ts";
    expect(
      legacyProviderModuleOf("acmefoo", [
        ...decoys,
        named,
        "src/lib/db/providers/timeseries/acmefoo/acmefoo-engine-facets.ts",
      ]),
    ).toEqual({ path: named, specifier: "@/lib/db/providers/timeseries/acmefoo/index" });

    expect(() => legacyProviderModuleOf("acmefoo", decoys)).toThrow(
      "acmefoo has no provider entry module: src/lib/db/providers holds none of <family>/acmefoo.ts, <family>/acmefoo/index.ts and <family>/<directory>/index.ts beside <family>/<directory>/acmefoo-engine-facets.ts.",
    );
    expect(() => legacyProviderModuleOf("acmefoo", [nested, ...decoys, flat])).toThrow(
      `acmefoo has more than one provider entry module, ${flat} and ${nested}: keep exactly one.`,
    );
    // The listing joins with `/` on every platform, so a backslash is a listing defect, never a path to compare.
    const windows = "src\\lib\\db\\providers\\sql\\acmefoo.ts";
    expect(() => legacyProviderModuleOf("acmefoo", [flat, windows])).toThrow(
      `${windows} is not a repository-relative path joined with /.`,
    );
  });

  test("the legacy provider index names each legacy declaration's entry module in ascending id order, with its build export, and no package engine", () => {
    const rows = projectLegacyProviders(ADMITTED, FILES);
    expect(rows.map(({ id }) => id)).toEqual(ADMITTED.map(({ id }) => id).sort());
    for (const row of rows) {
      expect(FILES).toContain(row.path);
      expect(row.specifier).toBe(specifierOf(row.path));
      expect(row.exportName).toBe(`${row.id.toUpperCase()}_LEGACY_PROVIDER`);
    }
    // No row and no module of an engine served from a provider package, read from the packages, never typed here.
    const packages = packageEngineIds();
    expect(packages.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const id of packages) {
        expect(row.id).not.toBe(id);
        expect(row.specifier.includes(id)).toBe(false);
      }
    }

    const files = ["src/lib/db/providers/sql/acmefoo.ts", "src/lib/db/providers/vector/acmebar/index.ts"];
    expect(projectLegacyProviders([planted("acmefoo"), planted("acmebar")], files)).toEqual([
      {
        id: "acmebar",
        path: "src/lib/db/providers/vector/acmebar/index.ts",
        specifier: "@/lib/db/providers/vector/acmebar/index",
        exportName: "ACMEBAR_LEGACY_PROVIDER",
      },
      {
        id: "acmefoo",
        path: "src/lib/db/providers/sql/acmefoo.ts",
        specifier: "@/lib/db/providers/sql/acmefoo",
        exportName: "ACMEFOO_LEGACY_PROVIDER",
      },
    ]);
  });

  test("each legacy engine's entry module is its triad's code: the file, or the index of its directory", () => {
    for (const { id, path: file } of projectLegacyProviders(ADMITTED, FILES)) {
      const code = path
        .relative(ROOT, providerTriad(ROOT, id as DatabaseType).code)
        .split(path.sep)
        .join("/");
      expect(file).toBe(code.endsWith(".ts") ? code : `${code}/index.ts`);
    }
  });

  test("the committed legacy provider index module is what the generator renders from the admitted declarations and the provider files", () => {
    const rows = projectLegacyProviders(ADMITTED, FILES);
    const text = readFileSync(path.join(ROOT, LEGACY_PROVIDERS_MODULE), "utf8");

    expect(text).toBe(renderLegacyProviders(rows));
    expect(text).toContain("bun run engines:generate");
    expect(text).toContain("never edit it by hand");
    expect([...text.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(["LEGACY_PROVIDERS"]);
    // Two type imports and no import by value: every provider module is loaded by its row's thunk, on demand.
    expect([...text.matchAll(/^import .*$/gm)].map((match) => match[0])).toEqual([
      'import type { LegacyProviderBuild } from "@/lib/db/types";',
      'import type { BundledEngineId } from "./catalog.generated";',
    ]);
    // Each row's thunk names its module by one literal specifier, which every build output traces into a chunk.
    expect([...text.matchAll(/import\("([^"]+)"\)/g)].map((match) => match[1])).toEqual(
      rows.map(({ specifier }) => specifier),
    );
  });

  test("the legacy provider index lays out a row as the formatter does: one line, the import on its own line, or the then callback on its own line", () => {
    const rows = ["acmefoo", "acmemiddlename", "acmeverylongenginename"].map((id) => ({
      id,
      path: `src/lib/db/providers/sql/${id}.ts`,
      specifier: `@/lib/db/providers/sql/${id}`,
      exportName: `${id.toUpperCase()}_LEGACY_PROVIDER`,
    }));
    const text = renderLegacyProviders(rows);
    expect(text.slice(text.indexOf("export const"))).toBe(
      [
        "export const LEGACY_PROVIDERS: Readonly<Record<BundledEngineId, () => Promise<LegacyProviderBuild>>> = Object.freeze({",
        '  acmefoo: () => import("@/lib/db/providers/sql/acmefoo").then((loaded) => loaded.ACMEFOO_LEGACY_PROVIDER),',
        "  acmemiddlename: () =>",
        '    import("@/lib/db/providers/sql/acmemiddlename").then((loaded) => loaded.ACMEMIDDLENAME_LEGACY_PROVIDER),',
        "  acmeverylongenginename: () =>",
        '    import("@/lib/db/providers/sql/acmeverylongenginename").then(',
        "      (loaded) => loaded.ACMEVERYLONGENGINENAME_LEGACY_PROVIDER,",
        "    ),",
        "});",
        "",
      ].join("\n"),
    );
    for (const line of text.slice(text.indexOf("export const")).split("\n"))
      expect(line.length).toBeLessThanOrEqual(120);
  });
});

/** `base` as planted engine `id` whose agent overlay is `overlay`: the agent index reads only `id` and `agent.overlay`. */
function plantedAgent(id: string, overlay: BundledDeclaration["agent"]["overlay"]): BundledDeclaration {
  const base = planted(id);
  return { ...base, agent: { ...base.agent, overlay } };
}

describe("the legacy agent overlay index, projected from the declarations and the agent languages' file paths", () => {
  const FILES = agentLanguageFiles(ROOT);

  test("a legacy engine's agent overlay module is found at its one placement, none is no agent leg, and two are refused by name", () => {
    const leg = "src/lib/agent/languages/acmeql/engines/acmefoo.ts";
    // Near misses: another engine's name that holds the id, a helper beside a leg, a test, a module outside a
    // language's engines directory, one a directory deeper, and one in the registries' own directory.
    const decoys = [
      "src/lib/agent/languages/acmeql/engines/acmefoo3.ts",
      "src/lib/agent/languages/acmeql/engines/acmefoo-ddl.ts",
      "src/lib/agent/languages/acmeql/engines/acmefoo.test.ts",
      "src/lib/agent/languages/acmeql/acmefoo.ts",
      "src/lib/agent/languages/acmeql/engines/nested/acmefoo.ts",
      "src/lib/agent/languages/engines/acmefoo.ts",
    ];

    expect(agentOverlayModuleOf("acmefoo", [...decoys, leg])).toEqual({
      path: leg,
      specifier: "@/lib/agent/languages/acmeql/engines/acmefoo",
      language: "acmeql",
    });
    expect(agentOverlayModuleOf("acmefoo", decoys)).toBeNull();
    const other = "src/lib/agent/languages/acmesql/engines/acmefoo.ts";
    expect(() => agentOverlayModuleOf("acmefoo", [other, ...decoys, leg])).toThrow(
      `acmefoo has more than one agent overlay module, ${leg} and ${other}: keep exactly one.`,
    );
    // The listing joins with `/` on every platform, so a backslash is a listing defect, never a path to compare.
    const windows = "src\\lib\\agent\\languages\\acmeql\\engines\\acmefoo.ts";
    expect(() => agentOverlayModuleOf("acmefoo", [leg, windows])).toThrow(
      `${windows} is not a repository-relative path joined with /.`,
    );
  });

  test("the agent overlay index names each legacy declaration with an agent leg in ascending id order, with its server overlay export and its client row projected from its declared dialect", () => {
    // The planted SQL engine's dialect, with a catalog capture: no committed declaration states a dialect since
    // PostgreSQL's moved into its provider package (#3177).
    const planted = plantedSqlAgent(null, "A planted limit note.", { kinds: ["columns"], kindWords: [] }).overlay as {
      readonly dialect: NonNullable<NonNullable<BundledDeclaration["agent"]["overlay"]>["dialect"]>;
    };
    const files = [
      "src/lib/agent/languages/acmeql/engines/acmezed.ts",
      "src/lib/agent/languages/sql/engines/acmealpha.ts",
      "src/lib/agent/languages/sql/engines/acmealpha-ddl.ts",
    ];
    const zed = plantedAgent("acmezed", { dialect: null, grounding: null });
    const alpha = plantedAgent("acmealpha", { dialect: { ...planted.dialect, planEstimate: null }, grounding: null });
    // An engine with no agent leg and no overlay has no row.
    const none = plantedAgent("acmenone", null);
    const index = projectLegacyAgentOverlays([zed, none, alpha], files);

    expect(index.server.map(({ id, exportName, specifier }) => `${id} ${exportName} ${specifier}`)).toEqual([
      "acmealpha ACMEALPHA_SERVER_OVERLAY @/lib/agent/languages/sql/engines/acmealpha",
      "acmezed ACMEZED_SERVER_OVERLAY @/lib/agent/languages/acmeql/engines/acmezed",
    ]);
    expect(index.client).toEqual([
      {
        id: "acmealpha",
        family: "sql",
        dialect: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "supported" },
      },
      { id: "acmezed", family: "acmeql", dialect: null },
    ]);
    expect(projectLegacyAgentOverlays([alpha, none, zed], [...files].reverse())).toEqual(index);
    const rendered = renderLegacyClientOverlays(index);
    expect(rendered).toContain(
      '      dialect: Object.freeze({ catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "supported" }),',
    );
    expect(rendered).toContain('  acmezed: Object.freeze({ family: "acmeql", overlay: Object.freeze({}) }),');
    expect(renderLegacyServerOverlays(index)).toContain("  acmezed: Object.freeze({ ...ACMEZED_SERVER_OVERLAY }),");

    // A leg found for a declaration that states no agent overlay is refused, naming the engine and the leg.
    expect(() =>
      projectLegacyAgentOverlays([none], [...files, "src/lib/agent/languages/acmeql/engines/acmenone.ts"]),
    ).toThrow(
      "acmenone states agent.overlay as null, so src/lib/agent/languages/acmeql/engines/acmenone.ts has no place: an engine that speaks no statement language keeps no agent leg.",
    );
  });

  test("the agent overlay index names every bundled engine whose triad has an agent leg, and no package engine", () => {
    const index = projectLegacyAgentOverlays(ADMITTED, FILES);
    // The oracle is the provider triad's own reading of the agent leg (tests/helpers/provider-layout.ts).
    const legs = ADMITTED.map(({ id }) => ({ id, agent: providerTriad(ROOT, id as DatabaseType).agent }))
      .filter(({ agent }) => agent !== null)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    expect(legs.length).toBeGreaterThan(0);
    expect(index.server.map(({ id }) => id)).toEqual(legs.map(({ id }) => id));
    expect(index.client.map(({ id }) => id)).toEqual(legs.map(({ id }) => id));
    for (const [position, entry] of index.server.entries()) {
      expect(path.join(ROOT, ...entry.path.split("/"))).toBe(legs[position]?.agent?.overlay as string);
      expect(entry.specifier).toBe(specifierOf(entry.path));
      expect(entry.exportName).toBe(`${entry.id.toUpperCase()}_SERVER_OVERLAY`);
      expect(index.client[position]?.family).toBe(entry.path.split("/")[4]);
    }
    const packages = packageEngineIds();
    expect(packages.length).toBeGreaterThan(0);
    for (const id of packages) {
      expect(index.server.map((entry) => entry.id)).not.toContain(id);
    }
  });

  test("the committed legacy agent overlay modules are what the generator renders from the admitted declarations and the agent languages' files", () => {
    const index = projectLegacyAgentOverlays(ADMITTED, FILES);
    const server = readFileSync(path.join(ROOT, LEGACY_SERVER_OVERLAYS_MODULE), "utf8");
    const client = readFileSync(path.join(ROOT, LEGACY_CLIENT_OVERLAYS_MODULE), "utf8");

    expect(server).toBe(renderLegacyServerOverlays(index));
    expect(client).toBe(renderLegacyClientOverlays(index));
    for (const text of [server, client]) {
      expect(text).toContain("bun run engines:generate");
      expect(text).toContain("never edit it by hand");
    }
    expect([...server.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(["LEGACY_SERVER_OVERLAYS"]);
    expect([...client.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(["LEGACY_CLIENT_OVERLAYS"]);
  });

  test("deleting a legacy engine's declaration, its modules and its agent leg and rerunning the catalog generator leaves the agent registries unedited, their generated modules loading over the remaining engines", () => {
    // The subject is chosen by shape, never by name: the first engine whose client row states a dialect. Once none
    // states one, the first engine of the server index stands in; the case leaves with the index when the last legacy
    // engine moves.
    const index = projectLegacyAgentOverlays(ADMITTED, FILES);
    const subject = index.client.find(({ dialect }) => dialect !== null)?.id ?? index.server[0]?.id;
    if (subject === undefined) throw new Error("the legacy agent overlay index holds no engine");
    const leg = index.server.find(({ id }) => id === subject)?.path as string;
    const modules = projectLegacyModules(ADMITTED, providerFiles(ROOT));
    const providerModules = [...modules.engineFacets, ...Object.values(modules.migrationDdl).flat()]
      .filter(({ id }) => id === subject)
      .map(({ path: file }) => file);
    const registries = ["src/lib/agent/languages/engines/server.ts", "src/lib/agent/languages/engines/client.ts"];
    const copy = generatingCopy();
    try {
      rmSync(path.join(copy.root, ENGINE_DECLARATIONS_DIRECTORY, `${subject}.json`));
      for (const file of new Set([...providerModules, leg])) rmSync(path.join(copy.root, file));
      // A switch deletes the modules of a statement language only its engine requests too, as MongoDB's did: LibreDB's
      // language is its own, and it is the subject since PostgreSQL's and DuckDB's moves (#3177).
      const language = admitted(subject).agent.statementLanguage;
      const shared = ADMITTED.some(({ id, agent }) => id !== subject && agent.statementLanguage === language);
      const languageDirectory = path.join(copy.root, "src/lib/agent/languages", language ?? "");
      if (language !== null && !shared && existsSync(languageDirectory)) {
        rmSync(languageDirectory, { recursive: true });
      }
      const generated = Bun.spawnSync([process.execPath, "scripts/generate-engine-catalog.ts", "--write"], {
        cwd: copy.root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(generated.stderr.toString()).toBe("");
      expect(generated.exitCode).toBe(0);
      for (const file of registries) {
        expect(readFileSync(path.join(copy.root, file), "utf8")).toBe(readFileSync(path.join(ROOT, file), "utf8"));
      }

      // A child process loads both generated modules from the copy; they import legs and types only. Its output is
      // parsed as JSON, so a CRLF line end on Windows changes nothing, and the case relies on no file mode or link
      // target but the copy's node_modules junction.
      writeFileSync(
        path.join(copy.root, "probe.ts"),
        [
          'import { LEGACY_CLIENT_OVERLAYS } from "@/lib/agent/languages/engines/legacy-client-overlays.generated";',
          'import { LEGACY_SERVER_OVERLAYS } from "@/lib/agent/languages/engines/legacy-server-overlays.generated";',
          "console.log(JSON.stringify({",
          "  server: Object.keys(LEGACY_SERVER_OVERLAYS),",
          "  client: Object.keys(LEGACY_CLIENT_OVERLAYS),",
          "}));",
          "",
        ].join("\n"),
      );
      const probe = Bun.spawnSync([process.execPath, "probe.ts"], {
        cwd: copy.root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(probe.stderr.toString()).toBe("");
      expect(probe.exitCode).toBe(0);
      const loaded = JSON.parse(probe.stdout.toString()) as { server: string[]; client: string[] };
      const remaining = index.server.map(({ id }) => id).filter((id) => id !== subject);
      expect(loaded.server).toEqual(remaining);
      expect(loaded.client).toEqual(remaining);
      const specifier = index.server.find(({ id }) => id === subject)?.specifier as string;
      for (const generatedModule of [LEGACY_SERVER_OVERLAYS_MODULE, LEGACY_CLIENT_OVERLAYS_MODULE]) {
        expect(readFileSync(path.join(copy.root, generatedModule), "utf8")).not.toContain(specifier);
      }
    } finally {
      copy.remove();
    }
    // Copying the sources, one generator run and one child load take a few seconds; well inside ten times that.
  }, 60000);
});

/** A declaration as the language index reads it: engine `id` requesting `statementLanguage`, data stated or not. */
function languageRequest(
  id: string,
  statementLanguage: string | null,
  statementLanguageData: unknown = null,
): LegacyLanguageDeclaration {
  return { id, agent: { statementLanguage } as LegacyLanguageDeclaration["agent"], statementLanguageData };
}

/** The five generated modules of the language index, each with its renderer. */
const LANGUAGE_MODULES = [
  [LEGACY_LANGUAGE_FAMILIES_MODULE, renderLegacyLanguageFamilies, null],
  [LEGACY_LANGUAGE_CLIENT_PACKS_MODULE, renderLegacyLanguageClientPacks, "LEGACY_LANGUAGE_CLIENT_PACKS"],
  [LEGACY_LANGUAGE_SERVER_PACKS_MODULE, renderLegacyLanguageServerPacks, "LEGACY_LANGUAGE_SERVER_PACKS"],
  [LEGACY_LANGUAGE_MCP_FACETS_MODULE, renderLegacyLanguageMcpFacets, "LEGACY_LANGUAGE_MCP_FACETS"],
  [LEGACY_LANGUAGE_EXECUTIONS_MODULE, renderLegacyLanguageExecutions, "LEGACY_LANGUAGE_EXECUTIONS"],
] as const;

describe("the legacy language index, projected from the declarations and the agent languages' file paths", () => {
  const FILES = agentLanguageFiles(ROOT);

  test("a module language's modules are found at their placements, a missing client or server module and an orphan language directory are refused by name, and a missing mcp, execution or family module gives its stated default", () => {
    const dir = AGENT_LANGUAGES_DIRECTORY;
    const zed = [`${dir}/acmezed/client.ts`, `${dir}/acmezed/server.ts`];
    const alpha = [
      `${dir}/acmealpha/client.ts`,
      `${dir}/acmealpha/server.ts`,
      `${dir}/acmealpha/mcp.ts`,
      `${dir}/acmealpha/execution.ts`,
      `${dir}/acmealpha/family.ts`,
    ];
    // Near misses: a module one directory deeper, a test beside a module, a file at the registries' level, and the
    // registries' own directories, which hold no module language.
    const decoys = [
      `${dir}/acmezed/engines/mcp.ts`,
      `${dir}/acmezed/execution.test.ts`,
      `${dir}/client.ts`,
      `${dir}/engines/client.ts`,
      `${dir}/sql/client.ts`,
    ];
    const declarations = [
      languageRequest("acmeengine2", "acmezed"),
      languageRequest("acmeengine1", "acmealpha"),
      languageRequest("acmeengine3", "acmezed"),
      languageRequest("acmesqlengine", "sql"),
      languageRequest("acmenone", null),
      // A language stated as data has no module, and no row.
      languageRequest("acmedata", "acmedeclared", { name: "acmedeclared" }),
    ];
    const index = projectLegacyLanguages(declarations, [...zed, ...decoys, ...alpha]);

    expect(index.languages.map(({ id }) => id)).toEqual(["acmealpha", "acmezed"]);
    expect(index.languages[0]).toEqual({
      id: "acmealpha",
      client: {
        id: "acmealpha",
        path: `${dir}/acmealpha/client.ts`,
        specifier: "@/lib/agent/languages/acmealpha/client",
        exportName: "ACMEALPHA_CLIENT_PACK",
      },
      server: {
        id: "acmealpha",
        path: `${dir}/acmealpha/server.ts`,
        specifier: "@/lib/agent/languages/acmealpha/server",
        exportName: "ACMEALPHA_SERVER_PACK",
      },
      mcp: {
        id: "acmealpha",
        path: `${dir}/acmealpha/mcp.ts`,
        specifier: "@/lib/agent/languages/acmealpha/mcp",
        exportName: "ACMEALPHA_MCP_FACET",
      },
      execution: {
        id: "acmealpha",
        path: `${dir}/acmealpha/execution.ts`,
        specifier: "@/lib/agent/languages/acmealpha/execution",
        exportName: "ACMEALPHA_EXECUTION",
      },
      family: {
        path: `${dir}/acmealpha/family.ts`,
        specifier: "@/lib/agent/languages/acmealpha/family",
        typeName: "AcmealphaFamily",
      },
    });
    expect(index.languages[1]).toMatchObject({ id: "acmezed", mcp: null, execution: null, family: null });
    expect(projectLegacyLanguages([...declarations].reverse(), [...alpha, ...decoys, ...zed].reverse())).toEqual(index);

    // Each default as rendered: no MCP tool, the shared execution with no tool, and the one-read family.
    expect(renderLegacyLanguageMcpFacets(index)).toContain("  acmezed: null,");
    expect(renderLegacyLanguageExecutions(index)).toContain("  acmezed: NO_TOOL_EXECUTION,");
    expect(renderLegacyLanguageFamilies(index)).toContain('  readonly acmezed: ModuleLanguageFamily<"acmezed">;');
    expect(renderLegacyLanguageFamilies(index)).toContain("  readonly acmealpha: AcmealphaFamily;");

    for (const required of ["client", "server"]) {
      const missing = zed.filter((file) => !file.endsWith(`/${required}.ts`));
      expect(() => projectLegacyLanguages(declarations, [...missing, ...alpha])).toThrow(
        `acmezed is requested by acmeengine2, acmeengine3 but ${dir} holds no acmezed/${required}.ts.`,
      );
    }
    expect(() => projectLegacyLanguages(declarations, [...zed, ...alpha, `${dir}/acmeorphan/client.ts`])).toThrow(
      `${dir}/acmeorphan holds a module language no legacy declaration requests.`,
    );
    // The listing joins with `/` on every platform, so a backslash is a listing defect, never a path to compare.
    const windows = "src\\lib\\agent\\languages\\acmezed\\client.ts";
    expect(() => projectLegacyLanguages(declarations, [...zed, ...alpha, windows])).toThrow(
      `${windows} is not a repository-relative path joined with /.`,
    );
  });

  test("the committed legacy language registry modules are what the generator renders from the admitted declarations and the agent languages' files", () => {
    const index = projectLegacyLanguages(ADMITTED, FILES);
    expect(index.languages.length).toBeGreaterThan(0);
    for (const [generated, render, exported] of LANGUAGE_MODULES) {
      const text = readFileSync(path.join(ROOT, generated), "utf8");
      expect({ generated, text }).toEqual({ generated, text: render(index) });
      expect(text).toContain("bun run engines:generate");
      expect(text).toContain("never edit it by hand");
      expect([...text.matchAll(/^export const (\w+)/gm)].map((match) => match[1])).toEqual(
        exported === null ? [] : [exported],
      );
      // Within the formatter's width past the generated header, which every generated module shares.
      for (const line of text.split("\n").filter((row) => !row.startsWith("// ")))
        expect(line.length).toBeLessThanOrEqual(120);
    }
  });

  test("--check names a stale legacy language registry module", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "engine-legacy-language-module-"));
    const run = (...args: string[]) =>
      Bun.spawnSync([process.execPath, SCRIPT, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    try {
      const written = run("--write", "--out", dir);
      expect(written.exitCode).toBe(0);
      for (const [generated] of LANGUAGE_MODULES) {
        const file = path.join(dir, path.basename(generated));
        expect(written.stdout.toString()).toContain(`Wrote ${file}\n`);
        expect(readFileSync(file, "utf8")).toBe(readFileSync(path.join(ROOT, generated), "utf8"));
      }
      // A row edited by hand in one generated module is named, and only that module.
      const file = path.join(dir, path.basename(LEGACY_LANGUAGE_CLIENT_PACKS_MODULE));
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace("Object.freeze({", "Object.freeze({\n  // edited by hand"));
      const stale = run("--check", "--out", dir);
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr.toString()).toBe(
        `${file} is not what the engine declarations project\nrun: bun run engines:generate\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The generator's runs: see the 120 s note beside USAGE.
  }, 120_000);

  test("deleting a module language's modules and its declaration's statement language and rerunning the catalog generator leaves the language registries unedited, their generated modules loading over the remaining languages", () => {
    // The subject is chosen by shape, never by name: the first language of the index whose modules only the generated
    // modules import. A language a hand-written module also imports (kubectl's and mongo's refusal rows, verifiers and
    // destructive vocabularies) is not one, since deleting it would break that module; Firestore's move took the
    // first language that was. Its directory goes, with its engines' agent legs, and each declaration requesting it
    // states no statement language and no overlay.
    const index = projectLegacyLanguages(ADMITTED, FILES);
    const subject = index.languages.map(({ id }) => id).find((id) => handWrittenImporters(id).length === 0);
    if (subject === undefined) throw new Error("every legacy language's modules are imported by a hand-written module");
    const requesting = ADMITTED.filter(({ agent }) => agent.statementLanguage === subject).map(({ id }) => id);
    expect(requesting.length).toBeGreaterThan(0);
    const registries = [
      "src/lib/agent/languages/client.ts",
      "src/lib/agent/languages/index.ts",
      "src/lib/agent/languages/mcp.ts",
      "src/lib/agent/languages/pack.ts",
      "src/lib/agent/languages/server.ts",
      "src/lib/agent/agent-manifest.ts",
      "src/components/agent/ConsentCard.tsx",
    ];
    const copy = generatingCopy();
    try {
      rmSync(path.join(copy.root, AGENT_LANGUAGES_DIRECTORY, subject), { recursive: true });
      for (const id of requesting) {
        const file = path.join(copy.root, ENGINE_DECLARATIONS_DIRECTORY, `${id}.json`);
        const declaration = JSON.parse(readFileSync(file, "utf8"));
        declaration.agent = { ...declaration.agent, statementLanguage: null, overlay: null };
        writeFileSync(file, `${JSON.stringify(declaration, null, 2)}\n`);
      }
      const generated = Bun.spawnSync([process.execPath, "scripts/generate-engine-catalog.ts", "--write"], {
        cwd: copy.root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(generated.stderr.toString()).toBe("");
      expect(generated.exitCode).toBe(0);
      for (const file of registries) {
        expect(readFileSync(path.join(copy.root, file), "utf8")).toBe(readFileSync(path.join(ROOT, file), "utf8"));
      }

      // A child process loads the four value modules from the copy. Its output is parsed as JSON, so a CRLF line end
      // on Windows changes nothing, and the case relies on no file mode or link target but the copy's node_modules
      // junction.
      writeFileSync(
        path.join(copy.root, "probe.ts"),
        [
          'import { LEGACY_LANGUAGE_CLIENT_PACKS } from "@/lib/agent/languages/engines/legacy-language-client-packs.generated";',
          'import { LEGACY_LANGUAGE_EXECUTIONS } from "@/lib/agent/languages/engines/legacy-language-executions.generated";',
          'import { LEGACY_LANGUAGE_MCP_FACETS } from "@/lib/agent/languages/engines/legacy-language-mcp-facets.generated";',
          'import { LEGACY_LANGUAGE_SERVER_PACKS } from "@/lib/agent/languages/engines/legacy-language-server-packs.generated";',
          "console.log(JSON.stringify({",
          "  client: Object.keys(LEGACY_LANGUAGE_CLIENT_PACKS),",
          "  server: Object.keys(LEGACY_LANGUAGE_SERVER_PACKS),",
          "  mcp: Object.keys(LEGACY_LANGUAGE_MCP_FACETS),",
          "  execution: Object.keys(LEGACY_LANGUAGE_EXECUTIONS),",
          "}));",
          "",
        ].join("\n"),
      );
      const probe = Bun.spawnSync([process.execPath, "probe.ts"], {
        cwd: copy.root,
        env: { ...process.env, SEED_CONFIG_PATH: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(probe.stderr.toString()).toBe("");
      expect(probe.exitCode).toBe(0);
      const remaining = index.languages.map(({ id }) => id).filter((id) => id !== subject);
      expect(JSON.parse(probe.stdout.toString())).toEqual({
        client: remaining,
        server: remaining,
        mcp: remaining,
        execution: remaining,
      });
      for (const [generatedModule] of LANGUAGE_MODULES) {
        expect(readFileSync(path.join(copy.root, generatedModule), "utf8")).not.toContain(`/${subject}/`);
      }
    } finally {
      copy.remove();
    }
    // Copying the sources, one generator run and one child load take a few seconds; well inside ten times that.
  }, 60000);
});
