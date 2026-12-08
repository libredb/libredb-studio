/**
 * The SDK manifest schema's vocabularies held to Studio's own tables and types: each field name, field class, panel,
 * agent reading, placeable and select field, generic fence tag and generated union the schema states is the one Studio
 * reads, so a package's manifest names nothing Studio does not hold.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  AgentCredentialFormClaim,
  BlockCommentRule,
  BracketRule,
  CatalogCompose,
  CatalogKind,
  CreateTable,
  CredentialWarning as ManifestCredentialWarning,
  DdlTypeSpellings,
  FieldName,
  FieldPlacement as ManifestFieldPlacement,
  FormatterLanguage,
  HashRule,
  HostUriScheme as ManifestHostUriScheme,
  InsertForm,
  JwtAccessClaim,
  MaintenanceConfirmation,
  MaintenanceOperation as ManifestMaintenanceOperation,
  MaintenanceSpec,
  MetadataOnlyKind,
  MigrationDdl,
  NonFiniteLiterals,
  PlaceableFieldName,
  PlanEstimateSessionMode,
  ProcedureBodies,
  ScriptFacts,
  ScriptUnit,
  SeedAgentCredentialForm,
  SqlDialect,
  StatementRedaction,
  TypeFamilies,
  WritePathEvidence,
  WritePaths,
  WriteReachClaim,
} from "@libredb/provider-sdk/manifest";
import type {
  BlockCommentGrammar,
  BracketGrammar,
  HashGrammar,
  ProceduralBlockGrammar,
  ScriptGrammar,
  SqlGrammar,
} from "@libredb/provider-sdk/sql";
import type { AgentCatalogKind, AgentPlanEstimate } from "@/lib/agent/composed-sql-primitives";
import type { SqlServerDialect } from "@/lib/agent/languages/pack";
import type { HostUriScheme } from "@/lib/connection-host-uri";
import {
  CONNECTION_FIELD_DESCRIPTORS,
  type ConnectionField,
  type FieldPlacement,
  PLACEABLE_FIELDS,
  type PlaceableField,
  type SeedAgentCredential,
} from "@/lib/db/connection-fields";
import type { CredentialWarning } from "@/lib/db/credential-warnings";
import type { CreateTableDdl, MigrationDdlSpec } from "@/lib/db/migration-ddl/types";
import { MONITORING_PANELS } from "@/lib/db/engine-facets/types";
import { CURATED_OPERATION_KINDS } from "@/lib/db/operations/descriptors";
import type { SqlRedaction } from "@/lib/db/sql-grammar/types";
import type { MetadataKind } from "@libredb/provider-sdk/calls";
import type { WriteReach } from "@/lib/db/write-reach";
import type { ExportSpec, InferredKind } from "@/lib/db/sql-writing/types";
import type {
  AgentCredentialForm as ProviderAgentCredentialForm,
  MaintenanceOperation,
  MaintenanceOperationSpec,
  WritePath,
  WritePathReach,
} from "@/lib/db/types";
import type { NonFiniteWord } from "@/lib/non-finite";
import { isGenericFenceTag } from "@/lib/sql/fence-tags";
import { CONNECTION_FIELDS as FIELD_CLASSES } from "@/lib/storage/secret-fields";
import { BUNDLED_FENCE_TAGS } from "../../helpers/bundled-fence-tags";
import { AGENT_WORKFLOW_VARIANTS } from "../../helpers/bundled-agent-registry";

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCHEMA_FILE = path.join(ROOT, "packages/provider-sdk/src/manifest/manifest.schema.json");
const SCHEMA = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as {
  $defs: Record<
    string,
    { enum?: unknown[]; pattern?: string; properties?: Record<string, unknown>; required?: string[] }
  >;
};

/** The schema's generic fence tags: the tags of a language several engines speak, which name no engine. */
const GENERIC_FENCE_TAGS: readonly string[] = (SCHEMA.$defs.genericFenceTag?.enum ?? []).map(String);

function sorted(values: readonly unknown[]): string[] {
  return values.map(String).sort();
}

/** Whether two types are the same type, checked by the compiler. */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

