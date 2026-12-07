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
 * An engine's maintenance is composed here too (`composeMaintenance`): its maintenance list and its specs, none where
 * the facets leave them out, and for each spec its placements, false where it does not place the operation there, and
 * its title and description, null where it states none. A session's maintenance is the composed one, so the session's
 * maintenance checks (`checkMaintenanceRunRequest`, `checkMaintenancePreviewRequest`, `sessionMaintenance`) and Studio's
 * reading of it read no authored spec.
 *
 * A package's calls are composed here too (`composeCalls`): the request fields its console execute honours, none where
 * execute leaves them out. A session's calls are the composed ones, so the session's request checks
 * (`checkExecuteRequest`, `checkRefinement`, `sessionCalls`) and Studio's offers read no authored execute.
 *
 * An engine's statement language data is composed here too (`composeStatementLanguageData`): none, null, where the
 * engine leaves it out, as an engine that speaks SQL or no statement language does, and the data as stated otherwise.
 * Studio's server catalog and its client catalog's projection, and the SDK's testing kit, read the composed data, so no
 * reader tests an authored member against null. A grant's language digest is taken over the authored declaration
 * instead (./digests.ts), never over a composed one.
 *
 * It imports the generated types and the leaf table of absent readings only, so it is published as its own leaf
 * subpath, `@libredb/provider-sdk/compose`: a provider package composes its own manifest's model through it, and reads
 * the same composed kinds a session holds, without the validator in its bundle.
 */
import { absentReading } from "./absent-readings";
import type {
  AgentWalkScope,
  AgentWalkWhenNoDefault,
  Calls,
  ConsoleCalls,
  ExecuteCall,
  ExecuteRequestField,
  Facets,
  KindGroup,
  KindRowAction,
  MaintenanceOperation,
  MaintenanceSpec,
  MonacoLanguageId,
  ObjectKind,
  ObjectKindId,
  ObjectModel,
  StatementLanguageData,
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

/** A declared maintenance spec with its placements, title and description composed at their none where it leaves them out. */
export interface ComposedMaintenanceSpec
  extends Omit<MaintenanceSpec, "perEntity" | "global" | "title" | "description"> {
  readonly perEntity: boolean;
  readonly global: boolean;
  readonly title: string | null;
  readonly description: string | null;
}

/** An engine's declared maintenance, its list and its specs, each composed at its none where the facets leave it out. */
export interface ComposedMaintenance {
  readonly maintenance: readonly MaintenanceOperation[];
  readonly maintenanceSpecs: readonly ComposedMaintenanceSpec[];
}

/**
 * `spec`, a maintenance spec an engine declares, with each member it may leave out composed at its none, every member
 * in the schema's order. Frozen.
 */
function composeMaintenanceSpec(spec: MaintenanceSpec): ComposedMaintenanceSpec {
  return Object.freeze({
    operation: spec.operation,
    label: spec.label,
    perEntity: spec.perEntity ?? absentReading("engines[].facets.maintenanceSpecs[].perEntity"),
    global: spec.global ?? absentReading("engines[].facets.maintenanceSpecs[].global"),
    title: spec.title ?? absentReading("engines[].facets.maintenanceSpecs[].title"),
    description: spec.description ?? absentReading("engines[].facets.maintenanceSpecs[].description"),
    confirmation: spec.confirmation,
    preview: spec.preview,
    kinds: spec.kinds,
  });
}

/** The maintenance `facets`, an engine's declared facets, offers, with each member it may leave out composed. Frozen. */
export function composeMaintenance(facets: Facets): ComposedMaintenance {
  const specs = facets.maintenanceSpecs ?? absentReading("engines[].facets.maintenanceSpecs");
  return Object.freeze({
    maintenance: Object.freeze([...(facets.maintenance ?? absentReading("engines[].facets.maintenance"))]),
    maintenanceSpecs: Object.freeze(specs.map((spec) => composeMaintenanceSpec(spec))),
  });
}

/** A console execute with the request fields it honours composed at none where it leaves them out. */
export interface ComposedExecuteCall extends Omit<ExecuteCall, "honours"> {
  readonly honours: readonly ExecuteRequestField[];
}

/** The console's calls with their execute composed (`ComposedExecuteCall`). */
export interface ComposedConsoleCalls extends Omit<ConsoleCalls, "execute"> {
  readonly execute: ComposedExecuteCall;
}

/** A package's calls with each member they may leave out composed: the request fields its console execute honours. */
export interface ComposedCalls extends Omit<Calls, "console"> {
  readonly console: ComposedConsoleCalls;
}

/**
 * `calls`, a package's declared calls, with each member they may leave out composed at its none: the request fields its
 * console execute honours, none where execute leaves them out. Its console and execute are new frozen objects, every
 * member in the schema's order; every other segment is the declared one.
 */
export function composeCalls(calls: Calls): ComposedCalls {
  const { execute } = calls.console;
  return Object.freeze({
    ...calls,
    console: Object.freeze({
      ...calls.console,
      execute: Object.freeze({
        honours: Object.freeze([...(execute.honours ?? absentReading("calls.console.execute.honours"))]),
        ...(execute.sessions === undefined ? {} : { sessions: execute.sessions }),
      }),
    }),
  });
}

/** An engine's statement language data with each member it may leave out composed: the data as stated. */
export type ComposedStatementLanguageData = StatementLanguageData;

/**
 * `data`, the statement language data an engine declares, composed: null, its absent reading, where the engine leaves
 * it out, and the declared data, by reference, otherwise.
 */
export function composeStatementLanguageData(
  data: StatementLanguageData | undefined,
): ComposedStatementLanguageData | null {
  return data ?? absentReading("engines[].statementLanguageData");
}
