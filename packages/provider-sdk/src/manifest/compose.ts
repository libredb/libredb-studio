/**
 * The compositions of a manifest segment that the SDK's own readers and Studio both read, so a package's process and
 * Studio read one statement under one reading.
 *
 * An engine's declared object model is composed once here (`composeObjectModel`), with each fact the declaration may
 * leave out read at its none: its row actions, none where no row offers an action; whether a bare table name needs a
 * container, false where a bare name resolves; each kind's group, null where the kind's folder is drawn in its
 * container; and the containers its agent walk reads besides the default, none where it names none, each read from the
 * table of absent readings (`absentReading`). An opened session holds the composed model, so the session's request
 * checks (`checkTreeRequest`, `checkSourceRequest`, `checkEditRequest` in ../calls/session.ts) read no authored kind,
 * in Studio's host core and in the SDK's testing kit alike; Studio's capabilities of a record and the agent's view of
 * an engine read it too. The client catalog keeps the model as the declaration states it.
 *
 * It imports the generated types and the leaf table of absent readings only.
 */
import { absentReading } from "./absent-readings";
import type { AgentWalkScope, KindGroup, KindRowAction, ObjectKind, ObjectModel } from "./manifest-types.generated";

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