describe("the vocabularies", () => {
  const enumOf = (name: string): unknown[] => SCHEMA.$defs[name]?.enum ?? [];
  const contractFields = Object.keys(CONNECTION_FIELD_DESCRIPTORS);

  test("the schema's field names are the connection fields, and it names no seed-only field", () => {
    expect(sorted(enumOf("fieldName"))).toEqual(sorted(contractFields));
    expect(Object.hasOwn(SCHEMA.$defs, "seedOnlyFieldName")).toBe(false);
  });

  test("the schema's secret, identity and public lists are the storage layer's classes of those fields", () => {
    for (const fieldClass of ["secret", "identity", "public"] as const) {
      const expected = contractFields.filter((field) => FIELD_CLASSES[field as ConnectionField] === fieldClass);

      expect(sorted(enumOf(`${fieldClass}FieldName`))).toEqual(sorted(expected));
    }
    expect(
      sorted([...enumOf("secretFieldName"), ...enumOf("identityFieldName"), ...enumOf("publicFieldName")]),
    ).toEqual(sorted(contractFields));
  });

  test("the monitoring panels are MONITORING_PANELS and the agent readings CURATED_OPERATION_KINDS", () => {
    const panels = SCHEMA.$defs.monitoringPanels;

    expect(Object.keys(panels?.properties ?? {})).toEqual([...MONITORING_PANELS]);
    expect(panels?.required).toEqual([...MONITORING_PANELS]);
    expect(enumOf("agentReading")).toEqual([...CURATED_OPERATION_KINDS]);
  });

  test("the placeable fields are PLACEABLE_FIELDS, and the schema names no select field, since no core field is drawn as a select", () => {
    const selects = Object.entries(CONNECTION_FIELD_DESCRIPTORS)
      .filter(([, descriptor]) => descriptor.slot === "body" && descriptor.control.kind === "select")
      .map(([field]) => field);

    expect(sorted(enumOf("placeableFieldName"))).toEqual(sorted(PLACEABLE_FIELDS));
    // A select is a field an engine declares for itself with a select control (#3309): the sign-in method, the last
    // core select, is Snowflake's own.
    expect(selects).toEqual([]);
    expect(Object.hasOwn(SCHEMA.$defs, "selectFieldName")).toBe(false);
    expect(Object.hasOwn(SCHEMA.$defs, "dialogSelectFieldName")).toBe(false);
  });

  test("the generated unions are Studio's own types", () => {
    const parity: [
      Equal<ManifestMaintenanceOperation, MaintenanceOperation>,
      Equal<FieldName, ConnectionField>,
      Equal<SeedAgentCredentialForm, SeedAgentCredential["form"]>,
      Equal<ManifestFieldPlacement, FieldPlacement>,
      Equal<ManifestHostUriScheme, HostUriScheme>,
      Equal<ManifestCredentialWarning["kind"], CredentialWarning["kind"]>,
      Equal<JwtAccessClaim, Extract<CredentialWarning, { kind: "jwt" }>["access"][number]>,
      Equal<PlaceableFieldName, PlaceableField>,
      Equal<HashRule, HashGrammar>,
      Equal<BracketRule, BracketGrammar>,
      Equal<BlockCommentRule, BlockCommentGrammar>,
      Equal<ProcedureBodies, ProceduralBlockGrammar>,
      Equal<ScriptUnit, ScriptGrammar["unit"]>,
      Equal<ScriptFacts["separatorLine"], ScriptGrammar["separatorLine"]>,
      Equal<FormatterLanguage, NonNullable<SqlGrammar["formatterLanguage"]>>,
      Equal<StatementRedaction["kind"], SqlRedaction["kind"]>,
      Equal<keyof DdlTypeSpellings, InferredKind>,
      Equal<keyof TypeFamilies, InferredKind>,
      Equal<keyof NonFiniteLiterals, NonFiniteWord>,
      Equal<InsertForm, ExportSpec["insertForm"]>,
      Equal<NonNullable<MigrationDdl>["tableDdl"], MigrationDdlSpec["tableDdl"]>,
      Equal<CreateTable["kind"], CreateTableDdl["kind"]>,
      Equal<WriteReachClaim, WriteReach>,
      Equal<keyof WritePaths, WritePath>,
      Equal<WritePathEvidence["reach"], WritePathReach["reach"]>,
      Equal<MetadataOnlyKind, MetadataKind>,
      Equal<Exclude<AgentCredentialFormClaim, "pair">, ProviderAgentCredentialForm>,
      Equal<Exclude<keyof MaintenanceSpec, "operation">, keyof MaintenanceOperationSpec>,
      Equal<Exclude<MaintenanceConfirmation, null>, NonNullable<MaintenanceOperationSpec["confirmation"]>>,
      Equal<keyof NonNullable<SqlDialect>, keyof SqlServerDialect>,
      Equal<CatalogKind, AgentCatalogKind>,
      Equal<keyof CatalogCompose, AgentCatalogKind>,
      Equal<PlanEstimateSessionMode["mode"], Extract<AgentPlanEstimate, { kind: "session-mode" }>["mode"]>,
    ] = [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ];

    expect<readonly boolean[]>(parity).toEqual(Array.from({ length: 33 }, () => true));
    // The SDK names a statement language by its form, not Studio's list: every language of Studio's agent is a name
    // of that form, so a declaration may request each.
    const form = new RegExp(SCHEMA.$defs.statementLanguage?.pattern ?? "^$");
    const agentLanguages = Object.keys(AGENT_WORKFLOW_VARIANTS);
    expect(agentLanguages.filter((language) => !form.test(language))).toEqual([]);
    expect(agentLanguages).toContain("sql");
  });

  test("the generic fence tags are Studio's", () => {
    const corpus: string[] = [
      ...GENERIC_FENCE_TAGS,
      ...BUNDLED_FENCE_TAGS.keys(),
      "SQL",
      "sh",
      "constructor",
      "__proto__",
      "toString",
      "",
      crypto.randomUUID(),
    ];
    expect(sorted(corpus.filter((tag) => isGenericFenceTag(tag)))).toEqual(
      sorted(enumOf("genericFenceTag").map(String)),
    );
    expect(GENERIC_FENCE_TAGS.length).toBeGreaterThan(0);
  });
});
