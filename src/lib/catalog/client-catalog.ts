/**
 * What the browser reads of the engines the server serves: the answer of `GET /api/engines` (src/app/api/engines/route.ts)
 * and the engine facts the login page draws. Types only, every import a type import, so a module the browser loads may
 * name them and loads nothing; the server composes both from the served records (src/lib/catalog/served-client-catalog.ts).
 *
 * Both lists are ordered arrays rather than objects keyed by id: the order is stated by the data, and no lookup a browser
 * makes can meet an `Object.prototype` key.
 */
import type { EngineGrants } from "@/lib/db/claim-grants";
import type { EngineRecord } from "@/lib/db/server-catalog";

/**
 * The grants of an engine's claims the browser reads, each Studio's grant from the engine's record (`grants`): the write
 * reach, the SSH tunnel refusal, the masking exemption, agent execution, the agent statement language, and whether the
 * engine's statement language decides the confirmation gate's answer alone and whether its text is read as SQL, which
 * stand beside the declared confirmation part of its client facts (`languageConfirmation`).
 */
export type ClientEngineGrants = Pick<
  EngineGrants,
  | "writeReach"
  | "sshTunnel"
  | "maskingExemptColumns"
  | "agentExecution"
  | "statementLanguage"
  | "decidesAlone"
  | "readsSqlText"
>;

/** One served engine as the browser reads it: its id, its client facts as its record holds them and its grants. */
export interface ClientEngine {
  readonly id: string;
  readonly client: EngineRecord["client"];
  readonly grants: ClientEngineGrants;
}

/** An engine only refused packages name, with the codes they were refused with and no package name. */
export interface UnavailableEngine {
  readonly id: string;
  readonly codes: readonly string[];
}

/** The answer of `GET /api/engines`: every served engine in the catalog's order, then the unavailable ids in its order. */
export interface ClientCatalog {
  readonly engines: readonly ClientEngine[];
  readonly unavailable: readonly UnavailableEngine[];
}

/** What the login page draws of the catalog, composed on the server (`loginCatalogFacts`). */
export interface LoginCatalogFacts {
  /** The served engines whose location is external. */
  readonly databaseEngines: number;
  /** The served engines on which Studio grants agent execution. */
  readonly agentExecutionEngines: number;
  /** The wire-compatible products' names, in their list's order. */
  readonly wireCompatibleNames: readonly string[];
}
