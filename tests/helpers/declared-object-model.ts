/**
 * An object model in the declaration's form (the SDK's `ObjectModel`), written from a capability-shaped fixture: the
 * model members of a `ProviderCapabilities` value. A required member the capabilities leave out is written at the
 * reading Studio's object kind readers give its absence (an empty list, false, `exact` or null); a member the
 * declaration leaves out where the engine has none (a kind's source language, columns, source edits, children,
 * attachment, row writes, count listing and group, the row actions, the container need, the masked kinds and the walk
 * scope's extra containers and fallback) is left out where the capabilities state none. It is the projection the legacy bridge read a legacy provider's model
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

/**
 * The object kind `spec` states, in the declaration's form: the members a kind must state, and each member it may leave
 * out only where `spec` states it; whether it has a source is read from its source language, so `hasSource` is not
 * written.
 */
export function declaredObjectKind(spec: ObjectKindSpec): ObjectKind {
  return {
    id: spec.id,
    role: spec.role,
    label: spec.label,
    labelPlural: spec.labelPlural,
    ...(spec.sourceLanguage === undefined ? {} : { sourceLanguage: spec.sourceLanguage }),
    ...(spec.hasContent === true ? { hasContent: true as const } : {}),
    ...(spec.takesUpload === undefined ? {} : { takesUpload: { maxBytes: spec.takesUpload.maxBytes } }),
    ...(spec.hasColumns === true ? { hasColumns: true as const } : {}),
    ...(spec.acceptsSourceEdits === true ? { acceptsSourceEdits: true as const } : {}),
    ...(spec.childKinds === undefined || spec.childKinds.length === 0 ? {} : { childKinds: [...spec.childKinds] }),
    ...(spec.attachedTo === undefined ? {} : { attachedTo: spec.attachedTo }),
    ...(spec.acceptsRowWrites === true ? { acceptsRowWrites: true as const } : {}),
    enumeratedBy: spec.enumeratedBy ?? null,
    ...(spec.countIsListing === true ? { countIsListing: true as const } : {}),
    machineNames: spec.machineNames ?? null,
    ...(spec.group === undefined ? {} : { group: { id: spec.group.id, label: spec.group.label } }),
  };
}

function rowAction(action: KindRowAction): DeclaredRowAction {
  return {
    id: action.id,
    label: action.label,
    kinds: [...action.kinds],
    ...(action.activates === true ? { activates: true as const } : {}),
  };
}

function walkScope(scope: NonNullable<ProviderCapabilities["agentWalkScope"]>): AgentWalkScope {
  const { whenNoDefault } = scope;
  return {
    mode: scope.mode,
    ...(scope.alsoWalk === undefined || scope.alsoWalk.length === 0
      ? {}
      : { alsoWalk: scope.alsoWalk.map((path) => Array.from(path)) }),
    ...(whenNoDefault === undefined
      ? {}
      : { whenNoDefault: { walk: whenNoDefault.walk, skip: [...(whenNoDefault.skip ?? [])] } }),
  };
}

/** The object model `capabilities` answer, in the declaration's form. */
export function declaredObjectModel(capabilities: ProviderCapabilities): ObjectModel {
  return {
    containerLevels: (capabilities.containerLevels ?? []).map((entry) => level(entry)),
    containerPathShapes: capabilities.containerPathShapes ?? "exact",
    containerNameSpelling: capabilities.containerNameSpelling ?? null,
    objectKinds: (capabilities.objectKinds ?? []).map((entry) => declaredObjectKind(entry)),
    ...(capabilities.rowActions === undefined || capabilities.rowActions.length === 0
      ? {}
      : { rowActions: capabilities.rowActions.map((entry) => rowAction(entry)) }),
    containersNameKinds: capabilities.containersNameKinds === true,
    ...(capabilities.tablesNeedContainer === true ? { tablesNeedContainer: true as const } : {}),
    tablesAreDerivedGroupings: capabilities.tablesAreDerivedGroupings === true,
    agentWalkScope: capabilities.agentWalkScope === undefined ? null : walkScope(capabilities.agentWalkScope),
    schemaDiffScope: capabilities.schemaDiffScope ?? null,
    ...(capabilities.machineRedaction?.maskedNameKinds === undefined ||
    capabilities.machineRedaction.maskedNameKinds.length === 0
      ? {}
      : { maskedNameKinds: [...capabilities.machineRedaction.maskedNameKinds] }),
  };
}
