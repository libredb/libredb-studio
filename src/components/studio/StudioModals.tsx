"use client";

import React from "react";
import type { DatabaseConnection } from "@/lib/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { TypedConfirmation } from "@/lib/editor/statement-analysis";
import type { MaskingConfig } from "@/lib/data-masking";
import { objectAtPath } from "@/lib/db/detailed-object";
import { catalogOfPath } from "@/lib/db/object-kinds";
import { DataImportModal } from "@/components/DataImportModal";
import { QuerySafetyDialog } from "@/components/QuerySafetyDialog";
import { DataProfiler } from "@/components/DataProfiler";
import { CodeGenerator } from "@/components/CodeGenerator";
import { TestDataGenerator, type TestDataGeneratorProps } from "@/components/TestDataGenerator";
import type { TestDataRequestWriter } from "@/lib/test-data/values";
import { SaveQueryModal } from "@/components/SaveQueryModal";

type SafetyAnalyzer = NonNullable<React.ComponentProps<typeof QuerySafetyDialog>["onAnalyzeSafety"]>;

/**
 * The dialog and modal surface BOTH shells draw, moved out of their bodies so the shells stop
 * carrying ~150 lines of pure wiring. The standalone-only overlays (connection modal, create
 * table, delete confirmation, command palette, shortcuts and mobile nav) live in
 * `StudioOverlays.tsx`, which only `Studio.tsx` imports, so the embedded package never pulls
 * `cmdk`, `MobileNav` or `CreateTableModal` in.
 *
 * Deliberately NOT `React.memo`: `defaultQuery` is the tab's query and changes on every
 * keystroke, so memoizing would never bail out and would only add an identity check. The
 * dialogs are closed by default and render nothing, so re-rendering this component on a
 * keystroke costs nothing measurable — exactly what it cost inline.
 */
interface StudioModalsProps {
  // What the modals read of the connected surface.
  activeConnection: DatabaseConnection | null;
  schema: readonly DetailedObject[];
  schemaContext: string;
  /**
   * Why the read behind `schema` failed, or null: the import, the generators and the profiler say so in place of an
   * empty schema.
   */
  schemaError?: string | null;
  capabilities?: ProviderCapabilities;
  databaseType?: DatabaseConnection["type"];
  connectionName?: string;

  // Save query (both shells; the embedded one gates it on its host's onSaveQuery).
  showSaveQuery: boolean;
  saveQueryModalOpen: boolean;
  onCloseSaveQuery: () => void;
  onSaveQuery: (name: string, description: string, tags: string[]) => void;
  defaultQuery: string;

  // Data import (both shells).
  showImport: boolean;
  importModalOpen: boolean;
  onCloseImport: () => void;
  /** `DataImportModal`'s own contract: `false` keeps the dialog open with `onFailure`'s message. */
  onImport: (sql: string, onFailure: (message: string) => void) => Promise<boolean | void> | void;

  // Query safety check (both shells; the embedded one supplies its own analyzer).
  safetyCheckQuery: string | null;
  /**
   * What the person types before the safety check's statement runs, as the shell already read it (FND-5 slice 6c);
   * omitted, the dialog reads it itself.
   */
  safetyCheckTypedConfirmation?: TypedConfirmation | null;
  onCloseSafety: () => void;
  /** Called by Proceed with the value the person typed, where the dialog asked for one. */
  onProceedSafety: (typed?: string) => void;
  onAnalyzeSafety?: SafetyAnalyzer;

  /**
   * The data profiler, mounted only where given: the standalone shell passes it, and the embedded one only where its host
   * declares a profile reader (#3750), since without `onProfile` the profiler reads through Studio's own
   * `/api/db/profile`, which a host does not serve (#3739). `masking` is what the profiler masks (#1421): the
   * configuration, switch and role the shell hands its results grid, so the two mask the same columns. `onProfile`,
   * `offersAiSummary` and `onDescribeSchema` are handed to the profiler as given (`DataProfiler`).
   */
  profiler?: {
    path: readonly string[] | null;
    onClose: () => void;
    masking: { config: MaskingConfig; enabled: boolean; role: string | undefined };
    onProfile?: React.ComponentProps<typeof DataProfiler>["onProfile"];
    offersAiSummary?: boolean;
    onDescribeSchema?: React.ComponentProps<typeof DataProfiler>["onDescribeSchema"];
  };

