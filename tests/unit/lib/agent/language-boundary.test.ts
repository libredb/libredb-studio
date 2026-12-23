/**
 * The language boundary of the agent core (issue #1821, PR 1): the core names no statement language a pack owns, and
 * the packs load in tiers that cannot form an import cycle.
 *
 * R1, R2, R5, R8 and R9 hold every `.ts` and `.tsx` file under `src/lib/agent/` except `src/lib/agent/languages/**`,
 * and every one under `src/lib/mcp/`, which reads a language's MCP facet through the shared registry and never a pack.
 * The pack ids R1 looks for are the languages of the bundled registry (`AGENT_LANGUAGE_COPY` of
 * tests/helpers/bundled-agent-registry.ts: the module languages and the bundled declared ones) other than `sql`, whose
 * rules are R5's, so a fourth pack is covered the day it lands. Only AST nodes are visited, so a comment never counts, and the specifier of an
 * import or export is never a literal any rule reads.
 *
 * - R1a: a string literal, no-substitution template or literal type whose whole text is a pack id.
 * - R1b: a property named by a pack id: an assignment, a shorthand, a signature, a `.x` access or an `["x"]` access.
 * - R1c: any other identifier that contains a pack id, in any case, except an engine's own name (an id of
 *   `shippedEngineIds`, of either layout): engine names are the engine id rule's, which is PR 3's.
 * - R1d: a string or template part that names a MongoDB plan stage (`COLLSCAN`, `IXSCAN`).
 * - R1e: a string literal or literal type that starts with a pack id and a separator, or ends in `-<id>.<n>`: an
 *   operation id, a verifier id or a fingerprint prefix.
 * - R1g: a string literal, no-substitution template or literal type whose whole text is another name a pack owns: a
 *   reading refusal code, a verdict shortfall or a workflow variant requirement a pack declares in its client facet. The core reads each through the registry that merges the packs'
 *   rows, so a language that brings its own adds them to its pack and edits no core file.
 * - R1f: under `src/lib/mcp/` only, a string literal or literal type whose whole text is a tool a language's MCP facet
 *   declares, `sql`'s too: the tool is the language's, so MCP reads it off an arm or the facet registry. The agent's
 *   own tools are its tool registry's, not a facet's, so the agent core is not held to it.
 * - R2: an import of a module under `languages/` other than the shared entries: `pack.ts`, `client.ts`, `server.ts`,
 *   `index.ts`, `verifiers.ts`, `refusals.ts` and `mcp.ts`, matched by full path.
 * - R5a: a string literal, no-substitution template or literal type whose whole text is `sql`, unless R5b reads it.
 * - R5b: `sql` read off a language-keyed table: a `.sql` or `["sql"]` access, or a binding-pattern key, whose receiver
 *   is such a table, a namespace member of that name, a call with no argument of an accessor that answers one, or a
 *   same-file alias of either (a `const`, or an import renamed). The tables and their accessors are derived, not listed:
 *   every value export of `languages/{client,server,index,mcp}.ts` and `agent-manifest.ts` whose own keys are exactly
 *   the pack ids, and every function export of those modules that takes no argument and, called once with nothing
 *   installed, answers such a record. A statement text's `.sql` field is never one.
 * - R5c: a reference to `DEFAULT_STATEMENT_LANGUAGE` or `CURATED_CALL_LANGUAGE`, so neither constant becomes a hidden
 *   `sql` branch.
 * - R5e: a string literal or literal type that starts with `sql` and a `.`, `:` or `-`: an operation, requirement or
 *   verifier id.
 * - R8a: a string literal or literal type whose whole text is an engine id, an id of `shippedEngineIds`.
 * - R8b: a property named by an engine id, with no exception: a total map keyed by every engine id belongs outside the
 *   boundary.
 * - R8c: any other identifier with a whole segment, or a run of adjacent segments, (split at `_` and at case changes,
 *   then lowercased) that is an engine id: `libredbThing` and `libreDbPlan` are, `redistribute` is not. An import or export specifier is no reference, as for
 *   R5c, so an imported name is read where the file uses it.
 * - R8d: a string literal or literal type that starts with an engine id and a `-` (`"postgres-json"`), and any
 *   identifier with a whole segment that is an engine's alias rather than its id (`PG_`): a plan format names its
 *   engine, so the core reads the engine's declared plan instead of matching the id. That no core file spells a format
 *   a shipped engine declares is held for the whole of src by tests/unit/lib/no-engine-branches.test.ts.
 * - R9: a read of a server member the run resolver answers for an engine (`RUN_RESOLVED_SERVER_MEMBERS`) through a
 *   family resolver, so an engine's facet is never bypassed: the receiver chain starts at a call to
 *   `agentLanguagePack`, `languageServerPack` or `languageServer`, under any import name or off a namespace, or at a
 *   name bound to such a chain, by a declarator or a binding pattern.
 *   An import of `workflowToolRules` from `languages/server.ts`, a family projection of one, or a member of that name
 *   of a namespace import of that module, is R9 too.
 * - R3: the tiers, each finding the first forbidden module a chain meets, not every module past it. The server modules never reach the execution tier; the client packs never reach a server module, an
 *   execution module or a `node:`/`bun:` builtin; the language
 *   verifiers and `goal-claims.ts` never reach `goal-verifier.ts`; `goal-verifier.ts`, `goal-claims.ts` and every
 *   verifier module never reach `tools.ts` or a server, adapter or definitions module; the MCP facets, `languages/mcp.ts` and each pack's `mcp.ts`, never reach the
 *   execution tier or a module under `src/lib/mcp/`, which reads them; and no runtime cycle among the agent modules passes through `languages/` or
 *   a shared module. A dynamic `import("x")` or `require("x")` with a literal specifier counts as an import, for R2
 *   and R3 alike.
 * - R7: no core file declares a name of a dialect table the engine overlays absorbed (`CATALOG_PLANS` and the rest of
 *   `ABSORBED`), at any depth, in a destructuring pattern too, and with no allowlist, so a table cannot come back
 *   beside the overlay that replaced it.
 * - R4: the allowlist is exact. A key found more often than it is listed fails, and so does a listed key found less
 *   often, so the list can only shrink.
 *
 * A finding is `${file}#${innermost named declaration}: ${rule} ${text}`, where the declaration is the innermost
 * function, method, class, variable, type alias or interface around the node, or `<module>` at the top level. Every
 * rule is proven both ways: the real sources pass, and a violation planted in a copy of a real file's text yields
 * exactly the findings it should.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import * as manifest from "@/lib/agent/agent-manifest";
import * as languages from "@/lib/agent/languages";
import * as languageClients from "@/lib/agent/languages/client";
import * as languageMcpFacets from "@/lib/agent/languages/mcp";
import * as languageServers from "@/lib/agent/languages/server";
import { AGENT_LANGUAGE_COPY } from "../../../helpers/bundled-agent-registry";
import { shippedEngineIds } from "../../../helpers/shipped-engines";
import { type TypeScriptProject, withTypeScriptProject } from "../../../helpers/typescript-project";
import { parseSources, type SyntaxParser, withSyntaxParser } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const AGENT = "src/lib/agent";
const LANGUAGES = `${AGENT}/languages`;
/** The MCP module, held to the same boundary as the agent core: it reads each language through the shared registry. */
const MCP = "src/lib/mcp";

const PACK_IDS: readonly string[] = Object.keys(AGENT_LANGUAGE_COPY).filter((id) => id !== "sql");

/** The patterns R1a, R1b, R1c and R1e read a text with, for the pack ids `ids`. */
interface PackPatterns {
  readonly whole: RegExp;
  readonly any: RegExp;
  readonly compound: readonly RegExp[];
}

/**
 * The R1 patterns of `ids`, each matching nothing where `ids` is empty: an empty alternation would match every text,
 * so a scan of a registry holding no pack but `sql`'s would flag every node. The registry holds none since LibreDB's
 * libredbkv, the last module language besides SQL, became its provider package's data (#3182), so the planted cases
 * plant a pack id of their own (`boundaryFindings`).
 */
function packPatterns(ids: readonly string[]): PackPatterns {
  if (ids.length === 0) return { whole: /(?!)/, any: /(?!)/, compound: [/(?!)/] };
  const alternation = ids.join("|");
  return {
    whole: new RegExp(`^(${alternation})$`),
    any: new RegExp(alternation, "i"),
    compound: [new RegExp(`^(${alternation})[.:-]`), new RegExp(`-(${alternation})\\.\\d+$`)],
  };
}

const PACK_PATTERNS = packPatterns(PACK_IDS);
/**
 * The engine names: every engine Studio ships, of either layout (`shippedEngineIds`), so an engine that moves into its
 * provider package stays an engine name here.
 */
const ENGINE_IDS = new Set<string>(shippedEngineIds());
const PLAN_STAGE = /COLLSCAN|IXSCAN/;
/** A literal that starts with an engine id and a `-`: a format, mode or variant id that names its engine (R8d). */
const ENGINE_PREFIXED = new RegExp(`^(${[...ENGINE_IDS].join("|")})-`);
/** The segments that name an engine without being its id, as `PG_INDEX_NODE` names PostgreSQL (R8d). */
const ENGINE_ALIASES: ReadonlySet<string> = new Set(["pg"]);
/** The tools the languages' MCP facets declare: each is a language's, so a core file reads it off the registry. */
const FACET_TOOLS: ReadonlySet<string> = new Set(
  Object.values(languageMcpFacets.agentLanguageMcpFacets()).flatMap((facet) => (facet === null ? [] : [facet.tool])),
);

/** The names a pack owns beside its id (R1g): its refusal codes and shortfalls. */
const PACK_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(languageClients.AGENT_PACK_READING_REFUSAL_HEADLINES),
  ...Object.keys(languageClients.AGENT_PACK_SHORTFALL_SENTENCES),
]);

