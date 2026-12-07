/**
 * What an agent run reads of its engine's declarations: the object model its grounding walks, the language its prose
 * names, and the noun its inventory rows go by, for any engine the server serves.
 *
 * What a provider package's engine states is its admitted declaration, read here from the record's package
 * (`servedPackage`), and the explain and foreign key answers the capabilities provider-meta composes for the browser
 * from the engine's record (`recordCapabilities` in src/lib/db/client-capabilities.ts), whose name guards it shares, so
 * the view and provider-meta give one answer for each. Every member of the view but one is one
 * `ProviderCapabilities` or `ProviderLabels` states, under the same type; the one is `addressSpelling`, which only a
 * package declaration states.
 *
 * Server tier: it reads the record's package, so no client module imports it.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import { composeCompletionData } from "@libredb/provider-sdk/completion";
import {
  type ComposedObjectModel,
  composeObjectModel,
  type EditorCompletionNameList,
  type EngineDeclaration,
  type PresentationLabels,
} from "@libredb/provider-sdk/manifest";
import { heldQueryLanguage, recordCapabilities } from "@/lib/db/client-capabilities";
import type { ObjectModelView } from "@/lib/db/object-kinds";
import { type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import type { ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { quoteTypeId } from "@/lib/db/type-id";

/**
 * The engine facts an agent run reads: the object model the grounding walk reads, and beside it the members of
 * `ProviderCapabilities` the agent reads, each under that interface's type, and the address spelling a package
 * declaration states.
 */
export interface AgentEngineCapabilities extends ObjectModelView {
  readonly queryLanguage: ProviderCapabilities["queryLanguage"];
  readonly explainFormat?: ProviderCapabilities["explainFormat"];
  /** Read by the policy's capability stage for the executing plan (`requiredCapabilities` of its descriptor). */
  readonly supportsExplain?: ProviderCapabilities["supportsExplain"];
  readonly queryDialect?: ProviderCapabilities["queryDialect"];
  readonly tablesAreDerivedGroupings?: boolean;
  readonly declaresForeignKeys?: boolean;
  readonly agentWalkScope?: ProviderCapabilities["agentWalkScope"];
  /**
   * The name list of the engine's completion table its object model names as its address name list
   * (`objects.addressNameList`), by whose spelling the grounding writes the address of an object of the list's kinds
   * (`spelledName` of `@libredb/provider-sdk/completion`); absent where the model names none, the dotted segments then
   * being every object's address. The one member no `ProviderCapabilities` states.
   */
  readonly addressSpelling?: EditorCompletionNameList;
}

/** The words an agent run's prose names the engine's objects by. */
export interface AgentEngineLabels {
  readonly entityName: string;
  readonly entityNamePlural: string;
  readonly statementLanguage?: ProviderLabels["statementLanguage"];
  readonly tableStatsCaption?: ProviderLabels["tableStatsCaption"];
}

/** An agent run's engine facts and words, read once when its drive builds the run's context. */
export interface AgentEngineDeclarations {
  readonly capabilities: AgentEngineCapabilities;
  readonly labels: AgentEngineLabels;
}

/** The noun of the inventory rows of a package model that states no relation kind. */
const OBJECT_NOUN: AgentEngineLabels = Object.freeze({ entityName: "Object", entityNamePlural: "Objects" });

/**
 * The declarations of `engine` as an agent run reads them, without connecting: its package's admitted declaration of
 * the engine. The object model's members where it states one (none where it states none, so the grounding walk finds
 * no kind to read); the query language of its editor facts; `supportsExplain`, `explainFormat` and
 * `declaresForeignKeys` as `recordCapabilities` composes them from the record, its declared session and that model, so
 * the format is stated exactly where the record offers an explain and the foreign key claim exactly where the model
 * states one (clause M-97); as the inventory's words, the entity name its presentation's labels state
 * (docs/providers/CONTRACT.md, clause C-119), else the noun of its first relation kind, and "Object" where its model
 * states no relation kind; as its address spelling, the name list of its language's completion table its model names
 * as its address name list, absent where it names none; as its statement language, the written-in words its SQL
 * statement facts state (`EngineRecord.sqlStatements`), only where its register row grants the engine's statement
 * language (`grants.statementLanguage`), the grant a declared language's words are said under, since the row is keyed
 * by the package's digest and words changed after its review lose it. It states no query dialect in Studio's registry
 * form and no statistics caption, so those are absent, the reading a reader has for an unknown, and no statement
 * language where it states no words or the row grants none; the words of a declared language reach a prompt through
 * the run's server pack instead, as its granted `writtenIn` (`planningEngine` in `investigation.ts`), and an engine
 * stating that language's data states no words among its SQL statement facts.
 *
 * @throws {Error} A host defect: when the record's package declares no engine of the record's id, when its query
 * language is one Studio holds no tab type for, when its explain format is one Studio holds no strategy for, or when
 * its model states more container levels than the tree draws, or when its model names an address name list its
 * completion table does not hold, each of which admission refuses.
 */
