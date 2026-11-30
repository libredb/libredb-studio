/**
 * What the server does differently for each statement language agent mode reads in.
 *
 * Server only. `agent-manifest.ts` holds the facts a browser may read (which engine speaks which language, which
 * workflows a language offers, the copy the rail shows); the server packs hold the behaviour that must stay on the
 * server: the statement text a model's argument is read as, the descriptor a model-written read is evaluated under,
 * the repair ledger's identity of one call, and the advice a refused read carries back. The adapters reach
 * `node:crypto`, which is why they are separate modules and why nothing a client component imports may reach them.
 *
 * The record holds every module language (`AgentModuleLanguageId`), so a later module language does not compile until
 * it registers its pack here, and then every language the installed server catalog grants a served engine as data
 * (`servedLanguageData` in src/lib/db/operations/served-language-data.ts, branded by `composeDeclaredLanguages` in
 * `declared-registry.ts`), composed from its data by `declared-server.ts`; a declared language contributes nothing to the merged
 * tables below. The record is composed after boot, on its first read, once per installed catalog: nothing declared is
 * composed when this module loads, and every read, a module language's included, refuses a read while boot has begun
 * and not yet installed the catalog, or after a boot that ended by an error, with the accessor's named errors. A
 * language id the record does not hold can still arrive from a ledger, and reaching one is a named error rather than
 * a quiet fall back to SQL: a statement fingerprinted as SQL, or refused with a SQL sentence, is a wrong answer that
 * looks like a right one.
 *
 * Beside the server packs it composes the server's registry of client facets, `servedClientPacks`, and the
 * availability tables over it, `servedAvailabilityTables`, once per installed catalog: every client fact the server
 * reads of a language (whether it is one, which the run header check asks, its availability, its variants, its copy, an
 * engine's granted language and client facet, MCP's arms) comes from this registry, composed by `clientPacksOf` in
 * `declared-registry.ts` from the languages the installed catalog grants, so a language only a provider package declares
 * is known on the server.
 */
import { packageServerDialect } from "../package-dialect";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import { servedEngines } from "@/lib/db/server-catalog";
import {
  AGENT_REQUIREMENT_ENGINES,
  type AgentAvailabilityTables,
  type AgentModuleLanguageId,
  type AgentStatementLanguageId,
} from "../agent-manifest";
import { mergeDisjoint } from "../disjoint-merge";
import { UNAVAILABLE_TEXT } from "../tool-contracts";
import type { AgentRunWorkflowType } from "../types";
import { INFLUXQL_SERVER_PACK } from "./influxql/server";
import { KUBECTL_SERVER_PACK } from "./kubectl/server";
import { LIBREDBKV_SERVER_PACK } from "./libredbkv/server";
import { MONGO_SERVER_PACK } from "./mongo/server";
import { WEAVIATEAPI_SERVER_PACK } from "./weaviateapi/server";
import { QDRANTAPI_SERVER_PACK } from "./qdrantapi/server";
import { CYPHER_SERVER_PACK } from "./cypher/server";
import { MILVUSRPC_SERVER_PACK } from "./milvusrpc/server";
import { REDISCLI_SERVER_PACK } from "./rediscli/server";
import { ETCDCTL_SERVER_PACK } from "./etcdctl/server";
import { OXIACLI_SERVER_PACK } from "./oxiacli/server";
import { RABBITREAD_SERVER_PACK } from "./rabbitread/server";
import { S3API_SERVER_PACK } from "./s3api/server";
import { FSQUERY_SERVER_PACK } from "./fsquery/server";
import { SNMPGET_SERVER_PACK } from "./snmpget/server";
import { NETCONFRPC_SERVER_PACK } from "./netconfrpc/server";
import { MODBUSREAD_SERVER_PACK } from "./modbusread/server";
import { PROMQL_SERVER_PACK } from "./promql/server";
import { OPCUAREAD_SERVER_PACK } from "./opcuaread/server";
import { MTCONNECTREAD_SERVER_PACK } from "./mtconnectread/server";
import type { AgentClientPacks } from "./client";
import type { DeclaredAgentLanguage } from "./declared-client";
import { clientPacksOf, composeDeclaredLanguages } from "./declared-registry";
import { composeDeclaredServerPack } from "./declared-server";
import type {
  AgentLanguageClientPack,
  AgentLanguageServerAdapter,
  AgentLanguageServerPack,
  EvidenceToolName,
} from "./pack";
import { SQL_STATEMENT_DEFINITIONS } from "./sql/definitions";
import { SQL_RECOMMEND_CHANGE } from "./sql/recommendation";
import { SQL_SERVER_PACK } from "./sql/server";