/** The id R1 leaves out: the default family's, whose literals and table reads are R5's. */
const SQL = "sql";
const SQL_COMPOUND = /^sql[.:-]/;
/** The two named readings of the default family (R5c). */
const DEFAULT_LANGUAGE_CONSTANTS = new Set(["DEFAULT_STATEMENT_LANGUAGE", "CURATED_CALL_LANGUAGE"]);

/** The shared language entries and the manifest, whose exports the language-keyed tables are derived from. */
const LANGUAGE_ENTRIES = [languageClients, languageServers, languages, languageMcpFacets, manifest];

/**
 * Whether `value` is a record whose own keys are exactly the pack ids: those of the bundled registry, as the server's
 * registries answer with nothing installed, or those of the module languages, as the tables the browser holds are.
 */
const isLanguageKeyed = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  [Object.keys(AGENT_LANGUAGE_COPY), Object.keys(languageClients.MODULE_CLIENT_PACKS)].some(
    (ids) => Object.keys(value).sort().join() === [...ids].sort().join(),
  );

/** Every value export of the shared language entries and the manifest whose own keys are exactly the pack ids. */
const LANGUAGE_TABLES: ReadonlySet<string> = new Set(
  LANGUAGE_ENTRIES.flatMap((module) =>
    Object.entries(module)
      .filter(([, value]) => isLanguageKeyed(value))
      .map(([name]) => name),
  ),
);

/**
 * Every function export of the shared language entries and the manifest that takes no argument and, called once here
 * with nothing installed, answers a record whose own keys are exactly the pack ids: an accessor of a language-keyed
 * table the server composes once per installed catalog. A class is no accessor and is never called.
 */
const LANGUAGE_TABLE_ACCESSORS: ReadonlySet<string> = new Set(
  LANGUAGE_ENTRIES.flatMap((module) =>
    Object.entries(module)
      .filter(
        ([, value]) =>
          typeof value === "function" &&
          value.length === 0 &&
          !/^class\b/.test(Function.prototype.toString.call(value)) &&
          isLanguageKeyed((value as () => unknown)()),
      )
      .map(([name]) => name),
  ),
);

/** The accessor whose import, or whose read off a namespace of its module, is R9: every language's tool rules. */
const TOOL_RULES_ACCESSOR = "workflowToolRules";
/** The module that exports it. */
const SERVER_ENTRY = `${LANGUAGES}/server.ts`;

/**
 * The server members every consumer reads through the run resolver (`runServerPack` in src/lib/agent/languages/server.ts),
 * which answers an engine its own facet: the members an engine overlay could override while Studio held engine
 * overlays, of which a provider package's overlay derives `grounding` from its planning. Every other member is read by
 * family.
 */
const OVERRIDABLE_SERVER_MEMBERS = new Set<string>(["grounding", "workflowToolRules", "answerNotADataRead"]);
/** The resolvers that answer a family's pack, blind to the engine's overlay. */
const FAMILY_RESOLVERS = new Set(["agentLanguagePack", "languageServerPack", "languageServer"]);
const MANIFEST = `${AGENT}/agent-manifest.ts`;

/** The shared entries of `languages/` the core may import; every other module there belongs to one pack. */
const SHARED_ENTRIES = new Set(
  ["pack.ts", "client.ts", "server.ts", "index.ts", "verifiers.ts", "refusals.ts", "mcp.ts"].map(
    (name) => `${LANGUAGES}/${name}`,
  ),
);

/**
 * The findings the core keeps on purpose, each an exact count. None is a pack id read as a branch or an engine branch:
 * - `sql` in the spec's own id union of the module languages, `AgentModuleLanguageId`, the statement languages an
 *   engine's grant may name that Studio holds as modules, of which SQL is the one;
 * - `sql` as the name of the model's argument, and as a `ProviderCapabilities.queryLanguage` value;
 * - the reference variant record and the ledger's "the default language is not written" rule (R5c
 *   `DEFAULT_STATEMENT_LANGUAGE`), and a curated call, which is no statement in any language (R5c
 *   `CURATED_CALL_LANGUAGE`);
 * - persisted ids: the `sql-catalog` and `sql-composers` requirements, whose engines are derived from the served
 *   packages' dialects, and the operation ids of the SQL arm runtime, which stays in the core. The one in `describePriorProgress` is
 *   temporary: it marks B127, and the B127 fix removes it;
 * - the execution gate, whose review record is each engine record's `agentExecution` grant
 *   (`src/lib/db/claim-grants.ts`), outside the agent core, so it holds no entry here;
 * - `postgres` as the `@workflow` durable world, which is no engine of Studio's but is spelled as PostgreSQL's id;
 * - `libredb` as the MCP server's name in each client's configuration snippet, and as the first word of the MCP server's
 *   name, its token type, its VS Code input id and the agent runtime's process-global key, each of which names the
 *   product, not the engine.
 *
 * The operation and verifier ids a family owns are its rows in `AgentFamilyOperationIds` and `AgentFamilyVerifierIds`
 * in `languages/pack.ts`: SQL's there, and a module language's in its `family.ts`, or `<language>.query.read` alone by
 * default.
 */
const ALLOWLIST: Readonly<Record<string, number>> = Object.freeze({
  [`${AGENT}/agent-manifest.ts#AgentModuleLanguageId: R5a "sql"`]: 1,
  // The provider capability `queryLanguage`, whose value "influxql" names the editor's language and is spelled as the
  // pack id; the inventory reads it to write an InfluxQL measurement as "db".."m", the spelling the server reads.
  [`${AGENT}/agent-manifest.ts#AgentStatementArgument: R5a "sql"`]: 1,
  [`${AGENT}/tools.ts#argument: R5a "sql"`]: 1,
  [`${AGENT}/investigation.ts#planningStatementContract: R5a "sql"`]: 2,
  [`${AGENT}/plan-statement.ts#validatePlanStatement: R5a "sql"`]: 1,
  [`${AGENT}/agent-manifest.ts#inherited: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  [`${AGENT}/agent-manifest.ts#planObjectiveOf: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  [`${AGENT}/agent-manifest.ts#sqlVerifier: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  [`${AGENT}/agent-manifest.ts#persistedRunFacts: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  // The reference variant record read for the workflows' order, which the classifier lists them in (F2).
  [`${AGENT}/agent-manifest.ts#order: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  [`${AGENT}/workflow-classifier.ts#offered: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  [`${AGENT}/workflow-classifier.ts#isWorkflowType: R5c DEFAULT_STATEMENT_LANGUAGE`]: 1,
  [`${AGENT}/tools.ts#fingerprint: R5c CURATED_CALL_LANGUAGE`]: 1,
  [`${AGENT}/tools.ts#advice: R5c CURATED_CALL_LANGUAGE`]: 1,
  [`${AGENT}/tools.ts#runAuditedAgentCall: R5c CURATED_CALL_LANGUAGE`]: 1,
  [`${AGENT}/agent-manifest.ts#AgentVariantRequirement: R5e "sql-catalog"`]: 1,
  [`${AGENT}/agent-manifest.ts#AGENT_REQUIREMENT_ENGINES: R5e "sql-catalog"`]: 1,
  [`${AGENT}/agent-manifest.ts#REQUIREMENT_SENTENCES: R5e "sql-catalog"`]: 1,
  [`${AGENT}/agent-manifest.ts#AgentVariantRequirement: R5e "sql-composers"`]: 1,
  [`${AGENT}/agent-manifest.ts#AGENT_REQUIREMENT_ENGINES: R5e "sql-composers"`]: 1,
  [`${AGENT}/agent-manifest.ts#REQUIREMENT_SENTENCES: R5e "sql-composers"`]: 1,
  [`${AGENT}/tools.ts#readStatementForGrounding: R5e "sql.query.read"`]: 1,
  [`${AGENT}/tools.ts#request: R5e "sql.query.read"`]: 1,
  [`${AGENT}/tools.ts#inspectPlanTool: R5e "sql.explain.estimate"`]: 1,
  [`${AGENT}/tools.ts#outcome: R5e "sql.table.profile"`]: 1,
  [`${AGENT}/tools.ts#profileTableTool: R5e "sql.table.profile"`]: 2,
  [`${AGENT}/investigation.ts#describePriorProgress: R5e "sql.table.profile"`]: 1,
  [`${AGENT}/config.ts#AgentDurableBackend: R8a "postgres"`]: 1,
  [`${AGENT}/config.ts#SANCTIONED_WORLD_TARGETS: R8a "postgres"`]: 1,
  [`${AGENT}/config.ts#resolveAgentAvailability: R8a "postgres"`]: 1,
  [`${AGENT}/runtime.ts#RESOURCES_KEY: R8d "libredb-studio.agent-process-resources"`]: 1,
  [`${MCP}/client-config.ts#mcpClientConfigs: R8b libredb`]: 5,
  [`${MCP}/client-config.ts#MCP_VSCODE_INPUT_ID: R8d "libredb-mcp-token"`]: 1,
  [`${MCP}/server.ts#MCP_SERVER_NAME: R8d "libredb-studio-mcp"`]: 1,
  [`${MCP}/token.ts#MCP_TOKEN_TYPE: R8d "libredb-mcp+jwt"`]: 1,
});

/** Declarations too wide to key an allowlist entry on: one entry would excuse a whole run loop or file. */
const TOO_WIDE = new Set(["runInvestigation", "<module>"]);

const canonical = (path: string): string => realpathSync.native(path).split("\\").join("/");
const ROOT_PATH = canonical(ROOT);

/** A parser and the repository's module resolution, live for the callback `withReader` gives them to. */
interface Reader {
  readonly parser: SyntaxParser;
  readonly project: TypeScriptProject;
}

/** Runs `work` with a parser and the module resolution of the repository's tsconfig.json. */
const withReader = <T>(work: (reader: Reader) => Promise<T>): Promise<T> =>
  withTypeScriptProject(join(ROOT, "tsconfig.json"), (project) =>
    withSyntaxParser((parser) => work({ parser, project })),
  );

/** A repository file a specifier names, as TypeScript resolves it, or `package:<name>` for anything else. */
async function resolve({ project }: Reader, specifier: string, file: string): Promise<string> {
  const resolution = await project.resolveModuleName(specifier, join(ROOT, file));
  if (resolution !== undefined && resolution.isExternalLibraryImport !== true) {
    return canonical(resolution.resolvedFileName).slice(ROOT_PATH.length + 1);
  }
  return `package:${specifier}`;
}

const kindOf = (file: string): ts.ScriptKind | undefined => (file.endsWith(".tsx") ? ts.ScriptKind.TSX : undefined);

const parse = ({ parser }: Reader, file: string, text: string): Promise<ts.SourceFile> =>
  parser.parse(file, text, kindOf(file));

/** The trees of `files`, each read from `planted` or else from the repository, from one parser. */
const parseFiles = (files: readonly string[], planted: Planted = {}): Promise<ts.SourceFile[]> =>
  parseSources(files.map((file) => ({ path: file, text: textOf(file, planted), kind: kindOf(file) })));

/** Every `import("x")` and `require("x")` with a literal specifier, anywhere in the file, as written. */
function dynamicSpecifiers(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLikeNode(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** Every static `import` and `export ... from` specifier, type-only ones included, and every dynamic one, as written. */
function importSpecifiers(source: ts.SourceFile): string[] {
  const found = dynamicSpecifiers(source);
  for (const statement of source.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      found.push(statement.moduleSpecifier.text);
    }
  }
  return found;
}

/** The specifiers a file loads at run time: value imports, value re-exports, side-effect imports and dynamic loads. */
function runtimeSpecifiers(source: ts.SourceFile): string[] {
  const found = dynamicSpecifiers(source);
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause !== undefined &&
        clause.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly);
      if (!onlyTypes) found.push(statement.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      found.push(statement.moduleSpecifier.text);
    }
  }
  return found;
}

function sourcesUnder(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(ROOT, directory))) {
    const path = `${directory}/${entry}`;
    if (statSync(join(ROOT, path)).isDirectory()) files.push(...sourcesUnder(path));
    else if (/\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")) files.push(path);
  }
  return files.sort();
}

