/**
 * An engine's declared object model with each fact the declaration may leave out composed once at its none: its row
 * actions, none where no row offers an action; whether a bare table name needs a container, false where a bare name
 * resolves; each kind's group, null where the kind's folder is drawn in its container; and the containers its agent
 * walk reads besides the default, none where it names none, each read from the SDK's table of absent readings
 * (`absentReading`). The one reading of those facts, for the capabilities a
 * record answers the browser (`recordCapabilities` in ./client-capabilities), the agent's view of the engine
 * (`agentEngineDeclarations` in src/lib/agent/engine-view.ts) and the check of a row action's request
 * (`isDeclaredRowAction` in src/lib/provider-host/dialect-requests.ts). The client catalog and an opened session keep
 * the model as the declaration states it, since the host core's checks read none of these facts.
 *
 * Leaf module: it imports the SDK's generated types and its leaf table of absent readings only, so the browser may take
 * it.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { AgentWalkScope, KindGroup, KindRowAction, ObjectKind, ObjectModel } from "@libredb/provider-sdk/manifest";

/** A declared object kind with its group composed: null where the kind's folder is drawn in its container. */
export interface ComposedObjectKind extends Omit<ObjectKind, "group"> {
  readonly group: KindGroup | null;
}

/** A declared agent walk scope with the containers it reads besides the default composed: none where it names none. */
export interface ComposedWalkScope extends Omit<AgentWalkScope, "alsoWalk"> {
  readonly alsoWalk: NonNullable<AgentWalkScope["alsoWalk"]>;
}

/** A declared object model with each fact it may leave out composed at its none. */
export interface ComposedObjectModel
  extends Omit<ObjectModel, "objectKinds" | "rowActions" | "tablesNeedContainer" | "agentWalkScope"> {
  readonly objectKinds: readonly ComposedObjectKind[];
  readonly rowActions: readonly KindRowAction[];
  readonly tablesNeedContainer: boolean;
  readonly agentWalkScope: ComposedWalkScope | null;
}

/** `model`, an object model an engine declares, with each fact it may leave out composed at its none. Frozen. */
export function composeObjectModel(model: ObjectModel): ComposedObjectModel {
  const { objectKinds, rowActions, tablesNeedContainer, agentWalkScope, ...stated } = model;
  return Object.freeze({
    ...stated,
    objectKinds: Object.freeze(
      objectKinds.map(({ group, ...kind }) =>
        Object.freeze({ ...kind, group: group ?? absentReading("engines[].objects.objectKinds[].group") }),
      ),
    ),
    rowActions: rowActions ?? absentReading("engines[].objects.rowActions"),
    tablesNeedContainer: tablesNeedContainer ?? absentReading("engines[].objects.tablesNeedContainer"),
    agentWalkScope:
      agentWalkScope === null
        ? null
        : Object.freeze({
            mode: agentWalkScope.mode,
            alsoWalk: agentWalkScope.alsoWalk ?? absentReading("engines[].objects.agentWalkScope.alsoWalk"),
            whenNoDefault: agentWalkScope.whenNoDefault,
          }),
  });
}
