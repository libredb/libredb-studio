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
 * engine leaves it out, as an engine that speaks SQL or no statement language does, and otherwise the data with each
 * member it may leave out at its none: whether its reader decides alone and whether the safety analysis may read its
 * statements, false where it states neither; its agent part's MCP statement tool, null where it states none, and that
 * tool's least timeout, null where the shared least holds, and whether its answers carry warnings and whether it
 * withholds a connection's database setting, false where it states neither; its agent-mode posture's plan posture, null
 * where the shared one holds; each curated reading's refusals, none where it answers none; and, under the common checks
 * and each read's checks of an object request form, each integer rule's default, null where a read takes none, and
 * each name rule's refused texts, none where a refused group names no text a name holds anywhere. Studio's server catalog and its client
 * catalog's projection, and the SDK's testing kit, read the composed data, so no reader tests an authored member against
 * null. A grant's language digest is taken over the authored declaration instead (./digests.ts), never over a composed
 * one.
 *
 * An engine's grant is composed here too (`composeEngineGrant`): every member of its grants written in the grant
 * register's row order, each member a grant may leave out at its none where it leaves it out, the value under which
 * the row grants nothing for it: whether the engine keeps one handle per file, may be exposed to MCP clients, may have
 * a statement run by one, may have its catalog read admitted as a command, has agent statements executed, has its
 * vocabulary decide alone or is handed a metadata endpoint, false where it states none of these; its exempt masking
 * column, seed agent credential, statement language, one-session reason and language digest, null where it states
 * none, a language digest left out reviewing no statement language data; and its host path fields, agent readings,
 * exempt forms and field classes, none where it states none; and its review notes as stated, none where it states
 * none. Studio builds a first-party package's register row from the composed grant
 * (src/lib/provider-host/manifest-grants.ts), so the register reads every member of the row and reads no authored
 * grant.
 *
 * The form of a seed agent credential is read here too (`seedAgentCredentialForm`): the form the engine's agent
 * credential form claim names, null for a claim of none, which takes no agent credential. A manifest states the seed
 * credential's superseding fields only, so Studio's claim requests and the validator read its form from this one map.
 *
 * It imports the generated types and the leaf table of absent readings only, so it is published as its own leaf
 * subpath, `@libredb/provider-sdk/compose`: a provider package composes its own manifest's model through it, and reads
 * the same composed kinds a session holds, without the validator in its bundle.
 */
import { absentReading } from "./absent-readings";
import type {
  AgentCredentialFormClaim,
  AgentCuratedReading,
  AgentLanguageText,
  AgentMcpLeastTimeout,
  AgentMcpTool,
  AgentReadingRefusal,
  AgentRequestEnumeration,
  AgentRequestForm,
  AgentRequestInteger,
  AgentRequestKeyCheck,
  AgentRequestName,
  AgentRequestObjectForm,
  AgentRequestRead,
  AgentRequestRefusedNames,
  AgentRequestRule,
  AgentRequestTextForm,
  AgentTextPlanPosture,
  AgentTextPosture,
  AgentWalkScope,
  AgentWalkWhenNoDefault,
  Calls,
  ConsoleCalls,
  ExecuteCall,
  EngineGrant,
  ExecuteRequestField,
  Facets,
  GrantAgentCredential,
  GrantAgentReading,
  GrantClaims,
  GrantConnectionFieldClass,
  GrantKeywordSequence,
  GrantMaskingExemptColumns,
  GrantReasons,
  KindGroup,
  KindRowAction,
  MaintenanceOperation,
  MaintenanceSpec,
  MonacoLanguageId,
  ObjectKind,
  ObjectKindId,
  ObjectModel,
  StatementConfirmation,
  StatementLanguageAgent,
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
    | "servedWhereOpenNames"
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
  /** The kinds every session of the engine serves, in declaration order. */
  readonly objectKinds: readonly ComposedObjectKind[];
  /**
   * The kinds a session serves only where its open names them (`servedWhereOpenNames`), in declaration order; an empty
   * list where the model states none. A session's model (`sessionObjectModel`) moves the ones its open names into its
   * `objectKinds`, so every reader of a model reads the kinds its session serves there.
   */
  readonly openNamedKinds: readonly ComposedObjectKind[];
  readonly rowActions: readonly KindRowAction[];
  readonly tablesNeedContainer: boolean;
  readonly agentWalkScope: ComposedWalkScope | null;
  readonly maskedNameKinds: readonly ObjectKindId[];
}