type Planted = Readonly<Record<string, string>>;
const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");
const textOf = (file: string, planted: Planted): string => planted[file] ?? read(file);

/** The name of the innermost function, method, class, variable, type alias or interface around `node`. */
function declarationOf(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) ||
        ts.isMethodDeclaration(at) ||
        ts.isClassDeclaration(at) ||
        ts.isVariableDeclaration(at) ||
        ts.isTypeAliasDeclaration(at) ||
        ts.isInterfaceDeclaration(at)) &&
      at.name !== undefined &&
      (ts.isIdentifier(at.name) || ts.isStringLiteral(at.name))
    ) {
      return at.name.text;
    }
  }
  return "<module>";
}

/** True when `node` is the name of a property: an assignment, a shorthand, a signature, or a `.x` / `["x"]` access. */
function isPropertyName(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ((ts.isPropertyAssignment(parent) ||
      ts.isPropertySignatureDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent)) &&
      parent.name === node) ||
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node)
  );
}

/** `expression` without the parentheses, assertions and non-null marks around it. */
function unwrap(expression: ts.Expression): ts.Expression {
  let at = expression;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isNonNullExpression(at)
  ) {
    at = at.expression;
  }
  return at;
}

/** The words of an identifier, split at `_` and at case changes and lowercased: `tallyPostgres` is `tally`, `postgres`. */
const segmentsOf = (name: string): string[] =>
  name
    .split("_")
    .flatMap((part) => part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .map((segment) => segment.toLowerCase());

/**
 * True when a run of adjacent segments of `name` is an engine id: `libredbThing` holds `libredb` as one segment, and
 * `libreDbPlan` holds it across two, because an id is spelled in camel case across its own words too.
 */
const namesEngine = (name: string): boolean => {
  const segments = segmentsOf(name);
  return segments.some((_, start) =>
    segments.slice(start).some((_, length) => ENGINE_IDS.has(segments.slice(start, start + length + 1).join(""))),
  );
};

/** A binding element that binds a name: any binding element but a hole in an array pattern. */
type NamedBindingElement = ts.BindingElement & { readonly name: ts.BindingName };

/**
 * Whether `node` is a binding element that binds a name. A hole in an array pattern (`[, b]`) is a binding element
 * with no name, and binds nothing.
 */
const isNamedBindingElement = (node: ts.Node): node is NamedBindingElement =>
  ts.isBindingElement(node) && node.name !== undefined;

/** The key a binding element reads: `sql` in `{ sql }` and in `{ sql: x }`. */
function bindingKey(element: NamedBindingElement): string | undefined {
  const key = element.propertyName ?? element.name;
  return ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
}

/** The declaration whose initializer a binding element destructures, through any nesting of patterns. */
function destructured(element: ts.BindingElement): ts.VariableDeclaration | undefined {
  let at: ts.Node = element.parent.parent;
  while (ts.isBindingElement(at)) at = at.parent.parent;
  return ts.isVariableDeclaration(at) ? at : undefined;
}

/** True when an import or export specifier names `node`, which then is no reference. */
const isSpecifierName = (node: ts.Node): boolean =>
  ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent);

