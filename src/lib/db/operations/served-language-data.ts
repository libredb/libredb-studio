/**
 * The statement language data the server's agent registries compose: the one accessor every server-side registry of a
 * language declared as data reads, after boot, from the installed server catalog (src/lib/db/server-catalog.ts).
 *
 * Server only. Its readers are the generic read descriptors (`./descriptors`) and the agent's server-side language
 * registries: the server packs (src/lib/agent/languages/server.ts), the whole packs (src/lib/agent/languages/index.ts)
 * and the MCP facets (src/lib/agent/languages/mcp.ts), the curated readings and their goal rules
 * (src/lib/agent/languages/declared-readings.ts), and the server's client catalog
 * (src/lib/catalog/served-client-catalog.ts), which composes each engine's agent rail words from them. The browser
 * composes no language: it reads a declared language's words from its engine's entry of that catalog.
 *
 * `servedLanguageAdmission(name)` answers the one admission of a served language (`composeDeclaredAdmission` in
 * ./declared-language-read.ts), the descriptors and the server packs each composing theirs from it: its form, and,
 * where the form names a package's reader, that reader read through Studio's one entry into a package's function table
 * (`readPackageRequest`). It is read from the same served record `servedLanguageData()` lists, so a reader is bound
 * only for a language its engine's grant reviewed by digest, and the reader of a language no grant names is never
 * looked up. It memoizes nothing: its callers compose once per installed catalog. `servedLanguageInventoryCheck(name)`
 * answers, from the same record, the read of the inventory check the language's text request form names, through
 * `readPackageInventoryCheck`, or null where the form names none, so a check is read only for a language its engine's
 * grant reviewed. `servedLanguageByPackage(name)` answers, from the same record, whether a provider package serves it,
 * which the curated readings (src/lib/agent/languages/declared-readings.ts) read, since a reading is answered by its
 * package's call alone.
 *
 * `servedLanguageData()` answers, over the served records in catalog order (`servedEngines`), the statement language
 * data of every record whose data is stated and whose `grants.statementLanguage` names it, each by reference. A record
 * grants a language only where its register row reviewed the data it declares (its digest), so an admitted package's
 * data its row does not grant enters no registry, and a name no review saw cannot collide with a language Studio
 * holds; a granted name that does is refused at boot by the catalog's set rules (`statement-language`,
 * src/lib/db/server-catalog-compose.ts). With nothing installed it answers no data.
 *
 * The answer is frozen and memoized per installed catalog, keyed by the Map of served records, so one catalog answers
 * one array and a newly installed catalog its own; each registry reading it memoizes its composition by that array.
 * A read while boot has begun and not yet installed the catalog (`serverCatalogBooting`) is refused as
 * `AgentLanguageCompositionOrderError`, a defect of Studio's own composition order, since the server serves no request
 * before the install; a read after a boot that ended by an error before its install (`serverCatalogBootUnfinished`) is
 * refused as `AgentLanguageCatalogBootUnfinishedError`, which names that boot, so no registry is composed then.
 */
import type { InventoryCheckInventory } from "@libredb/provider-sdk/calls";
import type { ComposedStatementLanguageData } from "@libredb/provider-sdk/manifest";
import {
  type EngineRecord,
  servedEngines,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
} from "@/lib/db/server-catalog";
import {
  type PackageInventoryCheck,
  readPackageInventoryCheck,
  readPackageRequest,
} from "@/lib/provider-host/package-functions";
import { composeDeclaredAdmission, type DeclaredAdmission } from "./declared-language-read";

/**
 * A read of agent mode's statement languages while boot has begun and not yet installed the server's engine catalog: a
 * defect of Studio's own composition order, never an answer composed without the catalog.
 */