/**
 * The language a curated call is fingerprinted and refused in. Its `operations:` or `objects:` key is no statement in
 * any language, so it reads the default family's adapter and advice whatever the run's language.
 */
export const CURATED_CALL_LANGUAGE = "sql" as const satisfies AgentStatementLanguageId;

const MODULE_SERVER_PACKS = Object.freeze({
  sql: SQL_SERVER_PACK,
  kubectl: KUBECTL_SERVER_PACK,
  mongo: MONGO_SERVER_PACK,
  libredbkv: LIBREDBKV_SERVER_PACK,
  influxql: INFLUXQL_SERVER_PACK,
  weaviateapi: WEAVIATEAPI_SERVER_PACK,
  qdrantapi: QDRANTAPI_SERVER_PACK,
  cypher: CYPHER_SERVER_PACK,
  milvusrpc: MILVUSRPC_SERVER_PACK,
  rediscli: REDISCLI_SERVER_PACK,
  etcdctl: ETCDCTL_SERVER_PACK,
  oxiacli: OXIACLI_SERVER_PACK,
  rabbitread: RABBITREAD_SERVER_PACK,
  s3api: S3API_SERVER_PACK,
  fsquery: FSQUERY_SERVER_PACK,
  snmpget: SNMPGET_SERVER_PACK,
  netconfrpc: NETCONFRPC_SERVER_PACK,
  modbusread: MODBUSREAD_SERVER_PACK,
  promql: PROMQL_SERVER_PACK,
  opcuaread: OPCUAREAD_SERVER_PACK,
  mtconnectread: MTCONNECTREAD_SERVER_PACK,
} satisfies Record<AgentModuleLanguageId, AgentLanguageServerPack>);

/**
 * The server's composition of the declared languages it serves, with each one's server facet, the registry of client
 * facets over the module languages and them, and the availability tables over that registry.
 */
interface ServedServerPacks {
  readonly declared: readonly DeclaredAgentLanguage[];
  readonly clientPacks: AgentClientPacks;
  readonly availabilityTables: AgentAvailabilityTables;
  readonly packs: Readonly<Record<AgentStatementLanguageId, AgentLanguageServerPack>>;
  readonly workflowToolRules: Readonly<
    Record<AgentStatementLanguageId, Readonly<Partial<Record<AgentRunWorkflowType, string>>>>
  >;
}

/** Each composition, by the branded list of declared languages it was composed from. */
const SERVED_SERVER_PACKS = new WeakMap<readonly DeclaredAgentLanguage[], ServedServerPacks>();

/**
 * The server packs of the installed catalog: the module languages' and each served declared language's, its server
 * facet composed from its data, a plan or a profile answered in Studio's words; and the client facets of the same
 * languages, a declared language's composed from its data (`clientPacksOf`); composed once per installed catalog.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where a granted name is a module language's or two served engines state it.
 */
function servedServerPacks(): ServedServerPacks {
  const declared = composeDeclaredLanguages(servedLanguageData());
  let served = SERVED_SERVER_PACKS.get(declared);
  if (served === undefined) {
    const packs: Readonly<Record<string, AgentLanguageServerPack>> = Object.fromEntries(
      declared.map(({ id, agent }) => [
        id,
        composeDeclaredServerPack(id, agent, UNAVAILABLE_TEXT.ANSWER_NOT_A_DATA_READ),
      ]),
    );
    const clientPacks = clientPacksOf(declared);
    served = Object.freeze({
      declared,
      clientPacks,
      availabilityTables: Object.freeze({
        packs: clientPacks,
        requirementEngines: servedRequirementEngines(),
      }),
      packs: Object.freeze({ ...MODULE_SERVER_PACKS, ...packs }),
      workflowToolRules: Object.freeze({
        ...MODULE_WORKFLOW_TOOL_RULES,
        ...Object.fromEntries(Object.entries(packs).map(([id, pack]) => [id, pack.workflowToolRules])),
      }),
    });
    SERVED_SERVER_PACKS.set(declared, served);
  }
  return served;
}