/** The specifier of every import declaration in `source`, at any depth. */
function importDeclarationSpecifiers(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** R1, R2, R5, R8 and R9 over one core file: every finding, once per occurrence. */
async function coreFileFindings(
  reader: Reader,
  file: string,
  text: string,
  packNames: ReadonlySet<string> = PACK_NAMES,
  pack: PackPatterns = PACK_PATTERNS,
): Promise<string[]> {
  const inMcp = file.startsWith(`${MCP}/`);
  const source = await parse(reader, file, text);
  // The module each import declaration names, resolved before the walk reads it (R9).
  const imported = new Map(
    await Promise.all(
      [...new Set(importDeclarationSpecifiers(source))].map(
        async (specifier) => [specifier, await resolve(reader, specifier, file)] as const,
      ),
    ),
  );
  const findings: string[] = [];
  const add = (node: ts.Node, rule: string, detail: string): void => {
    findings.push(`${file}#${declarationOf(node)}: ${rule} ${detail}`);
  };
  // The file's names for a language-keyed table and its accessor (R5b) and for a family resolver's answer (R9), in
  // source order.
  const tables = new Set(LANGUAGE_TABLES);
  const accessors = new Set(LANGUAGE_TABLE_ACCESSORS);
  // The file's namespace imports of the module that exports the tool rules' accessor (R9).
  const serverNamespaces = new Set<string>();
  const resolved = new Set<string>();
  // The file's names for a family resolver: its own, and any import that renames one.
  const resolvers = new Set(FAMILY_RESOLVERS);
  const isTable = (expression: ts.Expression): boolean => {
    const at = unwrap(expression);
    if (ts.isCallExpression(at) && at.arguments.length === 0) {
      const callee = unwrap(at.expression);
      return (
        (ts.isIdentifier(callee) && accessors.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) && LANGUAGE_TABLE_ACCESSORS.has(callee.name.text))
      );
    }
    return (
      (ts.isIdentifier(at) && tables.has(at.text)) ||
      (ts.isPropertyAccessExpression(at) && LANGUAGE_TABLES.has(at.name.text))
    );
  };
  /** Whether `specifier`'s import declaration imports from the module that exports the tool rules' accessor. */
  const importsServerEntry = (node: ts.ImportSpecifier | ts.NamespaceImport): boolean => {
    // A parent is typed as any node, and the third ancestor of an import specifier, like the second of a namespace
    // import, is always its import declaration.
    const declaration = (
      ts.isImportSpecifier(node) ? node.parent.parent.parent : node.parent.parent
    ) as ts.ImportDeclaration;
    return (
      ts.isStringLiteral(declaration.moduleSpecifier) && imported.get(declaration.moduleSpecifier.text) === SERVER_ENTRY
    );
  };
  const isResolved = (expression: ts.Expression): boolean => {
    let at = unwrap(expression);
    while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) at = unwrap(at.expression);
    if (ts.isCallExpression(at)) {
      const callee = unwrap(at.expression);
      return (
        (ts.isIdentifier(callee) && resolvers.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) && FAMILY_RESOLVERS.has(callee.name.text))
      );
    }
    return ts.isIdentifier(at) && resolved.has(at.text);
  };
  const bind = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && LANGUAGE_TABLES.has((node.propertyName ?? node.name).text))
      tables.add(node.name.text);
    if (ts.isImportSpecifier(node) && LANGUAGE_TABLE_ACCESSORS.has((node.propertyName ?? node.name).text))
      accessors.add(node.name.text);
    if (ts.isNamespaceImport(node) && importsServerEntry(node)) serverNamespaces.add(node.name.text);
    if (ts.isImportSpecifier(node) && FAMILY_RESOLVERS.has((node.propertyName ?? node.name).text))
      resolvers.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      if (isTable(node.initializer)) tables.add(node.name.text);
      if (isResolved(node.initializer)) resolved.add(node.name.text);
    }
    if (isNamedBindingElement(node) && ts.isIdentifier(node.name)) {
      // `const { server } = agentLanguagePack(x)` names a resolver's answer; a key that is an overridable member is R9.
      const key = bindingKey(node);
      const initializer = destructured(node)?.initializer;
      if (
        key !== undefined &&
        !OVERRIDABLE_SERVER_MEMBERS.has(key) &&
        initializer !== undefined &&
        isResolved(initializer)
      )
        resolved.add(node.name.text);
    }
    node.forEachChild(bind);
  };
  bind(source);
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const literal = JSON.stringify(node.text);
      const isSpecifier = ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent);
      if (!isSpecifier && pack.whole.test(node.text)) add(node, isPropertyName(node) ? "R1b" : "R1a", literal);
      if (!isSpecifier && pack.compound.some((pattern) => pattern.test(node.text))) add(node, "R1e", literal);
      if (!isSpecifier && inMcp && FACET_TOOLS.has(node.text)) add(node, "R1f", literal);
      if (!isSpecifier && packNames.has(node.text)) add(node, "R1g", literal);
      if (!isSpecifier && node.text === SQL) {
        const parent = node.parent;
        const tableRead =
          ts.isElementAccessExpression(parent) && parent.argumentExpression === node && isTable(parent.expression);
        add(node, tableRead ? "R5b" : "R5a", tableRead ? SQL : literal);
      }
      if (!isSpecifier && SQL_COMPOUND.test(node.text)) add(node, "R5e", literal);
      if (!isSpecifier && ENGINE_IDS.has(node.text)) {
        if (isPropertyName(node)) add(node, "R8b", node.text);
        else add(node, "R8a", literal);
      }
      if (!isSpecifier && ENGINE_PREFIXED.test(node.text)) add(node, "R8d", literal);
    }
    if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) {
      if (PLAN_STAGE.test(node.text)) add(node, "R1d", JSON.stringify(node.text));
    }
    if (ts.isIdentifier(node)) {
      if (pack.whole.test(node.text) && isPropertyName(node)) add(node, "R1b", node.text);
      else if (pack.any.test(node.text) && !ENGINE_IDS.has(node.text)) add(node, "R1c", node.text);
      const parent = node.parent;
      if (
        node.text === SQL &&
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        isTable(parent.expression)
      ) {
        add(node, "R5b", SQL);
      }
      if (DEFAULT_LANGUAGE_CONSTANTS.has(node.text) && !isSpecifierName(node)) add(node, "R5c", node.text);
      if (ENGINE_IDS.has(node.text) && isPropertyName(node)) add(node, "R8b", node.text);
      else if (!isSpecifierName(node) && namesEngine(node.text)) add(node, "R8c", node.text);
      if (!isSpecifierName(node) && segmentsOf(node.text).some((segment) => ENGINE_ALIASES.has(segment))) {
        add(node, "R8d", node.text);
      }
      if (
        OVERRIDABLE_SERVER_MEMBERS.has(node.text) &&
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        isResolved(parent.expression)
      ) {
        add(node, "R9", node.text);
      }
      if (
        node.text === TOOL_RULES_ACCESSOR &&
        ((ts.isImportSpecifier(parent) &&
          (parent.propertyName ?? parent.name) === node &&
          importsServerEntry(parent)) ||
          (ts.isPropertyAccessExpression(parent) &&
            parent.name === node &&
            ts.isIdentifier(parent.expression) &&
            serverNamespaces.has(parent.expression.text)))
      ) {
        add(node, "R9", node.text);
      }
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLikeNode(node.argumentExpression)) {
      const member = node.argumentExpression.text;
      if (OVERRIDABLE_SERVER_MEMBERS.has(member) && isResolved(node.expression)) add(node, "R9", member);
    }
    if (isNamedBindingElement(node)) {
      const key = bindingKey(node);
      const initializer = destructured(node)?.initializer;
      if (key !== undefined && initializer !== undefined) {
        const direct = ts.isVariableDeclaration(node.parent.parent);
        if (key === SQL && direct && isTable(initializer)) add(node, "R5b", SQL);
        if (OVERRIDABLE_SERVER_MEMBERS.has(key) && isResolved(initializer)) add(node, "R9", key);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  const targets = await Promise.all(importSpecifiers(source).map((specifier) => resolve(reader, specifier, file)));
  for (const target of targets) {
    if (target.startsWith(`${LANGUAGES}/`) && !SHARED_ENTRIES.has(target)) {
      findings.push(`${file}#<module>: R2 ${target}`);
    }
  }
  return findings;
}

/** The core files: every agent module outside `languages/`. */
const coreFiles = (): string[] => sourcesUnder(AGENT).filter((file) => !file.startsWith(`${LANGUAGES}/`));

/** The files R1, R2, R5, R8 and R9 hold: the core files and every MCP module. */
const boundaryFiles = (): string[] => [...coreFiles(), ...sourcesUnder(MCP)];

/** R1 and R2 checked against the allowlist (R4): every finding it does not excuse, and every stale entry. */
/**
 * Each core file's findings on its text as committed, scanned once. A plant changes one file, so every other file is
 * read from here instead of being parsed again; parsing the whole core per plant is what outran bun's five-second test
 * timeout on CI.
 */
const COMMITTED_FINDINGS = new Map<string, readonly string[]>();

async function committedFindings(reader: Reader, file: string): Promise<readonly string[]> {
  const cached = COMMITTED_FINDINGS.get(file);
  if (cached !== undefined) return cached;
  const found = await coreFileFindings(reader, file, read(file));
  COMMITTED_FINDINGS.set(file, found);
  return found;
}

/** R1, R2, R5, R8 and R9 over the given files, each read from `planted` or else from the repository, file by file. */
const coreFindings = (files: readonly string[], planted: Planted = {}): Promise<string[]> =>
  withReader(async (reader) =>
    (await Promise.all(files.map((file) => coreFileFindings(reader, file, textOf(file, planted))))).flat(),
  );

/**
 * The findings of the boundary files with `planted` in place of the committed text of each file it names. A planted
 * file is also read for `plantedNames`, names a pack is planted to own beside `PACK_NAMES` (R1g), and for
 * `plantedIds`, pack ids planted beside `PACK_IDS` (R1a, R1b, R1c and R1e): names no committed file holds, so the
 * committed files' findings stand for them.
 */
async function boundaryFindings(
  planted: Planted = {},
  plantedNames: readonly string[] = [],
  plantedIds: readonly string[] = [],
): Promise<string[]> {
  const packNames = new Set([...PACK_NAMES, ...plantedNames]);
  const pack = packPatterns([...PACK_IDS, ...plantedIds]);
  const counts = new Map<string, number>();
  const perFile = await withReader((reader) =>
    Promise.all(
      boundaryFiles().map((file) =>
        Object.hasOwn(planted, file)
          ? coreFileFindings(reader, file, planted[file], packNames, pack)
          : committedFindings(reader, file),
      ),
    ),
  );
  for (const fileFindings of perFile) {
    for (const finding of fileFindings) {
      counts.set(finding, (counts.get(finding) ?? 0) + 1);
    }
  }
  const findings: string[] = [];
  for (const [finding, found] of counts) {
    const allowed = ALLOWLIST[finding] ?? 0;
    if (allowed === 0) for (let n = 0; n < found; n++) findings.push(finding);
    else if (found > allowed) findings.push(`R4 surplus: ${finding} (found ${found}, allowed ${allowed})`);
  }
  for (const [finding, allowed] of Object.entries(ALLOWLIST)) {
    const found = counts.get(finding) ?? 0;
    if (found < allowed) findings.push(`R4 stale: ${finding} (found ${found}, allowed ${allowed})`);
  }
  return findings.sort();
}

/** One file's runtime imports in `text`, resolved. */
async function resolvedEdges(reader: Reader, file: string, text: string): Promise<readonly string[]> {
  const specifiers = runtimeSpecifiers(await parse(reader, file, text));
  return Promise.all(specifiers.map((specifier) => resolve(reader, specifier, file)));
}

/**
 * Each file's runtime imports on its text as committed, resolved once. A plant changes one file, so every other file's
 * imports are read from here instead of being parsed and resolved again on every walk; walking the whole graph again
 * per plant is what outran a tier plant's 60 s bound on a loaded machine (#3755). A file's resolved imports depend
 * only on its text and on the files on disk, which no plant changes. The entry is the pending result, so the walks
 * one check runs at once share a file's read too; a walk that succeeds has awaited every read it started, so none
 * outlives its reader, and a read that fails stays cached and fails every later walk of this file's run.
 */
const COMMITTED_EDGES = new Map<string, Promise<readonly string[]>>();

/** One file's runtime imports, resolved: re-read when `planted` names it, else the committed ones. */
function edges(reader: Reader, file: string, planted: Planted): Promise<readonly string[]> {
  if (Object.hasOwn(planted, file)) return resolvedEdges(reader, file, planted[file]);
  const cached = COMMITTED_EDGES.get(file);
  if (cached !== undefined) return cached;
  const found = resolvedEdges(reader, file, read(file));
  COMMITTED_EDGES.set(file, found);
  return found;
}

/** What `start` reaches through runtime imports anywhere in the repository, each with the chain that reaches it. */
async function reach(reader: Reader, start: string, planted: Planted): Promise<Map<string, string[]>> {
  const chains = new Map<string, string[]>([[start, [start]]]);
  const queue = [start];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (file.startsWith("package:") || !/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    // oxlint-disable-next-line no-await-in-loop -- the imports of each file name the files walked after it.
    for (const target of await edges(reader, file, planted)) {
      if (chains.has(target)) continue;
      chains.set(target, [...(chains.get(file) as string[]), target]);
      queue.push(target);
    }
  }
  return chains;
}

const SERVER_SIDE = [
  `${AGENT}/tools.ts`,
  `${AGENT}/goal-verifier.ts`,
  `${AGENT}/tool-contracts.ts`,
  `${AGENT}/goal-claims.ts`,
  `${AGENT}/composed-sql.ts`,
  `${AGENT}/table-profile.ts`,
  `${AGENT}/schema-stats.ts`,
  `${AGENT}/context-snapshot.ts`,
  `${LANGUAGES}/server.ts`,
  `${LANGUAGES}/verifiers.ts`,
  `${AGENT}/package-dialect.ts`,
];
const isExecution = (file: string): boolean =>
  file === `${LANGUAGES}/index.ts` || new RegExp(`^${LANGUAGES}/[^/]+/(index|execution|tools)\\.ts$`).test(file);
/** What the verifiers never load: the server facet and the tool runtime, so verifying a goal loads no adapter. */
const isServerFacet = (file: string): boolean =>
  file === `${AGENT}/tools.ts` ||
  file === `${LANGUAGES}/server.ts` ||
  file === `${AGENT}/package-dialect.ts` ||
  new RegExp(`^${LANGUAGES}/[^/]+/(adapter|server|definitions)\\.ts$`).test(file);
const CLIENT_FORBIDDEN = new Set([
  `${AGENT}/tools.ts`,
  `${AGENT}/investigation.ts`,
  `${AGENT}/goal-verifier.ts`,
  `${AGENT}/composed-sql.ts`,
  `${AGENT}/composed-sql-primitives.ts`,
  `${AGENT}/table-profile.ts`,
  `${AGENT}/schema-stats.ts`,
  `${AGENT}/context-snapshot.ts`,
  `${AGENT}/catalog-rows.ts`,
  `${LANGUAGES}/server.ts`,
  `${LANGUAGES}/index.ts`,
  `${AGENT}/package-dialect.ts`,
]);
const isClientForbidden = (file: string): boolean =>
  CLIENT_FORBIDDEN.has(file) || file.startsWith("package:node:") || file.startsWith("package:bun:");
const SHARED_MODULES = new Set(
  [
    "tool-contracts.ts",
    "goal-claims.ts",
    "workflow-tool-sets.ts",
    "disjoint-merge.ts",
    "composed-sql-primitives.ts",
    "catalog-rows.ts",
  ].map((name) => `${AGENT}/${name}`),
);

/** The MCP facets: the shared registry and each pack's own facet, the language's words that `src/lib/mcp/` reads. */
const isMcpFacet = (file: string): boolean => new RegExp(`^${LANGUAGES}/([^/]+/)?mcp\\.ts$`).test(file);
/** What a facet never loads: the execution tier, and the MCP module that depends on it, never the reverse. */
const isMcpForbidden = (file: string): boolean => isExecution(file) || file.startsWith(`${MCP}/`);

/** The runtime import graph among the agent modules, `languages/**` included. */
async function agentGraph(reader: Reader, planted: Planted): Promise<Map<string, string[]>> {
  const files = sourcesUnder(AGENT);
  const inside = new Set(files);
  const targets = await Promise.all(files.map((file) => edges(reader, file, planted)));
  return new Map(
    files.map((file, index) => [file, [...new Set(targets[index])].filter((target) => inside.has(target))]),
  );
}

/** The shortest runtime cycle through `start`, or undefined. */
function shortestCycle(graph: Map<string, string[]>, start: string): string[] | undefined {
  const chains = new Map<string, string[]>([[start, [start]]]);
  const queue = [start];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const target of graph.get(file) ?? []) {
      if (target === start) return chains.get(file) as string[];
      if (chains.has(target)) continue;
      chains.set(target, [...(chains.get(file) as string[]), target]);
      queue.push(target);
    }
  }
  return undefined;
}

