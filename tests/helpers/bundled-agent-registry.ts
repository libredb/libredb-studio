/**
 * The registry of client facets of the bundled statement languages, for tests: the module languages and every language
 * the bundled records state as data and grant by its own name, composed by `clientPacksOf`
 * (src/lib/agent/languages/declared-registry.ts), the composer the server's registry reads, with the selection the
 * server's `servedLanguageData` makes over its served records.
 *
 * Why a helper: the browser holds no registry of declared languages (a declared language's words reach it in its
 * engine's catalog entry, composed by the server), while tests of the server's readers, of the language drives and of
 * the manifest read the bundled set by name. So the names those tests read of the browser's former composition are
 * restated here over the bundled registry: `DECLARED_AGENT_LANGUAGES`, `BUNDLED_CLIENT_PACKS`, `languageClientPack`,
 * `projectClientPacks`, the manifest's three projections, and `workflowAvailability` and `openWorkflows` with the
 * bundled tables as their default, so a test changes its import line only. Studio's own readers take their tables
 * with no default.
 *
 * `registryOf` composes the registry of any set of engine records with the same selection, and `agentRailOfRecords`
 * the agent rail composer a test's client catalog is composed with (`clientCatalogOf`), so a helper that plants an
 * engine granted its own declared language composes that language's words as the server does.
 *
 * It composes when it loads, from the legacy records, so a test that substitutes a module the records read imports it
 * after the substitution, as a dynamic import.
 */
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import {
  AGENT_REQUIREMENT_ENGINES,
  type AgentAvailabilityTables,
  type AgentEngine,
  type AgentLanguageCopy,
  type AgentStatementLanguageId,
  type AgentWorkflowAvailability,
  type AgentWorkflowVariant,
  openWorkflows as manifestOpenWorkflows,
  workflowAvailability as manifestWorkflowAvailability,
} from "@/lib/agent/agent-manifest";
import type { AgentClientPacks } from "@/lib/agent/languages/client";
import type { DeclaredAgentLanguage } from "@/lib/agent/languages/declared-client";
import { clientPacksOf, composeDeclaredLanguages } from "@/lib/agent/languages/declared-registry";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";
import { agentRailOf } from "@/lib/agent/posture";
import type { AgentOperationId } from "@/lib/agent/tools";
import type { AgentRunMode, AgentRunWorkflowType } from "@/lib/agent/types";
import type { ClientAgentRail } from "@/lib/catalog/client-catalog";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";

/** Each record set's selection of language data, by the Map it was read from, so one set answers one array. */
const SELECTIONS = new WeakMap<ReadonlyMap<string, EngineRecord>, readonly NonNullable<StatementLanguageData>[]>();

/**
 * The statement language data of every record of `engines` whose data is stated and whose grant names it, in their
 * order, frozen and read once per Map: the selection the server's `servedLanguageData` makes over its served records.
 */
function grantedLanguageData(
  engines: ReadonlyMap<string, EngineRecord>,
): readonly NonNullable<StatementLanguageData>[] {
  let data = SELECTIONS.get(engines);
  if (data === undefined) {
    data = Object.freeze(
      [...engines.values()].flatMap(({ statementLanguageData, grants }) =>
        statementLanguageData !== null && grants.statementLanguage === statementLanguageData.name
          ? [statementLanguageData]
          : [],
      ),
    );
    SELECTIONS.set(engines, data);
  }
  return data;
}

/** The registry of client facets the server would compose over `engines`: the module languages and each granted one. */
export function registryOf(engines: ReadonlyMap<string, EngineRecord>): AgentClientPacks {
  return clientPacksOf(composeDeclaredLanguages(grantedLanguageData(engines)));
}

/** The agent rail composer over the registry of `engines`, as the server hands it to `clientCatalogOf`. */
export function agentRailOfRecords(
  engines: ReadonlyMap<string, EngineRecord>,
): (record: EngineRecord) => ClientAgentRail | null {
  const packs = registryOf(engines);
  return (record) => agentRailOf(record, packs);
}

/** The languages the bundled records state agent data for and grant, in their order, each name branded. */
export const DECLARED_AGENT_LANGUAGES: readonly DeclaredAgentLanguage[] = composeDeclaredLanguages(
  grantedLanguageData(LEGACY_ENGINES),
);

/** The bundled registry: the module languages and `DECLARED_AGENT_LANGUAGES`. */
export const BUNDLED_CLIENT_PACKS: AgentClientPacks = clientPacksOf(DECLARED_AGENT_LANGUAGES);

/** The availability tables over the bundled registry and the listed requirements. */
export const BUNDLED_AVAILABILITY_TABLES: AgentAvailabilityTables = Object.freeze({
  packs: BUNDLED_CLIENT_PACKS,
  requirementEngines: AGENT_REQUIREMENT_ENGINES,
});

/** The client facet of `language` in the bundled registry, a module language's or a bundled declared one's. */
export function languageClientPack(language: AgentStatementLanguageId): AgentLanguageClientPack {
  return BUNDLED_CLIENT_PACKS[language];
}

/** One member of every client facet of the bundled registry, keyed by language in its order, frozen. */
export function projectClientPacks<Value>(
  pick: (pack: AgentLanguageClientPack) => Value,
): Readonly<Record<AgentStatementLanguageId, Value>> {
  return Object.freeze(
    Object.fromEntries(Object.entries(BUNDLED_CLIENT_PACKS).map(([id, pack]) => [id, pick(pack)])) as Record<
      AgentStatementLanguageId,
      Value
    >,
  );
}

/** Each bundled language's copy. */
export const AGENT_LANGUAGE_COPY: Readonly<Record<AgentStatementLanguageId, AgentLanguageCopy>> = projectClientPacks(
  (pack) => pack.copy,
);

/** Each bundled language's plan-estimate operation, null for every declared one. */
export const AGENT_PLAN_ESTIMATE_OPERATION: Readonly<Record<AgentStatementLanguageId, AgentOperationId | null>> =
  projectClientPacks((pack) => pack.planEstimateOperation);

/** Each bundled language's workflow variants. */
export const AGENT_WORKFLOW_VARIANTS: Readonly<
  Record<AgentStatementLanguageId, Readonly<Partial<Record<AgentRunWorkflowType, AgentWorkflowVariant>>>>
> = projectClientPacks((pack) => pack.variants);

/** The manifest's `workflowAvailability`, over the bundled tables unless the test names others. */
export function workflowAvailability(
  mode: AgentRunMode,
  workflow: AgentRunWorkflowType,
  engine: AgentEngine,
  tables: AgentAvailabilityTables = BUNDLED_AVAILABILITY_TABLES,
): AgentWorkflowAvailability {
  return manifestWorkflowAvailability(mode, workflow, engine, tables);
}

/** The manifest's `openWorkflows`, over the bundled tables unless the test names others. */
export function openWorkflows(
  mode: AgentRunMode,
  engine: AgentEngine,
  tables: AgentAvailabilityTables = BUNDLED_AVAILABILITY_TABLES,
): readonly AgentRunWorkflowType[] {
  return manifestOpenWorkflows(mode, engine, tables);
}