/**
 * The engines each listed requirement holds on, over the installed catalog: `AGENT_REQUIREMENT_ENGINES`, each list as it
 * is, with each served provider package engine that has a dialect (`packageServerDialect`, one whose register row grants
 * the SQL language) appended, in catalog order, to the SQL requirements its dialect supplies: `sql-catalog` where it
 * composes a catalog read, and `sql-composers` where it composes an estimating plan too, as the client dialects answer a
 * bundled engine's (`enginesSupporting`). Where no served package engine has a dialect it is `AGENT_REQUIREMENT_ENGINES`
 * itself, by reference. No function of a package is called to decide it.
 */
function servedRequirementEngines(): AgentAvailabilityTables["requirementEngines"] {
  const catalog: string[] = [];
  const composers: string[] = [];
  for (const engine of servedEngines().values()) {
    const dialect = packageServerDialect(engine);
    if (dialect === undefined || dialect.catalogRead === "unsupported") continue;
    catalog.push(engine.id);
    if (dialect.planEstimate !== "unsupported") composers.push(engine.id);
  }
  if (catalog.length === 0) return AGENT_REQUIREMENT_ENGINES;
  return Object.freeze({
    ...AGENT_REQUIREMENT_ENGINES,
    "sql-catalog": Object.freeze([...AGENT_REQUIREMENT_ENGINES["sql-catalog"], ...catalog]),
    "sql-composers": Object.freeze([...AGENT_REQUIREMENT_ENGINES["sql-composers"], ...composers]),
  });
}

/**
 * The server pack for `language`, or a named error when the id is not a language this server knows.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function languageServerPack(language: AgentStatementLanguageId): AgentLanguageServerPack {
  const { packs } = servedServerPacks();
  const pack = Object.hasOwn(packs, language) ? packs[language] : undefined;
  if (pack === undefined) throw new Error(`no server adapter for ${language}`);
  return pack;
}

/**
 * The server adapter for `language`, or the same named error as `languageServerPack`.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function languageServer(language: AgentStatementLanguageId): AgentLanguageServerAdapter {
  return languageServerPack(language).adapter;
}

/**
 * The server's registry of client facets: every module language's own, and each served declared language's, composed
 * from the data the installed catalog grants (`clientPacksOf` in `declared-registry.ts`), the very registry object the
 * server's client catalog composes an engine's agent rail words from; frozen, composed once per installed catalog. Every server reader of a language's client
 * facts is handed it: the run header check, the granted language of an engine, the engine packs, the run loop's
 * variants and copy, the workflow classifier, and the start and classify routes through `servedAvailabilityTables`.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where a granted name is a module language's or two served engines state it.
 */
export function servedClientPacks(): AgentClientPacks {
  return servedServerPacks().clientPacks;
}

/**
 * The tables the server decides a workflow's availability from (`workflowAvailability` and `openWorkflows` in
 * `agent-manifest.ts`): its registry of client facets (`servedClientPacks`) and the engines each listed requirement
 * holds on, a served provider package SQL engine's among them (`servedRequirementEngines`); frozen, composed once per
 * installed catalog.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where a granted name is a module language's or two served engines state it.
 */
export function servedAvailabilityTables(): AgentAvailabilityTables {
  return servedServerPacks().availabilityTables;
}

/**
 * The client facet the server reads for `language`, from its registry (`servedClientPacks`): a module language's own,
 * or a served declared language's. `index.ts`, MCP's statement arms and the run loop's copy read a language's client
 * facts through it, so a language only the installed catalog serves has them on the server.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where neither a module language nor a served declared language is `language`.
 */
