/**
 * The composition of a registry of client facets with statement languages declared as data: `composeDeclaredLanguages`
 * brands the languages a list of data states, `declaredClientPack` composes one language's client facet from its data
 * (`composeDeclaredClientPack` in `declared-client.ts`), and `clientPacksOf` the registry of the module languages
 * (`MODULE_CLIENT_PACKS` in `client.ts`) and a list of declared ones. Each is memoized, so every registry reading one
 * catalog reads one branded list, one facet per data object and one registry per list.
 *
 * Its readers are the server's: the server packs and their registry of client facets (`servedClientPacks` in
 * `server.ts`), the whole packs (`index.ts`), the MCP facets (`mcp.ts`), and the server's composition of the client
 * catalog (src/lib/catalog/served-client-catalog.ts), which composes each engine's agent rail words over the very
 * registry `servedClientPacks` answers. No browser module loads it: the browser holds the module languages' facets as
 * Studio's code and reads a declared language's words from its engine's catalog entry (`agentRail`), and the published
 * library composes none. A module of its own, beside `declared-client.ts` rather than in it, because the composer of a
 * declared facet reaches no module of any statement language (tests/unit/lib/agent/agent-admission-imports.test.ts),
 * while a registry holds every module language's.
 */
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { type AgentClientPacks, MODULE_CLIENT_PACKS } from "./client";
import {
  composeDeclaredClientPack,
  type DeclaredAgentLanguage,
  declaredAgentLanguages,
  offeredDeclaredReadings,
} from "./declared-client";
import type { AgentLanguageClientPack } from "./pack";

/** Each composition of `composeDeclaredLanguages`, by the array of data it was composed from. */
const DECLARED_LANGUAGES = new WeakMap<
  readonly NonNullable<StatementLanguageData>[],
  readonly DeclaredAgentLanguage[]
>();

/**
 * The agent languages `data` states, in its order, each name branded (`declaredAgentLanguages`), composed once per
 * array: a declared name a module language holds, or one two data share, fails here by name.
 *
 * @throws {Error} Naming the language, where a declared name is a module language's or two data state one name.
 */
export function composeDeclaredLanguages(
  data: readonly NonNullable<StatementLanguageData>[],
): readonly DeclaredAgentLanguage[] {
  let languages = DECLARED_LANGUAGES.get(data);
  if (languages === undefined) {
    languages = declaredAgentLanguages(data, Object.keys(MODULE_CLIENT_PACKS));
    DECLARED_LANGUAGES.set(data, languages);
  }
  return languages;
}

/** Each declared language's client facet, by the agent part it was composed from. */
const DECLARED_CLIENT_PACKS = new WeakMap<DeclaredAgentLanguage["agent"], AgentLanguageClientPack>();

/**
 * The client facet of declared language `language`, composed from its text, the curated readings it offers
 * (`offeredDeclaredReadings`), its recommendation card and the words of every reading it states, once per agent part
 * (`composeDeclaredClientPack`), so every registry composed from one data object holds one facet for it.
 */
export function declaredClientPack(language: DeclaredAgentLanguage): AgentLanguageClientPack {
  let pack = DECLARED_CLIENT_PACKS.get(language.agent);
  if (pack === undefined) {
    pack = composeDeclaredClientPack(
      language.agent.text,
      offeredDeclaredReadings(language.agent),
      language.agent.readings ?? [],
      language.agent.card,
    );
    DECLARED_CLIENT_PACKS.set(language.agent, pack);
  }
  return pack;
}

/** Each registry `clientPacksOf` composed, by the branded list of declared languages it was composed from. */
const CLIENT_PACKS = new WeakMap<readonly DeclaredAgentLanguage[], AgentClientPacks>();

/**
 * The registry of client facets of the module languages and of `declared`, in that order, each declared language's
 * facet composed from its data (`declaredClientPack`), frozen and composed once per list. The one composition of a
 * registry: the server's (`servedClientPacks` in ./server) and the server's client catalog read it.
 */
export function clientPacksOf(declared: readonly DeclaredAgentLanguage[]): AgentClientPacks {
  let packs = CLIENT_PACKS.get(declared);
  if (packs === undefined) {
    packs = Object.freeze({
      ...MODULE_CLIENT_PACKS,
      ...Object.fromEntries(declared.map((language) => [language.id, declaredClientPack(language)])),
    });
    CLIENT_PACKS.set(declared, packs);
  }
  return packs;
}
