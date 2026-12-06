/**
 * The engines' server dialects (#1821): the one way the core reaches an engine's dialect-bound members.
 *
 * Server tier. The registry is total over `AgentEngineType`, so an engine that speaks a statement language does not
 * compile until its agent leg has a row, and it keeps each engine module's overlay whole: its `dialect`, and any
 * member `ENGINE_OVERRIDABLE_SERVER_MEMBERS` names, which `runServerPack` lays over the family pack. The type allows no
 * other member, since every other consumer reads the family pack and an override of it would reach no reader. Its rows
 * are generated: `bun run engines:generate` writes each legacy engine's row, imported from its agent leg, into
 * `legacy-server-overlays.generated.ts` (scripts/legacy-module-index.ts), so this module imports no engine module.
 *
 * `engineServerDialect` is total over the served engines: a package engine granted SQL reads its record's dialect
 * (`packageServerDialect`, M-67); any other with no overlay dialect answers `NO_SERVER_DIALECT`, as grounding and
 * statistics need. Each reader reads the engine's record first (`servedEngineRecord`), so an id the catalog serves no
 * record of, `toString` included, is refused as the catalog refuses it (FND-1).
 *
 * Each engine's overlay here is stated by its engine declaration at `agent.overlay`, generated from this registry and
 * read back to it by the census, tests/unit/db/engine-declarations.test.ts (docs/providers/CONTRACT.md, clause M-67).
 */
import { type EngineId, servedEngineRecord } from "@/lib/db/server-catalog";
import type { AgentStatementLanguageId } from "../../agent-manifest";
import { statementFamilyOf } from "../client";
import { defineOverlay } from "../overlay";
import type {
  AgentEngineOverridableServer,
  AgentEngineServerDialect,
  AgentEngineServerOverlays,
  AgentEngineType,
  AgentLanguageServerPack,
  FacetOverrides,
} from "../pack";
import { languageServerPack, servedClientPacks } from "../server";
import { packageServerDialect, servedPackageDialects } from "../../package-dialect";
import { engineFamily } from "./client";
import { LEGACY_SERVER_OVERLAYS } from "./legacy-server-overlays.generated";

const SERVER_OVERLAYS: AgentEngineServerOverlays = LEGACY_SERVER_OVERLAYS;

/** What an engine with no dialect answers: every member unsupported. */
const NO_SERVER_DIALECT: AgentEngineServerDialect = Object.freeze({
  catalogRead: "unsupported",
  planEstimate: "unsupported",
  profileComposition: "unsupported",
  statistics: "unsupported",
  catalogCapture: "unsupported",
});

/** One engine's server overlay as the core reads it: any overridable member, and the dialect if its family has one. */
type EngineServerOverlay = FacetOverrides<AgentEngineOverridableServer> & {
  readonly dialect?: AgentEngineServerDialect;
};

/** What an engine with no overlay holds: nothing, so its server facet is its family's own. */
const NO_SERVER_OVERLAY: EngineServerOverlay = Object.freeze({});

/**
 * The server overlay of engine `id` as the registry holds it, whole, or an empty one for a served engine with none.
 *
 * @throws {UnknownProviderError | ProviderUnavailableError} For an id the server's engine catalog serves no record of.
 */
export function engineServerOverlay(id: string): EngineServerOverlay {
  servedEngineRecord(id);
  return Object.hasOwn(SERVER_OVERLAYS, id) ? SERVER_OVERLAYS[id as AgentEngineType] : NO_SERVER_OVERLAY;
}

/** Engine `id`'s dialect: its overlay's own, a package engine's from its record, or `NO_SERVER_DIALECT`. */
export function engineServerDialect(id: string): AgentEngineServerDialect {
  return engineServerOverlay(id).dialect ?? packageServerDialect(servedEngineRecord(id)) ?? NO_SERVER_DIALECT;
}
/** Every engine's dialect, the registry's then each served package engine's: what a rule across engines reads. */
export function everyEngineServerDialect(): readonly AgentEngineServerDialect[] {
  const overlays: readonly EngineServerOverlay[] = Object.values(SERVER_OVERLAYS);
  const registered = overlays.flatMap((overlay) => overlay.dialect ?? []);
  return [...registered, ...servedPackageDialects()];
}

/** The server facet of one engine, as `runServerPack` answers it. */
type EngineServerFacet = Readonly<AgentLanguageServerPack & { readonly dialect?: AgentEngineServerDialect }>;

/**
 * Each overlaid engine's server facet, derived once, on its first read. A member an overlay derives from its base
 * (`(base) => value`) is a new object every time its function runs, so a facet derived on every read would differ on
 * every run. Only a registry id is cached, whose family is its row's, so no id caches two families' facets.
 */
const ENGINE_SERVER_FACETS = new Map<EngineId, EngineServerFacet>();

/**
 * The server facet one run reads: the family its persisted `language` names (`statementFamilyOf`), with the overlay of
 * engine `id` applied only when it speaks that family. An engine with no family or no overlay, or a connection
 * re-typed after the run opened, reads the family pack itself. A language this server does not know is the named error
 * of `languageServerPack`. `agentEnginePack` reads its server facet here too, so both hand out the same object.
 */
export function runServerPack(language: AgentStatementLanguageId | undefined, id: string): EngineServerFacet {
  const engine = servedEngineRecord(id);
  const family = statementFamilyOf(language);
  const base = languageServerPack(family);
  if (engineFamily(engine, servedClientPacks()) !== family || !Object.hasOwn(SERVER_OVERLAYS, id)) return base;
  let facet = ENGINE_SERVER_FACETS.get(engine.id);
  if (facet === undefined) {
    facet = defineOverlay(base, SERVER_OVERLAYS[id as AgentEngineType] as EngineServerOverlay);
    ENGINE_SERVER_FACETS.set(engine.id, facet);
  }
  return facet;
}