export function serverLanguageClientPack(language: AgentStatementLanguageId): AgentLanguageClientPack {
  const packs = servedClientPacks();
  if (!Object.hasOwn(packs, language)) throw new Error(`no client facet for ${language}`);
  return packs[language];
}

/**
 * The default family's statement-tool definitions: `inspect_schema`, `run_read_query`, `inspect_plan` and
 * `profile_table`. `AGENT_TOOL_DEFINITIONS` spreads them first, and every family's `toolOverrides` replace them by name.
 */
export const REFERENCE_STATEMENT_DEFINITIONS = SQL_STATEMENT_DEFINITIONS;

/**
 * The default family's `recommend_change` definition and the statement card it offers. `AGENT_TOOL_DEFINITIONS` holds
 * the definition, and `recommendChangeTool` reads a call with the card wherever the offered definition is this one:
 * every workflow whose family's `toolOverrides` leave `recommend_change` alone.
 */
export const REFERENCE_RECOMMEND_CHANGE = SQL_RECOMMEND_CHANGE;
export const REFERENCE_RECOMMENDATION_CARD = SQL_SERVER_PACK.recommendationCard;

/**
 * Every pack's base definitions, the tools only one language offers. Global by tool name, because
 * `AGENT_TOOL_DEFINITIONS` spreads it where those tools always stood, and a name two packs both define fails at load.
 */
export const LANGUAGE_BASE_DEFINITIONS = mergeDisjoint(
  [
    SQL_SERVER_PACK.baseDefinitions,
    KUBECTL_SERVER_PACK.baseDefinitions,
    MONGO_SERVER_PACK.baseDefinitions,
    LIBREDBKV_SERVER_PACK.baseDefinitions,
    INFLUXQL_SERVER_PACK.baseDefinitions,
    WEAVIATEAPI_SERVER_PACK.baseDefinitions,
    QDRANTAPI_SERVER_PACK.baseDefinitions,
    CYPHER_SERVER_PACK.baseDefinitions,
    MILVUSRPC_SERVER_PACK.baseDefinitions,
    REDISCLI_SERVER_PACK.baseDefinitions,
    ETCDCTL_SERVER_PACK.baseDefinitions,
    OXIACLI_SERVER_PACK.baseDefinitions,
    RABBITREAD_SERVER_PACK.baseDefinitions,
    S3API_SERVER_PACK.baseDefinitions,
    FSQUERY_SERVER_PACK.baseDefinitions,
    SNMPGET_SERVER_PACK.baseDefinitions,
    NETCONFRPC_SERVER_PACK.baseDefinitions,
    MODBUSREAD_SERVER_PACK.baseDefinitions,
    PROMQL_SERVER_PACK.baseDefinitions,
    OPCUAREAD_SERVER_PACK.baseDefinitions,
    MTCONNECTREAD_SERVER_PACK.baseDefinitions,
  ],
  "LANGUAGE_BASE_DEFINITIONS",
);

/** The module languages' tool rules by language, then by workflow: each pack's own record, the very object it holds. */
const MODULE_WORKFLOW_TOOL_RULES = Object.freeze({
  sql: SQL_SERVER_PACK.workflowToolRules,
  kubectl: KUBECTL_SERVER_PACK.workflowToolRules,
  mongo: MONGO_SERVER_PACK.workflowToolRules,
  libredbkv: LIBREDBKV_SERVER_PACK.workflowToolRules,
  influxql: INFLUXQL_SERVER_PACK.workflowToolRules,
  weaviateapi: WEAVIATEAPI_SERVER_PACK.workflowToolRules,
  qdrantapi: QDRANTAPI_SERVER_PACK.workflowToolRules,
  cypher: CYPHER_SERVER_PACK.workflowToolRules,
  milvusrpc: MILVUSRPC_SERVER_PACK.workflowToolRules,
  rediscli: REDISCLI_SERVER_PACK.workflowToolRules,
  etcdctl: ETCDCTL_SERVER_PACK.workflowToolRules,
  oxiacli: OXIACLI_SERVER_PACK.workflowToolRules,
  rabbitread: RABBITREAD_SERVER_PACK.workflowToolRules,
  s3api: S3API_SERVER_PACK.workflowToolRules,
  fsquery: FSQUERY_SERVER_PACK.workflowToolRules,
  snmpget: SNMPGET_SERVER_PACK.workflowToolRules,
  netconfrpc: NETCONFRPC_SERVER_PACK.workflowToolRules,
  modbusread: MODBUSREAD_SERVER_PACK.workflowToolRules,
  promql: PROMQL_SERVER_PACK.workflowToolRules,
  opcuaread: OPCUAREAD_SERVER_PACK.workflowToolRules,
  mtconnectread: MTCONNECTREAD_SERVER_PACK.workflowToolRules,
} satisfies Record<AgentModuleLanguageId, Partial<Record<AgentRunWorkflowType, string>>>);

