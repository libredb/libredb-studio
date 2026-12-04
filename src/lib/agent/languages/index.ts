/**
 * The statement language packs, whole (#1821): the resolver the run loop (`investigation.ts`) reads.
 *
 * Execution tier. A pack's execution facet runs through the audited call in `tools.ts`, so this module sits above
 * `tools.ts`, and only the run loop imports it. `tools.ts` reads the server facet alone, through `languageServerPack`
 * in `server.ts`, which returns the very object a pack here holds.
 *
 * The record holds every module language (`AgentModuleLanguageId`): SQL's pack, and every other module language's
 * composed from the generated indexes of its facets, whose rows `bun run engines:generate` writes from the declarations
 * and each language's own modules, so a module language's move edits nothing here; and then every language the
 * installed server catalog grants a served engine as data
 * (`servedLanguageData` in src/lib/db/operations/served-language-data.ts), whole: the client facet the server reads
 * for it (`serverLanguageClientPack`) and the server facet `server.ts` holds, and an execution facet with no tool arm
 * and no evidence tool, since a declared language's variants offer the read, the report and, in a data analysis
 * variant, present_answer, none of which is executed by a language's arm. The record is
 * composed after boot, on its first read, once per installed catalog, and every read refuses a read made while boot
 * has begun and not yet installed the catalog, or after a boot that ended by an error, with the accessor's named
 * errors. A language id the record does not hold can still arrive from a ledger, and reaching one is a named error
 * rather than a quiet fall back to SQL.
 */
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import type { AgentModuleLanguageId, AgentStatementLanguageId } from "../agent-manifest";
import { mergeDisjointMembers } from "../disjoint-merge";
import type { DeclaredAgentLanguage } from "./declared-client";
import { composeDeclaredLanguages } from "./declared-registry";
import { LEGACY_LANGUAGE_CLIENT_PACKS } from "./engines/legacy-language-client-packs.generated";
import { LEGACY_LANGUAGE_EXECUTIONS } from "./engines/legacy-language-executions.generated";
import type { LegacyModuleLanguageId } from "./engines/legacy-language-families.generated";
import { LEGACY_LANGUAGE_SERVER_PACKS } from "./engines/legacy-language-server-packs.generated";
import type {
  AgentEvidenceTool,
  AgentLanguageExecutionPack,
  AgentLanguagePack,
  EvidenceToolName,
  LanguageToolArms,
} from "./pack";
import { languageServerPack, serverLanguageClientPack } from "./server";
import { SQL_PACK } from "./sql/index";

/**
 * Each module language's execution facet: SQL's, and every other module language's from the generated execution facets
 * index, the shared one with no tool where the language has no `execution.ts`.
 */
const MODULE_EXECUTIONS = Object.freeze({
  sql: SQL_PACK.execution,
  ...LEGACY_LANGUAGE_EXECUTIONS,
} satisfies Record<AgentModuleLanguageId, AgentLanguageExecutionPack>);

/**
 * Each module language's whole pack: SQL's, and every other module language's composed from the generated indexes of
 * its client, server and execution facets, so each facet is the very object its tier's accessor returns.
 */
const MODULE_PACKS: Readonly<Record<AgentModuleLanguageId, AgentLanguagePack>> = Object.freeze({
  sql: SQL_PACK,
  ...(Object.fromEntries(
    (Object.keys(LEGACY_LANGUAGE_EXECUTIONS) as LegacyModuleLanguageId[]).map((id): [string, AgentLanguagePack] => [
      id,
      Object.freeze({
        id,
        client: LEGACY_LANGUAGE_CLIENT_PACKS[id],
        server: LEGACY_LANGUAGE_SERVER_PACKS[id],
        execution: LEGACY_LANGUAGE_EXECUTIONS[id],
      }),
    ]),
  ) as Record<LegacyModuleLanguageId, AgentLanguagePack>),
});

/** The packs of one installed catalog, and their tool arms by language. */
interface ServedPacks {
  readonly packs: Readonly<Record<AgentStatementLanguageId, AgentLanguagePack>>;
  readonly arms: Readonly<Record<AgentStatementLanguageId, LanguageToolArms>>;
}

/** Each composition, by the branded list of declared languages it was composed from. */
const SERVED_PACKS = new WeakMap<readonly DeclaredAgentLanguage[], ServedPacks>();

/**
 * The packs of the installed catalog: the module languages', then each served declared language's, its registered
 * facets and no tool arm or evidence tool; composed once per installed catalog.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where a granted name is a module language's or two served engines state it.
 */
function servedPacks(): ServedPacks {
  const declared = composeDeclaredLanguages(servedLanguageData());
  let served = SERVED_PACKS.get(declared);
  if (served === undefined) {
    const packs: Readonly<Record<string, AgentLanguagePack>> = Object.fromEntries(
      declared.map(({ id }) => [
        id,
        Object.freeze({
          id,
          client: serverLanguageClientPack(id),
          server: languageServerPack(id),
          execution: Object.freeze({ arms: Object.freeze({}), evidenceTools: Object.freeze({}) }),
        }),
      ]),
    );
    served = Object.freeze({
      packs: Object.freeze({ ...MODULE_PACKS, ...packs }),
      arms: Object.freeze({
        ...MODULE_TOOL_ARMS,
        ...Object.fromEntries(Object.entries(packs).map(([id, pack]) => [id, pack.execution.arms])),
      }),
    });
    SERVED_PACKS.set(declared, served);
  }
  return served;
}

/**
 * The pack for `language`, or a named error when the id is not a language this server knows.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function agentLanguagePack(language: AgentStatementLanguageId): AgentLanguagePack {
  const { packs } = servedPacks();
  const pack = Object.hasOwn(packs, language) ? packs[language] : undefined;
  if (pack === undefined) throw new Error(`no language pack for ${language}`);
  return pack;
}

/**
 * Every pack's tool arms by language, the same objects the packs hold, a served declared language's after the module
 * languages', composed once per installed catalog. Read by the offer census.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function languageToolArms(): Readonly<Record<AgentStatementLanguageId, LanguageToolArms>> {
  return servedPacks().arms;
}

/** The module languages' tool arms by language, the same objects their packs hold. */
const MODULE_TOOL_ARMS = Object.freeze(
  Object.fromEntries(Object.entries(MODULE_EXECUTIONS).map(([id, execution]) => [id, execution.arms])) as Record<
    AgentModuleLanguageId,
    LanguageToolArms
  >,
);

/**
 * Every pack's evidence tools. Global by tool name, because the run loop dispatches a call by its name before it
 * reads the run's language, and a name two packs both hold fails at load.
 */
export const AGENT_EVIDENCE_TOOLS: Readonly<Record<EvidenceToolName, AgentEvidenceTool>> = mergeDisjointMembers(
  MODULE_EXECUTIONS,
  "evidenceTools",
  "AGENT_EVIDENCE_TOOLS",
);
