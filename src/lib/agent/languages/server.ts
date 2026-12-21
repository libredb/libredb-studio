/**
 * What the server does differently for each statement language agent mode reads in.
 *
 * Server only. `agent-manifest.ts` holds the facts a browser may read (which engine speaks which language, which
 * workflows a language offers, the copy the rail shows); the server packs hold the behaviour that must stay on the
 * server: the statement text a model's argument is read as, the descriptor a model-written read is evaluated under,
 * the repair ledger's identity of one call, and the advice a refused read carries back. The adapters reach
 * `node:crypto`, which is why they are separate modules and why nothing a client component imports may reach them.
 *
 * The record holds every module language (`AgentModuleLanguageId`): SQL's pack; and then every language the installed
 * server catalog grants a served engine as data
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
 *
 * It is also the core's entry to the readings a provider package's statement language states
 * (`./declared-readings.ts`), each read from the same installed catalog: what a resumed run is told of an event a
 * reading wrote, `declaredPriorProgress`, and the notice a report held for a declared shortfall is answered in,
 * `declaredShortfallNotice`, both read by the run's language; and the run store's read of a stored event in the flat
 * form a module language wrote before its language moved into a package, `readFlatDeclaredEvidence`. A served declared
 * language's recommendation card is composed here (`composeDeclaredCard` in `./declared-card.ts`) and handed to its
 * server facet, as is its inventory check where its text request form states one (`composeDeclaredInventoryCheck` in
 * `./declared-inventory-check.ts`, over `servedLanguageInventoryCheck`), and what a resumed run is told of a stored
 * card is `declaredCardPriorProgress`, read by the run's language.
 *
 * And it answers the server facet one run reads, `runServerPack`: the family pack of the run's language, with the
 * planning a provider package engine's overlay states as data (`packageServerFacet` in ../package-dialect.ts) where the
 * engine speaks that family.
 */
import { packageServerDialect, packageServerFacet } from "../package-dialect";
import {
  servedLanguageAdmission,
  servedLanguageData,
  servedLanguageInventoryCheck,
} from "@/lib/db/operations/served-language-data";
import { servedEngineRecord, servedEngines } from "@/lib/db/server-catalog";
import {
  AGENT_REQUIREMENT_ENGINES,
  type AgentAvailabilityTables,
  type AgentModuleLanguageId,
  type AgentStatementLanguageId,
} from "../agent-manifest";
import { mergeDisjointMembers } from "../disjoint-merge";
import { AGENT_ANSWER_CONTRACT, UNAVAILABLE_TEXT } from "../tool-contracts";
import type { AgentRunWorkflowType } from "../types";
import { type AgentClientPacks, grantedAgentStatementLanguage, MODULE_CLIENT_PACKS, statementFamilyOf } from "./client";
import type { DeclaredAgentLanguage } from "./declared-client";
import { clientPacksOf, composeDeclaredLanguages } from "./declared-registry";
import { composeDeclaredCard } from "./declared-card";
import { composeDeclaredInventoryCheck } from "./declared-inventory-check";
import { composeDeclaredServerPack } from "./declared-server";
import type { AgentLanguageClientPack, AgentLanguageServerAdapter, AgentLanguageServerPack } from "./pack";
import type { AgentCoreToolName } from "../tools";
import { SQL_STATEMENT_DEFINITIONS } from "./sql/definitions";
import { SQL_RECOMMEND_CHANGE } from "./sql/recommendation";
import { SQL_SERVER_PACK } from "./sql/server";

export { declaredCardPriorProgress } from "./declared-card";
export { declaredPriorProgress, declaredShortfallNotice, readFlatDeclaredEvidence } from "./declared-readings";

/**
 * The language a curated call is fingerprinted and refused in. Its `operations:` or `objects:` key is no statement in
 * any language, so it reads the default family's adapter and advice whatever the run's language.
 */