export function agentEngineDeclarations(engine: EngineRecord): AgentEngineDeclarations {
  const declaration: EngineDeclaration | undefined = servedPackage(engine).manifest.engines.find(
    (declared) => declared.id === engine.id,
  );
  if (declaration === undefined) {
    throw new Error(
      `The provider package ${engine.source.name} serving the engine ${quoteTypeId(engine.id)} declares no engine of that id: a host defect.`,
    );
  }
  const model = declaration.objects === undefined ? undefined : composeObjectModel(declaration.objects);
  const { supportsExplain, explainFormat, declaresForeignKeys } = recordCapabilities(
    engine,
    model ?? null,
    servedPackage(engine).session,
  );
  const addressSpelling = addressSpellingOf(engine, declaration);
  return {
    capabilities: {
      ...(model === undefined ? {} : modelMembers(model)),
      ...(addressSpelling === undefined ? {} : { addressSpelling }),
      queryLanguage: heldQueryLanguage(engine, declaration.editor.language.queryLanguage),
      supportsExplain,
      ...(explainFormat === undefined ? {} : { explainFormat }),
      ...(declaresForeignKeys === undefined ? {} : { declaresForeignKeys }),
    },
    labels: { ...inventoryNoun(declaration.presentation?.labels, model), ...grantedWrittenIn(engine) },
  };
}

/**
 * The name list of `declaration`'s completion table its object model names as its address name list, or undefined
 * where the model names none, read from the table composed (`composeCompletionData`).
 *
 * @throws {Error} A host defect, where the table holds no name list of that name, which admission refuses.
 */
function addressSpellingOf(engine: EngineRecord, declaration: EngineDeclaration): EditorCompletionNameList | undefined {
  const name = declaration.objects?.addressNameList;
  if (name === undefined) return undefined;
  const table = declaration.editor.language.completionData;
  const list =
    table === undefined
      ? undefined
      : composeCompletionData(table).nameLists.find((candidate) => candidate.name === name);
  if (list === undefined) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} names the address name list "${name}", which its completion table does not hold and admission refuses: a host defect.`,
    );
  }
  return list;
}

/**
 * The statement language label of package engine `engine`: the written-in words its SQL statement facts state, only
 * where its register row grants its statement language, and none otherwise. See `agentEngineDeclarations`.
 */
function grantedWrittenIn(engine: EngineRecord): Pick<AgentEngineLabels, "statementLanguage"> {
  const writtenIn = engine.sqlStatements?.writtenIn ?? absentReading("engines[].sqlStatements.writtenIn");
  if (writtenIn === null || engine.grants.statementLanguage === null) return {};
  return { statementLanguage: writtenIn };
}

/**
 * The members of a declared object model, composed once (`composeObjectModel`), the agent reads, its walk scope in
 * Studio's form: absent where the model states none, and `whenNoDefault` absent where it states none.
 */
function modelMembers(model: ComposedObjectModel): Omit<AgentEngineCapabilities, "queryLanguage"> {
  const scope = model.agentWalkScope;
  return {
    containerLevels: model.containerLevels,
    containerPathShapes: model.containerPathShapes,
    objectKinds: model.objectKinds,
    rowActions: model.rowActions,
    containersNameKinds: model.containersNameKinds,
    tablesAreDerivedGroupings: model.tablesAreDerivedGroupings,
    ...(scope === null
      ? {}
      : {
          agentWalkScope: {
            mode: scope.mode,
            alsoWalk: scope.alsoWalk,
            ...(scope.whenNoDefault === null ? {} : { whenNoDefault: scope.whenNoDefault }),
          },
        }),
  };
}

/**
 * The inventory's words of a package engine: the entity name `labels` states, where its presentation states labels,
 * else the words of the first relation kind `model` states, or "Object" where it states none.
 */
function inventoryNoun(
  labels: PresentationLabels | undefined,
  model: ComposedObjectModel | undefined,
): AgentEngineLabels {
  if (labels !== undefined) return { entityName: labels.entityName, entityNamePlural: labels.entityNamePlural };
  const relation = model?.objectKinds.find((kind) => kind.role === "relation");
  return relation === undefined ? OBJECT_NOUN : { entityName: relation.label, entityNamePlural: relation.labelPlural };
}
