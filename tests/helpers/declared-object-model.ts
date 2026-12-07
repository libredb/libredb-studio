/**
 * An object model in the declaration's form (the SDK's `ObjectModel`), written from a capability-shaped fixture: the
 * model members of a `ProviderCapabilities` value, every required member written out. An absent list is written as an
 * empty one, an absent flag as false, an absent path shape as `exact` and every other absent member as null, which is
 * the reading Studio's object kind readers give each absence; the members the declaration leaves out where the engine
 * has none, its row actions, the container need, a kind's group and the containers walked besides the default, are
 * left out where the capabilities state none. It is the projection the legacy bridge read a legacy provider's model
 * through (src/lib/provider-host/legacy-object-model.ts, gone in M18a, #3204), kept for the tests whose fixtures state
 * a model as capabilities.
 */
import type {
  AgentWalkScope,
  ContainerLevel,
  ObjectKind,
  ObjectModel,
  KindRowAction as DeclaredRowAction,
} from "@libredb/provider-sdk/manifest";
import type { ContainerLevelSpec, KindRowAction, ObjectKindSpec, ProviderCapabilities } from "@/lib/db/types";

function level(spec: ContainerLevelSpec): ContainerLevel {
  return { id: spec.id, label: spec.label, labelPlural: spec.labelPlural };
}

function kind(spec: ObjectKindSpec): ObjectKind {
  return {
    id: spec.id,
    role: spec.role,
    label: spec.label,
    labelPlural: spec.labelPlural,
    hasSource: spec.hasSource === true,
    sourceLanguage: spec.sourceLanguage ?? null,
    hasColumns: spec.hasColumns === true,
    acceptsSourceEdits: spec.acceptsSourceEdits === true,
    childKinds: [...(spec.childKinds ?? [])],
    attachedTo: spec.attachedTo ?? null,
    acceptsRowWrites: spec.acceptsRowWrites === true,
    enumeratedBy: spec.enumeratedBy ?? null,
    countIsListing: spec.countIsListing === true,
    machineNames: spec.machineNames ?? null,
    ...(spec.group === undefined ? {} : { group: { id: spec.group.id, label: spec.group.label } }),
  };
}

function rowAction(action: KindRowAction): DeclaredRowAction {
  return { id: action.id, label: action.label, kinds: [...action.kinds], activates: action.activates === true };
}

function walkScope(scope: NonNullable<ProviderCapabilities["agentWalkScope"]>): AgentWalkScope {
  const { whenNoDefault } = scope;
  return {
    mode: scope.mode,
    ...(scope.alsoWalk === undefined || scope.alsoWalk.length === 0
      ? {}
      : { alsoWalk: scope.alsoWalk.map((path) => Array.from(path)) }),
    whenNoDefault:
      whenNoDefault === undefined ? null : { walk: whenNoDefault.walk, skip: [...(whenNoDefault.skip ?? [])] },
  };
}

/** The object model `capabilities` answer, in the declaration's form, every required member written out. */
export function declaredObjectModel(capabilities: ProviderCapabilities): ObjectModel {
  return {
    containerLevels: (capabilities.containerLevels ?? []).map((entry) => level(entry)),
    containerPathShapes: capabilities.containerPathShapes ?? "exact",
    containerNameSpelling: capabilities.containerNameSpelling ?? null,
    objectKinds: (capabilities.objectKinds ?? []).map((entry) => kind(entry)),
    ...(capabilities.rowActions === undefined || capabilities.rowActions.length === 0
      ? {}
      : { rowActions: capabilities.rowActions.map((entry) => rowAction(entry)) }),
    containersNameKinds: capabilities.containersNameKinds === true,
    ...(capabilities.tablesNeedContainer === true ? { tablesNeedContainer: true as const } : {}),
    tablesAreDerivedGroupings: capabilities.tablesAreDerivedGroupings === true,
    agentWalkScope: capabilities.agentWalkScope === undefined ? null : walkScope(capabilities.agentWalkScope),
    schemaDiffScope: capabilities.schemaDiffScope ?? null,
    maskedNameKinds: [...(capabilities.machineRedaction?.maskedNameKinds ?? [])],
  };
}
