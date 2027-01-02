"use client";

/**
 * The published components that read the page's engine catalog, each rendered inside the catalog the published library
 * serves (`LIBRARY_CATALOG`, ./library-catalog): its bundled engines and the packages its build carries. A host
 * renders a published component alone, with no catalog value above it, so the component's export is this wrapper and
 * not the component itself: the host gets the gate of the engines its build carries, and Studio's own pages, which
 * render the component inside the catalog the server serves, import it from its own module.
 *
 * src/exports/components.ts re-exports from here every published component that reads the catalog.
 */
import { type ComponentProps, forwardRef } from "react";
import { type ConnectionModalProps, ConnectionModal as StudioConnectionModal } from "@/components/ConnectionModal";
import { DataProfiler as StudioDataProfiler } from "@/components/DataProfiler";
import { QueryEditor as StudioQueryEditor, type QueryEditorProps, type QueryEditorRef } from "@/components/QueryEditor";
import { QuerySafetyDialog as StudioQuerySafetyDialog } from "@/components/QuerySafetyDialog";
import {
  SchemaExplorer as StudioSchemaExplorer,
  type SchemaExplorerProps,
} from "@/components/schema-explorer/SchemaExplorer";
import {
  TestDataGenerator as StudioTestDataGenerator,
  type TestDataGeneratorProps,
} from "@/components/TestDataGenerator";
import { EngineCatalogValue } from "@/hooks/use-client-catalog";
import { LIBRARY_CATALOG } from "@/workspace/library-catalog";

/** The published `QueryEditor`, inside the catalog the library serves. */
export const QueryEditor = forwardRef<QueryEditorRef, QueryEditorProps>(function QueryEditor(props, ref) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioQueryEditor {...props} ref={ref} />
    </EngineCatalogValue>
  );
});
QueryEditor.displayName = "QueryEditor";

/**
 * The published `ConnectionModal`, inside the catalog the library serves. It hands no AI access panel, which only the
 * standalone app draws, whatever a host passes around the published props.
 */
export function ConnectionModal(props: ConnectionModalProps) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioConnectionModal {...props} aiAccessPanel={undefined} unusedEngines={undefined} initialSearch={undefined} />
    </EngineCatalogValue>
  );
}

/** The published `TestDataGenerator`, inside the catalog the library serves. */
export function TestDataGenerator(props: TestDataGeneratorProps) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioTestDataGenerator {...props} />
    </EngineCatalogValue>
  );
}

/** The published `QuerySafetyDialog`, inside the catalog the library serves; its props are the dialog's own. */
export function QuerySafetyDialog(props: ComponentProps<typeof StudioQuerySafetyDialog>) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioQuerySafetyDialog {...props} />
    </EngineCatalogValue>
  );
}

/**
 * The published `DataProfiler`, inside the catalog the library serves; its props are the profiler's own. The renderer
 * of its AI summary reads the catalog for the editor control of a fenced statement, which the profiler does not offer.
 */
export function DataProfiler(props: ComponentProps<typeof StudioDataProfiler>) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioDataProfiler {...props} />
    </EngineCatalogValue>
  );
}

/** The published `SchemaExplorer`, inside the catalog the library serves; its row menus read the engine's entry. */
export function SchemaExplorer(props: SchemaExplorerProps) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioSchemaExplorer {...props} />
    </EngineCatalogValue>
  );
}