/** A cycle written from its smallest module, so the same cycle found from any of its modules reads the same. */
function cycleText(cycle: readonly string[]): string {
  const first = cycle.indexOf([...cycle].sort()[0] as string);
  const rotated = [...cycle.slice(first), ...cycle.slice(0, first)];
  return [...rotated, rotated[0]].join(" -> ");
}

/** R3 over the agent modules. */
function layeringFindings(planted: Planted = {}): Promise<string[]> {
  return withReader((reader) => readerLayeringFindings(reader, planted));
}

/** R3 over the agent modules, read through `reader`. */
async function readerLayeringFindings(reader: Reader, planted: Planted): Promise<string[]> {
  const findings = new Set<string>();
  const walks: Promise<void>[] = [];
  const forbid = (from: string, forbidden: (file: string) => boolean, bullet: string): void => {
    walks.push(
      reach(reader, from, planted).then((chains) => {
        for (const [target, chain] of chains) {
          if (forbidden(target) && !chain.slice(0, -1).some(forbidden))
            findings.add(`R3 ${bullet}: ${from} reaches ${target} through ${chain.join(" -> ")}`);
        }
      }),
    );
  };
  const files = sourcesUnder(AGENT);
  for (const file of SERVER_SIDE) forbid(file, isExecution, "server");
  for (const file of files.filter((path) => new RegExp(`^${LANGUAGES}/(.+/)?client\\.ts$`).test(path))) {
    forbid(file, isClientForbidden, "client");
  }
  for (const file of [
    ...files.filter((path) => new RegExp(`^${LANGUAGES}/[^/]+/verifiers\\.ts$`).test(path)),
    `${AGENT}/goal-claims.ts`,
  ]) {
    forbid(file, (target) => target === `${AGENT}/goal-verifier.ts`, "verifier");
  }
  for (const file of [
    `${AGENT}/goal-verifier.ts`,
    `${AGENT}/goal-claims.ts`,
    ...files.filter((path) => new RegExp(`^${LANGUAGES}/([^/]+/)?verifiers\\.ts$`).test(path)),
  ]) {
    forbid(file, isServerFacet, "verifier");
  }
  for (const file of files.filter(isMcpFacet)) forbid(file, isMcpForbidden, "mcp");
  await Promise.all(walks);
  const graph = await agentGraph(reader, planted);
  for (const file of files.filter((path) => path.startsWith(`${LANGUAGES}/`) || SHARED_MODULES.has(path))) {
    const cycle = shortestCycle(graph, file);
    if (cycle !== undefined) findings.add(`R3 cycle: ${cycleText(cycle)}`);
  }
  return [...findings].sort();
}

/** `text` with `code` inserted at the top of the body of the function `name`. */
async function plantInFunction(file: string, name: string, code: string): Promise<Planted> {
  const text = read(file);
  let at: number | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name && node.body !== undefined) {
      at = node.body.getStart() + 1;
    }
    node.forEachChild(visit);
  };
  const [source] = await parseFiles([file]);
  visit(source);
  if (at === undefined) throw new Error(`no function ${name} in ${file}`);
  return { [file]: `${text.slice(0, at)}\n${code}\n${text.slice(at)}` };
}

/** `text` with `member` added to the union of the type alias `name`. */
async function plantInTypeAlias(file: string, name: string, member: string): Promise<Planted> {
  const text = read(file);
  const [source] = await parseFiles([file]);
  const alias = source.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) && statement.name.text === name,
  );
  if (alias === undefined) throw new Error(`no type ${name} in ${file}`);
  return { [file]: `${text.slice(0, alias.type.end)} | ${member}${text.slice(alias.type.end)}` };
}

const prepend = (file: string, code: string): Planted => ({ [file]: `${code}\n${read(file)}` });

/** The module-private dialect tables PR 2 moved onto the engine overlays, which provider packages state since. */
const ABSORBED = new Set([
  "CATALOG_COMPOSERS",
  "ESTIMATING_EXPLAIN_PREFIX",
  "ESTIMATING_EXPLAIN_SESSION_MODE",
  "ProfileDialect",
  "INCOMPARABLE_TYPE",
  "UNCOUNTABLE_TYPE",
  "ESTIMATE_BUILDERS",
  "CATALOG_PLANS",
  "COMPOSED_KIND_WORDS",
  "normalizeDeclaredSchema",
  "isMissingExtensionCatalogError",
]);

/**
 * R7 over `files`: every variable, function, class, type alias, interface or enum declared under an absorbed name, and
 * every name a destructuring pattern binds. It is a name check: a table renamed past `ABSORBED` is PR 3's
 * engine id literal rule to catch.
 */