/** `kind`, an object kind an engine declares, with each member it may leave out composed at its none. Frozen. */
function composeObjectKind(declared: ObjectKind): ComposedObjectKind {
  const { servedWhereOpenNames: _served, ...kind } = declared;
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

/** Whether `kind` is served only by a session whose open names it, read at its absent reading where it says nothing. */
function openNamed(kind: ObjectKind): boolean {
  return kind.servedWhereOpenNames ?? absentReading("engines[].objects.objectKinds[].servedWhereOpenNames");
}

/**
 * `model`, an object model an engine declares, with each fact it may leave out composed at its none, and its kinds
 * split into the ones every session serves (`objectKinds`) and the ones only a session whose open names them serves
 * (`openNamedKinds`). Frozen.
 */
export function composeObjectModel(model: ObjectModel): ComposedObjectModel {
  const { objectKinds, rowActions, tablesNeedContainer, agentWalkScope, maskedNameKinds, ...stated } = model;
  return Object.freeze({
    ...stated,
    objectKinds: Object.freeze(objectKinds.filter((kind) => !openNamed(kind)).map(composeObjectKind)),
    openNamedKinds: Object.freeze(objectKinds.filter(openNamed).map(composeObjectKind)),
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

/** A statement confirmation with its two claims composed: false where the data leaves a claim out. */
export interface ComposedStatementConfirmation extends Omit<StatementConfirmation, "decidesAlone" | "safetyAnalysis"> {
  readonly decidesAlone: boolean;
  readonly safetyAnalysis: boolean;
}

/** An integer rule with its default composed: null where a read takes none. */
export interface ComposedAgentRequestInteger extends Omit<AgentRequestInteger, "default"> {
  readonly default: number | null;
}

/** A refused group of a name rule with its texts composed: none where it refuses no text a name holds anywhere. */
export interface ComposedAgentRequestRefusedNames extends Omit<AgentRequestRefusedNames, "contains"> {
  readonly contains: readonly string[];
}

/** A name rule with each of its refused groups composed (`ComposedAgentRequestRefusedNames`). */
export interface ComposedAgentRequestName extends Omit<AgentRequestName, "refused"> {
  readonly refused: readonly ComposedAgentRequestRefusedNames[];
}

/**
 * A key's value rule with an integer rule's default and a name rule's refused groups composed
 * (`ComposedAgentRequestInteger`, `ComposedAgentRequestName`).
 */
export type ComposedAgentRequestRule = AgentRequestEnumeration | ComposedAgentRequestInteger | ComposedAgentRequestName;

/** A key check with its rule composed (`ComposedAgentRequestRule`). */
export interface ComposedAgentRequestKeyCheck extends Omit<AgentRequestKeyCheck, "rule"> {
  readonly rule: ComposedAgentRequestRule;
}

/** A read of an object request form with each of its key checks composed. */
export interface ComposedAgentRequestRead extends Omit<AgentRequestRead, "checks"> {
  readonly checks: readonly ComposedAgentRequestKeyCheck[];
}

/** An object request form with its common checks and its reads composed. */
export interface ComposedAgentRequestObjectForm extends Omit<AgentRequestObjectForm, "common" | "reads"> {
  readonly common: readonly ComposedAgentRequestKeyCheck[];
  readonly reads: readonly ComposedAgentRequestRead[];
}

/** A request form composed: an object form's integer rules with their defaults, and a text form as stated. */
export type ComposedAgentRequestForm = ComposedAgentRequestObjectForm | AgentRequestTextForm;

/** A curated reading with its refusals composed: none where it answers none. */
export interface ComposedAgentCuratedReading extends Omit<AgentCuratedReading, "refusals"> {
  readonly refusals: readonly AgentReadingRefusal[];
}

/**
 * An MCP statement tool with the three members it may leave out composed: its least timeout, null where the shared
 * least holds, and whether its answers carry the provider's warnings and whether it withholds a connection's database
 * setting, false where it states neither.
 */
export interface ComposedAgentMcpTool
  extends Omit<AgentMcpTool, "leastTimeout" | "answersWarnings" | "withholdsDatabase"> {
  readonly leastTimeout: AgentMcpLeastTimeout | null;
  readonly answersWarnings: boolean;
  readonly withholdsDatabase: boolean;
}

/** An agent-mode posture with its plan posture composed: null where the shared plan posture holds. */
export interface ComposedAgentTextPosture extends Omit<AgentTextPosture, "plan"> {
  readonly plan: AgentTextPlanPosture | null;
}

/** An agent text with its posture composed (`ComposedAgentTextPosture`). */
export interface ComposedAgentLanguageText extends Omit<AgentLanguageText, "posture"> {
  readonly posture: ComposedAgentTextPosture;
}

/** An agent part with its request form, its text, its MCP statement tool and its readings composed. */
export interface ComposedStatementLanguageAgent
  extends Omit<NonNullable<StatementLanguageAgent>, "request" | "text" | "mcp" | "readings"> {
  readonly request: ComposedAgentRequestForm;
  readonly text: ComposedAgentLanguageText;
  readonly mcp: ComposedAgentMcpTool | null;
  readonly readings?: readonly ComposedAgentCuratedReading[];
}

/**
 * An engine's statement language data with each member it may leave out composed: its confirmation's two claims, and
 * its agent part, null where agent mode sends the language no statement.
 */
export interface ComposedStatementLanguageData extends Omit<StatementLanguageData, "confirmation" | "agent"> {
  readonly confirmation: ComposedStatementConfirmation;
  readonly agent: ComposedStatementLanguageAgent | null;
}

/**
 * `checks`, key checks of a request form, each with its rule composed: an integer rule with its default, `none` where
 * it states none; a name rule with each refused group's texts, `noTexts` where it states none; and an enumeration as
 * stated, never given a default. Frozen.
 */
function composeChecks(
  checks: readonly AgentRequestKeyCheck[],
  none: ComposedAgentRequestInteger["default"],
  noTexts: ComposedAgentRequestRefusedNames["contains"],
): readonly ComposedAgentRequestKeyCheck[] {
  const composeRule = (rule: AgentRequestRule): ComposedAgentRequestRule => {
    if (rule.kind === "integer") return Object.freeze({ ...rule, default: rule.default ?? none });
    if (rule.kind === "name") {
      const refused = rule.refused.map((group) => Object.freeze({ ...group, contains: group.contains ?? noTexts }));
      return Object.freeze({ ...rule, refused: Object.freeze(refused) });
    }
    return rule;
  };
  return Object.freeze(checks.map((check) => Object.freeze({ ...check, rule: composeRule(check.rule) })));
}

/**
 * `form`, a declared request form, composed: an object form's common checks and each read's checks, each integer
 * rule's default and each name rule's refused texts at the absent reading of its list (`composeChecks`); a text form
 * as stated.
 */
function composeRequestForm(form: AgentRequestForm): ComposedAgentRequestForm {
  if (form.kind !== "json-object") return form;
  const readDefault = absentReading("engines[].statementLanguageData.agent.request.reads[].checks[].rule.default");
  const readTexts = absentReading(
    "engines[].statementLanguageData.agent.request.reads[].checks[].rule.refused[].contains",
  );
  return Object.freeze({
    ...form,
    common: composeChecks(
      form.common,
      absentReading("engines[].statementLanguageData.agent.request.common[].rule.default"),
      absentReading("engines[].statementLanguageData.agent.request.common[].rule.refused[].contains"),
    ),
    reads: Object.freeze(
      form.reads.map((read) => Object.freeze({ ...read, checks: composeChecks(read.checks, readDefault, readTexts) })),
    ),
  });
}

/** `mcp`, a declared MCP statement tool, with its least timeout and its two claims composed. */
function composeMcpTool(mcp: AgentMcpTool): ComposedAgentMcpTool {
  return Object.freeze({
    ...mcp,
    leastTimeout: mcp.leastTimeout ?? absentReading("engines[].statementLanguageData.agent.mcp.leastTimeout"),
    answersWarnings: mcp.answersWarnings ?? absentReading("engines[].statementLanguageData.agent.mcp.answersWarnings"),
    withholdsDatabase:
      mcp.withholdsDatabase ?? absentReading("engines[].statementLanguageData.agent.mcp.withholdsDatabase"),
  });
}

/** `text`, a declared agent text, with its posture's plan composed: null where it states none. */
function composeText(text: AgentLanguageText): ComposedAgentLanguageText {
  const { posture } = text;
  return Object.freeze({
    ...text,
    posture: Object.freeze({
      ...posture,
      plan: posture.plan ?? absentReading("engines[].statementLanguageData.agent.text.posture.plan"),
    }),
  });
}

/** `reading`, a curated reading, with its refusals composed: none where it leaves them out. */
function composeReading(reading: AgentCuratedReading): ComposedAgentCuratedReading {
  return Object.freeze({
    ...reading,
    refusals: reading.refusals ?? absentReading("engines[].statementLanguageData.agent.readings[].refusals"),
  });
}

/**
 * `agent`, a declared agent part, composed: its request form, its text, its MCP tool, null where it states none, and
 * its readings.
 */
function composeAgent(agent: NonNullable<StatementLanguageAgent>): ComposedStatementLanguageAgent {
  const { request, text, mcp, readings, ...stated } = agent;
  return Object.freeze({
    ...stated,
    request: composeRequestForm(request),
    text: composeText(text),
    mcp: mcp === undefined ? absentReading("engines[].statementLanguageData.agent.mcp") : composeMcpTool(mcp),
    ...(readings === undefined ? {} : { readings: Object.freeze(readings.map((reading) => composeReading(reading))) }),
  });
}

/**
 * `data`, the statement language data an engine declares, composed: null, its absent reading, where the engine leaves
 * it out; otherwise the data with its confirmation's two claims, false where it leaves one out, and its agent part
 * composed (`composeAgent`), null where agent mode sends the language no statement. Frozen where it composes a member;
 * every member it does not compose is the declared one, by reference.
 */
export function composeStatementLanguageData(data: StatementLanguageData): ComposedStatementLanguageData;
export function composeStatementLanguageData(
  data: StatementLanguageData | undefined,
): ComposedStatementLanguageData | null;
export function composeStatementLanguageData(
  data: StatementLanguageData | undefined,
): ComposedStatementLanguageData | null {
  if (data === undefined) return absentReading("engines[].statementLanguageData");
  const { confirmation, agent } = data;
  return Object.freeze({
    ...data,
    confirmation: Object.freeze({
      ...confirmation,
      decidesAlone:
        confirmation.decidesAlone ?? absentReading("engines[].statementLanguageData.confirmation.decidesAlone"),
      safetyAnalysis:
        confirmation.safetyAnalysis ?? absentReading("engines[].statementLanguageData.confirmation.safetyAnalysis"),
    }),
    agent: agent === null ? null : composeAgent(agent),
  });
}

/** The members of a grant this module writes in their register type, the value the grant register reads. */
type ComposedGrantMember =
  | "singleWriterFile"
  | "maskingExemptColumns"
  | "exposable"
  | "statementRead"
  | "hostPathFields"
  | "agentCredential"
  | "statementLanguage"
  | "agentReadings"
  | "catalogReadCommandShaped"
  | "servesOneSession"
  | "agentExecution"
  | "confirmExemptForms"
  | "decidesAlone"
  | "languageSha256"
  | "connectionFieldClasses"
  | "metadataEndpoint";

/** A grant's claims composed: every member stated, each in the grant register's row type. */
export interface ComposedGrantClaims extends Omit<GrantClaims, ComposedGrantMember> {
  readonly singleWriterFile: boolean;
  readonly maskingExemptColumns: NonNullable<GrantMaskingExemptColumns> | null;
  readonly exposable: boolean;
  readonly statementRead: boolean;
  readonly hostPathFields: readonly string[];
  readonly agentCredential: NonNullable<GrantAgentCredential> | null;
  readonly statementLanguage: string | null;
  readonly agentReadings: readonly GrantAgentReading[];
  readonly catalogReadCommandShaped: boolean;
  readonly servesOneSession: string | null;
  readonly agentExecution: boolean;
  readonly confirmExemptForms: readonly GrantKeywordSequence[];
  readonly decidesAlone: boolean;
  readonly languageSha256: string | null;
  readonly connectionFieldClasses: readonly GrantConnectionFieldClass[];
  readonly metadataEndpoint: boolean;
}

/** An engine's grant composed: its claims (`ComposedGrantClaims`) and its review notes as stated. */
export interface ComposedEngineGrant {
  readonly grants: ComposedGrantClaims;
  readonly reasons?: GrantReasons;
}

/**
 * `grant`, the grant an engine's manifest states, composed: one object of every grant member in the order of the
 * schema's `grantClaims`, which is the grant register's row order, so a member the schema gains and this function
 * does not write fails the typecheck here, each member the grant leaves out at its absent reading; and its review
 * notes as stated, left out where it states none. Frozen; each stated member's value is the stated one, by reference.
 */
export function composeEngineGrant(grant: EngineGrant): ComposedEngineGrant {
  const { grants, reasons } = grant;
  const composed: ComposedGrantClaims = Object.freeze({
    writeReach: grants.writeReach,
    readsFileAccessPosture: grants.readsFileAccessPosture,
    deniedFileAccessRefusal: grants.deniedFileAccessRefusal,
    singleWriterFile: grants.singleWriterFile ?? absentReading("engines[].grants.grants.singleWriterFile"),
    readRootsRequired: grants.readRootsRequired,
    agentCredentialForm: grants.agentCredentialForm,
    maskingExemptColumns: grants.maskingExemptColumns ?? absentReading("engines[].grants.grants.maskingExemptColumns"),
    exposable: grants.exposable ?? absentReading("engines[].grants.grants.exposable"),
    statementRead: grants.statementRead ?? absentReading("engines[].grants.grants.statementRead"),
    metadataReadChangesState: grants.metadataReadChangesState,
    agentCredentialRequired: grants.agentCredentialRequired,
    opensLocalFile: grants.opensLocalFile,
    hostPathFields: grants.hostPathFields ?? absentReading("engines[].grants.grants.hostPathFields"),
    serverLevelWithoutDatabase: grants.serverLevelWithoutDatabase,
    sshTunnel: grants.sshTunnel,
    agentCredential: grants.agentCredential ?? absentReading("engines[].grants.grants.agentCredential"),
    statementLanguage: grants.statementLanguage ?? absentReading("engines[].grants.grants.statementLanguage"),
    agentReadings: grants.agentReadings ?? absentReading("engines[].grants.grants.agentReadings"),
    catalogReadCommandShaped:
      grants.catalogReadCommandShaped ?? absentReading("engines[].grants.grants.catalogReadCommandShaped"),
    servesOneSession: grants.servesOneSession ?? absentReading("engines[].grants.grants.servesOneSession"),
    agentExecution: grants.agentExecution ?? absentReading("engines[].grants.grants.agentExecution"),
    ownWords: grants.ownWords,
    redaction: grants.redaction,
    readsSqlText: grants.readsSqlText,
    confirmExemptForms: grants.confirmExemptForms ?? absentReading("engines[].grants.grants.confirmExemptForms"),
    decidesAlone: grants.decidesAlone ?? absentReading("engines[].grants.grants.decidesAlone"),
    grammarSha256: grants.grammarSha256,
    languageSha256: grants.languageSha256 ?? absentReading("engines[].grants.grants.languageSha256"),
    connectionFieldClasses:
      grants.connectionFieldClasses ?? absentReading("engines[].grants.grants.connectionFieldClasses"),
    metadataEndpoint: grants.metadataEndpoint ?? absentReading("engines[].grants.grants.metadataEndpoint"),
  });
  return Object.freeze(reasons === undefined ? { grants: composed } : { grants: composed, reasons });
}

/** The form of a seed agent credential, in the vocabulary of a grant's `agentCredential.form`. */
export type SeedAgentCredentialForm = GrantAgentCredential["form"];

/** The seed agent credential form each agent credential form claim takes, but none, which takes no agent credential. */
const SEED_AGENT_CREDENTIAL_FORMS: Readonly<
  Record<Exclude<AgentCredentialFormClaim, "none">, SeedAgentCredentialForm>
> = Object.freeze({
  pair: "pair",
  "dedicated-user": "dedicated-pair",
  token: "secret",
  "service-account-key": "secret",
});

/**
 * The form of the seed agent credential an engine whose agent credential form claim is `claim` takes: a user and a
 * password (`pair`) for `pair`, a user other than the connection's own and its password (`dedicated-pair`) for
 * `dedicated-user`, and a password alone (`secret`) for `token` and `service-account-key`; null for `none`, under which
 * every agent acquisition is refused, so the engine's seeds take no agent credential.
 */
export function seedAgentCredentialForm(claim: AgentCredentialFormClaim): SeedAgentCredentialForm | null {
  return claim === "none" ? null : SEED_AGENT_CREDENTIAL_FORMS[claim];
}
