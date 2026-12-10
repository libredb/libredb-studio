/**
 * A planted provider package engine whose object model is the one a provider double's capabilities state, and the
 * sessions of an agent run on it whose tree reads answer what the double's object members answer: the subject of the
 * agent's grounding walk over a provider's own object surface, apart from any engine.
 *
 * The walk read a legacy engine's provider through its execution profile until LibreDB, the last legacy engine, moved
 * into its provider package (#3182); a package engine's walk reads its read-only metadata session's tree, held to the
 * object model its package states, so the double's model is planted as one (`walkedEngineCatalog`) and the double
 * answers the session's tree calls (`walkedEngineSessions`), as `mockProviderImpl` maps each call onto a member.
 */
import type { CallContext, TreeAnswer, TreeRequest } from "@libredb/provider-sdk/calls";
import type { ObjectKind } from "@libredb/provider-sdk/manifest";
import type { RegisterGrants } from "@libredb/grant-register";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { EngineConnection, EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DatabaseProvider, ObjectKindSpec, ProviderCapabilities } from "@/lib/db/types";
import type { CommittedPackages } from "./committed-package-catalog";
import { declaredObjectKind } from "./declared-object-model";
import { mockProviderImpl } from "./mock-provider";
import { admittedFor, admittedManifest, type EditableEngine, packageRow } from "./package-catalog";
import { type PackageEngineSessions, packageEngineSessions } from "./planted-sql-overlay";

/** The planted engine's id: no engine Studio ships. */
export const WALKED_ENGINE = "acmewalked";

/** A kind of the planted model: `spec`'s members, a relation having columns unless `spec` says otherwise. */
function plantedKind(spec: ObjectKindSpec): ObjectKind {
  return declaredObjectKind({ hasColumns: spec.role === "relation", ...spec });
}

/**
 * The object model `capabilities` states, in the manifest's shape: its container levels, path shapes and kinds,
 * whether its containers name the kinds they hold, whether its relation rows are derived groupings, its agent walk
 * scope and the kinds whose names its machine readers mask; every other required member at its absent value, and every
 * member the manifest may leave out left out where `capabilities` states none.
 */
export function walkedModel(capabilities: ProviderCapabilities): Record<string, unknown> {
  const scope = capabilities.agentWalkScope;
  return {
    containerLevels: (capabilities.containerLevels ?? []).map(({ id, label, labelPlural }) => ({
      id,
      label,
      labelPlural,
    })),
    containerPathShapes: capabilities.containerPathShapes ?? "exact",
    containerNameSpelling: null,
    objectKinds: (capabilities.objectKinds ?? []).map(plantedKind),
    containersNameKinds: capabilities.containersNameKinds === true,
    tablesAreDerivedGroupings: capabilities.tablesAreDerivedGroupings === true,
    agentWalkScope:
      scope === undefined
        ? null
        : {
            mode: scope.mode,
            ...(scope.alsoWalk === undefined || scope.alsoWalk.length === 0 ? {} : { alsoWalk: scope.alsoWalk }),
            ...(scope.whenNoDefault === undefined
              ? {}
              : { whenNoDefault: { walk: scope.whenNoDefault.walk, skip: scope.whenNoDefault.skip ?? [] } }),
          },
    schemaDiffScope: null,
    ...(capabilities.machineRedaction?.maskedNameKinds === undefined ||
    capabilities.machineRedaction.maskedNameKinds.length === 0
      ? {}
      : { maskedNameKinds: capabilities.machineRedaction.maskedNameKinds }),
  };
}

/**
 * The catalog serving the planted engine `WALKED_ENGINE` with the object model `capabilities` states, its object tree
 * offered and its source read offered where a kind holds source, beside the committed packages `beside` names, if any. Its register row grants the package its own
 * words through core's scrub, as a legacy record held them, and every other member at its restrictive value; `grants`
 * changes the row, and the engine declares every agent reading the changed row grants.
 */
export function walkedEngineCatalog(
  capabilities: ProviderCapabilities,
  beside?: CommittedPackages,
  grants: Partial<RegisterGrants> = {},
): ServerCatalog {
  const manifest = admittedManifest(
    WALKED_ENGINE,
    (engine: EditableEngine) => {
      (engine as Record<string, unknown>).objects = walkedModel(capabilities);
      // A reading the row grants is one the engine declares too: a grant answers only what its engine declares.
      if (grants.agentReadings !== undefined)
        engine.facets = { ...engine.facets, agentReadings: [...grants.agentReadings] };
    },
    [],
    (raw) => {
      const objects = (raw.calls as Record<string, Record<string, unknown>>).objects as Record<string, unknown>;
      objects.tree = "offered";
      // A kind that holds source needs the source read offered; the walk never reads one.
      if ((capabilities.objectKinds ?? []).some((kind) => kind.hasSource === true)) objects.source = "offered";
    },
  );
  const pkg = admittedFor("acme-walked", manifest);
  const register = STUDIO_GRANT_REGISTER.withPackageRows([
    packageRow(pkg, WALKED_ENGINE, { ownWords: "scrubbed", ...grants }),
  ]);
  return composeServerCatalog(
    [pkg, ...(beside?.admitted ?? [])],
    [],
    beside === undefined ? register : beside.withRows(register),
  );
}

/** The planted engine's record in `catalog`, as `walkedEngineCatalog` composed it. */
export function walkedEngineRecord(catalog: ServerCatalog): EngineRecord {
  const record = catalog.engines.get(WALKED_ENGINE);
  if (record === undefined) throw new Error(`the catalog serves no ${WALKED_ENGINE}`);
  return record;
}

/**
 * The sessions of an agent run on the planted engine of `record` (`packageEngineSessions`): their tree reads answer
 * what `provider`'s object members answer (`mockProviderImpl`), on a connection of `connection`'s fields; every
 * statement the sessions are sent is refused, since the walk sends none.
 */
export function walkedEngineSessions(
  record: EngineRecord,
  provider: DatabaseProvider,
  connection?: Omit<EngineConnection, "type">,
): PackageEngineSessions {
  const tree = mockProviderImpl(provider).objects?.tree;
  if (tree === undefined) throw new Error("the double's implementation offers no tree");
  return packageEngineSessions(record, {
    ...(connection === undefined ? {} : { connection }),
    answer: () => Promise.reject(new Error("the grounding walk sends no statement: a test defect")),
    tree: (request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> => tree(provider, request, ctx),
  });
}