/**
 * The tool rules by language, then by workflow: each pack's own record, the very object it holds, a served declared
 * language's after the module languages', composed once per installed catalog. The SQL record is total. A language
 * holds rules for the workflows it has a variant of, and no more: `systemPrompt` throws for an agent-mode run whose
 * language has none, which `requiredVariant` would already have refused. `operations` sends no statement in any
 * language, so every pack holds the SQL rules for it, `OPERATIONS_TOOL_RULE` in `shared.ts`.
 *
 * Exported so `tests/unit/lib/agent/tool-offer-census.test.ts` can hold every rule to the tools its variant offers:
 * a rule naming a tool the run does not hold costs the run a turn on "there is no tool called ..." (#350).
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function workflowToolRules(): Readonly<
  Record<AgentStatementLanguageId, Readonly<Partial<Record<AgentRunWorkflowType, string>>>>
> {
  return servedServerPacks().workflowToolRules;
}

/**
 * Every pack's shortfall notices. Global by shortfall, because a resumed run is judged by its persisted verdict
 * whatever its language, and a shortfall two packs both speak for fails at load.
 */
export const LANGUAGE_SHORTFALL_NOTICES = mergeDisjoint(
  [
    SQL_SERVER_PACK.shortfallNotices,
    KUBECTL_SERVER_PACK.shortfallNotices,
    MONGO_SERVER_PACK.shortfallNotices,
    LIBREDBKV_SERVER_PACK.shortfallNotices,
    INFLUXQL_SERVER_PACK.shortfallNotices,
    WEAVIATEAPI_SERVER_PACK.shortfallNotices,
    QDRANTAPI_SERVER_PACK.shortfallNotices,
    CYPHER_SERVER_PACK.shortfallNotices,
    MILVUSRPC_SERVER_PACK.shortfallNotices,
    REDISCLI_SERVER_PACK.shortfallNotices,
    ETCDCTL_SERVER_PACK.shortfallNotices,
    OXIACLI_SERVER_PACK.shortfallNotices,
    RABBITREAD_SERVER_PACK.shortfallNotices,
    S3API_SERVER_PACK.shortfallNotices,
    FSQUERY_SERVER_PACK.shortfallNotices,
    SNMPGET_SERVER_PACK.shortfallNotices,
    NETCONFRPC_SERVER_PACK.shortfallNotices,
    MODBUSREAD_SERVER_PACK.shortfallNotices,
    PROMQL_SERVER_PACK.shortfallNotices,
    OPCUAREAD_SERVER_PACK.shortfallNotices,
    MTCONNECTREAD_SERVER_PACK.shortfallNotices,
  ],
  "LANGUAGE_SHORTFALL_NOTICES",
);

/**
 * What a run is told the moment it holds a usage reading. kubectl is the one pack that supplies it, which
 * `tests/unit/lib/agent/languages.test.ts` holds, so the run loop reads it here.
 */
export const LANGUAGE_USAGE_BAR_NOTICE: string = KUBECTL_SERVER_PACK.usageBarNotice;

/**
 * The bar's trigger: the evidence tool whose reading, once it lands as that tool's event, makes the bar due. Supplied
 * by the pack that supplies the notice, so the run loop names no tool of its own for it.
 */
export const LANGUAGE_USAGE_BAR_TOOL: EvidenceToolName = KUBECTL_SERVER_PACK.usageBarTool;
