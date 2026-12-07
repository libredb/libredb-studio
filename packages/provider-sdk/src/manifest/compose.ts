/**
 * The compositions of a manifest segment that the SDK's own readers and Studio both read, so a package's process and
 * Studio read one statement under one reading.
 *
 * An engine's declared object model is composed once here (`composeObjectModel`), with each fact the declaration may
 * leave out read at its none from the table of absent readings (`absentReading`): its row actions, none where no row
 * offers an action; whether a bare table name needs a container, false where a bare name resolves; the kinds whose
 * names it masks for machine readers, none where it masks none; for each kind, its source language, null where the kind
 * has no source, whether it has columns, accepts source edits, accepts row writes or counts by listing, false where it
 * states none of them, its child kinds, none where none nests, the kind it hangs off, null where it hangs off its
 * container, and its group, null where the kind's folder is drawn in its container; and, for its agent walk, the
 * containers it reads besides the default, none where it names none, and its reading where no default is marked, null
 * where it reads nothing more. A composed kind also says whether it has source (`hasSource`), which is whether it states
 * a source language, the one statement of that fact. An opened session holds the composed model, so the session's
 * request checks (`checkTreeRequest`, `checkSourceRequest`, `checkEditRequest` in ../calls/session.ts) read no authored
 * kind, in Studio's host core and in the SDK's testing kit alike; Studio's capabilities of a record and the agent's view
 * of an engine read it too. The client catalog keeps the model as the declaration states it.
 *
 * It imports the generated types and the leaf table of absent readings only, so it is published as its own leaf
 * subpath, `@libredb/provider-sdk/compose`: a provider package composes its own manifest's model through it, and reads
 * the same composed kinds a session holds, without the validator in its bundle.
 */
import { absentReading } from "./absent-readings";
import type {
  AgentWalkScope,
  AgentWalkWhenNoDefault,
  KindGroup,
  KindRowAction,
  MonacoLanguageId,
  ObjectKind,
  ObjectKindId,
  ObjectModel,
} from "./manifest-types.generated";

/** A declared object kind with each member it may leave out composed, and whether it has source. */
export interface ComposedObjectKind
  extends Omit<
    ObjectKind,
    | "sourceLanguage"
    | "hasColumns"
    | "acceptsSourceEdits"
    | "childKinds"
    | "attachedTo"
    | "acceptsRowWrites"
    | "countIsListing"
    | "group"
  > {
  /** Whether an object of the kind has a definition the engine reads back: whether the kind states a source language. */
  readonly hasSource: boolean;
  readonly sourceLanguage: MonacoLanguageId | null;
  readonly hasColumns: boolean;
  readonly acceptsSourceEdits: boolean;
  readonly childKinds: readonly ObjectKindId[];
  readonly attachedTo: ObjectKindId | null;
  readonly acceptsRowWrites: boolean;
  readonly countIsListing: boolean;
  readonly group: KindGroup | null;
}

/** A declared agent walk scope with the containers it reads besides the default and its fallback composed. */
export interface ComposedWalkScope extends Omit<AgentWalkScope, "alsoWalk" | "whenNoDefault"> {
  readonly alsoWalk: NonNullable<AgentWalkScope["alsoWalk"]>;
  readonly whenNoDefault: AgentWalkWhenNoDefault | null;
}

/** A declared object model with each fact it may leave out composed at its none. */
export interface ComposedObjectModel
  extends Omit<
    ObjectModel,
    "objectKinds" | "rowActions" | "tablesNeedContainer" | "agentWalkScope" | "maskedNameKinds"
  > {
  readonly objectKinds: readonly ComposedObjectKind[];
  readonly rowActions: readonly KindRowAction[];
  readonly tablesNeedContainer: boolean;
  readonly agentWalkScope: ComposedWalkScope | null;
  readonly maskedNameKinds: readonly ObjectKindId[];
}

/** `kind`, an object kind an engine declares, with each member it may leave out composed at its none. Frozen. */
function composeObjectKind(kind: ObjectKind): ComposedObjectKind {
  const sourceLanguage = kind.sourceLanguage ?? absentReading("engines[].objects.objectKinds[].sourceLanguage");
  return Object.freeze({
    ...kind,
    hasSource: sourceLanguage !== null,
    sourceLanguage,
    hasColumns: kind.hasColumns ?? absentReading("engines[].objects.objectKinds[].hasColumns"),
    acceptsSourceEdits: kind.acceptsSourceEdits ?? absentReading("engines[].objects.objectKinds[].acceptsSourceEdits"),
    childKinds: kind.childKinds ?? absentReading("engines[].objects.objectKinds[].childKinds"),
    attachedTo: kind.attachedTo ?? absentReading("engines[].objects.objectKinds[].attachedTo"),
    acceptsRowWrites: kind.acceptsRowWrites ?? absentReading("engines[].objects.objectKinds[].acceptsRowWrites"),
    countIsListing: kind.countIsListing ?? absentReading("engines[].objects.objectKinds[].countIsListing"),
    group: kind.group ?? absentReading("engines[].objects.objectKinds[].group"),
  });
}

/** `model`, an object model an engine declares, with each fact it may leave out composed at its none. Frozen. */
export function composeObjectModel(model: ObjectModel): ComposedObjectModel {
  const { objectKinds, rowActions, tablesNeedContainer, agentWalkScope, maskedNameKinds, ...stated } = model;
  return Object.freeze({
    ...stated,
    objectKinds: Object.freeze(objectKinds.map((kind) => composeObjectKind(kind))),
    rowActions: rowActions ?? absentReading("engines[].objects.rowActions"),
    tablesNeedContainer: tablesNeedContainer ?? absentReading("engines[].objects.tablesNeedContainer"),
    agentWalkScope:
      agentWalkScope === null
        ? null
        : Object.freeze({
            mode: agentWalkScope.mode,
            alsoWalk: agentWalkScope.alsoWalk ?? absentReading("engines[].objects.agentWalkScope.alsoWalk"),
            whenNoDefault:
              agentWalkScope.whenNoDefault ?? absentReading("engines[].objects.agentWalkScope.whenNoDefault"),
          }),
    maskedNameKinds: maskedNameKinds ?? absentReading("engines[].objects.maskedNameKinds"),
  });
}