async function absorbedFindings(files: readonly string[], planted: Planted = {}): Promise<string[]> {
  const findings: string[] = [];
  const trees = await parseFiles(files, planted);
  for (const [index, file] of files.entries()) {
    const visit = (node: ts.Node): void => {
      if (
        (ts.isVariableDeclaration(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isEnumDeclaration(node) ||
          ts.isBindingElement(node)) &&
        node.name !== undefined &&
        ts.isIdentifier(node.name) &&
        ABSORBED.has(node.name.text)
      ) {
        findings.push(`${file}#${node.name.text}: R7`);
      }
      node.forEachChild(visit);
    };
    visit(trees[index]);
  }
  return findings.sort();
}

describe("the agent core names no language a pack owns", () => {
  test("the pack ids come from the manifest, one per statement language module the tree holds but SQL's", () => {
    // A statement language module is a directory under src/lib/agent/languages/.
    const modules = readdirSync(join(ROOT, LANGUAGES), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "sql")
      .map(({ name }) => name);
    // Both are empty since LibreDB's libredbkv, the last module language besides SQL, became its provider package's
    // data (#3182); the planted cases below plant a pack id of their own.
    expect([...PACK_IDS].sort()).toEqual(modules.sort());
  });

  // Each scan below starts TypeScript's API and parses through it: 1.7 s to 2.3 s on one core beside three other copies
  // of this file, so these two take the tier tests' budget.
  test("the real core sources yield exactly the allowlisted findings", async () => {
    expect(await boundaryFindings()).toEqual([]);
  }, 60_000);

  test("the scan reads real code: the core holds every allowlisted finding, and the packs hold many more", async () => {
    const core = await coreFindings(boundaryFiles());
    const expanded = Object.entries(ALLOWLIST).flatMap(([finding, count]) => Array<string>(count).fill(finding));
    expect(core.sort()).toEqual(expanded.sort());
    const packs = await coreFindings(sourcesUnder(LANGUAGES));
    // Fewer than before LibreDB's libredbkv, the last module language besides SQL, became its provider package's data
    // (#3182), and still many.
    expect(packs.length).toBeGreaterThan(50);
  }, 60_000);

  test("no allowlist entry is keyed on a declaration too wide to excuse one finding", () => {
    const wide = Object.keys(ALLOWLIST).filter((key) =>
      TOO_WIDE.has(key.slice(key.indexOf("#") + 1, key.indexOf(":"))),
    );
    expect(wide).toEqual([]);
  });
});

// A test that walks the import graph of the whole repository (these two and the tier plants below) takes
// about a second alone under coverage and exceeded the default 5 s in a loaded coverage run, so each gets the
// seam guard's 60 s budget.
describe("the language modules load in tiers", () => {
  test("the real sources hold every tier, and no cycle passes through a pack or a shared module", async () => {
    expect(await layeringFindings()).toEqual([]);
  }, 60_000);

  test("the walk reads real code: the graph holds pack modules, and the execution tier reaches the core", async () => {
    const [graph, fromIndex, fromManifest] = await withReader((reader) =>
      Promise.all([
        agentGraph(reader, {}),
        reach(reader, `${LANGUAGES}/index.ts`, {}),
        reach(reader, `${AGENT}/agent-manifest.ts`, {}),
      ]),
    );
    expect([...graph.keys()].some((file) => new RegExp(`^${LANGUAGES}/[^/]+/`).test(file))).toBe(true);
    expect(fromIndex.has(`${AGENT}/tools.ts`)).toBe(true);
    expect(fromManifest.has(`${LANGUAGES}/sql/client.ts`)).toBe(true);
    // The pre-existing `tools.ts` <-> `context-snapshot.ts` cycle passes through no pack, so R3 does not report it.
    expect(cycleText(shortestCycle(graph, `${AGENT}/tools.ts`) as string[])).toBe(
      `${AGENT}/context-snapshot.ts -> ${AGENT}/tools.ts -> ${AGENT}/context-snapshot.ts`,
    );
  }, 60_000);
});

describe("no core file declares a dialect table the engine overlays absorbed", () => {
  test("the real core sources hold R7, and the scan reads real declarations: the overlays hold one", async () => {
    expect(await absorbedFindings(coreFiles())).toEqual([]);
    // No engine overlay holds an absorbed name since PostgreSQL's, whose extension catalog error test was one, moved
    // into its provider package (#3177); the planted cases below read the declarations.
    expect(await absorbedFindings(sourcesUnder(LANGUAGES))).toEqual([]);
  });

  test("an absorbed table declared again in the core fails R7", async () => {
    const posture = `${AGENT}/posture.ts`;
    expect(await absorbedFindings(coreFiles(), prepend(posture, "const CATALOG_PLANS = {};"))).toEqual([
      `${posture}#CATALOG_PLANS: R7`,
    ]);
  });

  test("an absorbed name declared inside a function or as a type fails R7 too", async () => {
    const tools = `${AGENT}/tools.ts`;
    const nested = await plantInFunction(tools, "agentToolDefinition", "function normalizeDeclaredSchema() {}");
    expect(await absorbedFindings(coreFiles(), nested)).toEqual([`${tools}#normalizeDeclaredSchema: R7`]);
    const alias = prepend(tools, 'type ProfileDialect = "x";');
    expect(await absorbedFindings(coreFiles(), alias)).toEqual([`${tools}#ProfileDialect: R7`]);
  });

  test("an absorbed name bound by a destructuring pattern fails R7 too", async () => {
    const posture = `${AGENT}/posture.ts`;
    const planted = prepend(
      posture,
      "const { CATALOG_PLANS, x: [ESTIMATE_BUILDERS] } = { CATALOG_PLANS: {}, x: [{}] };",
    );
    expect(await absorbedFindings(coreFiles(), planted)).toEqual([
      `${posture}#CATALOG_PLANS: R7`,
      `${posture}#ESTIMATE_BUILDERS: R7`,
    ]);
  });
});

describe("planted violations yield exactly their findings", () => {
  const TOOLS = `${AGENT}/tools.ts`;
  const INVESTIGATION = `${AGENT}/investigation.ts`;
  const GOAL_VERIFIER = `${AGENT}/goal-verifier.ts`;
  /** A pack id planted beside the registry's, which holds none but `sql`'s (`packPatterns`). */
  const PLANTED = ["acmekv"];

  test("a pack id compared as a string fails R1a", async () => {
    expect(
      await boundaryFindings(
        await plantInFunction(TOOLS, "agentToolDefinition", 'if (language === "acmekv") {}'),
        [],
        PLANTED,
      ),
    ).toEqual([`${TOOLS}#agentToolDefinition: R1a "acmekv"`]);
  });

  test("a pack id as a property name fails R1b", async () => {
    expect(
      await boundaryFindings(
        await plantInFunction(INVESTIGATION, "workflowToolRules", "const x = { acmekv: 1 };"),
        [],
        PLANTED,
      ),
    ).toEqual([`${INVESTIGATION}#x: R1b acmekv`]);
  });

  test("a pack's tool imported by a named binding fails R1c and R2", async () => {
    const planted = prepend(
      INVESTIGATION,
      'import { ACMEKV_TOOL_OVERRIDES as kvTools } from "./languages/sql/definitions";',
    );
    expect(await boundaryFindings(planted, [], PLANTED)).toEqual([
      `${INVESTIGATION}#<module>: R1c ACMEKV_TOOL_OVERRIDES`,
      `${INVESTIGATION}#<module>: R2 ${LANGUAGES}/sql/definitions.ts`,
    ]);
  });

  test("a pack's server module imported under a neutral name fails R2 alone", async () => {
    const planted = prepend(INVESTIGATION, 'import * as pack from "./languages/sql/server";');
    expect(await boundaryFindings(planted)).toEqual([`${INVESTIGATION}#<module>: R2 ${LANGUAGES}/sql/server.ts`]);
  });

  test("a pack module loaded by a dynamic import or a require fails R2", async () => {
    const dynamic = await plantInFunction(
      INVESTIGATION,
      "workflowToolRules",
      'void import("./languages/sql/definitions");',
    );
    expect(await boundaryFindings(dynamic)).toEqual([`${INVESTIGATION}#<module>: R2 ${LANGUAGES}/sql/definitions.ts`]);
    const required = await plantInFunction(
      INVESTIGATION,
      "workflowToolRules",
      'void require("./languages/sql/server");',
    );
    expect(await boundaryFindings(required)).toEqual([`${INVESTIGATION}#<module>: R2 ${LANGUAGES}/sql/server.ts`]);
  });

  test("a pack id compared as a string in the MCP module fails R1a, and its facet imported there fails R2", async () => {
    const arms = `${MCP}/tools/statement-arms.ts`;
    expect(
      await boundaryFindings(
        await plantInFunction(arms, "servingStatementArms", 'if (String(arms) === "acmekv") {}'),
        [],
        PLANTED,
      ),
    ).toEqual([`${arms}#servingStatementArms: R1a "acmekv"`]);
    const facet = prepend(arms, 'import * as facet from "@/lib/agent/languages/sql/mcp";');
    expect(await boundaryFindings(facet)).toEqual([`${arms}#<module>: R2 ${LANGUAGES}/sql/mcp.ts`]);
  });

  test("a statement tool written out by name in the MCP module fails R1f", async () => {
    // A module language's tool besides SQL's had LibreDB's run_libredb_read as its last subject (#3182).
    const arms = `${MCP}/tools/statement-arms.ts`;
    expect(
      await boundaryFindings(
        await plantInFunction(arms, "servingStatementArms", 'void mcpStatementArm("run_read_query");'),
      ),
    ).toEqual([`${arms}#servingStatementArms: R1f "run_read_query"`]);
  });

  test("a name a pack owns, written in a core module or the MCP module, fails R1g", async () => {
    // Names generated at run time, planted as a pack's own: a refusal code, a shortfall and a requirement.
    const [code, shortfall, requirement] = ["CODE", "shortfall", "requirement"].map(
      (label) => `${label}-${randomUUID()}`,
    );
    const owned = [code, shortfall, requirement] as string[];
    expect(
      await boundaryFindings(
        {
          ...(await plantInFunction(TOOLS, "agentToolDefinition", `if (name === ${JSON.stringify(requirement)}) {}`)),
          ...(await plantInTypeAlias(`${AGENT}/types.ts`, "AgentReadingDenyCode", JSON.stringify(code))),
          ...(await plantInFunction(GOAL_VERIFIER, "verifyRunGoal", `const shortfall = ${JSON.stringify(shortfall)};`)),
        },
        owned,
      ),
    ).toEqual(
      [
        `${GOAL_VERIFIER}#shortfall: R1g ${JSON.stringify(shortfall)}`,
        `${TOOLS}#agentToolDefinition: R1g ${JSON.stringify(requirement)}`,
        `${AGENT}/types.ts#AgentReadingDenyCode: R1g ${JSON.stringify(code)}`,
      ].sort(),
    );
    const arms = `${MCP}/tools/statement-arms.ts`;
    expect(
      await boundaryFindings(
        await plantInFunction(arms, "servingStatementArms", `const requirement = ${JSON.stringify(requirement)};`),
        owned,
      ),
    ).toEqual([`${arms}#requirement: R1g ${JSON.stringify(requirement)}`]);
    // Unplanted, a name no pack owns is no finding.
    expect(
      await boundaryFindings(
        await plantInFunction(arms, "servingStatementArms", `const requirement = ${JSON.stringify(requirement)};`),
      ),
    ).toEqual([]);
  });

  test("the default family's row read off the facet registry in the MCP module fails R5b", async () => {
    const arms = `${MCP}/tools/statement-arms.ts`;
    expect(
      await boundaryFindings(await plantInFunction(arms, "servingStatementArms", "void agentLanguageMcpFacets().sql;")),
    ).toEqual([`${arms}#servingStatementArms: R5b sql`]);
  });

  test("a MongoDB plan stage in a sentence fails R1d", async () => {
    const planted = await plantInFunction(GOAL_VERIFIER, "goalFor", 'void "the plan reads a COLLSCAN";');
    expect(await boundaryFindings(planted)).toEqual([`${GOAL_VERIFIER}#goalFor: R1d "the plan reads a COLLSCAN"`]);
  });

  test("an operation id outside its union fails R1e", async () => {
    const planted = await plantInFunction(TOOLS, "runReadQueryTool", 'if (operation === "acmekv.query.read") {}');
    expect(await boundaryFindings(planted, [], PLANTED)).toEqual([
      `${TOOLS}#runReadQueryTool: R1e "acmekv.query.read"`,
    ]);
  });

  test("a family's verifier id written back into the core union fails R1e", async () => {
    const id = '"agent-query-optimization-acmekv.1"';
    expect(
      await boundaryFindings(await plantInTypeAlias(GOAL_VERIFIER, "AgentGoalVerifierId", id), [], PLANTED),
    ).toEqual([`${GOAL_VERIFIER}#AgentGoalVerifierId: R1e ${id}`]);
  });

  test("the default family's id compared as a string fails R5a", async () => {
    expect(
      await boundaryFindings(await plantInFunction(TOOLS, "agentToolDefinition", 'if (language === "sql") {}')),
    ).toEqual([`${TOOLS}#agentToolDefinition: R5a "sql"`]);
  });

  // Each scan below starts TypeScript's API twice: 0.7 s alone and 3.7 s to 4.2 s on one core beside three other
  // copies of this file, near bun's five-second default, so these take the tier tests' budget.
  test("the default family's row read off a language-keyed table, an alias or a pattern fails R5b", async () => {
    const scan = async (code: string): Promise<string[]> =>
      boundaryFindings(await plantInFunction(TOOLS, "agentToolDefinition", code));
    expect(await scan("void AGENT_PLAN_ESTIMATE_OPERATION.sql;")).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan('void AGENT_PLAN_ESTIMATE_OPERATION["sql"];')).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan("const v = MODULE_CLIENT_PACKS; void v.sql;")).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan("const { sql } = MODULE_SERVER_PACKS;")).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan("void manifest.AGENT_PLAN_ESTIMATE_OPERATION.sql;")).toEqual([
      `${TOOLS}#agentToolDefinition: R5b sql`,
    ]);
    // A table an accessor answers: called, aliased, called off a namespace, or imported under another name.
    expect(await scan("void workflowToolRules().sql;")).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan("const t = languageToolArms(); void t.sql;")).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan("const { sql } = agentLanguageMcpFacets();")).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    expect(await scan('void L.languageToolArms()["sql"];')).toEqual([`${TOOLS}#agentToolDefinition: R5b sql`]);
    const renamed = prepend(
      INVESTIGATION,
      'import { languageToolArms as arms } from "./languages";\nconst table = arms().sql;',
    );
    expect(await boundaryFindings(renamed)).toEqual([`${INVESTIGATION}#table: R5b sql`]);
    // A statement text's `.sql` field is no language-keyed table.
    expect(await scan("const input = { sql: 1 }; void input.sql;")).toEqual([]);
  }, 60_000);

  test("the derived language-keyed tables are the ones the core reads by family", () => {
    expect([...LANGUAGE_TABLES].sort()).toEqual([
      "AGENT_PLAN_ESTIMATE_OPERATION",
      "MODULE_CLIENT_PACKS",
      "MODULE_SERVER_PACKS",
    ]);
    expect([...LANGUAGE_TABLE_ACCESSORS].sort()).toEqual([
      "agentLanguageMcpFacets",
      "languageToolArms",
      "servedClientPacks",
      "workflowToolRules",
    ]);
  });

  test("a new reference to a default-language constant fails R5c", async () => {
    const posture = `${AGENT}/posture.ts`;
    expect(await boundaryFindings(prepend(posture, "if (x === DEFAULT_STATEMENT_LANGUAGE) {}"))).toEqual([
      `${posture}#<module>: R5c DEFAULT_STATEMENT_LANGUAGE`,
    ]);
  });

  test("an operation id of the default family fails R5e", async () => {
    expect(
      await boundaryFindings(await plantInFunction(TOOLS, "readCatalogForGrounding", 'void "sql.query.write";')),
    ).toEqual([`${TOOLS}#readCatalogForGrounding: R5e "sql.query.write"`]);
  });

  test("an engine id compared as a string fails R8a", async () => {
    const planted = await plantInFunction(
      TOOLS,
      "readCatalogForGrounding",
      'if (context.connection.type === "libredb") {}',
    );
    expect(await boundaryFindings(planted)).toEqual([`${TOOLS}#readCatalogForGrounding: R8a "libredb"`]);
  });

  test("an engine id as a property name fails R8b", async () => {
    const posture = `${AGENT}/posture.ts`;
    expect(await boundaryFindings(prepend(posture, "const T = { libredb: 1, acme: 2 };"))).toEqual([
      `${posture}#T: R8b libredb`,
    ]);
    // A total map keyed by every engine id has no exemption either: the manifest declaring one fails once per key.
    const map = `const ENGINE_MAP = { ${[...ENGINE_IDS].map((type) => `${type}: null`).join(", ")} };`;
    const planted = (await coreFindings([MANIFEST], { [MANIFEST]: `${read(MANIFEST)}\n${map}` })).filter((finding) =>
      finding.includes(": R8b "),
    );
    expect(planted).toEqual([...ENGINE_IDS].map((type) => `${MANIFEST}#ENGINE_MAP: R8b ${type}`));
  });

  test("an identifier with an engine id as a whole segment fails R8c, and one that only contains it does not", async () => {
    const posture = `${AGENT}/posture.ts`;
    expect(await boundaryFindings(prepend(posture, "function libredbThing() {}"))).toEqual([
      `${posture}#libredbThing: R8c libredbThing`,
    ]);
    expect(await boundaryFindings(prepend(posture, "const redistribute = 1;"))).toEqual([]);
    // An engine id written in camel case across its own words is still that id: `libreDb` is `libredb`.
    expect(await boundaryFindings(prepend(posture, "function libreDbPlan() {}"))).toEqual([
      `${posture}#libreDbPlan: R8c libreDbPlan`,
    ]);
  });

  test("a plan format id, an engine-prefixed literal or an engine alias fails R8d", async () => {
    const posture = `${AGENT}/posture.ts`;
    expect(
      await boundaryFindings(
        await plantInFunction(TOOLS, "readCatalogForGrounding", 'if (format === "postgres-json") {}'),
      ),
    ).toEqual([`${TOOLS}#readCatalogForGrounding: R8d "postgres-json"`]);
    // A format id with no engine in its first word is still a format: the union is read, not guessed at.
    expect(await boundaryFindings(prepend(posture, 'type F = "mysql-json" | "druid-native";'))).toEqual([
      `${posture}#F: R8d "druid-native"`,
      `${posture}#F: R8d "mysql-json"`,
    ]);
    expect(await boundaryFindings(prepend(posture, 'const mode = "libredb-showplan";'))).toEqual([
      `${posture}#mode: R8d "libredb-showplan"`,
    ]);
    expect(await boundaryFindings(prepend(posture, "const PG_SCAN_NODE = 1;"))).toEqual([
      `${posture}#PG_SCAN_NODE: R8d PG_SCAN_NODE`,
    ]);
    // An engine id spelled in an identifier stays R8c's, and a word that only contains an alias is no alias.
    expect(await boundaryFindings(prepend(posture, "const LIBREDB_SCAN_STEP = 1;"))).toEqual([
      `${posture}#LIBREDB_SCAN_STEP: R8c LIBREDB_SCAN_STEP`,
    ]);
    expect(await boundaryFindings(prepend(posture, "const pgnLimit = 1; const upgrade = 2;"))).toEqual([]);
  });

  // As the R5b scans above: 4.2 s on one core beside three other copies, so it takes the tier tests' budget.
  test("an overridable member read through a family resolver, an alias, a pattern or a projection fails R9", async () => {
    const scan = async (code: string): Promise<string[]> =>
      boundaryFindings(await plantInFunction(INVESTIGATION, "workflowToolRules", code));
    expect(await scan("void agentLanguagePack(x).server.grounding;")).toEqual([
      `${INVESTIGATION}#workflowToolRules: R9 grounding`,
    ]);
    expect(await scan("const p = languageServerPack(x); void p.workflowToolRules;")).toEqual([
      `${INVESTIGATION}#workflowToolRules: R9 workflowToolRules`,
    ]);
    expect(await scan('void languageServerPack(x)["answerNotADataRead"];')).toEqual([
      `${INVESTIGATION}#workflowToolRules: R9 answerNotADataRead`,
    ]);
    expect(await scan("const { grounding } = languageServerPack(x);")).toEqual([
      `${INVESTIGATION}#workflowToolRules: R9 grounding`,
    ]);
    expect(await scan("const { server: { grounding } } = agentLanguagePack(x);")).toEqual([
      `${INVESTIGATION}#workflowToolRules: R9 grounding`,
    ]);
    // Names are read file-wide, and `planningEngine` binds a `server` of its own, so the planted one is renamed.
    expect(await scan("const { server: family } = agentLanguagePack(x); void family.grounding;")).toEqual([
      `${INVESTIGATION}#workflowToolRules: R9 grounding`,
    ]);
    const projected = prepend(INVESTIGATION, 'import { workflowToolRules as rules } from "./languages/server";');
    expect(await boundaryFindings(projected)).toEqual([`${INVESTIGATION}#<module>: R9 workflowToolRules`]);
    const namespaced = prepend(
      INVESTIGATION,
      'import * as rules from "./languages/server"; void rules.workflowToolRules();',
    );
    expect(await boundaryFindings(namespaced)).toEqual([`${INVESTIGATION}#<module>: R9 workflowToolRules`]);
    // A pack's own member of that name, read off an engine's resolved facet, is no import of the accessor.
    expect(await scan("void runServerPack(x, y).workflowToolRules;")).toEqual([]);
    // A resolver imported under another name, or called off a namespace, is the same resolver.
    const renamed = prepend(
      INVESTIGATION,
      'import { languageServerPack as lsp } from "./languages/server"; void lsp(x).grounding;',
    );
    expect(await boundaryFindings(renamed)).toEqual([`${INVESTIGATION}#<module>: R9 grounding`]);
    const called = prepend(
      INVESTIGATION,
      'import * as L from "./languages/server"; void L.languageServerPack(x).grounding;',
    );
    expect(await boundaryFindings(called)).toEqual([`${INVESTIGATION}#<module>: R9 grounding`]);
    // A member no overlay may override is read by family.
    expect(await scan("void languageServerPack(x).adapter;")).toEqual([]);
  }, 60_000);

  test("an engine id allowlisted once and written twice in its declaration fails R4 as a surplus", async () => {
    // The MCP token type, whose first word names the product.
    const token = `${MCP}/token.ts`;
    const planted = {
      [token]: read(token).replace(
        'export const MCP_TOKEN_TYPE = "libredb-mcp+jwt";',
        'export const MCP_TOKEN_TYPE = true ? "libredb-mcp+jwt" : "libredb-mcp+jwt";',
      ),
    };
    expect(await boundaryFindings(planted)).toEqual([
      `R4 surplus: ${token}#MCP_TOKEN_TYPE: R8d "libredb-mcp+jwt" (found 2, allowed 1)`,
    ]);
  });

  test("an allowlisted id written twice fails R4 as a surplus, and one removed fails it as stale", async () => {
    const manifest = `${AGENT}/agent-manifest.ts`;
    const id = '"sql"';
    const key = `${manifest}#AgentModuleLanguageId: R5a ${id}`;
    expect(await boundaryFindings(await plantInTypeAlias(manifest, "AgentModuleLanguageId", id))).toEqual([
      `R4 surplus: ${key} (found 2, allowed 1)`,
    ]);
    const removed = {
      [manifest]: read(manifest).replace(`AgentModuleLanguageId = ${id};`, "AgentModuleLanguageId = never;"),
    };
    expect(await boundaryFindings(removed)).toEqual([`R4 stale: ${key} (found 0, allowed 1)`]);
  });

  test("the execution tier imported by tools.ts fails the server tier and closes a cycle through every pack", async () => {
    const planted = prepend(TOOLS, 'import { agentLanguagePack } from "./languages";');
    const index = `${LANGUAGES}/index.ts`;
    // The run loop's entry re-exports the declared readings' tool, which runs through tools.ts: a cycle closes there.
    expect(await layeringFindings(planted)).toEqual([
      `R3 cycle: ${LANGUAGES}/declared-execution.ts -> ${TOOLS} -> ${index} -> ${LANGUAGES}/declared-execution.ts`,
      `R3 cycle: ${index} -> ${LANGUAGES}/sql/index.ts -> ${TOOLS} -> ${index}`,
      `R3 server: ${AGENT}/context-snapshot.ts reaches ${index} through ${AGENT}/context-snapshot.ts -> ${TOOLS} -> ${index}`,
      `R3 server: ${AGENT}/schema-stats.ts reaches ${index} through ${AGENT}/schema-stats.ts -> ${TOOLS} -> ${index}`,
      `R3 server: ${TOOLS} reaches ${index} through ${TOOLS} -> ${index}`,
    ]);
  }, 60_000);

  test("the execution tier loaded by a dynamic import in tools.ts fails the server tier and closes the same cycles", async () => {
    const planted = await plantInFunction(TOOLS, "agentToolDefinition", 'void import("./languages/index");');
    const index = `${LANGUAGES}/index.ts`;
    // The run loop's entry re-exports the declared readings' tool, which runs through tools.ts: a cycle closes there.
    expect(await layeringFindings(planted)).toEqual([
      `R3 cycle: ${LANGUAGES}/declared-execution.ts -> ${TOOLS} -> ${index} -> ${LANGUAGES}/declared-execution.ts`,
      `R3 cycle: ${index} -> ${LANGUAGES}/sql/index.ts -> ${TOOLS} -> ${index}`,
      `R3 server: ${AGENT}/context-snapshot.ts reaches ${index} through ${AGENT}/context-snapshot.ts -> ${TOOLS} -> ${index}`,
      `R3 server: ${AGENT}/schema-stats.ts reaches ${index} through ${AGENT}/schema-stats.ts -> ${TOOLS} -> ${index}`,
      `R3 server: ${TOOLS} reaches ${index} through ${TOOLS} -> ${index}`,
    ]);
  }, 60_000);

  test("tools.ts imported by a client pack fails the client tier", async () => {
    const client = `${LANGUAGES}/sql/client.ts`;
    const planted = prepend(client, 'import { executeAgentOperation } from "../../tools";');
    const clients = `${LANGUAGES}/client.ts`;
    const manifest = `${AGENT}/agent-manifest.ts`;
    const claims = `${AGENT}/goal-claims.ts`;
    const toTools = `${manifest} -> ${clients} -> ${client} -> ${TOOLS}`;
    // The manifest loads the client packs, and the verifiers load the manifest, so the verifier closure fails too.
    // `tools.ts` reads the server registry, whose run resolver reads `statementFamilyOf`: a cycle closes there, the
    // shortest through the server registry, so the one through the manifest it reads is not the one reported. The
    // registry composes its client facets with the module languages' through `declared-registry.ts`: a cycle closes
    // there too. It is the
    // entry of a curated reading's resume sentence (`declared-readings.ts`), which reads that registry: one more closes.
    // It composes a declared recommendation card (`declared-card.ts`), which reads the same registry: and one more.
    // The verdict reads the module languages' client facets to tell a declared language's rule form, so its closure
    // reaches them directly.
    // `tools.ts` reads `statementFamilyOf` itself too, so the shortest cycle through the client packs closes on it.
    // The SQL statement card reads the manifest's plan operations, so a cycle closes there from its importer.
    const toCard = `${manifest} -> ${clients} -> ${client} -> ${TOOLS} -> ${LANGUAGES}/server.ts`;
    expect(await layeringFindings(planted)).toEqual([
      `R3 client: ${clients} reaches ${TOOLS} through ${clients} -> ${client} -> ${TOOLS}`,
      `R3 client: ${client} reaches ${TOOLS} through ${client} -> ${TOOLS}`,
      `R3 cycle: ${toCard} -> ${LANGUAGES}/sql/recommendation.ts -> ${manifest}`,
      `R3 cycle: ${clients} -> ${client} -> ${TOOLS} -> ${clients}`,
      `R3 cycle: ${clients} -> ${client} -> ${TOOLS} -> ${LANGUAGES}/server.ts -> ${clients}`,
      `R3 cycle: ${clients} -> ${client} -> ${TOOLS} -> ${LANGUAGES}/server.ts -> ${LANGUAGES}/declared-card.ts -> ${LANGUAGES}/declared-registry.ts -> ${clients}`,
      `R3 cycle: ${clients} -> ${client} -> ${TOOLS} -> ${LANGUAGES}/server.ts -> ${LANGUAGES}/declared-readings.ts -> ${LANGUAGES}/declared-registry.ts -> ${clients}`,
      `R3 cycle: ${clients} -> ${client} -> ${TOOLS} -> ${LANGUAGES}/server.ts -> ${LANGUAGES}/declared-registry.ts -> ${clients}`,
      `R3 verifier: ${claims} reaches ${TOOLS} through ${claims} -> ${toTools}`,
      `R3 verifier: ${GOAL_VERIFIER} reaches ${TOOLS} through ${GOAL_VERIFIER} -> ${clients} -> ${client} -> ${TOOLS}`,
      `R3 verifier: ${LANGUAGES}/verifiers.ts reaches ${TOOLS} through ${LANGUAGES}/verifiers.ts -> ${LANGUAGES}/declared-verifiers.ts -> ${claims} -> ${toTools}`,
    ]);
  }, 60_000);

  test("a builtin imported by a client pack fails the client tier", async () => {
    const client = `${LANGUAGES}/sql/client.ts`;
    const clients = `${LANGUAGES}/client.ts`;
    expect(await layeringFindings(prepend(client, 'import "node:fs";'))).toEqual([
      `R3 client: ${clients} reaches package:node:fs through ${clients} -> ${client} -> package:node:fs`,
      `R3 client: ${client} reaches package:node:fs through ${client} -> package:node:fs`,
    ]);
  }, 60_000);

  // The language verifier tier's plants left: no module language keeps a verifiers module since MongoDB's move took
  // the last (kubectl's left with Kubernetes').

  // The cases "an engine module imported by the core fails R2", "the execution tier imported by an engine server
  // overlay fails the server tier and closes a cycle" and the four "... imported at run time by an engine overlay
  // closes a cycle" planted in an engine's overlay module, which the generated legacy overlay index imports: no engine
  // module is left since LibreDB's, the last, moved into its provider package (#3182), and the legacy agent leg goes
  // with PP398. A package engine's overlay is its declaration's data, which imports nothing.

  test("the MCP module or the execution tier imported by an MCP facet fails the mcp tier", async () => {
    const facet = `${LANGUAGES}/sql/mcp.ts`;
    const registry = `${LANGUAGES}/mcp.ts`;
    const output = `${MCP}/output.ts`;
    expect(await layeringFindings(prepend(facet, 'import "@/lib/mcp/output";'))).toEqual([
      `R3 mcp: ${registry} reaches ${output} through ${registry} -> ${facet} -> ${output}`,
      `R3 mcp: ${facet} reaches ${output} through ${facet} -> ${output}`,
    ]);
    const index = `${LANGUAGES}/index.ts`;
    expect(await layeringFindings(prepend(registry, 'import "./index";'))).toEqual([
      `R3 mcp: ${registry} reaches ${index} through ${registry} -> ${index}`,
    ]);
  }, 60_000);
});