export class AgentLanguageCompositionOrderError extends Error {
  constructor() {
    super(
      "Agent mode's statement languages were read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );
    this.name = "AgentLanguageCompositionOrderError";
  }
}

/**
 * A read of agent mode's statement languages after the server's engine catalog's boot ended by an error before it
 * installed the catalog: the boot's failure, never an answer composed without the catalog.
 */
export class AgentLanguageCatalogBootUnfinishedError extends Error {
  constructor() {
    super(
      "Agent mode's statement languages were read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no statement language is composed.",
    );
    this.name = "AgentLanguageCatalogBootUnfinishedError";
  }
}

/** Each answer, by the Map of served records it was read from. */
const SERVED = new WeakMap<ReadonlyMap<string, EngineRecord>, readonly ComposedStatementLanguageData[]>();

/**
 * The statement language data of every served record whose grant names it, in catalog order, each by reference,
 * frozen, read once per installed catalog.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function servedLanguageData(): readonly ComposedStatementLanguageData[] {
  if (serverCatalogBootUnfinished()) throw new AgentLanguageCatalogBootUnfinishedError();
  if (serverCatalogBooting()) throw new AgentLanguageCompositionOrderError();
  const served = servedEngines();
  let data = SERVED.get(served);
  if (data === undefined) {
    data = Object.freeze(
      [...served.values()].flatMap((record) =>
        grantsItsLanguage(record) && record.statementLanguageData !== null ? [record.statementLanguageData] : [],
      ),
    );
    SERVED.set(served, data);
  }
  return data;
}

/** Whether `record` states statement language data and its grant names it: the record a served language is read from. */
function grantsItsLanguage(record: EngineRecord): boolean {
  const { statementLanguageData, grants } = record;
  return statementLanguageData !== null && grants.statementLanguage === statementLanguageData.name;
}

/**
 * The served record whose data states the language `name` and whose grant names it, or undefined.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
function grantedRecordOf(name: string): EngineRecord | undefined {
  if (serverCatalogBootUnfinished()) throw new AgentLanguageCatalogBootUnfinishedError();
  if (serverCatalogBooting()) throw new AgentLanguageCompositionOrderError();
  return [...servedEngines().values()].find(
    (candidate) => grantsItsLanguage(candidate) && candidate.statementLanguageData?.name === name,
  );
}

/**
 * The served record whose data states the language `name` and whose grant names it, with that data's agent part: the
 * one read of both for `servedLanguageAdmission` and `servedLanguageInventoryCheck`.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where no served record grants it or its granted data states no agent part.
 */
function grantedAgentPart(name: string) {
  const record = grantedRecordOf(name);
  const agent = record?.statementLanguageData?.agent;
  if (record === undefined || agent === undefined || agent === null) {
    throw new Error(`No served engine is granted the statement language ${JSON.stringify(name)} with an agent part.`);
  }
  return { record, agent };
}

/**
 * The one admission of the served language `name`: its request form, read by its package's reader where the form names
 * one, from the served record whose data states `name` and whose grant names it.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where no served record grants it or its granted data states no agent part.
 */
export function servedLanguageAdmission(name: string): DeclaredAdmission {
  const { record, agent } = grantedAgentPart(name);
  const form = agent.request;
  if (form.reader === undefined) return composeDeclaredAdmission(form, null);
  return composeDeclaredAdmission(form, (text) => readPackageRequest(record, text));
}

/**
 * The read of the inventory check of the served language `name`, the function its text request form names
 * (`inventoryCheck`), through the provider host's one entry (`readPackageInventoryCheck`), from the served record
 * whose data states `name` and whose grant names it; null where its request form names no inventory check.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 * @throws {Error} Naming the language, where no served record grants it or its granted data states no agent part.
 */
export function servedLanguageInventoryCheck(
  name: string,
): ((text: string, inventory: InventoryCheckInventory) => PackageInventoryCheck) | null {
  const { record, agent } = grantedAgentPart(name);
  const form = agent.request;
  if (form.kind !== "text" || form.inventoryCheck === undefined) return null;
  return (text, inventory) => readPackageInventoryCheck(record, text, inventory);
}