export const CURATED_CALL_LANGUAGE = "sql" as const satisfies AgentStatementLanguageId;

/**
 * The tools each workflow of a module language offers, as its server facet lists them: its client variants' own arrays,
 * frozen, in their order, since every tool a module language offers is Studio's own, resolved by its name.
 */
function moduleWorkflowTools(
  variants: Readonly<Record<string, { readonly tools: readonly AgentCoreToolName[] }>>,
): AgentLanguageServerPack["workflowTools"] {
  return Object.freeze(Object.fromEntries(Object.entries(variants).map(([workflow, { tools }]) => [workflow, tools])));
}

export const MODULE_SERVER_PACKS = Object.freeze({
  sql: Object.freeze({ ...SQL_SERVER_PACK, workflowTools: moduleWorkflowTools(MODULE_CLIENT_PACKS.sql.variants) }),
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
      declared.map(({ id, agent }) => {
        const inventoryCheck = servedLanguageInventoryCheck(id);
        return [
          id,
          composeDeclaredServerPack(
            id,
            agent,
            UNAVAILABLE_TEXT.ANSWER_NOT_A_DATA_READ,
            AGENT_ANSWER_CONTRACT,
            servedLanguageAdmission(id),
            agent.card === undefined ? undefined : composeDeclaredCard(agent.card),
            inventoryCheck === null ? undefined : composeDeclaredInventoryCheck(inventoryCheck),
          ),
        ];
      }),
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
 * composes a catalog read, and `sql-composers` where it composes an estimating plan too. Where no served package engine has a dialect it is `AGENT_REQUIREMENT_ENGINES`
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
 * The server facet one run reads: the family its persisted `language` names (`statementFamilyOf`), with the planning
 * the overlay of engine `id` states as data (`packageServerFacet`) where the engine's granted language is that family,
 * so a re-typed connection reads the family pack. Every engine is a provider package's, so no other overlay exists. An
 * unknown language is `languageServerPack`'s named error.
 *
 * @throws {UnknownProviderError | ProviderUnavailableError} For an id the server's engine catalog serves no record of.
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function runServerPack(language: AgentStatementLanguageId | undefined, id: string): AgentLanguageServerPack {
  const engine = servedEngineRecord(id);
  const family = statementFamilyOf(language);
  const base = languageServerPack(family);
  if (grantedAgentStatementLanguage(engine, servedClientPacks()) !== family) return base;
  return packageServerFacet(engine, base);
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
 * The default family's `recommend_change` definition, carrying the statement card. `AGENT_TOOL_DEFINITIONS` holds it,
 * and `recommendChangeTool` reads a call with its card wherever it is the offered definition: every workflow whose
 * family's `toolOverrides` leave `recommend_change` alone.
 */
export const REFERENCE_RECOMMEND_CHANGE = SQL_RECOMMEND_CHANGE;

/**
 * Every pack's base definitions, the tools only one language offers. Global by tool name, because
 * `AGENT_TOOL_DEFINITIONS` spreads it where those tools always stood, and a name two packs both define fails at load.
 */
export const LANGUAGE_BASE_DEFINITIONS = mergeDisjointMembers(
  MODULE_SERVER_PACKS,
  "baseDefinitions",
  "LANGUAGE_BASE_DEFINITIONS",
);

/** The module languages' tool rules by language, then by workflow: each pack's own record, the very object it holds. */
const MODULE_WORKFLOW_TOOL_RULES = Object.freeze(
  Object.fromEntries(Object.entries(MODULE_SERVER_PACKS).map(([id, pack]) => [id, pack.workflowToolRules])) as Record<
    AgentModuleLanguageId,
    Readonly<Partial<Record<AgentRunWorkflowType, string>>>
  >,
);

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
export const LANGUAGE_SHORTFALL_NOTICES = mergeDisjointMembers(
  MODULE_SERVER_PACKS,
  "shortfallNotices",
  "LANGUAGE_SHORTFALL_NOTICES",
);