  // Code generator.
  showCodeGenerator: boolean;
  codeGenPath: readonly string[] | null;
  onCloseCodeGen: () => void;

  // Test data generator.
  showTestDataGenerator: boolean;
  testDataPath: readonly string[] | null;
  onCloseTestData: () => void;
  onExecuteTestData: TestDataGeneratorProps["onExecuteQuery"];
  /**
   * How the dialog asks a server for Generate Test Data's whole request where the engine's provider package writes it:
   * each shell's own writer for the open connection. Absent where the shell can ask none, and the dialog then draws why
   * for such an engine.
   */
  writeTestDataRequest?: TestDataRequestWriter;
}

export function StudioModals({
  activeConnection,
  schema,
  schemaContext,
  schemaError,
  capabilities,
  databaseType,
  connectionName,
  showSaveQuery,
  saveQueryModalOpen,
  onCloseSaveQuery,
  onSaveQuery,
  defaultQuery,
  showImport,
  importModalOpen,
  onCloseImport,
  onImport,
  safetyCheckQuery,
  safetyCheckTypedConfirmation,
  onCloseSafety,
  onProceedSafety,
  onAnalyzeSafety,
  profiler,
  showCodeGenerator,
  codeGenPath,
  onCloseCodeGen,
  showTestDataGenerator,
  testDataPath,
  onCloseTestData,
  onExecuteTestData,
  writeTestDataRequest,
}: StudioModalsProps) {
  return (
    <>
      {showSaveQuery && (
        <SaveQueryModal
          isOpen={saveQueryModalOpen}
          onClose={onCloseSaveQuery}
          onSave={onSaveQuery}
          defaultQuery={defaultQuery}
        />
      )}

      {showImport && (
        <DataImportModal
          isOpen={importModalOpen}
          onClose={onCloseImport}
          onImport={onImport}
          tables={schema}
          schemaError={schemaError}
          capabilities={capabilities}
          databaseType={databaseType}
        />
      )}

      <QuerySafetyDialog
        isOpen={safetyCheckQuery !== null}
        query={safetyCheckQuery ?? ""}
        schemaContext={schemaContext}
        databaseType={databaseType}
        connectionName={connectionName}
        typedConfirmation={safetyCheckTypedConfirmation}
        onClose={onCloseSafety}
        onProceed={onProceedSafety}
        onAnalyzeSafety={onAnalyzeSafety}
      />

      {profiler !== undefined && (
        <DataProfiler
          isOpen={profiler.path !== null}
          onClose={profiler.onClose}
          tablePath={profiler.path ?? []}
          tableSchema={objectAtPath(schema, profiler.path)}
          schemaError={schemaError}
          connection={activeConnection}
          catalog={
            capabilities === undefined || profiler.path === null
              ? undefined
              : catalogOfPath(capabilities, profiler.path)
          }
          databaseType={databaseType}
          onProfile={profiler.onProfile}
          offersAiSummary={profiler.offersAiSummary}
          onDescribeSchema={profiler.onDescribeSchema}
          maskingConfig={profiler.masking.config}
          maskingEnabled={profiler.masking.enabled}
          userRole={profiler.masking.role}
        />
      )}

      {showCodeGenerator && (
        <CodeGenerator
          isOpen={codeGenPath !== null}
          onClose={onCloseCodeGen}
          tablePath={codeGenPath ?? []}
          tableSchema={objectAtPath(schema, codeGenPath)}
          schemaError={schemaError}
          databaseType={databaseType}
        />
      )}

      {showTestDataGenerator && (
        <TestDataGenerator
          isOpen={testDataPath !== null}
          onClose={onCloseTestData}
          tablePath={testDataPath ?? []}
          tableSchema={objectAtPath(schema, testDataPath)}
          schemaError={schemaError}
          databaseType={databaseType}
          capabilities={capabilities}
          writeTestDataRequest={writeTestDataRequest}
          onExecuteQuery={onExecuteTestData}
        />
      )}
    </>
  );
}
